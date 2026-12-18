/** Stateless wire protocol, bounded local bookkeeping. No prompts, keys or tool
 * results retained in the map, logged, or sent to a separate destination. */
type Obj = Record<string,unknown>;
const obj=(v:unknown):v is Obj => !!v && typeof v==='object' && !Array.isArray(v);
const digest=async (v:unknown) => {
    const bytes = new TextEncoder().encode(JSON.stringify(v));
    const h = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(h),b=>b.toString(16).padStart(2,'0')).join('');
};
type Batch={at:number,tools:string[]};
type Snapshot={
    rawCount:number,rawHash:string,wireCount:number,wireHash:string,settings:string,
    groups:Batch[], users:number, misses:number, time:number, seq:number
};
const output = (x:Obj)=> x.type==='function_call_output'||x.type==='custom_tool_call_output';
export const stopMessage='Alma 已暂停本轮工具循环。连续两步各有至少 64,000 输入 token 且缓存不足 10%，本次请求未发送。请先核对已执行的工具，再决定是否继续。';
export class PrefixTracker {
    private entries = new Map<string,Snapshot>();
    private serial=0;
    constructor(private guard=false,private log:(line:string)=>void=line=>console.info(line)){}
    async plan(json:string,generatedTools:boolean,account:string) {
        // Only consume the adapter's own normalized, validated JSON.
        const body=JSON.parse(json) as Obj;
        const {input, prompt_cache_key:key, ...settings}=body;
        const items=input as Obj[];
        const scoped=typeof key==='string' && key.trim().length>0;
        // The public ChatGPT plan route can replace a body-only cache key per request.
        // Use the same opaque identifier in session-id and prompt_cache_key, including retries.
        const scope=scoped?await digest(['alma/siwc/v1',account,body.model,key]):'';
        const sessionId=scoped?'alma-'+scope.slice(0,32):undefined;
        if(sessionId) body.prompt_cache_key=sessionId;
        const old=this.entries.get(scope);
        const previous=old && Date.now()-old.time<30*60*1000 ? old : undefined;
        const header=generatedTools && items[0]?.type==='additional_tools' ? items[0] : undefined;
        const raw=header?items.slice(1):items;
        const local=(header?.tools??[]) as Obj[];
        const users=raw.filter(x=>x.role==='user').length;
        const opts=await digest(settings);
        const sameSettings=previous?.settings===opts;
        const sameRaw=!!previous && raw.length>=previous.rawCount &&
            await digest(raw.slice(0,previous.rawCount))===previous.rawHash;
        const unique = local.every(t=>typeof t.name==='string' && !!t.name &&
            (t.type==='function'||t.type==='custom')) && new Set(local.map(t=>t.name)).size===local.length;
        const ids=await Promise.all(local.map(digest));
        const current=new Map(ids.map((k,i)=>[k,local[i]]));
        const supported=generatedTools && !!header && unique && !raw.some(x=>x.type==='additional_tools');
        let groups:Batch[]=supported?[{at:0,tools:ids}]:[];
        let mode=!scoped?'unscoped':!supported?'pass':'base';
        let wire=items;
        if (previous && previous.groups.length && supported && sameSettings && sameRaw) {
            const prior=previous.groups.flatMap(g=>g.tools);
            const have=new Set(prior);
            const added=ids.filter(id=>!have.has(id));
            // Reconstruct solely from the CURRENT authorized tool set. Never restore a
            // removed tool or stale schema. A new tool must precede its first call.
            const names=new Set(added.map(id=>current.get(id)!.name));
            const alreadyUsed=raw.some(x=>(x.type==='function_call'||x.type==='custom_tool_call') && names.has(x.name));
            if(prior.every(id=>current.has(id)) && !alreadyUsed) {
                groups=previous.groups.slice();
                if (added.length) groups.push({at:raw.length,tools:added});
                wire=[...raw];
                for(const g of [...groups].reverse()) wire.splice(g.at,0,
                    {...header,tools:g.tools.map(id=>current.get(id)!)});
                mode=added.length?'append':prior.some((k,i)=>k!==ids[i])?'reorder':'replay';
            } else mode='rebuild';
        }
        const matches=!!previous && sameSettings && wire.length>=previous.wireCount &&
            await digest(wire.slice(0,previous.wireCount))===previous.wireHash;
        const relation= !scoped?'no-key':!previous?'first':!sameSettings?'settings-changed':
            matches?'exact-extension':!sameRaw?'history-changed':'tool-header-changed';
        const isFollow=!!previous && sameRaw && previous.users===users && users>0 && output(raw.at(-1)??{});
        const misses=isFollow?previous.misses:0;
        const blocked=this.guard && misses>=2;
        const seq=++this.serial;
        const state:Snapshot={rawCount:raw.length,rawHash:await digest(raw),wireCount:wire.length,
            wireHash:await digest(wire),settings:opts,groups,users,misses,time:Date.now(),seq};
        const note=(s:string)=>{try{this.log('[AlmaCache] seq='+seq+' prev='+(previous?.seq??0)+
            ' relation='+relation+' tools='+mode+' '+s);}catch{}};
        if(blocked) note('blocked=1');
        const done=(response:Obj)=>{
            if (blocked) return;
            const usage=obj(response.usage)?response.usage:{};
            const details=obj(usage.input_tokens_details)?usage.input_tokens_details:{};
            const n=usage.input_tokens,c=details.cached_tokens;
            const valid=typeof n==='number' && Number.isSafeInteger(n) && n>0 &&
                typeof c==='number' && Number.isSafeInteger(c) && c>=0 && c<=n;
            state.misses=valid && n>=64000 && c<n/10 ? misses+1:0;
            const echo=!scoped || typeof response.prompt_cache_key!=='string' ? 'unknown' :
                response.prompt_cache_key===sessionId ? 'same':'different';
            note((valid?'input='+n+' cached='+c:'usage=unknown')+' echo='+echo);
            if(!scoped || (this.entries.get(scope)?.seq??0)>=seq) return;
            this.entries.delete(scope);
            this.entries.set(scope,state);
            if(this.entries.size>64) this.entries.delete(this.entries.keys().next().value!);
        };
        return {body:!sessionId && wire===items?json:JSON.stringify({...body,input:wire}),
            sessionId,blocked,done};
    }
}
