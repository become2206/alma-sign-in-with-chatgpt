import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import type { Attempt } from './auth';

export class LoopbackError extends Error {}
const host = '127.0.0.1';
const path = '/auth/callback';
// Keep authorization parameters out of the page title and replace the current
// history entry. This fixed script has no access to any server response data.
const cleanup = "history.replaceState(null,'','/auth/callback')";
const hash = createHash('sha256').update(cleanup).digest('base64');
const pagePolicy = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'sha256-" + hash + "'";
function callbackPage(message: string) {
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
        '<title>Alma · Sign in with ChatGPT</title><script>' + cleanup + '</script>' +
        '<main><h1>Sign in with ChatGPT</h1><p>' + message + '</p></main></html>';
}

/** The Alma helper drops client_id. Receive the original query directly. */
export async function listenLoopback(signal: AbortSignal, timeoutMs = 300_000) {
    signal.throwIfAborted();
    const server = createServer({headersTimeout: 8000, requestTimeout: 10000, maxHeaderSize: 16384});
    server.maxConnections = 16;
    server.keepAliveTimeout = 1000;
    await new Promise<void>((resolve, reject) => {
        const fail = () => reject(new LoopbackError('Cannot open local callback port'));
        server.once('error', fail);
        server.listen({host, port:0, exclusive:true}, () => {
            server.off('error', fail);
            resolve();
        });
    });
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== host) {
        server.close();
        throw new LoopbackError('Invalid callback binding');
    }
    const authority = host + ':' + address.port;
    const origin = 'http://' + authority;
    const redirectUri = origin + path;
    // Alma logs URLs supplied to openExternal. Give it only a short-lived,
    // local, single-use launch path. No OAuth parameters leave this listener.
    const startPath = '/start/' + randomBytes(32).toString('base64url');
    let launched = false, started = false, closed = false;
    let rejectRun: ((e:Error) => void) | undefined;
    const close = (reason?: string) => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        server.close();
        if (reason) {
            server.closeAllConnections();
            rejectRun?.(new LoopbackError(reason));
        } else {
            // Let the final response flush; do not keep idle sockets open.
            setTimeout(() => server.closeAllConnections(), 500).unref();
        }
    };
    const abort = () => close('Sign-in cancelled');
    const timer = setTimeout(() => close('Sign-in timed out'), timeoutMs);
    server.on('error', () => close('Callback server error'));
    signal.addEventListener('abort', abort, {once:true});
    if (signal.aborted) abort();
    function run(attempt:Attempt, open:(url:string)=>Promise<boolean|void>): Promise<string> {
        return new Promise((resolve,reject) => {
            if (closed || started) return reject(new LoopbackError('Callback listener unavailable'));
            started = true;
            rejectRun = reject;
            if (attempt.redirectUri !== redirectUri || !attempt.url.startsWith('https://auth.openai.com/api/accounts/authorize?')) {
                close('Invalid sign-in destination');
                return;
            }
            server.on('request', (req,res) => {
                res.setHeader('Cache-Control','no-store');
                res.setHeader('Referrer-Policy','no-referrer');
                res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
                res.setHeader('X-Content-Type-Options','nosniff');
                res.setHeader('Content-Type','text/plain; charset=utf-8');
                res.setHeader('Connection','close');
                const send = (status:number, text:string) => { res.writeHead(status); res.end(text); };
                if (req.socket.remoteAddress !== host || req.headers.host !== authority) return send(400,'Invalid host');
                if (req.method !== 'GET') return send(405,'GET required');
                const target = req.url ?? '';
                if (!closed && !launched && target === startPath) {
                    launched = true;
                    res.setHeader('Location',attempt.url);
                    return send(302,'Continue in the browser.');
                }
                if (closed || target.split('?')[0] !== path) return send(404,'Not found');
                const query = new URLSearchParams(target.slice(path.length));
                const states = query.getAll('state');
                res.setHeader('Content-Type','text/html; charset=utf-8');
                res.setHeader('Content-Security-Policy',pagePolicy);
                if (!launched || target.includes('#') || states.length !== 1 || states[0] !== attempt.state) {
                    return send(400,callbackPage('Invalid callback'));
                }
                send(200,callbackPage(query.has('error') ? '授权未完成，请返回 Alma。' : '已收到回调，请返回 Alma 查看验证结果。'));
                close();
                resolve(origin + target);
            });
            Promise.resolve().then(() => open(origin + startPath)).then(ok => {
                if (ok === false) close('Cannot open browser');
            }, () => close('Cannot open browser'));
        });
    }
    return {redirectUri, run};
}
