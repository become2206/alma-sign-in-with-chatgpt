/** Official Sign in with ChatGPT OSS adapter. No private Codex endpoints. */
export const API = 'https://api.openai.com/v1';
export const USAGE_URL = 'https://chatgpt.com/settings/usage';
const ISSUER = 'https://auth.openai.com';
const TOKEN = ISSUER + '/api/accounts/oauth/token';
const DISCOVERY = ISSUER + '/.well-known/openid-configuration';
const AUTHORIZE = ISSUER + '/api/accounts/authorize';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const DYNAMIC = 'dynamic_agent_client';
const TIMEOUT = 30_000;
const secretKey = 'official-chatgpt-profiles-v1';
const hostKey = 'official-chatgpt-host-id-v1';
const activeKey = 'official-chatgpt-active-v1';
export interface SecretStore {get(k:string):Promise<string|undefined>;set(k:string,v:string):Promise<void>;delete(k:string):Promise<void>}
export interface Registration {clientId:string; subject:string; email?:string; idToken?:string; accessToken?:string; refreshToken?:string; expiresAt?:number; scopes:string[]; needsLogin?:boolean;}
export interface Attempt {url:string; state:string; nonce:string; verifier:string; redirectUri:string; hostId:string; selected?:Registration; createdAt:number; consumed:boolean;}
export interface Model {id:string; name:string; contextWindow?:number; maxOutputTokens?:number; reasoningLevels?:string[]; serviceTiers?:string[];}
export type Http = typeof fetch;
function b64(bytes:Uint8Array):string {return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
function unb64(s:string):Uint8Array {if(!/^[A-Za-z0-9_-]+$/.test(s))throw new Error('Invalid JWT encoding');return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));}
function random():string {return b64(crypto.getRandomValues(new Uint8Array(32)));}
function jsonSegment(s:string):Record<string,unknown> {const obj:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(unb64(s))); if(!obj||typeof obj!=='object'||Array.isArray(obj))throw new Error('Invalid JWT JSON');return obj as Record<string,unknown>;}
function authUrl(s:unknown):string {if(typeof s!=='string')throw new Error('Missing authorization metadata'); const u=new URL(s); if(u.origin!==ISSUER||u.username||u.password||u.search||u.hash)throw new Error('Untrusted authorization metadata');return u.href;}
function checkLoopback(s:string):URL {const u=new URL(s);if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||u.pathname!=='/auth/callback'||u.username||u.password||u.search||u.hash)throw new Error('Expected exact IPv4 loopback callback');return u;}
function clientId(s:unknown):s is string {return typeof s==='string' && /^oaiapp_[A-Za-z0-9_-]+$/.test(s);}
function validPlan(p:Registration):boolean {return p.scopes.includes('chatgpt.tokens.use.direct')&&p.scopes.includes('resource.invoke');}
function reqOptions(init:RequestInit={}):RequestInit {return {...init,redirect:'error',signal:init.signal??AbortSignal.timeout(TIMEOUT)};}
async function jsonResponse(http:Http,url:string,init:RequestInit={}):Promise<any> {const r=await http(url,reqOptions(init));if(!r.ok)throw new Error(`Official endpoint returned ${r.status}`);return r.json();}
export async function beginAuthorization(hostId:string,redirectUri:string,selected?:Registration):Promise<Attempt> {
    checkLoopback(redirectUri);
    if(!/^urn:uuid:[0-9a-f-]{36}$/i.test(hostId))throw new Error('Invalid host ID');
    if(selected&&!clientId(selected.clientId))throw new Error('Invalid saved client registration');
    const state=random(),nonce=random(),verifier=random();
    const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
    const p=new URLSearchParams({client_id:selected?.clientId??DYNAMIC,ext_agent_host_id:hostId,response_type:'code',redirect_uri:redirectUri,scope:SCOPES,resource:API,state,nonce,code_challenge_method:'S256',code_challenge:challenge});
    if(selected){if(selected.idToken)p.set('id_token_hint',selected.idToken);if(selected.email)p.set('login_hint',selected.email);}
    else p.set('agent_name_hint','Alma');
    return {url:AUTHORIZE+'?'+p.toString(),state,nonce,verifier,redirectUri,hostId,selected,createdAt:Date.now(),consumed:false};
}
export function parseCallback(attempt:Attempt, callbackUrl:string):{code:string;clientId:string} {
    if(attempt.consumed||Date.now()-attempt.createdAt>300_000)throw new Error('Authorization attempt expired or consumed');
    attempt.consumed=true;
    const expected=checkLoopback(attempt.redirectUri);const u=new URL(callbackUrl);
    if(u.origin!==expected.origin||u.pathname!==expected.pathname||u.username||u.password||u.hash)throw new Error('Invalid callback destination');
    const one=(k:string)=>{const v=u.searchParams.getAll(k);if(v.length>1)throw new Error('Duplicate callback parameter');return v[0];};
    if(one('state')!==attempt.state)throw new Error('OAuth state mismatch');
    if(one('error'))throw new Error('Authorization denied');
    const code=one('code');const issued=one('client_id');
    if(!code)throw new Error('No authorization code');
    if(attempt.selected&&issued&&issued!==attempt.selected.clientId)throw new Error('Client registration mismatch');
    const id=attempt.selected?.clientId??issued;
    if(!clientId(id))throw new Error('No issued client ID; host must return full callback');
    return {code,clientId:id};
}
/** Verify only RS256 against the issuer's published JWKS. Reject unknown algs. */
export async function verifyIdToken(http:Http,token:string,aud:string,nonce?:string):Promise<{subject:string;email?:string}> {
    const parts=token.split('.');if(parts.length!==3||token.length>128_000)throw new Error('Invalid ID token');
    const header=jsonSegment(parts[0]),payload=jsonSegment(parts[1]);
    if(header.alg!=='RS256'||typeof header.kid!=='string')throw new Error('Unsupported ID token signing algorithm');
    const metadata=await jsonResponse(http,DISCOVERY);
    if(metadata.issuer!==ISSUER)throw new Error('OIDC issuer mismatch');
    const jwks=await jsonResponse(http,authUrl(metadata.jwks_uri));
    if(!Array.isArray(jwks.keys))throw new Error('Missing JWKS');
    const matching=jwks.keys.filter((k:any)=>k?.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));
    if(matching.length!==1)throw new Error('Unrecognized signing key');
    const key=await crypto.subtle.importKey('jwk',matching[0],{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,unb64(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1])))throw new Error('Invalid ID token signature');
    const now=Math.floor(Date.now()/1000);const audiences=Array.isArray(payload.aud)?payload.aud:[payload.aud];
    if(payload.iss!==ISSUER||!audiences.includes(aud)||((audiences.length>1||payload.azp!==undefined)&&payload.azp!==aud)||typeof payload.exp!=='number'||!Number.isFinite(payload.exp)||payload.exp<=now||typeof payload.iat!=='number'||!Number.isFinite(payload.iat)||payload.iat>now+60||(typeof payload.nbf==='number'&&payload.nbf>now+60)||typeof payload.sub!=='string'||!payload.sub||(nonce!==undefined&&payload.nonce!==nonce))throw new Error('Invalid ID token claims');
    return {subject:payload.sub,email:typeof payload.email==='string'?payload.email:undefined};
}
class TokenFailure extends Error {constructor(readonly permanent:boolean, status:number){super(`Authorization request failed (${status})`);}}
async function tokenRequest(http:Http,params:URLSearchParams):Promise<any> {
    const r=await http(TOKEN,reqOptions({method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:params.toString()}));
    if(!r.ok){let code='';try{const p=await r.json();code=typeof p.error==='string'?p.error:p.error?.code;}catch{}throw new TokenFailure(['invalid_grant','invalid_token','token_revoked'].includes(code),r.status);}
    const p=await r.json(); if(typeof p.access_token!=='string'||!p.access_token||typeof p.expires_in!=='number'||!Number.isFinite(p.expires_in)||p.expires_in<=0||typeof p.token_type!=='string'||p.token_type.toLowerCase()!=='bearer')throw new Error('Invalid token response');return p;
}
function scopesOf(p:any, fallback?:string[]):string[] {if(typeof p.scope==='string')return [...new Set<string>((p.scope as string).split(/\s+/).filter(Boolean))];if(fallback)return fallback;return [];}
export async function finishAuthorization(http:Http,attempt:Attempt,callback:string):Promise<Registration> {
    const {code,clientId:id}=parseCallback(attempt,callback);
    const p=await tokenRequest(http,new URLSearchParams({grant_type:'authorization_code',client_id:id,code,code_verifier:attempt.verifier,redirect_uri:attempt.redirectUri,resource:API}));
    if(typeof p.id_token!=='string')throw new Error('Missing ID token');
    const identity=await verifyIdToken(http,p.id_token,id,attempt.nonce);
    if(attempt.selected&&identity.subject!==attempt.selected.subject)throw new Error('Signed-in account does not match selected registration');
    const profile:Registration={clientId:id,subject:identity.subject,email:identity.email,idToken:p.id_token,accessToken:p.access_token,refreshToken:typeof p.refresh_token==='string'?p.refresh_token:undefined,expiresAt:Date.now()+p.expires_in*1000,scopes:scopesOf(p)};
    if(!validPlan(profile))throw new Error('ChatGPT plan usage was not authorized');
    if(!profile.refreshToken)throw new Error('Renewable access was not granted');
    return profile;
}
export class OfficialSessions {
    private profiles=new Map<string,Registration>();private active:string|null=null;private inflight=new Map<string,Promise<string>>();private writes:Promise<void>=Promise.resolve();private host:string|null=null;private epoch=0;private closing=new Set<string>();
    constructor(private secrets:SecretStore,private http:Http=fetch){}
    async initialize(){const raw=await this.secrets.get(secretKey);if(raw){const rows:unknown=JSON.parse(raw);if(!Array.isArray(rows))throw new Error('Invalid stored profiles');for(const p of rows)if(p&&clientId(p.clientId)&&typeof p.subject==='string'&&Array.isArray(p.scopes))this.profiles.set(p.clientId,p);}const active=await this.secrets.get(activeKey);this.active=active&&this.profiles.has(active)?active:null;this.host=await this.secrets.get(hostKey)??`urn:uuid:${crypto.randomUUID()}`;await this.secrets.set(hostKey,this.host);}
    list(){return [...this.profiles.values()].map(p=>({id:p.clientId,email:p.email,label:p.needsLogin||!p.accessToken?'Sign-in required':'ChatGPT plan',connected:!!p.accessToken&&!p.needsLogin&&validPlan(p)}));}
    get activeId(){return this.active;}
    get hasSession(){const p=this.active?this.profiles.get(this.active):undefined;return !!p?.accessToken&&!p.needsLogin&&validPlan(p);}
    private async save(){const rows=JSON.stringify([...this.profiles.values()]),active=this.active;const w=this.writes.then(async()=>{await this.secrets.set(secretKey,rows);if(active)await this.secrets.set(activeKey,active);else await this.secrets.delete(activeKey);});this.writes=w.catch(()=>{});await w;}
    async start(redirectUri:string,selectedId?:string){if(!this.host)throw new Error('Initialize sessions first');const selected=selectedId?this.profiles.get(selectedId):undefined;if(selectedId&&!selected)throw new Error('Unknown registration');return {attempt:await beginAuthorization(this.host,redirectUri,selected),epoch:this.epoch};}
    async finish(pending:{attempt:Attempt;epoch:number},callbackUrl:string){if(pending.epoch!==this.epoch)throw new Error('Sign-in cancelled');const p=await finishAuthorization(this.http,pending.attempt,callbackUrl);if(pending.epoch!==this.epoch)throw new Error('Sign-in cancelled');const old=this.profiles.get(p.clientId);if(old&&old.subject!==p.subject)throw new Error('Registration identity mismatch');this.profiles.set(p.clientId,p);this.active=p.clientId;await this.save();return p.clientId;}
    async select(id:string){if(!this.profiles.has(id))throw new Error('Unknown registration');this.active=id;await this.save();}
    async access(id:string,rejected?:string):Promise<string>{const p=this.profiles.get(id);if(this.closing.has(id)||!p?.accessToken||p.needsLogin||!validPlan(p))throw new Error('Sign in and authorize ChatGPT plan usage');if((p.expiresAt??0)>Date.now()+120_000&&(!rejected||p.accessToken!==rejected))return p.accessToken;let job=this.inflight.get(id);if(!job){job=this.refresh(id,p);this.inflight.set(id,job);}try{return await job;}finally{if(this.inflight.get(id)===job)this.inflight.delete(id);}}
    private async refresh(id:string,p:Registration){if(!p.refreshToken)throw new Error('Sign in again');let data:any;try{data=await tokenRequest(this.http,new URLSearchParams({grant_type:'refresh_token',client_id:id,refresh_token:p.refreshToken,resource:API}));}catch(e){if(e instanceof TokenFailure&&e.permanent&&this.profiles.get(id)===p){p.needsLogin=true;await this.save();}throw e;}
        if(data.id_token){const identity=await verifyIdToken(this.http,data.id_token,id);if(identity.subject!==p.subject)throw new Error('Refresh identity mismatch');}
        if(this.profiles.get(id)!==p)throw new Error('Session changed during refresh');
        const next:Registration={...p,accessToken:data.access_token,refreshToken:typeof data.refresh_token==='string'&&data.refresh_token?data.refresh_token:p.refreshToken,idToken:typeof data.id_token==='string'?data.id_token:p.idToken,expiresAt:Date.now()+data.expires_in*1000,scopes:scopesOf(data,p.scopes)};
        if(!validPlan(next))next.needsLogin=true;this.profiles.set(id,next);await this.save();if(next.needsLogin||this.profiles.get(id)!==next)throw new Error('Plan usage no longer authorized or session ended');return next.accessToken!;
    }
    async signOut(id:string):Promise<boolean>{
        this.epoch++;
        if(this.closing.has(id))return false;
        this.closing.add(id);
        try {
            const pending=this.inflight.get(id);
            let refreshUncertain=false;
            if(pending)try{await pending;}catch{refreshUncertain=true;}
            const p=this.profiles.get(id);if(!p)return true;
            const signedOut:Registration={clientId:p.clientId,subject:p.subject,email:p.email,scopes:[],needsLogin:true};
            this.profiles.set(id,signedOut);this.inflight.delete(id);if(this.active===id)this.active=null;await this.save();
            if(!p.refreshToken)return !refreshUncertain;
            try {
                const meta=await jsonResponse(this.http,DISCOVERY);if(meta.issuer!==ISSUER)throw new Error('Wrong issuer');
                const endpoint=authUrl(meta.revocation_endpoint);
                for(let attempt=0;attempt<2;attempt++){
                    try{const r=await this.http(endpoint,reqOptions({method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:p.refreshToken,token_type_hint:'refresh_token',client_id:id}).toString()}));if(r.status===200)return !refreshUncertain;if(r.status<500)return false;}catch{}
                    if(attempt===0)await new Promise(resolve=>setTimeout(resolve,500));
                }
            }catch{}
            return false;
        }finally{this.closing.delete(id);}
    }
    async logoutAll(){this.epoch++;let ok=true;for(const id of [...this.profiles.keys()])if(!await this.signOut(id))ok=false;return ok;}
}
export function parseModels(data:unknown):Model[]{const p=data as {models?:unknown};if(!Array.isArray(p?.models))throw new Error('Invalid model list');const result:Model[]=[];const seen=new Set<string>();const pos=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:undefined;for(const m of p.models){if(!m||m.visibility!=='list'||typeof m.slug!=='string'||!m.slug||seen.has(m.slug))continue;seen.add(m.slug);const levels=Array.isArray(m.supported_reasoning_levels)?m.supported_reasoning_levels.map((l:any)=>l?.effort).filter((x:any)=>['low','medium','high','xhigh','max'].includes(x)):undefined;const tiers=Array.isArray(m.service_tiers)?m.service_tiers.map((t:any)=>t?.id).filter((x:any)=>typeof x==='string'):undefined;result.push({id:m.slug,name:typeof m.display_name==='string'?m.display_name:m.slug,contextWindow:pos(m.context_window),maxOutputTokens:pos(m.max_output_tokens),reasoningLevels:levels,serviceTiers:tiers});}return result;}
export async function listModels(http:Http,token:string):Promise<Model[]>{return parseModels(await jsonResponse(http,API+'/models',{headers:{Authorization:`Bearer ${token}`}}));}
export function officialResponseUrl(input:RequestInfo|URL):string {const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);if(u.origin!=='https://api.openai.com'||u.pathname!=='/v1/responses'||u.search||u.hash||u.username||u.password)throw new Error('Unapproved official API destination');return u.href;}
export async function makeResponsesRequest(input:RequestInfo|URL,init?:RequestInit):Promise<{url:string;body:string;stream:boolean;signal:AbortSignal}> {const url=officialResponseUrl(input);const req=new Request(input,init);if(req.method!=='POST')throw new Error('Expected POST');const p=await req.json();if(!p||typeof p!=='object'||Array.isArray(p)||typeof p.model!=='string')throw new Error('Invalid Responses request');const stream=p.stream===true;if(p.previous_response_id||p.conversation)throw new Error('This integration requires full stateless conversation input');const next={...p,store:false,stream:true};delete next.previous_response_id;delete next.conversation;return {url,body:JSON.stringify(next),stream,signal:req.signal};}
