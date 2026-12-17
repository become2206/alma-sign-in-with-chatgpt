#!/usr/bin/env python3
"""Apply audited line-range edits to the exact upstream plugin source blobs.

No network calls. No git commits or pushes. Validate all source bytes and prepare
all output before writing; --check does not modify anything.
"""
import argparse, hashlib, json, pathlib, re, subprocess, sys
from dataclasses import dataclass

ROOT = pathlib.Path(__file__).resolve().parent
PLUGIN = 'plugins/openai-codex-auth'
BLOBS = {
    'main.ts': '4e0040c5c1497cae68d8fa44173af89b27acd6ae',
    'lib/auth.ts': 'f29ab00a5c4b048f60e85ef1a246f18a38465ef9',
    'lib/token-store.ts': 'b463ea55db0b1cef39580c66d99f082aff9733c5',
    'lib/models.ts': 'c37586aa69295cb8b257771c36e60e5fe0940f6c',
    'lib/types.ts': '26c41b9cc32c726eb7d556dc9e5f11c7a99a5dc7',
    'lib/rate-limits.ts': '75768bf7fc3fac9c96268abb62e3fa8d5c36c21f',
    'manifest.json': '651e617bf412d9f6c8f6bb4eb4285ed558eb517e',
    'README.md': '5ede513875ca43f627824fb7f45042916cc438d3',
}
@dataclass(frozen=True)
class Edit:
    start: int
    end: int
    anchor: str
    new: str

def e(start, end, anchor, new): return Edit(start, end, anchor, new.strip('\n'))
def blobsha(data): return hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
def patch(source, edits, name='file'):
    lines=source.split('\n')
    last=len(lines)+1
    for edit in sorted(edits,key=lambda x:x.start,reverse=True):
        if not 1 <= edit.start <= edit.end < last: raise ValueError(f'{name}: overlapping or invalid edit {edit.start}-{edit.end}')
        old='\n'.join(lines[edit.start-1:edit.end])
        if edit.anchor not in old: raise ValueError(f'{name}:{edit.start}: anchor not found: {edit.anchor}')
        lines[edit.start-1:edit.end]=edit.new.split('\n') if edit.new else []
        last=edit.start
    return '\n'.join(lines)

AUTH = [
 e(8,8,"from './types'", """import type { PKCEChallenge, OAuthConfig, CodexTokens, CodexAccountClaims } from './types';
import { assertTokenResponse, oauthError } from './security';"""),
 e(29,38,'generateRandomString',r'''function generateRandomString(length: number): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
    let result = '';
    const max = Math.floor(256 / chars.length) * chars.length;
    while (result.length < length) {
        for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
            if (byte < max) result += chars[byte % chars.length];
            if (result.length === length) break;
        }
    }
    return result;
}'''),
 e(105,118,'Token exchange failed', '''    const response = await fetch(OAUTH_CONFIG.tokenUrl, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    });
    if (!response.ok) throw await oauthError(response);
    const data: unknown = await response.json();
    assertTokenResponse(data);'''),
 e(125,125,'data.refresh_token','        refresh_token: data.refresh_token!,'),
 e(142,155,'Token refresh failed', '''    const response = await fetch(OAUTH_CONFIG.tokenUrl, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    });
    if (!response.ok) throw await oauthError(response);
    const data: unknown = await response.json();
    assertTokenResponse(data, true);'''),
 e(186,188,'const decoded = atob',r'''    const decoded = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(decoded, c => c.charCodeAt(0))));'''),
 e(200,208,'Fallback to subject claim', '''        if (typeof authClaim?.chatgpt_account_id === 'string' && authClaim.chatgpt_account_id) {
            return authClaim.chatgpt_account_id;
        }
        // OIDC subject and ChatGPT workspace/account ID are not interchangeable.'''),
 e(284,284,'Date.now()', '    return !Number.isFinite(expiresAt) || Date.now() >= expiresAt - bufferMs;'),
]
TOKEN = [
 e(17,17,"from './auth'", """import { refreshTokens, isTokenExpired, extractAccountClaims } from './auth';
import { OAuthTokenError } from './security';"""),
 e(52,52,'refreshPromises', '''    private refreshPromises: Map<string, Promise<CodexTokens>> = new Map();
    private writes: Promise<void> = Promise.resolve();'''),
 e(138,144,'async setActiveAccount', '''    async setActiveAccount(accountId: string): Promise<void> {
        if (!this.accounts.has(accountId)) throw new Error('Unknown account');
        this.activeAccountId = accountId;
        await this.persistAccounts();
    }'''),
 e(151,151,'refresh_token','            if (record.tokens?.refresh_token && !record.reauthRequired) return true;'),
 e(174,195,'async saveTokens', '''    async saveTokens(tokens: CodexTokens): Promise<CodexAccountRecord> {
        const claims = safeExtractClaims(tokens);
        const existing = this.accounts.get(tokens.account_id);
        const record: CodexAccountRecord = {
            id: tokens.account_id, tokens,
            email: claims.email ?? existing?.email,
            picture: claims.picture ?? existing?.picture,
            plan: claims.plan ?? existing?.plan,
            quota: existing?.quota,
            limitedUntil: existing?.limitedUntil,
        };
        this.accounts.set(record.id, record);
        if (!this.activeAccountId) this.activeAccountId = record.id;
        await this.persistAccounts();
        return record;
    }'''),
 e(320,334,'async removeAccount', '''    async removeAccount(accountId: string): Promise<void> {
        if (!this.accounts.delete(accountId)) return;
        this.refreshPromises.delete(accountId);
        if (this.activeAccountId === accountId) this.activeAccountId = this.accounts.keys().next().value ?? null;
        await this.persistAccounts();
    }'''),
 e(339,349,'async clearTokens', '''    async clearTokens(): Promise<void> {
        this.accounts.clear(); this.activeAccountId = null; this.refreshPromises.clear();
        await this.persistAccounts();
        await this.secrets.delete(LEGACY_STORAGE_KEY);
        await this.secrets.delete(PENDING_VERIFIER_KEY);
        await this.secrets.delete(PENDING_STATE_KEY);
    }'''),
 e(371,393,'this.refreshPromises', '''        if (!record || record.reauthRequired) throw new Error('Account requires sign-in');
        if (!isTokenExpired(record.tokens.expires_at)) return record.tokens.access_token;
        return this.refreshFor(accountId);
    }'''),
 e(402,440,'async forceRefreshAccessToken', '''    async forceRefreshAccessToken(accountId?: string, rejectedToken?: string): Promise<string> {
        const id = accountId ?? this.activeAccountId;
        if (!id) throw new Error('Not authenticated');
        const record = this.accounts.get(id);
        if (!record || record.reauthRequired) throw new Error('Account requires sign-in');
        if (rejectedToken && record.tokens.access_token !== rejectedToken && !isTokenExpired(record.tokens.expires_at)) return record.tokens.access_token;
        return this.refreshFor(id);
    }

    private async refreshFor(id: string): Promise<string> {
        let pending = this.refreshPromises.get(id);
        if (!pending) { pending = this.doRefresh(id); this.refreshPromises.set(id, pending); }
        try {
            const tokens = await pending;
            if (this.accounts.get(id)?.tokens !== tokens) throw new Error('Account changed during refresh');
            return tokens.access_token;
        } finally { if (this.refreshPromises.get(id) === pending) this.refreshPromises.delete(id); }
    }

    private async doRefresh(accountId: string): Promise<CodexTokens> {
        const record = this.accounts.get(accountId);
        if (!record?.tokens.refresh_token || record.reauthRequired) throw new Error('Account requires sign-in');
        let tokens: CodexTokens;
        try { tokens = await refreshTokens(record.tokens.refresh_token); }
        catch (error) {
            // Preserve credentials on timeouts, 429, 5xx and unknown failures.
            if (error instanceof OAuthTokenError && error.requiresReauth && this.accounts.get(accountId) === record) {
                record.reauthRequired = true; await this.persistAccounts();
            }
            throw new Error(error instanceof OAuthTokenError && error.requiresReauth ? 'Authorization expired. Sign in again.' : 'Token refresh temporarily failed. Try again.');
        }
        if (this.accounts.get(accountId) !== record) throw new Error('Account was removed or replaced during refresh');
        if (tokens.account_id !== accountId) throw new Error('Refreshed account identity mismatch');
        await this.saveTokens(tokens);
        return tokens;
    }'''),
 e(446,456,'private async persistAccounts', '''    private async persistAccounts(): Promise<void> {
        const active = this.activeAccountId;
        const serialized = JSON.stringify(Object.fromEntries(this.accounts));
        const empty = this.accounts.size === 0;
        const write = this.writes.then(async () => {
            if (empty) await this.secrets.delete(STORAGE_KEY_V2); else await this.secrets.set(STORAGE_KEY_V2, serialized);
            if (active) await this.secrets.set(ACTIVE_ACCOUNT_KEY, active); else await this.secrets.delete(ACTIVE_ACCOUNT_KEY);
        });
        this.writes = write.catch(() => {});
        await write;
    }'''),
]
TYPES=[e(35,35,'limitedUntil?: number','    limitedUntil?: number;\n    reauthRequired?: boolean;')]
# line numbers are from the fetched exact blobs, checked again before any write.
MAIN1 = [
 e(252,256,'accountLabel',''),
 e(25,25,"from './lib/profile'", """import { fetchAccountProfile } from './lib/profile';
import { legacyEndpoint, normalizeLegacyRequest, requireCallbackState } from './lib/security';
import { fetchWithAuthRecovery } from './lib/transport';"""),
 e(98,98,'tokenStore.initialize()', '''    await tokenStore.initialize();
    let loginInProgress = false;
    let loginEpoch = 0;'''),
 e(349,379,'let accountId = tokenStore.getAccountId()', '''            // Validate the destination before acquiring any credentials.
            const url = legacyEndpoint(input);
            init = await normalizeLegacyRequest(input, init);
            const accountId = tokenStore.getAccountId();
            if (!accountId) throw new Error('Not authenticated. Please sign in.');
            const accessToken = await tokenStore.getValidAccessTokenFor(accountId);'''),
 e(421,423,"Error transforming image request body",'''                    } catch {
                        throw new Error('Invalid image request');
                    }'''),
 e(427,427,"delete('x-api-key')", "                imageHeaders.delete('x-api-key');\n                imageHeaders.delete(ALMA_SERVICE_TIER_HEADER);"),
 e(435,457,'imageResponse.status === 401', """                const sendImage = (token: string) => {
                    const h = new Headers(imageHeaders); h.set('Authorization', `Bearer ${token}`);
                    return globalThis.fetch(imageUrl, { ...init, body: imageBody, headers: h });
                };
                const imageResponse = await fetchWithAuthRecovery(sendImage, accessToken, rejected => tokenStore.forceRefreshAccessToken(accountId, rejected));"""),
 e(541,541,'item_reference found','                                logger.warn("[DEBUG] item_reference found");'),
 e(556,556,'Filtering out item_reference','                                    logger.warn("[DEBUG] Filtering out item_reference");'),
 e(676,678,'Error transforming request body', '''                } catch {
                    throw new Error('Invalid Codex request body');
                }'''),
 e(703,730,'response.status === 401', """            const send = (token: string) => {
                const h = new Headers(headers); h.set('Authorization', `Bearer ${token}`);
                return globalThis.fetch(codexUrl, { ...init, body, headers: h });
            };
            const response = await fetchWithAuthRecovery(send, accessToken, rejected => tokenStore.forceRefreshAccessToken(accountId, rejected));"""),
 e(732,762,'switching to', '''            // Respect account quota: never replay a request on another account.
            const limit = response.ok ? null : await inspectUsageLimit(response);
            if (limit?.limited) {
                await tokenStore.markAccountLimited(accountId, limit.resetAt).catch(() => {});
                ui.showNotification('ChatGPT usage limit reached. Manage usage: https://chatgpt.com/settings/usage', { type: 'info' });
            } else if (response.ok) {
                void tokenStore.clearAccountLimited(accountId).catch(() => {});
            }'''),
 e(768,798,'All ${accounts.length}', '''                if (mappedResponse || limit?.limited) return mappedResponse ?? response;
                logger.error(`Codex API error: ${response.status}`);'''),
 e(849,862,'avatarUrlForEmail', '''            const profile = await fetchAccountProfile(accessToken, accountId, logger);
            if (profile) await tokenStore.setAccountProfile(accountId, profile);
            // Do not send derived email identifiers to an external avatar service.'''),
 e(958,958,'tokenStore.getValidAccessToken()', '            const accessToken = await tokenStore.getValidAccessTokenFor(accountId);'),
 e(962,962,'headers: {', "                    redirect: 'error', signal: AbortSignal.timeout(30_000),\n                    headers: {"),
 e(1083,1134,'async authenticate()', '''        async authenticate() {
            if (loginInProgress) return { success: false, error: 'A sign-in attempt is already running' };
            loginInProgress = true;
            const epoch = loginEpoch;
            try {
                const { url, verifier, state } = await getAuthorizationUrl();
                ui.showNotification('Opening browser for ChatGPT login...', { type: 'info' });
                const result = await ui.startOAuthFlow({ authUrl: url, callbackPort: 1455, callbackPath: '/auth/callback', timeout: 300000 });
                if (!result) return { success: false, error: 'Authorization cancelled or timed out' };
                requireCallbackState(result, state);
                if (!result.code || epoch !== loginEpoch) return { success: false, error: 'Authorization cancelled or timed out' };
                const tokens = await exchangeCodeForTokens(result.code, verifier);
                if (epoch !== loginEpoch) return { success: false, error: 'Authorization cancelled' };
                const record = await tokenStore.saveTokens(tokens);
                if (epoch !== loginEpoch) return { success: false, error: 'Authorization cancelled' };
                void refreshQuotaForAccount(record.id);
                void refreshProfileForAccount(record.id);
                ui.showNotification('Successfully connected to ChatGPT', { type: 'success' });
                return { success: true };
            } catch (error) {
                const message = error instanceof Error ? error.message : 'Authentication failed';
                // Never log callback URLs, authorization codes or tokens.
                logger.warn('Codex authentication failed');
                return { success: false, error: message };
            } finally {
                loginInProgress = false;
            }
        },'''),
 e(1137,1137,'clearTokens()', '            loginEpoch++;\n            await tokenStore.clearTokens();'),
 e(1161,1161,'},', "        },\n\n        async setActiveAccount(accountId: string) { await tokenStore.setActiveAccount(accountId); },"),
 e(1150,1150,'record.plan',"                label: record.reauthRequired ? 'Sign-in required' : record.plan ? `ChatGPT ${record.plan}` : undefined,"),
 e(1222,1222,'clearTokens()', '        loginEpoch++;\n        await tokenStore.clearTokens();'),
 e(1244,1244,'dispose:', '        dispose: () => {\n            loginEpoch++;'),
]

# Stage 2 retains the original request transform for legacy compatibility, while
# extracting reusable transport/SSE/cache modules and making model reads scoped.
MAIN2 = [
 e(20,20,"from './lib/models'", """import { buildModelsFromApiResponse, getBaseModelId, getReasoningEffort, supportsServiceTier, collapseReasoningVariants, CODEX_IMAGE_MODELS, getModelInfo } from './lib/models';
import { AccountCatalog } from './lib/account-catalog';
import { convertSseToJson, checkedSseResponse } from './lib/streaming';"""),
 e(108,170,'const convertSseToJson', ''),
 e(252,256,'accountLabel',''),
 e(435,457,'imageResponse.status === 401', '''                const sendImage = (token: string) => {
                    const h = new Headers(imageHeaders); h.set('Authorization', `Bearer ${token}`);
                    return globalThis.fetch(imageUrl, { ...init, body: imageBody, headers: h });
                };
                const imageResponse = await fetchWithAuthRecovery(sendImage, accessToken, rejected => tokenStore.forceRefreshAccessToken(accountId, rejected));'''),
 e(486,488,'ensureCatalogHydrated()', '''                    const requestCatalog = await catalog.load(accountId);
                    if (!tokenStore.getAccount(accountId)) throw new Error('Account was removed');
                    const originalModel = parsed.model || '';
                    const normalizedModel = getBaseModelId(originalModel, requestCatalog);'''),
 e(498,498,'getReasoningEffort(originalModel)', '                    const suffixEffort = getReasoningEffort(originalModel, requestCatalog);'),
 e(505,505,'const reasoningEffort', '''                    const modelInfo = getModelInfo(normalizedModel, requestCatalog);
                    if (!modelInfo) throw new Error('Model is not in the selected account catalog; refresh models');
                    const reasoningEffort = isExplicitVariant ? suffixEffort : incomingEffort ?? suffixEffort;
                    if (modelInfo.supportedReasoningLevels?.length && !modelInfo.supportedReasoningLevels.includes(reasoningEffort)) throw new Error('Reasoning level is not supported by the selected model');'''),
 e(638,642,'verbosity', '''                    if (parsed.text) transformedBody.text = parsed.text;
                    // Do not inject unadvertised verbosity settings.'''),
 e(656,656,'supportsServiceTier', "                    if (fastMode && supportsServiceTier(normalizedModel, 'priority', requestCatalog)) {"),
 e(703,730,'response.status === 401', '''            const send = (token: string) => {
                const h = new Headers(headers); h.set('Authorization', `Bearer ${token}`);
                return globalThis.fetch(codexUrl, { ...init, body, headers: h });
            };
            const response = await fetchWithAuthRecovery(send, accessToken, rejected => tokenStore.forceRefreshAccessToken(accountId, rejected));'''),
 e(817,822,'new Response(response.body', '            return checkedSseResponse(response);'),
 e(903,992,'MODELS_CACHE_KEY', '''    const catalog = new AccountCatalog<CodexModelInfo>(storage.local, async (accountId) => {
        const token = await tokenStore.getValidAccessTokenFor(accountId);
        const response = await globalThis.fetch(`${CODEX_BASE_URL}/codex/models?client_version=1.0.0`, {
            redirect: 'error', signal: AbortSignal.timeout(30_000),
            headers: { Authorization: `Bearer ${token}`, [OPENAI_HEADERS.ACCOUNT_ID]: accountId,
                [OPENAI_HEADERS.ORIGINATOR]: 'codex_cli_rs', [OPENAI_HEADERS.BETA]: 'responses=experimental', 'User-Agent': CODEX_USER_AGENT },
        });
        if (!response.ok) throw new Error(`Catalog request failed: ${response.status}`);
        return buildModelsFromApiResponse(await response.json());
    });
    const currentModels = async (force = false) => {
        const id = tokenStore.getAccountId();
        if (!id) return [];
        const models = await catalog.load(id, force);
        return tokenStore.getAccountId() === id ? models : [];
    };'''),
 e(1060,1065,'refreshModelCatalog()', '''            void currentModels(true).catch(() => {});'''),
 e(1164,1164,'removeAccount(accountId)', '''            catalog.invalidate(accountId);
            await tokenStore.removeAccount(accountId);'''),
 e(1178,1194,'async fetchModels()', '''        async getModels() { return toProviderModels(await currentModels()); },
        async fetchModels() { return toProviderModels(await currentModels(true)); },'''),
]
# For stage 2, larger replacements supersede the narrower stage-1 range(s).
MODELS = [
 e(54,65,'contextWindow', '''        if (!m || typeof m !== 'object' || typeof m.slug !== 'string' || !m.slug || (m.visibility && m.visibility !== 'list')) continue;
        const slug: string = m.slug;
        const displayName = typeof m.display_name === 'string' ? m.display_name : slug;
        const description = typeof m.description === 'string' ? m.description : '';
        const positive = (v: unknown): number | undefined => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined;
        const contextWindow = positive(m.context_window);
        const maxOutputTokens = positive(m.max_output_tokens);
        const efforts: ReasoningEffort[] = ['none','minimal','low','medium','high','xhigh','max','ultra'];
        const levels: Array<{ effort: ReasoningEffort }> = (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []).filter((l: any) => l && efforts.includes(l.effort));
        const supportedReasoningLevels = [...new Set(levels.map(l => l.effort))];
        const defaultEffort = efforts.includes(m.default_reasoning_level) ? m.default_reasoning_level as ReasoningEffort : supportedReasoningLevels[0] ?? 'none';'''),
 # Other dynamic model fields are replaced with exact string matching below.
]

def write_plan(repo, stage):
    p=repo/PLUGIN
    files={}
    for rel, sha in BLOBS.items():
        raw=(p/rel).read_bytes()
        if blobsha(raw)!=sha: raise ValueError(f'{rel}: source blob mismatch; expected {sha}, got {blobsha(raw)}. Use a fresh matching checkout; do not force apply.')
        files[rel]=raw.decode('utf-8')
    stage2=stage=='1.11.0'
    m=MAIN1[:]
    if stage2:
        m=[x for x in m if not any(y.start<=x.start and y.end>=x.end for y in MAIN2)]+MAIN2
    out={'main.ts':patch(files['main.ts'],m,'main.ts'), 'lib/auth.ts':patch(files['lib/auth.ts'],AUTH,'auth.ts'), 'lib/token-store.ts':patch(files['lib/token-store.ts'],TOKEN,'token-store.ts')}
    # Use explicit unique anchors for short declarations.
    def sub_once(s,old,new):
        if s.count(old)!=1: raise ValueError(f'expected exactly one occurrence of {old!r}')
        return s.replace(old,new,1)
    out['lib/types.ts']=sub_once(files['lib/types.ts'],'    limitedUntil?: number;','    limitedUntil?: number;\n    reauthRequired?: boolean;')
    out['lib/rate-limits.ts']=sub_once(files['lib/rate-limits.ts'],'globalThis.fetch(USAGE_URL, {',"globalThis.fetch(USAGE_URL, {\n            redirect: 'error', signal: AbortSignal.timeout(30_000),")
    if stage2:
        out['main.ts']=out['main.ts'].replace('void refreshQuotaForAccount(record.id);', 'catalog.invalidate(record.id);\n                void catalog.load(record.id, true).catch(() => {});\n                void refreshQuotaForAccount(record.id);', 1)
        source=files['lib/models.ts']
        start=source.index('        const slug: string = m.slug;'); end=source.index('        const tiers: unknown[]',start)
        new=MODELS[0].new+'\n'
        source=source[:start]+new+source[end:]
        # only change dynamic catalog, not the bundled legacy fallback snapshot
        split=source.index('export const CODEX_MODELS:')
        source=source[:split].replace('maxOutputTokens: 128000,','maxOutputTokens,')+source[split:]
        source=sub_once(source,'getModelInfo(modelId: string): CodexModelInfo | undefined {\n    return getActiveModels().find', 'getModelInfo(modelId: string, models = getActiveModels()): CodexModelInfo | undefined {\n    return models.find')
        source=sub_once(source,'getBaseModelId(modelId: string): string {\n    const model = getModelInfo(modelId);','getBaseModelId(modelId: string, models = getActiveModels()): string {\n    const model = getModelInfo(modelId, models);')
        source=sub_once(source,'supportsServiceTier(modelId: string, tier: string): boolean {\n    const model = getModelInfo(modelId) ?? getModelInfo(getBaseModelId(modelId));','supportsServiceTier(modelId: string, tier: string, models = getActiveModels()): boolean {\n    const model = getModelInfo(modelId, models) ?? getModelInfo(getBaseModelId(modelId, models), models);')
        source=sub_once(source,'getReasoningEffort(modelId: string): ReasoningEffort {\n    const model = getModelInfo(modelId);','getReasoningEffort(modelId: string, models = getActiveModels()): ReasoningEffort {\n    const model = getModelInfo(modelId, models);')
        out['lib/models.ts']=source
    manifest=json.loads(files['manifest.json']); manifest['version']=stage
    manifest['description']='ChatGPT provider for Alma (legacy compatibility); manual account selection, hardened authentication and model discovery.'
    out['manifest.json']=json.dumps(manifest,ensure_ascii=False,indent=4)+'\n'
    out['README.md']=(ROOT/'LEGACY-README.md').read_text()+f'\nUpgrade package version: **{stage}**.\n'
    for name in ['security.ts','transport.ts']+(['streaming.ts','account-catalog.ts'] if stage2 else []):
        out['lib/'+name]=(ROOT/'modules'/name).read_text()
    registry=repo/'registry.json'
    if registry.exists():
        raw=registry.read_text(); data=json.loads(raw)
        item=next(x for x in data['plugins'] if x['id']=='openai-codex-auth')
        if item['version']!='1.10.0': raise ValueError('Registry version mismatch')
        pattern=r'("id"\s*:\s*"openai-codex-auth"\s*,(?:(?!"id"\s*:).)*?"version"\s*:\s*)"1\.10\.0"'
        new,n=re.subn(pattern,lambda m:m.group(1)+json.dumps(stage),raw,count=1,flags=re.S)
        if n!=1: raise ValueError('Registry version anchor missing')
        old_desc=item.get('description','')
        if old_desc and json.dumps(old_desc,ensure_ascii=False) in new:
            new=new.replace(json.dumps(old_desc,ensure_ascii=False),json.dumps(manifest['description'],ensure_ascii=False),1)
        return {**{p/k:v for k,v in out.items()},registry:new}
    return {p/k:v for k,v in out.items()}

def main():
    parser=argparse.ArgumentParser(); parser.add_argument('repo',type=pathlib.Path); parser.add_argument('--stage',choices=['1.10.1','1.11.0'],default='1.11.0'); parser.add_argument('--check',action='store_true'); args=parser.parse_args()
    repo=args.repo.resolve()
    try:
        plan=write_plan(repo,args.stage)
        for path in plan:
            if path.exists() and path.name in {'security.ts','streaming.ts','transport.ts','account-catalog.ts'}: raise ValueError(f'Refusing to overwrite {path}')
        for path,text in plan.items():
            print(('CHECK ' if args.check else 'WRITE ')+str(path.relative_to(repo)))
            if not args.check: path.write_text(text,encoding='utf-8',newline='\n')
        print('Validated source blobs and edit anchors.'+(' No files changed.' if args.check else ' Review git diff and run host integration tests before deploying.'))
    except (OSError,ValueError,StopIteration,KeyError) as exc:
        print(f'Upgrade aborted: {exc}',file=sys.stderr); return 1
    return 0
if __name__=='__main__': sys.exit(main())
