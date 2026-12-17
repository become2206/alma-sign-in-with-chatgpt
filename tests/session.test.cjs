const test = require('node:test');
const assert = require('node:assert/strict');
const {generateKeyPairSync, sign} = require('node:crypto');
const {OfficialSessions, beginAuthorization, parseCallback, OfficialHttpError, listModels} = require('../build/lib/auth.js');

const key = 'official-chatgpt-profiles-v1';
const host = 'urn:uuid:00000000-0000-4000-8000-000000000001';
const redirect = 'http://127.0.0.1:1455/auth/callback';
const issuer = 'https://auth.openai.com';
const account = 'oaiapp_A';
const profile = (id = account) => ({
    clientId:id, subject:'subject-' + id, email:'same@example.invalid',
    accessToken:'fixture-access', refreshToken:'fixture-refresh', idToken:'fixture-id',
    expiresAt:Date.now()+3600000, scopes:['resource.invoke','chatgpt.tokens.use.direct'],
});
function legacy(rows=[profile()]) {
    const data = new Map([
        [key, JSON.stringify(rows)], ['official-chatgpt-host-id-v1',host], ['official-chatgpt-active-v1',account],
    ]);
    return {
        data, writes:[], get:async k=>data.get(k), delete:async k=>data.delete(k),
        set:async function(k,v){this.writes.push(k);data.set(k,v);},
        snapshot:()=>JSON.parse(data.get(key)),
    };
}
const json = (payload,status=200) => Response.json(payload,{status});
const token = {token_type:'Bearer', expires_in:3600, access_token:'replacement',refresh_token:'rotated'};
const offline = async()=>{throw new Error('Unexpected request');};
async function open(db,http=offline) {
    const sessions = new OfficialSessions(db,http);
    await sessions.initialize();
    return sessions;
}

test('migration commits one envelope, retaining host and the chosen account across reload',async()=>{
    const db=legacy([profile(),profile('oaiapp_B')]);
    const sessions=await open(db);
    assert.deepEqual(db.writes,[key]);
    assert.notEqual(sessions.list()[0].label,sessions.list()[1].label);
    await sessions.select('oaiapp_B');
    assert.deepEqual(db.writes,[key,key]);
    const resumed=await open(db);
    assert.equal(resumed.activeId,'oaiapp_B');
    assert.equal((await resumed.start(redirect)).attempt.hostId,host);
    assert.equal(resumed.hasSession,true);
    assert.deepEqual(db.writes,[key,key]);
});

test('invalid legacy state is not overwritten, and failed persistence cannot authorize a session',async()=>{
    const invalid=legacy([profile(),profile()]);
    await assert.rejects(open(invalid),/Invalid stored registration/);
    assert.deepEqual(invalid.writes,[]);
    const db=legacy();
    const sessions=await open(db,async()=>json(token));
    db.set=async()=>{throw new Error('mock write error');};
    await assert.rejects(sessions.access(account,'fixture-access'),/secret storage/);
    assert.equal(sessions.hasSession,false);
    assert.equal(sessions.activeId,null);
    await assert.rejects(sessions.access(account));
});

test('reauthorization omits credential hints, rejects empty or duplicate IDs and accepts absent ID',async()=>{
    const make=()=>beginAuthorization(host,redirect,profile());
    const a=await make();
    const params=new URL(a.url).searchParams;
    assert.equal(params.get('client_id'),account);
    for(const k of ['id_token_hint','login_hint','agent_name_hint','prompt'])assert.equal(params.has(k),false);
    assert.equal(a.selected.idToken,undefined);
    const callback=(x)=>redirect+'?code=fixture&state='+x.state;
    assert.equal(parseCallback(a,callback(a)).clientId,account);
    for(const suffix of ['&client_id=','&client_id='+account+'&client_id='+account,'&error=','&state=x']){
        const next=await make();
        assert.throws(()=>parseCallback(next,callback(next)+suffix));
    }
    const bad=await make();
    assert.throws(()=>parseCallback(bad,callback(bad).replace('127.0.0.1','127.1')));
});

test('all documented terminal refresh errors clear secrets, preserving the issued registration',async()=>{
    for(const code of ['invalid_grant','invalid_refresh_token','token_expired','refresh_token_expired',
                        'refresh_token_invalidated','refresh_token_reused']){
        const db=legacy();
        const sessions=await open(db,async()=>json({error:code==='invalid_grant'?code:{code}},400));
        await assert.rejects(sessions.access(account,'fixture-access'));
        const saved=db.snapshot();
        assert.equal(saved.active,null);
        assert.equal(saved.profiles[0].clientId,account);
        assert.equal(saved.profiles[0].subject,profile().subject);
        for(const k of ['accessToken','refreshToken','idToken'])assert.equal(k in saved.profiles[0],false);
        const resumed=await open(db);
        assert.equal(resumed.hasSession,false);
        assert.equal((await resumed.start(redirect,account)).attempt.selected.clientId,account);
    }
});

test('temporary failure does not clear credentials, concurrent account refreshes both persist', async()=>{
    const db=legacy([profile(),profile('oaiapp_B')]);
    let temporary=true;
    const sessions=await open(db,async(_,init)=>{
        if(temporary)return json({error:'server_error'},503);
        const id=new URLSearchParams(init.body).get('client_id');
        return json({...token,refresh_token:'new-'+id});
    });
    await assert.rejects(sessions.access(account,'fixture-access'));
    assert.equal(sessions.hasSession,true);
    temporary=false;
    await Promise.all([account,'oaiapp_B'].map(id=>sessions.access(id,'fixture-access')));
    assert.deepEqual(db.snapshot().profiles.map(p=>p.refreshToken),['new-oaiapp_A','new-oaiapp_B']);
});

test('sign-out blocks access, retries discovery, revokes before clearing local credentials',async()=>{
    const db=legacy();
    let discoveries=0, revocations=0;
    const sessions=await open(db,async(url,init)=>{
        if(url.endsWith('openid-configuration')){
            if(++discoveries===1)return json({},503);
            return json({issuer,revocation_endpoint:issuer+'/mock-revoke'});
        }
        assert.equal(url,issuer+'/mock-revoke');
        assert.equal(new URLSearchParams(init.body).get('token'),db.snapshot().profiles[0].refreshToken);
        revocations++;
        return new Response(null,{status:200});
    });
    const pending=sessions.signOut(account);
    assert.equal(sessions.hasSession,false);
    await assert.rejects(sessions.access(account));
    assert.equal(await pending,true);
    assert.equal(discoveries,2);
    assert.equal(revocations,1);
    assert.equal(db.snapshot().profiles[0].refreshToken,undefined);
});

test('untrusted revocation URL receives no tokens and local sign-out still completes',async()=>{
    const db=legacy();
    let posts=0;
    const sessions=await open(db,async(_,init)=>{
        if(init.method==='POST')posts++;
        return json({issuer,revocation_endpoint:'https://untrusted.invalid/revoke'});
    });
    assert.equal(await sessions.logoutAll(),false);
    assert.equal(posts,0);
    assert.equal(db.snapshot().profiles[0].refreshToken,undefined);
    assert.equal(sessions.activeId,null);
});

test('reauthorization checks signed subject and records a verified account with plan disabled',async()=>{
    const db=legacy();
    const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
    const jwk={...publicKey.export({format:'jwk'}),kid:'fixture'};
    const enc=p=>Buffer.from(JSON.stringify(p)).toString('base64url');
    let nonce,subject='different';
    const sessions=await open(db,async url=>{
        if(url.endsWith('openid-configuration'))return json({issuer,jwks_uri:issuer+'/jwks'});
        if(url.endsWith('/jwks'))return json({keys:[jwk]});
        const iat=Math.floor(Date.now()/1000);
        const jwt=enc({alg:'RS256',kid:jwk.kid})+'.'+enc({iss:issuer,sub:subject,aud:account,iat,exp:iat+600,nonce});
        const id_token=jwt+'.'+sign('RSA-SHA256',Buffer.from(jwt),privateKey).toString('base64url');
        return json({...token,id_token,scope:'openid'});
    });
    async function reauthorize(){
        const pending=await sessions.start(redirect,account);
        nonce=pending.attempt.nonce;
        await sessions.finish(pending,redirect+'?state='+pending.attempt.state+'&code=fixture');
    }
    await assert.rejects(reauthorize(),/does not match/);
    assert.equal(sessions.hasSession,true);
    subject=profile().subject;
    await assert.rejects(reauthorize(),/plan usage/);
    assert.equal(sessions.hasSession,false);
    assert.equal(db.snapshot().profiles[0].planDisabled,true);
    await assert.rejects(sessions.access(account));
    const retry=(await sessions.start(redirect,account)).attempt;
    assert.equal(new URL(retry.url).searchParams.get('prompt'),'consent');
});

test('catalog HTTP failures expose status only',async()=>{
    await assert.rejects(listModels(async()=>json({detail:'fixture-sensitive'},401),'fixture'),
        e=>e instanceof OfficialHttpError&&e.status===401&&!e.message.includes('fixture-sensitive'));
});

test('corrupt confidential JSON is rejected without exposing parser excerpts',async()=>{
    const db=legacy();
    db.data.set(key,'fixture-sensitive-invalid-json');
    await assert.rejects(open(db),e=>e.message==='Invalid confidential JSON');
    assert.deepEqual(db.writes,[]);
    const sessions=await open(legacy(),async()=>new Response('fixture-sensitive-invalid-json'));
    await assert.rejects(sessions.access(account,'fixture-access'),e=>e.message==='Invalid confidential JSON');
});
