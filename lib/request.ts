/** Public HTTP Responses route for Sign in with ChatGPT plan usage.
 * https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
 */
const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const OMIT_FIELDS = [
    'background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata',
    'moderation', 'multi_agent', 'previous_response_id', 'prompt', 'prompt_cache_retention',
    'safety_identifier', 'temperature', 'top_logprobs', 'top_p', 'truncation', 'user',
];
type JsonObject = Record<string, unknown>;
const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

export function officialResponseUrl(input: RequestInfo | URL): string {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try { url = new URL(raw); } catch { throw new Error('Invalid API destination'); }
    if (url.href !== RESPONSES_URL) throw new Error('Unapproved official API destination');
    return RESPONSES_URL;
}

function localTool(tool: unknown): tool is JsonObject {
    return isObject(tool) && (tool.type === 'function' || tool.type === 'custom');
}

function namespace(tool: JsonObject): boolean {
    return tool.type === 'namespace' && Array.isArray(tool.tools) && tool.tools.every(localTool);
}

function normalizeItem(item: unknown): JsonObject {
    if (!isObject(item)) throw new Error('Invalid Responses input item');
    if (item.type === 'item_reference') throw new Error('Send full history without stored item references');
    if (item.type === 'additional_tools' && (!Array.isArray(item.tools) ||
        !item.tools.every(tool => localTool(tool) || (isObject(tool) && namespace(tool))))) {
        throw new Error('Unsupported additional tools for ChatGPT plan usage');
    }
    if (Array.isArray(item.content) && item.content.some(part => isObject(part) &&
        (part.type === 'input_audio' || part.type === 'input_video'))) {
        throw new Error('Audio and video input are unavailable for ChatGPT plan usage');
    }
    if (item.role === 'system' && (item.type === 'message' || item.type === undefined)) {
        return {...item, role: 'developer'};
    }
    return item;
}

function normalizeTools(body: JsonObject, input: JsonObject[]): void {
    if (body.tools === undefined) return;
    if (!Array.isArray(body.tools)) throw new Error('Invalid Responses tools');
    const local: JsonObject[] = [], top: JsonObject[] = [];
    for (const tool of body.tools) {
        if (localTool(tool)) local.push(tool);
        else if (isObject(tool) && (namespace(tool) || tool.type === 'web_search')) top.push(tool);
        else throw new Error('Unsupported tool for ChatGPT plan usage');
    }
    // Keep SDK function names and call IDs intact, including in replayed history.
    if (local.length) input.unshift({type: 'additional_tools', role: 'developer', tools: local});
    if (top.length) body.tools = top;
    else delete body.tools;
}

export async function makeResponsesRequest(input: RequestInfo | URL, init?: RequestInit): Promise<{
    generatedTools: boolean; url: string; body: string; stream: boolean; signal: AbortSignal;
}> {
    const url = officialResponseUrl(input);
    const req = new Request(input, init);
    if (req.method !== 'POST') throw new Error('Expected POST');
    let body: unknown;
    try { body = await req.json(); } catch { throw new Error('Invalid Responses JSON'); }
    if (!isObject(body) || typeof body.model !== 'string' || !body.model.trim()) {
        throw new Error('Invalid Responses request');
    }
    // Silently dropping references would change the prompt and conversation.
    if (body.previous_response_id != null || body.conversation != null || body.prompt != null) {
        throw new Error('This integration requires full stateless conversation input');
    }
    const items = typeof body.input === 'string' ? [{role:'user', content:body.input}] : body.input;
    if (!Array.isArray(items)) throw new Error('Expected Responses input');
    const messages = items.map(normalizeItem);
    const generatedTools = Array.isArray(body.tools) && body.tools.some(localTool)
        && !messages.some(m=>m.type==='additional_tools');
    normalizeTools(body, messages);
    const stream = body.stream === true;
    for (const key of OMIT_FIELDS) delete body[key];
    // Only a caller-provided conversation identifier may be used as fallback.
    // Never forward arbitrary SDK headers or derive cross-chat IDs from user text.
    if (typeof body.prompt_cache_key !== 'string' || !body.prompt_cache_key.trim()) {
        delete body.prompt_cache_key;
        const hint=req.headers.get('session-id') || req.headers.get('session_id');
        if (hint?.trim()) body.prompt_cache_key=hint;
    }
    body.input = messages;
    body.store = false;
    body.stream = true;
    return {generatedTools, url, body: JSON.stringify(body), stream, signal:req.signal};
}
