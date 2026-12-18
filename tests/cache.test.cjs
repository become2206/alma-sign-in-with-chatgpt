const test=require('node:test');
const assert=require('node:assert/strict');
const {makeResponsesRequest}=require('../build/lib/request.js');
const {PrefixTracker}=require('../build/lib/prefix.js');
const {checkedSseResponse,convertSseToJson}=require('../build/lib/streaming.js');
const api='https://api.openai.com/v1/responses';
const fn=name=>({type:'function',name,parameters:{type:'object',properties:{}}});
const a=fn('a'),b=fn('b'),c=fn('c');
const base=[{role:'system',content:'private-policy'},{role:'user',content:'private-message'}];
const pair=(id,name='a')=>[{type:'function_call',name,call_id:id,arguments:'{}'},
    {type:'function_call_output',call_id:id,output:'private-output'}];
const r=(n=91000,c=0)=>({status:'completed',output:[],usage:{input_tokens:n,input_tokens_details:{cached_tokens:c}}});
const build=async(t,input,tools,extra={})=>{
    const req=await makeResponsesRequest(api,{method:'POST',body:JSON.stringify({model:'gpt-6.3-astra',
        prompt_cache_key:'private-key',input,tools,stream:true,reasoning:{effort:'medium'},...extra})});
    const plan=await t.plan(req.body,req.generatedTools,"account-A");
    const original=JSON.parse(req.body);
    if(plan.sessionId)original.prompt_cache_key=plan.sessionId;
    return {...plan,wire:JSON.parse(plan.body),original};
};
const fresh=()=>new PrefixTracker(false,()=>{});
test('reproduces old head rewrite, appends newly loaded tools and preserves position even on later reorder',async()=>{
 const t=fresh();let raw=base; const p=await build(t,raw,[a,b]);p.done(r());
 raw=raw.concat(pair('1')); const q=await build(t,raw,[b,c,a]);
 assert.notDeepEqual(q.original.input[0],p.original.input[0]);
 assert.deepEqual(q.wire.input.slice(0,p.wire.input.length),p.wire.input);
 assert.deepEqual(q.wire.input.at(-1).tools,[c]);q.done(r());
 raw=raw.concat(pair('2','c'));const z=await build(t,raw,[c,a,b]);
 assert.deepEqual(z.wire.input.slice(0,q.wire.input.length),q.wire.input);
 assert.deepEqual(z.wire.input.slice(-2),pair('2','c'));
 assert.equal(z.wire.prompt_cache_key,p.sessionId);assert.notEqual(p.sessionId,'private-key');
 assert.equal(z.wire.model,'gpt-6.3-astra');
 assert.deepEqual(z.wire.reasoning,{effort:'medium'});
});
test('revocations, schema changes, renamed calls and shortened history never restore a tool',async()=>{
 for(const [raw,tools] of [[base,[b]],[base,[{...a,description:'v2'},b]],[base.slice(1),[b,a,c]],
    [[...base,...pair('1','c')],[a,b,c]],[base,[a,a]],[base,[]]]){
  const t=fresh();(await build(t,base,[a,b])).done(r());
  const q=await build(t,raw,tools);assert.deepEqual(q.wire,q.original);
 }
});
test('no sharing between cache keys, anonymous calls, models or preexisting tool blocks',async()=>{
 for(const extra of [{prompt_cache_key:'another'},{prompt_cache_key:undefined},{model:'another'},{reasoning:{effort:'high'}}]){
  const t=fresh();(await build(t,base,[a])).done(r());
  const q=await build(t,base,[b,a],extra);assert.deepEqual(q.wire,q.original);
 }
 const t=fresh();(await build(t,base,[a])).done(r());
 const q=await build(t,[...base,{type:'additional_tools',role:'developer',tools:[c]}],[b,a]);
 assert.deepEqual(q.wire,q.original);
});
test('guard on the third large poor-cache tool step, no replay, no block on the next user',async()=>{
 const logs=[];const t=new PrefixTracker(true,s=>logs.push(s));
 let raw=base;for(let i=1;i<=2;i++){const p=await build(t,raw,[a]);assert.equal(p.blocked,false);p.done(r());raw=raw.concat(pair(''+i));}
 const q=await build(t,raw,[a]);assert.equal(q.blocked,true);
 assert.equal((await build(t,raw,[a])).blocked,true);
 assert.equal((await build(t,[...raw,{role:'user',content:'next'}],[a])).blocked,false);
 assert.equal((await build(t,raw,[a],{prompt_cache_key:'different'})).blocked,false);
 assert.match(logs[1],/relation=exact-extension.*input=91000 cached=0/);
 assert.doesNotMatch(logs.join(' '),/private|astra|call_id/);
});
test('cache hit, unknown measurement or small request interrupts streak',async()=>{
 for(const usage of [r(64000,6400),r(63999),{usage:{input_tokens:99999}},r(64000,64100)]){
  const t=new PrefixTracker(true,()=>{});(await build(t,base,[a])).done(r());
  (await build(t,base.concat(pair('1')),[a])).done(usage);
  assert.equal((await build(t,base.concat(pair('1'),pair('2')),[a])).blocked,false);
 }
});
test('changes to developer message visible in diagnostic; unsuccessful requests do not commit history',async()=>{
 const logs=[];const t=new PrefixTracker(false,s=>logs.push(s));
 (await build(t,base,[a])).done(r());
 await build(t,base.concat(pair('1')),[a,b]);
 const raw=[{...base[0],content:'changed'},base[1]];
 const p=await build(t,raw,[a]);p.done(r());
 assert.match(logs.at(-1),/prev=1 relation=history-changed/);
});
test('raw SSE counters are observed exactly once in stream and JSON modes without changing response',async()=>{
 const result=r(92000,81920);
 const frame={type:'response.completed',response:result};
 for(const stream of [true,false]){
  const data=new Response('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n');
  const logs=[];const observe=x=>logs.push(x.usage);
  if(stream){const body=await checkedSseResponse(data,observe).text();assert.deepEqual(JSON.parse(body.slice(6)),frame);}
  else assert.deepEqual((await (await convertSseToJson(data,undefined,observe)).json()).usage,result.usage);
  assert.deepEqual(logs,[result.usage]);
 }
});
test('matching session header & body key are stable on fresh activation and opaque per scope',async()=>{
 const wire=async(key,account,model='m')=>{
   const p=await fresh().plan(JSON.stringify({model,prompt_cache_key:key,input:base}),false,account);
   assert.equal(p.sessionId,JSON.parse(p.body).prompt_cache_key);
   return p.sessionId;
 };
 const key='private-thread\r\nAuthorization: should-never-be-an-http-header';
 const first=await wire(key,'a');
 assert.match(first,/^alma-[a-f0-9]{32}$/);
 assert.equal(await wire(key,'a'),first);
 assert.notEqual(await wire(key,'b'),first);
 assert.notEqual(await wire(key,'a','n'),first);
 assert.notEqual(await wire('private-thread','a'),first);
 assert.equal(await wire(undefined,'a'),undefined);
});
test('explicit session hints, body-key precedence, and anonymous isolation',async()=>{
 for(const [h,key,expected] of [[{'session-id':'v'},undefined,'v'],[{'session_id':'v'},undefined,'v'],
   [{'session-id':'v'},'original','original'],[{authorization:'never'},undefined,undefined]]){
   const p=await makeResponsesRequest(api,{method:'POST',headers:h,body:JSON.stringify({model:'m',input:'hello',prompt_cache_key:key})});
   assert.equal(JSON.parse(p.body).prompt_cache_key,expected);
 }
});
test('server-key drift shown without logging identifiers',async()=>{
 const logs=[];const t=new PrefixTracker(false,s=>logs.push(s));
 const p=await build(t,base,[a]);p.done({...r(),prompt_cache_key:p.sessionId});
 const q=await build(t,base,[a]);q.done({...r(),prompt_cache_key:'different-server-key'});
 assert.match(logs[0],/echo=same/);assert.match(logs[1],/echo=different/);
 assert(!logs.join('').includes('different-server-key'));assert(!logs.join('').includes(p.sessionId));
});
