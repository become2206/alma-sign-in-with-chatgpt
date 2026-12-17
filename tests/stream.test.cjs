const test = require('node:test');
const assert = require('node:assert/strict');
const {collectResponse, checkedSseResponse} = require('../build/lib/streaming.js');
const frame = value => 'data: ' + JSON.stringify(value) + '\n\n';
const success = frame({type:'response.completed',response:{status:'completed',output:[]}});
const streamed = data => checkedSseResponse(new Response(data)).text();
const collected = data => collectResponse(new Response(data).body);

test('Only a well-formed response.completed ends successful inference', async () => {
    for (const invalid of [
        frame({type:'response.done',response:{status:'completed'}}),
        frame({type:'response.completed'}),
        frame({type:'response.completed',response:{status:'failed'}}),
        frame({type:'response.completed',response:{status:'completed',error:{}}}),
        'data: [DONE]\n\n', success.trimEnd(), success + success,
        success + frame({type:'response.output_text.delta',delta:'late'}),
    ]) {
        await assert.rejects(() => collected(invalid));
        await assert.rejects(() => streamed(invalid));
    }
    const data = success + 'data: [DONE]\n\n';
    assert.equal((await collected(data)).status, 'completed');
    assert.equal(await streamed(data), success);
});

test('SDK receives structured failure events, JSON callers receive a rejection', async () => {
    for (const type of ['error', 'response.failed', 'response.incomplete']) {
        const failure = frame({type, response:{error:{code:'example'}}});
        assert.equal(await streamed(failure), failure);
        await assert.rejects(() => collected(failure));
        await assert.rejects(() => streamed(failure + success));
    }
});

test('Malformed event diagnostics do not include payload fragments', async () => {
    await assert.rejects(() => streamed('data: private\n\n'), /^Error: Invalid SSE JSON$/);
});

test('Cancelling while a network read is pending closes the upstream stream', {timeout:2000}, async () => {
    let immediate = false;
    const unread = new ReadableStream({cancel(){immediate = true;}});
    await checkedSseResponse(new Response(unread)).body.cancel();
    assert.equal(immediate, true);
    let cancelled = false;
    const source = new ReadableStream({cancel(){cancelled = true;}});
    const reader = checkedSseResponse(new Response(source)).body.getReader();
    const pending = reader.read();
    await new Promise(resolve => setImmediate(resolve));
    await reader.cancel();
    assert.equal((await pending).done, true);
    assert.equal(cancelled, true);
    assert.equal(source.locked, false);
});
