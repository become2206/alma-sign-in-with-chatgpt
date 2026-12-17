const test = require('node:test');
const assert = require('node:assert/strict');
const {officialResponseUrl, makeResponsesRequest} = require('../build/lib/request.js');
const url = 'https://api.openai.com/v1/responses';
const prepare = data => makeResponsesRequest(url, {
    method: 'POST', body: JSON.stringify({model: 'm', input: 'hello', ...data}),
});

test('Responses accepts only the public HTTPS route and POST', async () => {
    for (const target of [
        url + '?q=1', url + '#x', url + '/', url.replace('https:', 'http:'),
        url.replace('api.', 'invalid@api.'), url.replace('.com', '.com.example.invalid'),
        url.replace('responses', 'chat/completions'), 'not a URL',
    ]) assert.throws(() => officialResponseUrl(target));
    await assert.rejects(() => makeResponsesRequest(url, {method:'GET'}), /POST/);
    await assert.rejects(() => makeResponsesRequest(url, {method:'POST',body:'private'}), /^Error: Invalid Responses JSON$/);
});

test('Preview adapter normalizes string input and excludes unsupported SDK fields', async () => {
    const req = await prepare({
        store:true, stream:false, background:false, max_output_tokens:64, max_tool_calls:1,
        metadata:{x:'value'}, moderation:{}, multi_agent:false, prompt_cache_retention:'24h',
        safety_identifier:'id', temperature:0.2, top_logprobs:2, top_p:1, truncation:'auto',
        user:'id', previous_response_id:null, conversation:null, prompt:null,
    });
    assert.equal(req.stream, false);
    assert.deepEqual(JSON.parse(req.body), {
        model:'m', input:[{role:'user', content:'hello'}], store:false, stream:true,
    });
});

test('Request input preserves cancellation, history and reasoning, converting system messages in place', async () => {
    const controller = new AbortController();
    const history = [
        {type:'message',role:'system',content:'rules'}, {role:'user',content:'question'},
        {role:'assistant',content:'answer'}, {role:'user',content:[{type:'input_text',text:'next'}]},
    ];
    const payload = {model:'m',input:history,reasoning:{effort:'low'},stream:true};
    const req = await makeResponsesRequest(new Request(url, {
        method:'POST', body:JSON.stringify(payload), signal:controller.signal,
    }));
    assert.equal(req.stream, true);
    history[0].role = 'developer';
    assert.deepEqual(JSON.parse(req.body), {...payload, store:false});
    controller.abort();
    assert.equal(req.signal.aborted, true);
});

test('Stateless transport rejects hidden dependencies and unsupported modalities', async () => {
    for (const invalid of [
        {previous_response_id:'x'}, {conversation:'x'}, {prompt:{id:'x'}},
        {input:[{type:'item_reference',id:'x'}]}, {input:null}, {input:[null]},
        {input:[{role:'user',content:[{type:'input_audio'}]}]},
        {input:[{role:'user',content:[{type:'input_video'}]}]},
    ]) await assert.rejects(() => prepare(invalid));
});

test('Function and custom tools use developer additional_tools without renaming calls', async () => {
    const local = [{type:'function',name:'f'}, {type:'custom',name:'custom'}];
    const top = [{type:'namespace',name:'group',tools:[local[0]]}, {type:'web_search'}];
    const input = [{role:'user',content:'ask'}, {type:'function_call', name:'f', call_id:'c'}];
    const req = await prepare({input, tools:[...local, ...top]});
    const body = JSON.parse(req.body);
    assert.deepEqual(body.tools, top);
    assert.deepEqual(body.input, [{type:'additional_tools',role:'developer',tools:local}, ...input]);
    for (const type of ['image_generation','file_search','code_interpreter','computer','mcp','tool_search','programmatic_tool_calling']) {
        await assert.rejects(() => prepare({tools:[{type}]}), /Unsupported tool/);
        await assert.rejects(() => prepare({input:[{type:'additional_tools',role:'developer',tools:[{type}]}]}));
    }
});
