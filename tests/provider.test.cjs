const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {generateKeyPairSync, sign, createHash} = require('node:crypto');
const {activate} = require('../build/main.js');

const issuer = 'https://auth.openai.com';
const api = 'https://api.openai.com/v1';
const {privateKey, publicKey} = generateKeyPairSync('rsa',{modulusLength:2048});
const jwk = {...publicKey.export({format:'jwk'}),kid:'test-public'};
const options = {timeout:8000};
const json = (data,status=200) => Response.json(data,{status});
function signedId(client,nonce) {
    const encode = x => Buffer.from(JSON.stringify(x)).toString('base64url');
    const iat = Math.floor(Date.now()/1000);
    const jwt = encode({alg:'RS256',kid:jwk.kid}) + '.' + encode({
        iss:issuer, aud:client, sub:'identity-'+client, iat, exp:iat+600, nonce, email:'mock@example.invalid',
    });
    return jwt + '.' + sign('RSA-SHA256',Buffer.from(jwt),privateKey).toString('base64url');
}

// The only sockets in this suite dial literal loopback. No proxy, browser or automatic redirects.
function localGet(url) {
    const u = new URL(url);
    assert.ok(u.protocol==='http:' && u.hostname==='127.0.0.1' && u.port);
    return new Promise((resolve,reject)=>{
        const req=http.get({hostname:'127.0.0.1', port:Number(u.port), path:u.pathname+u.search,
            agent:false, signal:AbortSignal.timeout(2000)},res=>{
            res.on('error',reject);
            res.on('end',()=>resolve({status:res.statusCode,location:res.headers.location}));
            res.resume();
        });
        req.on('error',reject);
    });
}

async function setup(t) {
    const secrets = new Map(), pending = new Map(), access = new Map();
    const f = {client:'oaiapp_A', catalogs:[], responses:[], logs:[], exchanges:0, refreshes:0, disposals:0};
    async function simulateBrowser(local) {
        assert.ok(!new URL(local).search);
        const launch=await localGet(local);
        assert.equal(launch.status,302);
        const auth=new URL(launch.location);
        assert.ok(auth.origin+auth.pathname===issuer+'/api/accounts/authorize');
        const p=auth.searchParams;
        assert.equal(p.get('client_id'),'dynamic_agent_client');
        assert.equal(p.get('code_challenge_method'),'S256');
        assert.equal(p.get('resource'),api);
        assert.ok(p.get('nonce') && p.get('state'));
        const redirect=p.get('redirect_uri');
        assert.ok(new URL(redirect).origin===new URL(local).origin);
        const code='mock-code-'+f.client;
        pending.set(code,{client:f.client,p});
        const params = new URLSearchParams({code,state:p.get('state'),client_id:f.client});
        assert.equal((await localGet(redirect+'?'+params)).status,200);
        return true;
    }
    t.mock.method(globalThis,'fetch',async(url,init)=>{
        assert.equal(init.redirect,'error');
        if(url===issuer+'/.well-known/openid-configuration')return json({issuer,jwks_uri:issuer+'/mock-keys'});
        if(url===issuer+'/mock-keys')return json({keys:[jwk]});
        if(url===issuer+'/api/accounts/oauth/token'){
            assert.equal(init.method,'POST');
            const form=new URLSearchParams(init.body);
            const client=form.get('client_id');
            assert.equal(form.get('resource'),api);
            const tokens={token_type:'Bearer',expires_in:3600,refresh_token:'mock-refresh-'+client,access_token:'mock-access-'+client};
            if(form.get('grant_type')==='authorization_code'){
                const saved=pending.get(form.get('code'));
                assert.equal(saved.client,client);
                pending.delete(form.get('code'));
                assert.ok(form.get('redirect_uri')===saved.p.get('redirect_uri'));
                const hash=createHash('sha256').update(form.get('code_verifier')).digest('base64url');
                assert.ok(hash===saved.p.get('code_challenge'));
                tokens.scope=saved.p.get('scope');
                tokens.id_token=signedId(client,saved.p.get('nonce'));
                f.exchanges++;
                if(f.delayExchange)await f.delayExchange();
            } else {
                assert.equal(form.get('grant_type'),'refresh_token');
                assert.ok(form.get('refresh_token')===access.get(client).refresh_token);
                tokens.refresh_token+='-rotated';
                tokens.access_token+='-rotated';
                f.refreshes++;
            }
            access.set(client,tokens);
            return json(tokens);
        }
        const header=new Headers(init.headers).get('authorization');
        const match=[...access.entries()].find(([,v])=>header==='Bearer '+v.access_token);
        assert.ok(match,'unexpected mock credential');
        const [client]=match;
        if(url===api+'/models'){
            f.catalogs.push(client);
            if(f.expireFirst && f.catalogs.length===1)return json({},401);
            return json({models:[{slug:'hidden',visibility:'hide'},{slug:'mock-model',visibility:'list',
                display_name:'Mock model',context_window:8192,supported_reasoning_levels:[{effort:'medium'}]}]});
        }
        assert.ok(url===api+'/responses');
        assert.equal(init.method,'POST');
        const body=JSON.parse(init.body);
        assert.equal(body.store,false);
        assert.equal(body.stream,true);
        assert.ok(Array.isArray(body.input));
        assert.equal(body.model,'mock-model');
        f.responses.push(client);
        const sent=new Headers(init.headers);
        assert.equal(sent.get('session-id'),body.prompt_cache_key??null);
        assert.equal(sent.has('session_id'),false);
        assert.equal(sent.has('conversation_id'),false);
        f.observer?.(body);
        const events=[{type:'response.output_text.delta',delta:'答案'},
            {type:'response.completed',response:{status:'completed',usage:f.usage,output:[{type:'message',content:[{type:'output_text',text:'答案'}]}]}}];
        return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),
            {headers:{'content-type':'text/event-stream'}});
    });
    const host={
        storage:{secrets:{get:async k=>secrets.get(k),set:async(k,v)=>secrets.set(k,v),delete:async k=>secrets.delete(k)}},
        providers:{register:p=>{f.provider=p;return {dispose(){f.disposals++;}};}},
        ui:{openExternal:url=>(f.browser=simulateBrowser(url)), showQuickPick:async choices=>choices.at(-1),
            showNotification:message=>f.logs.push(message)},
        logger:{info:message=>f.logs.push(message)},
    };
    f.snapshot=()=>JSON.parse(secrets.get('official-chatgpt-profiles-v1'));
    f.dispose=()=>{f.plugin?.dispose();f.plugin=undefined;};
    f.start=async()=>{f.plugin=await activate(host);};
    f.connect=async()=>{
        const result=await f.provider.authenticate();
        await f.browser;
        assert.equal(result.success,true);
    };
    t.after(()=>f.dispose());
    await f.start();
    return f;
}
const send=(sdk,stream=false)=>sdk.fetch(sdk.baseURL+'/responses',{method:'POST',
    body:JSON.stringify({model:'mock-model',input:'hello',store:true,stream})});

test('provider verifies signed login via loopback, restores secrets and processes model catalog and Responses',options,async t=>{
    const f=await setup(t);
    assert.equal(await f.provider.isAuthenticated(),false);
    await f.connect();
    assert.equal(f.exchanges,1);
    const saved=f.snapshot();
    assert.equal(saved.active,f.client);
    assert.ok(saved.profiles[0].accessToken && saved.profiles[0].refreshToken && saved.profiles[0].idToken);
    f.dispose();
    await f.start();
    assert.equal(await f.provider.isAuthenticated(),true);
    f.expireFirst=true;
    const models=await f.provider.fetchModels();
    assert.deepEqual(models.map(m=>m.id),['mock-model']);
    assert.equal(models[0].capabilities.reasoning,true);
    assert.deepEqual(f.catalogs,[f.client,f.client]);
    assert.equal(f.refreshes,1);
    assert.ok(f.snapshot().profiles[0].refreshToken!==saved.profiles[0].refreshToken);
    const sdk=await f.provider.getSDKConfig();
    assert.equal(sdk.baseURL,api);
    assert.equal(sdk.useResponsesAPI,true);
    assert.ok(sdk.apiKey!==f.snapshot().profiles[0].accessToken);
    assert.equal((await (await send(sdk)).json()).output[0].content[0].text,'答案');
    assert.match(await (await send(sdk,true)).text(),/response\.completed/);
    assert.deepEqual(f.responses,[f.client,f.client]);
    assert.ok(!f.logs.some(m=>/mock-access|mock-refresh|mock-code|authorize\?|callback\?|Bearer |eyJ/.test(m)));
});

test('cached and queued SDK calls cannot move to another account or survive disposal',options,async t=>{
    const f=await setup(t);
    await f.connect();
    const first=await f.provider.getSDKConfig();
    f.client='oaiapp_B';
    await f.connect();
    await assert.rejects(send(first),/session changed/);
    const second=await f.provider.getSDKConfig();
    await send(second);
    let release;
    const body=new ReadableStream({start(controller){
        release=()=>{controller.enqueue(Buffer.from(JSON.stringify({model:'mock-model',input:'queued'})));controller.close();};
    }});
    const queued=second.fetch(api+'/responses',{method:'POST',body,duplex:'half'});
    await f.provider.setActiveAccount('oaiapp_A');
    release();
    await assert.rejects(queued,/session changed/);
    await assert.rejects(send(first),/session changed/);
    const current=await f.provider.getSDKConfig();
    await send(current);
    f.dispose();
    await assert.rejects(send(current),/session changed/);
    assert.deepEqual(f.responses,['oaiapp_B','oaiapp_A']);
    assert.equal(f.disposals,1);
});

test('disposing the provider during token exchange prevents a late secret write',options,async t=>{
    const f=await setup(t);
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    f.delayExchange=async()=>{started.resolve();await release.promise;};
    const login=f.provider.authenticate();
    await started.promise;
    f.dispose();
    release.resolve();
    assert.equal((await login).success,false);
    await f.browser;
    assert.equal(f.snapshot().profiles.length,0);
    assert.equal(f.snapshot().active,null);
});

test('provider mock: same-turn tool growth preserves prefix, then guard returns local 400 without dispatch, account switch clears state',options,async t=>{
    const f=await setup(t);
    await f.connect();
    f.usage={input_tokens:126800,input_tokens_details:{cached_tokens:0}};
    const requests=[]; f.observer=b=>requests.push(b);
    const fn=name=>({name,type:'function',parameters:{type:'object',properties:{}}});
    const input=[{role:'user',content:'private-input'}],tools=[fn('first')];
    const call=async stream=>{
        const sdk=await f.provider.getSDKConfig();
        const r=await sdk.fetch(api+'/responses',{method:'POST',body:JSON.stringify({
            model:'mock-model',input,stream,tools,prompt_cache_key:'private-thread'
        })});
        await r.text();return r.status;
    };
    const step=id=>input.push({type:'function_call',call_id:id,name:'first',arguments:'{}'},
        {type:'function_call_output',call_id:id,output:'private-result'});
    assert.equal(await call(true),200);
    step('a');tools.unshift(fn('second'));
    assert.equal(await call(false),200);
    assert.deepEqual(requests[1].input.slice(0,requests[0].input.length),requests[0].input);
    assert.equal(requests[1].input.at(-1).tools[0].name,'second');
    step('b');
    assert.equal(await call(true),400);
    assert.equal(requests.length,2);
    assert.ok(f.logs.some(l=>l.includes('relation=exact-extension tools=append input=126800 cached=0')));
    assert.ok(f.logs.some(l=>l.includes('blocked=1')));
    assert.ok(!f.logs.some(l=>l.includes('private-')));
    f.client='oaiapp_B';await f.connect();
    assert.equal(await call(true),200);
    assert.equal(requests.length,3);
    assert.equal(requests[2].input[0].tools.length,2);
    assert.equal(requests[0].prompt_cache_key,requests[1].prompt_cache_key);
    assert.notEqual(requests[0].prompt_cache_key,requests[2].prompt_cache_key);
    assert.match(requests[0].prompt_cache_key,/^alma-[0-9a-f]{32}$/);
});
