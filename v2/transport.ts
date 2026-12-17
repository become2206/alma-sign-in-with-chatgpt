/** One refresh for the *same* account after 401; no automatic replay on 429/5xx. */
export async function fetchWithAuthRecovery(send:(token:string)=>Promise<Response>, token:string, refresh:(rejected:string)=>Promise<string>): Promise<Response> {
    let r=await send(token); if(r.status!==401) return r;
    let next:string; try { next=await refresh(token); } catch { return r; }
    // Release the first response before retrying. Do not consume/log sensitive errors.
    if (r.body) await r.body.cancel().catch(()=>{});
    return send(next);
}
