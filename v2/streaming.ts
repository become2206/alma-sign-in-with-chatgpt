/** Parse SSE frames, including split UTF-8, CRLF, multi-line data and terminal events. */
type JsonObject = Record<string, unknown>;
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const MAX_FRAME = 8 * 1024 * 1024;
const MAX_TOTAL = 64 * 1024 * 1024;
export async function* sseEvents(body: ReadableStream<Uint8Array>, maxTotal = MAX_TOTAL): AsyncGenerator<JsonObject> {
    const reader = body.getReader(); const decoder = new TextDecoder('utf-8', {fatal: true});
    let pending = '', data: string[] = [], size = 0, total = 0, ended = false;
    function consume(line: string): JsonObject | undefined {
        if (!line) {
            const payload = data.join('\n'); data = []; size = 0;
            if (!payload || payload === '[DONE]') return;
            const event: unknown = JSON.parse(payload);
            if (!object(event)) throw new Error('Invalid SSE event');
            return event;
        }
        if (line === 'data' || line.startsWith('data:')) {
            const v = line.slice(5).replace(/^ /, ''); size += v.length;
            if (size > MAX_FRAME) throw new Error('SSE frame too large'); data.push(v);
        }
    }
    try {
        while (true) {
            const chunk = await reader.read(); ended = chunk.done;
            if (chunk.value) { total += chunk.value.byteLength; if (total > maxTotal) throw new Error('SSE response too large'); }
            pending += ended ? decoder.decode() : decoder.decode(chunk.value, {stream:true});
            // CR alone is also a legal SSE line ending. Delay a trailing CR across chunks.
            let m: RegExpExecArray | null;
            while ((m = /\r\n|\n|\r/.exec(pending))) {
                if (!ended && m[0] === '\r' && m.index === pending.length - 1) break;
                const ev = consume(pending.slice(0, m.index)); pending = pending.slice(m.index + m[0].length);
                if (ev) yield ev;
            }
            if (pending.length > MAX_FRAME) throw new Error('SSE line too large');
            if (ended) { if (pending) consume(pending); const ev = consume(''); if (ev) yield ev; break; }
        }
    } finally { if (!ended) await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export async function collectResponse(body: ReadableStream<Uint8Array>): Promise<JsonObject> {
    const items = new Map<string, {index: number; item: JsonObject}>(); let final: JsonObject | undefined;
    for await (const e of sseEvents(body)) {
        if (e.type === 'response.failed' || e.type === 'response.incomplete' || e.type === 'error') throw new Error(`Inference did not complete: ${e.type}`);
        if (e.type === 'response.output_item.done' && object(e.item)) {
            const index = typeof e.output_index === 'number' ? e.output_index : items.size;
            const key = typeof e.item.id === 'string' ? e.item.id : `index:${index}`;
            items.set(key, {index, item: e.item});
        }
        if ((e.type === 'response.completed' || e.type === 'response.done') && object(e.response)) {
            if (e.response.status && e.response.status !== 'completed') throw new Error('Inference did not complete');
            final = e.response;
        }
    }
    if (!final) throw new Error('SSE stream ended without completion');
    const finalItems = Array.isArray(final.output) ? final.output : [];
    const byId = new Map<string, {index:number;item:unknown}>();
    const unkeyed: {index:number;item:unknown}[] = [];
    for (const {index,item} of items.values()) {
        if (typeof item.id === 'string') byId.set(item.id,{index,item});
        else unkeyed.push({index,item});
    }
    finalItems.forEach((item,index) => {
        if (item == null) return;
        if (object(item) && typeof item.id === 'string') byId.set(item.id,{index:byId.get(item.id)?.index??index,item});
        else { const found=unkeyed.findIndex(x=>x.index===index); if(found>=0)unkeyed[found]={index,item};else unkeyed.push({index,item}); }
    });
    const output=[...byId.values(),...unkeyed].sort((a,b)=>a.index-b.index).map(x=>x.item);
    return {...final, output};
}
export async function convertSseToJson(response: Response, headers = new Headers(response.headers)): Promise<Response> {
    if (!response.body) throw new Error('Response has no body');
    const result = await collectResponse(response.body);
    const h = new Headers(headers); h.set('content-type','application/json; charset=utf-8');
    for (const key of ['content-length','content-encoding','transfer-encoding','etag']) h.delete(key);
    return new Response(JSON.stringify(result), {status:response.status, headers:h});
}

export function checkedSseResponse(response: Response): Response {
    if (!response.body) throw new Error('Response has no body');
    const iter=sseEvents(response.body)[Symbol.asyncIterator]();
    const encoder=new TextEncoder(); let terminal=false;
    const body=new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const next=await iter.next();
                if(next.done){if(!terminal)throw new Error('SSE stream ended without a terminal event');controller.close();return;}
                const e=next.value;
                if(['response.completed','response.done','response.failed','response.incomplete','error'].includes(String(e.type)))terminal=true;
                controller.enqueue(encoder.encode('data: '+JSON.stringify(e)+'\n\n'));
            } catch(error) {controller.error(error);await iter.return?.(undefined).catch(()=>{});}
        },
        async cancel(){await iter.return?.(undefined);},
    });
    const h=new Headers(response.headers); h.set('content-type','text/event-stream; charset=utf-8');
    for(const key of ['content-length','content-encoding','transfer-encoding','etag'])h.delete(key);
    return new Response(body,{status:response.status,headers:h});
}
