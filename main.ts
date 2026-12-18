/** Standalone local Alma provider for OpenAI Sign in with ChatGPT. */
import {
    API, USAGE_URL, OfficialSessions, OfficialHttpError, listModels,
    makeResponsesRequest, type SecretStore,
} from './lib/auth';
import { PrefixTracker, stopMessage } from './lib/prefix';
import { convertSseToJson, checkedSseResponse } from './lib/streaming';
import { fetchWithAuthRecovery } from './lib/transport';
import { listenLoopback, LoopbackError } from './lib/loopback';

interface AlmaHost {
    storage: {secrets:SecretStore};
    ui: {
        openExternal?(url:string):Promise<boolean|void>;
        showQuickPick?(items:{label:string; description?:string}[],options:{placeHolder:string}): Promise<{label:string}|undefined>;
        showNotification(message:string,options:{type:'info'|'success'|'warning'}):void;
    };
    providers: {register(provider:Record<string,unknown>):{dispose():void}};
    logger?: {info(message:string):void};
}

function signInFailure(error:unknown, stage:string):string {
    if (error instanceof LoopbackError) return error.message;
    // Only publish known constant messages. Never forward fetch, JSON or SDK errors.
    if (error instanceof Error && [
        'Authorization denied', 'Sign-in cancelled', 'ChatGPT plan usage was not authorized',
        'Signed-in account does not match selected registration', 'Invalid ID token claims',
        'Invalid ID token signature', 'Missing ID token', 'No authorization code',
        'Renewable access was not granted', 'Invalid token response', 'Unrecognized signing key',
        'Session could not be saved in secret storage', 'Client registration mismatch',
        'No issued client ID; host must return full callback', 'OAuth state mismatch',
    ].includes(error.message)) return error.message;
    return 'ChatGPT sign-in failed during ' + stage;
}

export async function activate(context:unknown) {
    const host = context as AlmaHost;
    const sessions = new OfficialSessions(host.storage.secrets);
    await sessions.initialize();
    let signingIn:AbortController|undefined;
    let generation = new AbortController();
    const newTracker=()=>new PrefixTracker(true,line=>host.logger?.info ? host.logger.info(line) : console.info(line));
    let tracker = newTracker();
    let disposed = false;
    function resetRequests() {
        generation.abort();
        tracker = newTracker();
        generation = new AbortController();
    }
    function requireCurrent(id:string, scope:AbortSignal) {
        if (disposed || scope.aborted || sessions.activeId!==id || !sessions.hasSession) {
            throw new Error('ChatGPT session changed');
        }
    }
    const connect = async (selected?:string) => {
        if (!host.ui.openExternal) return {success:false,error:'Alma cannot open the external browser'};
        if (signingIn || disposed) return {success:false,error:'Sign-in unavailable or already running'};
        const controller = signingIn = new AbortController();
        let stage = 'account selection';
        try {
            const saved = sessions.list();
            if (!selected && saved.length) {
                // This Alma version calls authenticate() without a selected account.
                const choices = saved.map(row=>({label:row.label,description:row.email}));
                choices.push({label:'Add another ChatGPT account or workspace',description:undefined});
                const choice = await host.ui.showQuickPick?.(choices,{placeHolder:'Choose a ChatGPT registration'});
                const index = choices.findIndex(x=>x.label===choice?.label);
                if (index<0) throw new Error('Sign-in cancelled');
                selected = saved[index]?.id;
                if (selected && saved[index].connected) {
                    await sessions.select(selected);
                    resetRequests();
                    return {success:true};
                }
            }
            stage = 'local callback setup';
            const listener = await listenLoopback(controller.signal);
            const pending = await sessions.start(listener.redirectUri,selected);
            stage = 'browser authorization';
            const callback = await listener.run(pending.attempt, url=>host.ui.openExternal!(url));
            controller.signal.throwIfAborted();
            stage = 'callback, token or identity verification';
            await sessions.finish(pending,callback);
            resetRequests();
            host.ui.showNotification('Using ChatGPT plan. Manage usage: '+USAGE_URL,{type:'success'});
            return {success:true};
        } catch (error) {
            const reason = signInFailure(error,stage);
            host.logger?.info('ChatGPT sign-in stopped: '+reason);
            return {success:false,error:reason};
        } finally {
            controller.abort();
            signingIn = undefined;
        }
    };
    const models = async () => {
        const id=sessions.activeId, scope=generation.signal;
        if (!id || !sessions.hasSession) return [];
        const load = async (token:string) => {
            requireCurrent(id,scope);
            return listModels((url,init)=>fetch(url,{...init,signal:AbortSignal.any([scope,AbortSignal.timeout(30_000)])}),token);
        };
        const token=await sessions.access(id);
        let rows;
        try { rows=await load(token); }
        catch(e) {
            if (!(e instanceof OfficialHttpError) || e.status!==401) throw e;
            requireCurrent(id,scope);
            rows=await load(await sessions.access(id,token));
        }
        requireCurrent(id,scope);
        return rows.map(m=>({
            id:m.id,name:m.name,contextWindow:m.contextWindow,maxOutputTokens:m.maxOutputTokens,
            capabilities:{streaming:true,reasoning:!!m.reasoningLevels?.length,
                reasoningLevels:m.reasoningLevels,serviceTiers:m.serviceTiers},
        }));
    };
    function getSDKConfig() {
        // Pin even a queued request or a cached SDK instance to its original account.
        const id=sessions.activeId, scope=generation.signal;
        const sdkFetch:typeof fetch=async(input,init)=>{
            if (!id) throw new Error('Select a ChatGPT account');
            requireCurrent(id,scope);
            const request=await makeResponsesRequest(input,init);
            requireCurrent(id,scope);
            const step=await tracker.plan(request.body,request.generatedTools,id);
            requireCurrent(id,scope);
            if(step.blocked) {
                return Response.json({error:{type:'invalid_request_error',code:'local_cache_guard',message:stopMessage}},{status:400});
            }
            const token=await sessions.access(id);
            const signal=AbortSignal.any([scope,request.signal]);
            const response=await fetchWithAuthRecovery(t=>{
                requireCurrent(id,scope);
                return fetch(request.url,{method:'POST',redirect:'error',signal,
                    headers:{Authorization:'Bearer '+t,'Content-Type':'application/json',Accept:'text/event-stream',
                        ...(step.sessionId?{'session-id':step.sessionId}:{})},
                    body:step.body});
            },token,rejected=>{requireCurrent(id,scope);return sessions.access(id,rejected);});
            requireCurrent(id,scope);
            if (response.status===429) host.ui.showNotification('ChatGPT plan usage limit. '+USAGE_URL,{type:'info'});
            if (!response.ok) return response;
            return request.stream ? checkedSseResponse(response,step.done) : convertSseToJson(response,undefined,step.done);
        };
        return {apiKey:'oauth-placeholder',baseURL:API,fetch:sdkFetch,useResponsesAPI:true};
    }
    async function disconnect(id?:string) {
        signingIn?.abort();
        resetRequests();
        const ok=await (id===undefined?sessions.logoutAll():sessions.signOut(id));
        if (!ok) host.ui.showNotification('Local sign-out completed. Remote revocation unconfirmed. Disconnect in ChatGPT Settings.',{type:'warning'});
    }
    const registration=host.providers.register({
        id:'sign-in-with-chatgpt',name:'Sign in with ChatGPT',
        description:'Connect with your ChatGPT plan using OpenAI OAuth on this device.',
        authType:'oauth',sdkType:'openai',supportsMultiAccount:true,
        initialize:async()=>{},isAuthenticated:async()=>sessions.hasSession,
        authenticate:()=>connect(),reauthenticate:(id:string)=>connect(id),
        getAccounts:async()=>sessions.list(),
        setActiveAccount:async(id:string)=>{await sessions.select(id);resetRequests();},
        removeAccount:(id:string)=>disconnect(id),logout:()=>disconnect(),
        getModels:models,fetchModels:models,getSDKConfig:async()=>getSDKConfig(),
    });
    return {dispose:()=>{
        disposed=true;
        signingIn?.abort();
        sessions.cancelPending();
        generation.abort();
        registration.dispose();
    }};
}
