/** Restrict credentials to the exact API routes. Never forward on redirects. */
export function legacyEndpoint(input: string | URL | Request): string {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (u.origin !== 'https://chatgpt.com' || u.username || u.password || u.search || u.hash) {
        throw new Error('Unapproved Codex request destination');
    }
    const match = /^\/backend-api\/(?:codex\/)?(responses|images\/(?:generations|edits))$/.exec(u.pathname);
    if (!match) throw new Error('Unapproved Codex API route');
    return `https://chatgpt.com/backend-api/${match[1]}`;
}
export async function normalizeLegacyRequest(input: RequestInfo | URL, init?: RequestInit): Promise<RequestInit> {
    const req = new Request(input, init);
    if (req.method !== 'POST') throw new Error('Expected POST');
    const body = await req.text();
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected JSON object');
    return { ...init, method: 'POST', headers: req.headers, signal: req.signal, body, redirect: 'error' };
}
export class OAuthTokenError extends Error {
    constructor(public readonly status: number, public readonly code: string) {
        super(`OAuth token request failed (${status})`);
    }
    get requiresReauth(): boolean { return this.code === 'invalid_grant' || this.code === 'invalid_token' || this.code === 'token_revoked'; }
}
export async function oauthError(r: Response): Promise<OAuthTokenError> {
    let code = '';
    try { const p = await r.json(); const v = typeof p.error === 'string' ? p.error : p.error?.code; if (typeof v === 'string') code = v; } catch { /* not JSON */ }
    return new OAuthTokenError(r.status, code);
}
export function assertTokenResponse(x: unknown, allowMissingRefresh = false): asserts x is {access_token: string; refresh_token?: string; expires_in: number; id_token?: string} {
    const p = x as Record<string, unknown> | null;
    if (!p || typeof p.access_token !== 'string' || !p.access_token || typeof p.expires_in !== 'number' || !Number.isFinite(p.expires_in) || p.expires_in <= 0 || (!allowMissingRefresh && (typeof p.refresh_token !== 'string' || !p.refresh_token)) || (p.refresh_token !== undefined && typeof p.refresh_token !== 'string')) throw new Error('Invalid OAuth token response');
}
export function requireCallbackState(result: unknown, expected: string): void {
    const r = result as {state?: unknown; callbackUrl?: unknown; error?: unknown} | null;
    let state = r?.state;
    if (typeof r?.callbackUrl === 'string') {
        const callback = new URL(r.callbackUrl);
        if (callback.searchParams.getAll('state').length !== 1) throw new Error('Invalid OAuth callback state');
        const fromUrl = callback.searchParams.get('state');
        if (state !== undefined && state !== fromUrl) throw new Error('Conflicting OAuth callback state');
        state = fromUrl;
    }
    if (typeof state !== 'string' || state !== expected) throw new Error('OAuth state missing or mismatched; update Alma if its callback does not expose state');
    if (r?.error) throw new Error('Authorization denied');
}
