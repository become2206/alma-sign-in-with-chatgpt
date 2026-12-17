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
export interface Registration {clientId:string; subject:string; email?:string; idToken?:string; accessToken?:string; refreshToken?:string; expiresAt?:number; scopes:string[]; needsLogin?:boolean; planDisabled?:boolean;}
export interface Attempt {url:string; state:string; nonce:string; verifier:string; redirectUri:string; hostId:string; selected?:Registration; createdAt:number; consumed:boolean;}
export interface Model {id:string; name:string; contextWindow?:number; maxOutputTokens?:number; reasoningLevels?:string[]; serviceTiers?:string[];}
export type Http = typeof fetch;
function b64(bytes:Uint8Array):string {return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
function unb64(s:string):Uint8Array {if(!/^[A-Za-z0-9_-]+$/.test(s))throw new Error('Invalid JWT encoding');return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));}
function random():string {return b64(crypto.getRandomValues(new Uint8Array(32)));}
// Parser diagnostics can include offending bytes, including fragments of credentials.
function secretJson(raw:string):any {
    try { return JSON.parse(raw); } catch { throw new Error('Invalid confidential JSON'); }
}
function jsonSegment(s:string):Record<string,unknown> {const obj:unknown=secretJson(new TextDecoder('utf-8',{fatal:true}).decode(unb64(s))); if(!obj||typeof obj!=='object'||Array.isArray(obj))throw new Error('Invalid JWT JSON');return obj as Record<string,unknown>;}
function authUrl(s:unknown):string {if(typeof s!=='string')throw new Error('Missing authorization metadata'); const u=new URL(s); if(u.origin!==ISSUER||u.username||u.password||u.search||u.hash)throw new Error('Untrusted authorization metadata');return u.href;}
function checkLoopback(s:string):URL {const u=new URL(s);if(u.href!==s||u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||u.pathname!=='/auth/callback'||u.username||u.password||u.search||u.hash)throw new Error('Expected exact IPv4 loopback callback');return u;}
function clientId(s:unknown):s is string {return typeof s==='string' && /^oaiapp_[A-Za-z0-9_-]+$/.test(s);}
function validPlan(p:Registration):boolean {return p.scopes.includes('chatgpt.tokens.use.direct')&&p.scopes.includes('resource.invoke');}
function reqOptions(init:RequestInit={}):RequestInit {return {...init,redirect:'error',signal:init.signal??AbortSignal.timeout(TIMEOUT)};}
export class OfficialHttpError extends Error {
    constructor(readonly status:number) { super(`Official endpoint returned ${status}`); }
}
async function jsonResponse(http:Http,url:string,init:RequestInit={}):Promise<any> {const r=await http(url,reqOptions(init));if(!r.ok)throw new OfficialHttpError(r.status);return r.json();}
export async function beginAuthorization(hostId:string,redirectUri:string,selected?:Registration):Promise<Attempt> {
    checkLoopback(redirectUri);
    if(!/^urn:uuid:[0-9a-f-]{36}$/i.test(hostId))throw new Error('Invalid host ID');
    if(selected&&!clientId(selected.clientId))throw new Error('Invalid saved client registration');
    const state=random(),nonce=random(),verifier=random();
    const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
    const p=new URLSearchParams({client_id:selected?.clientId??DYNAMIC,ext_agent_host_id:hostId,response_type:'code',redirect_uri:redirectUri,scope:SCOPES,resource:API,state,nonce,code_challenge_method:'S256',code_challenge:challenge});
    // Avoid embedding retained tokens or email in browser history and host diagnostics.
    if(!selected)p.set('agent_name_hint','Alma');
    else if(selected.planDisabled)p.set('prompt','consent');
    return {url:AUTHORIZE+'?'+p.toString(),state,nonce,verifier,redirectUri,hostId,selected:selected && {clientId:selected.clientId,subject:selected.subject,scopes:[]},createdAt:Date.now(),consumed:false};
}
export function parseCallback(attempt:Attempt, callbackUrl:string):{code:string;clientId:string} {
    if(attempt.consumed||Date.now()-attempt.createdAt>300_000)throw new Error('Authorization attempt expired or consumed');
    attempt.consumed=true;
    const expected=checkLoopback(attempt.redirectUri);
    let u:URL;
    try { u=new URL(callbackUrl); } catch { throw new Error('Invalid callback destination'); }
    if(callbackUrl.includes('#')||callbackUrl.split('?')[0]!==expected.href||u.origin!==expected.origin||u.pathname!==expected.pathname||u.username||u.password||u.hash)throw new Error('Invalid callback destination');
    const one=(k:string)=>{const v=u.searchParams.getAll(k);if(v.length>1)throw new Error('Duplicate callback parameter');return v[0];};
    if(one('state')!==attempt.state)throw new Error('OAuth state mismatch');
    if(one('error')!==undefined)throw new Error('Authorization denied');
    const code=one('code');const issued=one('client_id');
    if(!code?.trim())throw new Error('No authorization code');
    if(attempt.selected&&issued!==undefined&&issued!==attempt.selected.clientId)throw new Error('Client registration mismatch');
    const id=attempt.selected?.clientId??issued;
    if(!clientId(id))throw new Error('No issued client ID; host must return full callback');
    return {code,clientId:id};
}
/** Verify only RS256 against the issuer's published JWKS. Reject unknown algs. */
export async function verifyIdToken(http:Http,token:string,aud:string,nonce?:string):Promise<{subject:string;email?:string}> {
    const parts=token.split('.');if(parts.length!==3||token.length>128_000)throw new Error('Invalid ID token');
    const header=jsonSegment(parts[0]),payload=jsonSegment(parts[1]);
    if(header.alg!=='RS256'||typeof header.kid!=='string'||!header.kid||header.crit!==undefined)throw new Error('Unsupported ID token signing algorithm');
    const metadata=await jsonResponse(http,DISCOVERY);
    if(metadata.issuer!==ISSUER)throw new Error('OIDC issuer mismatch');
    const jwks=await jsonResponse(http,authUrl(metadata.jwks_uri));
    if(!Array.isArray(jwks.keys))throw new Error('Missing JWKS');
    const matching=jwks.keys.filter((k:any)=>k?.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));
    if(matching.length!==1)throw new Error('Unrecognized signing key');
    const key=await crypto.subtle.importKey('jwk',matching[0],{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,unb64(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1])))throw new Error('Invalid ID token signature');
    const now=Math.floor(Date.now()/1000);const audiences=Array.isArray(payload.aud)?payload.aud:[payload.aud];
    if(payload.iss!==ISSUER||audiences.some(x=>typeof x!=='string'||!x)||!audiences.includes(aud)||((audiences.length>1||payload.azp!==undefined)&&payload.azp!==aud)||typeof payload.exp!=='number'||!Number.isFinite(payload.exp)||payload.exp<=now||typeof payload.iat!=='number'||!Number.isFinite(payload.iat)||payload.iat>now+60||(payload.nbf!==undefined&&(typeof payload.nbf!=='number'||!Number.isFinite(payload.nbf)||payload.nbf>now+60))||typeof payload.sub!=='string'||!payload.sub||(nonce!==undefined&&payload.nonce!==nonce))throw new Error('Invalid ID token claims');
    return {subject:payload.sub,email:typeof payload.email==='string'?payload.email:undefined};
}
const terminalErrors=new Set([
    'invalid_grant','invalid_token','token_revoked','invalid_refresh_token','token_expired',
    'refresh_token_expired','refresh_token_invalidated','refresh_token_reused',
]);
class TokenFailure extends Error {constructor(readonly permanent:boolean, status:number){super(`Authorization request failed (${status})`);}}
async function tokenRequest(http:Http,params:URLSearchParams):Promise<any> {
    const r=await http(TOKEN,reqOptions({method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:params.toString()}));
    if(!r.ok){
        let code:unknown;
        try { const p=await r.json(); code=typeof p.error==='string'?p.error:p.error?.code??p.code; } catch {}
        throw new TokenFailure(r.status>=400&&r.status<500&&typeof code==='string'&&terminalErrors.has(code),r.status);
    }
    const p=secretJson(await r.text()); if(typeof p?.access_token!=='string'||!p.access_token||typeof p.expires_in!=='number'||!Number.isFinite(p.expires_in)||p.expires_in<=0||typeof p.token_type!=='string'||p.token_type.toLowerCase()!=='bearer')throw new Error('Invalid token response');return p;
}
function scopesOf(p:any, fallback?:string[]):string[] {
    if(typeof p.scope==='string')return [...new Set<string>((p.scope as string).split(/\s+/).filter(Boolean))];
    return p.scope===undefined&&fallback?fallback:[];
}
function disconnected(p:Registration,planDisabled=false):Registration {
    return {clientId:p.clientId,subject:p.subject,email:p.email,scopes:[],needsLogin:true,planDisabled};
}
class PlanDisabled extends Error {
    constructor(readonly registration:Registration) { super('ChatGPT plan usage was not authorized'); }
}
export async function finishAuthorization(http:Http,attempt:Attempt,callback:string):Promise<Registration> {
    const {code,clientId:id}=parseCallback(attempt,callback);
    const p=await tokenRequest(http,new URLSearchParams({grant_type:'authorization_code',client_id:id,code,code_verifier:attempt.verifier,redirect_uri:attempt.redirectUri,resource:API}));
    if(typeof p.id_token!=='string')throw new Error('Missing ID token');
    const identity=await verifyIdToken(http,p.id_token,id,attempt.nonce);
    if(attempt.selected&&identity.subject!==attempt.selected.subject)throw new Error('Signed-in account does not match selected registration');
    const profile:Registration={clientId:id,subject:identity.subject,email:identity.email,idToken:p.id_token,accessToken:p.access_token,refreshToken:typeof p.refresh_token==='string'?p.refresh_token:undefined,expiresAt:Date.now()+p.expires_in*1000,scopes:scopesOf(p)};
    if(!validPlan(profile))throw new PlanDisabled(disconnected(profile,true));
    if(!profile.refreshToken)throw new Error('Renewable access was not granted');
    return profile;
}
interface SessionData {
    profiles: Map<string, Registration>;
    active: string | null;
}
function readProfiles(rows:unknown):Map<string,Registration> {
    const profiles=new Map<string,Registration>();
    if(!Array.isArray(rows))throw new Error('Invalid stored profiles');
    for(const row of rows){
        if(!row||!clientId(row.clientId)||profiles.has(row.clientId)
            ||typeof row.subject!=='string'||!row.subject
            ||!Array.isArray(row.scopes)||!row.scopes.every((s:unknown)=>typeof s==='string')
            ||(row.email!==undefined&&typeof row.email!=='string')){
            throw new Error('Invalid stored registration');
        }
        // Never revive credentials already marked unusable by an older version.
        if(row.needsLogin||!row.accessToken){
            profiles.set(row.clientId,disconnected(row,row.planDisabled===true));
            continue;
        }
        if(typeof row.accessToken!=='string'||typeof row.refreshToken!=='string'||!row.refreshToken
            ||typeof row.idToken!=='string'||!row.idToken||!Number.isFinite(row.expiresAt)||!validPlan(row)){
            throw new Error('Invalid stored session');
        }
        profiles.set(row.clientId,row);
    }
    return profiles;
}
async function revoke(http:Http,id:string,refreshToken:string):Promise<boolean>{
    let endpoint:string|undefined;
    for(let attempt=0;attempt<2;attempt++){
        try{
            if(!endpoint){
                const meta=await jsonResponse(http,DISCOVERY);
                if(meta.issuer!==ISSUER)return false;
                endpoint=authUrl(meta.revocation_endpoint);
            }
            const r=await http(endpoint,reqOptions({
                method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
                body:new URLSearchParams({token:refreshToken,token_type_hint:'refresh_token',client_id:id}).toString(),
            }));
            if(r.status===200)return true;
            if(r.status<500)return false;
        }catch(e){
            if(e instanceof OfficialHttpError&&e.status<500)return false;
        }
        if(!attempt)await new Promise(resolve=>setTimeout(resolve,500));
    }
    return false;
}
export class OfficialSessions {
    private state: SessionData={profiles:new Map(),active:null};
    private inflight=new Map<string,Promise<string>>();
    private writes:Promise<void>=Promise.resolve();
    private host:string|null=null;
    private epoch=0;
    private closing=new Map<string,Promise<boolean>>();
    private loggingOut=false;
    private storageFailed=false;
    constructor(private secrets:SecretStore,private http:Http=fetch){}
    async initialize(){
        const raw=await this.secrets.get(secretKey);
        const data=raw==null?[]:secretJson(raw);
        const legacy=Array.isArray(data);
        if(!legacy&&data?.version!==2)throw new Error('Unknown session format');
        const profiles=readProfiles(legacy?data:data.profiles);
        const active=legacy?await this.secrets.get(activeKey):data.active;
        const host=legacy?await this.secrets.get(hostKey):data.host;
        if((host==null&&(!legacy||profiles.size))||(host!=null&&(typeof host!=='string'||!/^urn:uuid:[0-9a-f-]{36}$/i.test(host)))){
            throw new Error('Invalid stored host identity');
        }
        this.host=host??`urn:uuid:${crypto.randomUUID()}`;
        this.state={profiles,active:typeof active==='string'&&profiles.has(active)?active:null};
        // Reuse the credential key, so migration cannot leave a second stale token set.
        // The two old metadata keys are ignored once this envelope is committed.
        if(legacy)await this.commit(()=>{});
    }
    private connected(p?:Registration):boolean{
        return !!p?.accessToken&&!p.needsLogin&&validPlan(p)&&!this.closing.has(p.clientId)&&!this.storageFailed&&!this.loggingOut;
    }
    list(){
        return [...this.state.profiles.values()].map((p,index)=>{
            const connected=this.connected(p);
            const label=connected?'ChatGPT plan':p.planDisabled?'Plan consent required':'Sign-in required';
            return {id:p.clientId,email:p.email,label:`${label} #${index+1}`,connected,active:this.activeId===p.clientId};
        });
    }
    get activeId(){return this.storageFailed||this.loggingOut?null:this.state.active;}
    get hasSession(){return this.connected(this.activeId?this.state.profiles.get(this.activeId):undefined);}
    /** Serialize mutations, then publish the in-memory snapshot only after one successful secret write. */
    private commit(update:(draft:SessionData)=>void):Promise<void>{
        const write=this.writes.then(async()=>{
            if(this.storageFailed)throw new Error('Secret storage unavailable');
            const draft={profiles:new Map(this.state.profiles),active:this.state.active};
            update(draft);
            const record={version:2,host:this.host,profiles:[...draft.profiles.values()],active:draft.active};
            try { await this.secrets.set(secretKey,JSON.stringify(record)); }
            catch {
                // A failed rotation may have invalidated the previous refresh token.
                this.storageFailed=true;
                throw new Error('Session could not be saved in secret storage');
            }
            this.state=draft;
        });
        this.writes=write.catch(()=>{});
        return write;
    }
    cancelPending(){this.epoch++;}
    async start(redirectUri:string,selectedId?:string){
        if(!this.host||this.storageFailed||this.loggingOut)throw new Error('Sessions unavailable');
        const selected=selectedId!==undefined?this.state.profiles.get(selectedId):undefined;
        if(selectedId!==undefined&&(!selected||this.closing.has(selectedId)))throw new Error('Unknown or closing registration');
        const epoch=this.epoch;
        const attempt=await beginAuthorization(this.host,redirectUri,selected);
        if(epoch!==this.epoch)throw new Error('Sign-in cancelled');
        return {attempt,epoch};
    }
    async finish(pending:{attempt:Attempt;epoch:number},callbackUrl:string){
        if(pending.epoch!==this.epoch)throw new Error('Sign-in cancelled');
        let p:Registration;
        try { p=await finishAuthorization(this.http,pending.attempt,callbackUrl); }
        catch(e){
            if(!(e instanceof PlanDisabled))throw e;
            p=e.registration;
        }
        await this.commit(draft=>{
            if(pending.epoch!==this.epoch||this.closing.has(p.clientId))throw new Error('Sign-in cancelled');
            const old=draft.profiles.get(p.clientId);
            if(old&&old.subject!==p.subject)throw new Error('Registration identity mismatch');
            draft.profiles.set(p.clientId,p);
            if(!p.planDisabled)draft.active=p.clientId;
            else if(draft.active===p.clientId)draft.active=null;
        });
        if(p.planDisabled)throw new PlanDisabled(p);
        return p.clientId;
    }
    async select(id:string){
        await this.commit(draft=>{
            if(!this.connected(draft.profiles.get(id)))throw new Error('Sign in to this account first');
            draft.active=id;
        });
    }
    async access(id:string,rejected?:string):Promise<string>{
        const p=this.state.profiles.get(id);
        if(!p?.accessToken||!this.connected(p))throw new Error('Sign in and authorize ChatGPT plan usage');
        let job=this.inflight.get(id);
        if(!job){
            if((p.expiresAt??0)>Date.now()+120_000&&(!rejected||p.accessToken!==rejected))return p.accessToken;
            job=this.refresh(id,p);
            this.inflight.set(id,job);
        }
        try{
            const token=await job;
            const current=this.state.profiles.get(id);
            if(!this.connected(current)||current?.accessToken!==token)throw new Error('Session ended during refresh');
            return token;
        }finally{if(this.inflight.get(id)===job)this.inflight.delete(id);}
    }
    private async refresh(id:string,p:Registration){
        if(!p.refreshToken)throw new Error('Sign in again');
        let data:any;
        try{
            data=await tokenRequest(this.http,new URLSearchParams({
                grant_type:'refresh_token',client_id:id,refresh_token:p.refreshToken,resource:API,
            }));
        }catch(e){
            if(e instanceof TokenFailure&&e.permanent){
                await this.commit(draft=>{
                    if(draft.profiles.get(id)!==p)return;
                    draft.profiles.set(id,disconnected(p));
                    if(draft.active===id)draft.active=null;
                });
            }
            throw e;
        }
        if(data.id_token!==undefined){
            if(typeof data.id_token!=='string')throw new Error('Invalid ID token');
            const identity=await verifyIdToken(this.http,data.id_token,id);
            if(identity.subject!==p.subject)throw new Error('Refresh identity mismatch');
        }
        if(typeof data.refresh_token!=='string'||!data.refresh_token)throw new Error('Missing replacement refresh token');
        const next:Registration={...p,accessToken:data.access_token,refreshToken:data.refresh_token,
            idToken:data.id_token??p.idToken,expiresAt:Date.now()+data.expires_in*1000,scopes:scopesOf(data,p.scopes)};
        const authorized=validPlan(next);
        await this.commit(draft=>{
            if(draft.profiles.get(id)!==p)throw new Error('Session changed during refresh');
            draft.profiles.set(id,authorized?next:disconnected(next,true));
            if(!authorized&&draft.active===id)draft.active=null;
        });
        if(!authorized)throw new Error('Plan usage no longer authorized');
        return next.accessToken!;
    }
    async signOut(id:string):Promise<boolean>{
        const current=this.closing.get(id);
        if(current)return current;
        this.epoch++;
        const work=this.endSession(id);
        this.closing.set(id,work);
        try{return await work;}finally{this.closing.delete(id);}
    }
    private async endSession(id:string):Promise<boolean>{
        await this.writes;
        const pending=this.inflight.get(id);
        let uncertain=false;
        if(pending)try{await pending;}catch{uncertain=true;}
        const p=this.state.profiles.get(id);
        if(!p)return true;
        try{
            const confirmed=!p.refreshToken||await revoke(this.http,id,p.refreshToken);
            return confirmed&&!uncertain;
        }finally{
            await this.commit(draft=>{
                draft.profiles.set(id,disconnected(p));
                if(draft.active===id)draft.active=null;
            });
        }
    }
    async logoutAll(){
        if(this.loggingOut)return false;
        this.loggingOut=true;
        this.epoch++;
        try{
            await this.writes;
            const results=await Promise.all([...this.state.profiles.keys()].map(id=>this.signOut(id)));
            return results.every(Boolean);
        }finally{this.loggingOut=false;}
    }
}
export function parseModels(data:unknown):Model[]{const p=data as {models?:unknown};if(!Array.isArray(p?.models))throw new Error('Invalid model list');const result:Model[]=[];const seen=new Set<string>();const pos=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:undefined;for(const m of p.models){if(!m||m.visibility!=='list'||typeof m.slug!=='string'||!m.slug||seen.has(m.slug))continue;seen.add(m.slug);const levels=Array.isArray(m.supported_reasoning_levels)?m.supported_reasoning_levels.map((l:any)=>l?.effort).filter((x:any)=>['low','medium','high','xhigh','max'].includes(x)):undefined;const tiers=Array.isArray(m.service_tiers)?m.service_tiers.map((t:any)=>t?.id).filter((x:any)=>typeof x==='string'):undefined;result.push({id:m.slug,name:typeof m.display_name==='string'?m.display_name:m.slug,contextWindow:pos(m.context_window),maxOutputTokens:pos(m.max_output_tokens),reasoningLevels:levels,serviceTiers:tiers});}return result;}
export async function listModels(http:Http,token:string):Promise<Model[]>{return parseModels(await jsonResponse(http,API+'/models',{headers:{Authorization:`Bearer ${token}`}}));}
export {officialResponseUrl, makeResponsesRequest} from './request';
