const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {listenLoopback} = require('../build/lib/loopback.js');
const {beginAuthorization, parseCallback} = require('../build/lib/auth.js');

const hostId = 'urn:uuid:00000000-0000-4000-8000-000000000001';
const options = {timeout: 8000};

// Always dial numerical loopback directly, without a proxy, redirect handling or connection reuse.
function request(address, method = 'GET', headers = {}) {
    const u = new URL(address);
    assert.ok(u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port, 'expected IPv4 loopback');
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1', port: Number(u.port), path: u.pathname + u.search,
            method, headers, agent: false, signal: AbortSignal.timeout(2000),
        }, res => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { body += chunk; });
            res.on('error', reject);
            res.on('end', () => resolve({status: res.statusCode, location: res.headers.location, headers: res.headers, body}));
        });
        req.on('error', reject);
        req.end();
    });
}

async function prepare(t, timeout = 15000) {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const listener = await listenLoopback(controller.signal, timeout);
    const redirect = listener.redirectUri;
    assert.ok(/^http:\/\/127\.0\.0\.1:[1-9]\d*\/auth\/callback$/.test(redirect), 'invalid callback URI');
    const attempt = await beginAuthorization(hostId, redirect);
    return {controller, listener, attempt, redirect};
}

async function launch(t) {
    const ctx = await prepare(t);
    const {listener, attempt, redirect} = ctx;
    const opened = Promise.withResolvers();
    const result = listener.run(attempt, async url => { opened.resolve(url); return true; });
    result.catch(opened.reject);
    const local = await opened.promise;
    assert.ok(new URL(local).origin === new URL(redirect).origin, 'unexpected opener target');
    assert.ok(!local.includes(attempt.state) && !local.includes(attempt.nonce) && !local.includes(attempt.verifier));
    const page = await request(local);
    assert.equal(page.status, 302);
    // Avoid printing redirect parameters if this test fails.
    assert.ok(page.location === attempt.url, 'authorization target changed');
    return {...ctx, local, result};
}

async function closed(redirect) {
    await assert.rejects(request(redirect), e => e.code === 'ECONNREFUSED');
}

test('loopback uses a one-time launch link and returns the full callback before closing', options, async t => {
    const {local, attempt, redirect, result} = await launch(t);
    const repeat = await request(local);
    assert.equal(repeat.status, 404);
    assert.equal(repeat.location, undefined);
    const params = new URLSearchParams({
        state: attempt.state, client_id: 'oaiapp_fixture', code: 'fixture+code/123=', scope: 'openid profile',
    });
    const callback = redirect + '?' + params;
    const page = await request(callback);
    assert.equal(page.status, 200);
    assert.ok(page.body.trim() && !page.body.includes(attempt.state) && !page.body.includes('fixture'));
    const received = await result;
    assert.ok(received === callback, 'callback was not preserved');
    assert.deepEqual(parseCallback(attempt, received), {code: 'fixture+code/123=', clientId: 'oaiapp_fixture'});
    await closed(redirect);
});

test('loopback rejects wrong Host, method, path, missing, incorrect and duplicate state without consuming the attempt', options, async t => {
    const {attempt, redirect, result} = await launch(t);
    const callback = redirect + '?state=' + attempt.state + '&code=fixture&client_id=oaiapp_fixture';
    assert.equal((await request(callback, 'GET', {Host:'untrusted.invalid'})).status, 400);
    assert.equal((await request(callback, 'POST')).status, 405);
    assert.equal((await request(callback.replace('/auth/callback', '/other'))).status, 404);
    assert.equal((await request(redirect + '?code=fixture')).status, 400);
    assert.equal((await request(callback.replace(attempt.state, 'bad'))).status, 400);
    assert.equal((await request(callback + '&state=' + attempt.state)).status, 400);
    assert.equal((await request(callback)).status, 200);
    assert.ok(await result === callback, 'invalid request consumed sign-in');
    await closed(redirect);
});

test('loopback passes consent denial to the state-checking callback parser', options, async t => {
    const {attempt, redirect, result} = await launch(t);
    const callback = redirect + '?error=access_denied&state=' + attempt.state;
    const response = await request(callback);
    assert.equal(response.status, 200);
    assert.ok(!response.body.includes(attempt.state));
    const received = await result;
    assert.ok(received === callback, 'OAuth error was lost');
    assert.throws(() => parseCallback(attempt, received), /Authorization denied/);
    await closed(redirect);
});

test('loopback cancellation releases the socket while awaiting user consent', options, async t => {
    const {controller, redirect, result} = await launch(t);
    const rejected = assert.rejects(result);
    controller.abort();
    await rejected;
    await closed(redirect);
});

test('loopback timeout rejects and releases the socket', options, async t => {
    const {listener, attempt, redirect} = await prepare(t, 250);
    let opened = false;
    await assert.rejects(listener.run(attempt, async () => { opened = true; }));
    assert.equal(opened, true);
    await closed(redirect);
});

test('loopback fails closed if the system browser refuses to open', options, async t => {
    const {listener, attempt, redirect} = await prepare(t);
    let opened = false;
    await assert.rejects(listener.run(attempt, async () => { opened = true; return false; }));
    assert.equal(opened, true);
    await closed(redirect);
});

test('callback page has a fixed title and a hash-pinned script to replace the current URL',options,async t=>{
    const {redirect,attempt,result} = await launch(t);
    const page=await request(redirect+'?code=example&state='+attempt.state+'&client_id=oaiapp_example');
    await result;
    assert.equal(page.status,200);
    assert.equal(page.headers['cache-control'],'no-store');
    assert.equal(page.headers['referrer-policy'],'no-referrer');
    assert.equal(page.headers['content-type'],'text/html; charset=utf-8');
    assert.match(page.body,/<title>Alma · Sign in with ChatGPT<\/title>/);
    const script=page.body.match(/<script>(.*?)<\/script>/)[1];
    assert.equal(script,"history.replaceState(null,'','/auth/callback')");
    const digest=require('node:crypto').createHash('sha256').update(script).digest('base64');
    assert.ok(page.headers['content-security-policy'].includes("script-src 'sha256-"+digest+"'"));
    assert.ok(!page.body.includes(attempt.state)&&!page.body.includes('example'));
});
