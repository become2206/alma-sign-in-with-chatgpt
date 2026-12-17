/** Experimental Alma adapter. Enable only with a verified full-callback host. */
import { API, USAGE_URL, OfficialSessions, listModels, makeResponsesRequest, type SecretStore } from './official';
import { convertSseToJson, checkedSseResponse } from './streaming';
import { fetchWithAuthRecovery } from './transport';
// Public alma-plugin-api in the upstream repository does not declare the actual
// current OAuth/provider interface. Keep the required runtime contract explicit.
interface AlmaHost {
    storage:{secrets:SecretStore};
    ui:{startOAuthFlow(options:{authUrl:string;callbackHost:'127.0.0.1';callbackPort:number;callbackPath:string;timeout:number;expectedState:string}):Promise<{callbackUrl?:string}|null>;showNotification(message:string,options:{type:'info'|'success'|'warning'}):void};
    providers:{register(provider:Record<string,unknown>):{dispose():void}};
}
export async function activate(context:unknown) {
    const host=context as AlmaHost;
    const sessions=new OfficialSessions(host.storage.secrets);await sessions.initialize();
    let signingIn=false;
    const connect=async(selected?:string)=>{
        if(signingIn)return {success:false,error:'Sign-in already running'};signingIn=true;
        try{
            const pending=await sessions.start('http://127.0.0.1:1455/auth/callback',selected);
            const r=await host.ui.startOAuthFlow({authUrl:pending.attempt.url,callbackHost:'127.0.0.1',callbackPort:1455,callbackPath:'/auth/callback',timeout:300_000,expectedState:pending.attempt.state});
            if(!r?.callbackUrl)throw new Error('Alma host must expose complete loopback callback URL including state and client_id');
            await sessions.finish(pending,r.callbackUrl);
            host.ui.showNotification('Using ChatGPT plan. Manage usage: '+USAGE_URL,{type:'success'});return {success:true};
        }catch{return {success:false,error:'Official ChatGPT sign-in failed. Check consent and full-callback host support.'};}finally{signingIn=false;}
    };
    const models=async()=>{const id=sessions.activeId;if(!id)return [];const token=await sessions.access(id);const rows=await listModels(fetch,token);if(sessions.activeId!==id)return [];return rows.map(m=>({id:m.id,name:m.name,contextWindow:m.contextWindow,maxOutputTokens:m.maxOutputTokens,capabilities:{streaming:true,reasoning:!!m.reasoningLevels?.length,reasoningLevels:m.reasoningLevels,serviceTiers:m.serviceTiers}}));};
    const sdkFetch:typeof fetch=async(input,init)=>{
        const request=await makeResponsesRequest(input,init);const id=sessions.activeId;if(!id)throw new Error('Select a ChatGPT account');
        const token=await sessions.access(id);
        const response=await fetchWithAuthRecovery(t=>fetch(request.url,{method:'POST',redirect:'error',signal:request.signal,headers:{Authorization:`Bearer ${t}`,'Content-Type':'application/json',Accept:'text/event-stream'},body:request.body}),token,rejected=>sessions.access(id,rejected));
        if(response.status===429)host.ui.showNotification('ChatGPT plan usage limit. '+USAGE_URL,{type:'info'});
        if(response.ok&&!request.stream)return convertSseToJson(response);
        return response.ok ? checkedSseResponse(response) : response;
    };
    const disposable=host.providers.register({id:'openai-chatgpt-official',name:'Sign in with ChatGPT (experimental)',description:'Official ChatGPT plan usage for eligible local apps',authType:'oauth',supportsMultiAccount:true,initialize:async()=>{},isAuthenticated:async()=>sessions.hasSession,authenticate:()=>connect(),reauthenticate:(id:string)=>connect(id),getAccounts:async()=>sessions.list(),setActiveAccount:(id:string)=>sessions.select(id),removeAccount:async(id:string)=>{if(!await sessions.signOut(id))host.ui.showNotification('Local sign-out completed; remote revocation not confirmed. Disconnect via '+USAGE_URL,{type:'warning'});},logout:async()=>{if(!await sessions.logoutAll())host.ui.showNotification('Local sign-out completed; remote revocation not confirmed. Disconnect via '+USAGE_URL,{type:'warning'});},getModels:models,fetchModels:models,getSDKConfig:async()=>({apiKey:'oauth-placeholder',baseURL:API,fetch:sdkFetch,useResponsesAPI:true})});
    return {dispose:()=>disposable.dispose()};
}
