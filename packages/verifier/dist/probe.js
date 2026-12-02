export const LEDGER_USER_AGENT = 'OmniLert-MCPLedger/1.0 (+https://github.com/omnilertlab/mcp-lock)';
export const PROBE_TIMEOUT_MS = 10_000;
export const PROTOCOL_VERSION = '2025-06-18';
/** Parse a Streamable HTTP body: plain JSON, or SSE `data:` frames. */
export function parseStreamableBody(text) {
    const trimmed = text.trim();
    if (!trimmed)
        return null;
    if (trimmed.startsWith('{')) {
        try {
            return JSON.parse(trimmed);
        }
        catch {
            return null;
        }
    }
    // SSE: take the last `data:` line that parses as JSON-RPC.
    let last = null;
    for (const line of trimmed.split('\n')) {
        const m = line.match(/^data:\s*(.*)$/);
        if (!m)
            continue;
        try {
            const parsed = JSON.parse(m[1]);
            if (parsed && typeof parsed === 'object')
                last = parsed;
        }
        catch {
            // ignore non-JSON data frames (e.g. "[DONE]")
        }
    }
    return last;
}
async function postJsonRpc(url, body, sessionId) {
    const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'User-Agent': LEDGER_USER_AGENT,
    };
    if (sessionId)
        headers['Mcp-Session-Id'] = sessionId;
    const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const text = await res.text();
    const sid = res.headers.get('mcp-session-id') ?? res.headers.get('Mcp-Session-Id') ?? undefined;
    return { status: res.status, text, sessionId: sid };
}
async function checkOAuthProtectedResource(url) {
    try {
        const origin = new URL(url).origin;
        const res = await fetch(`${origin}/.well-known/oauth-protected-resource`, {
            method: 'GET',
            headers: { 'User-Agent': LEDGER_USER_AGENT },
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        if (res.status === 200) {
            try {
                const body = (await res.json());
                return typeof body.resource === 'string';
            }
            catch {
                return false;
            }
        }
        return false;
    }
    catch {
        return null; // unreachable / timeout — unknown, not a failure of the server
    }
}
export async function probeServer(url) {
    const started = Date.now();
    const fetchedAt = new Date().toISOString();
    const https = url.startsWith('https://');
    const base = {
        url,
        fetchedAt,
        ok: false,
        latencyMs: 0,
        tools: [],
        notificationsAcked: false,
        oauthProtectedResource: null,
        https,
    };
    let sessionId;
    try {
        const init = await postJsonRpc(url, {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
                protocolVersion: PROTOCOL_VERSION,
                capabilities: {},
                clientInfo: { name: 'OmniLert-MCPLedger', version: '1.0.0' },
            },
        });
        sessionId = init.sessionId;
        base.httpStatus = init.status;
        const initRpc = parseStreamableBody(init.text);
        if (init.status < 200 || init.status >= 300 || !initRpc) {
            base.transportError = `initialize HTTP ${init.status} (no parseable JSON-RPC body)`;
            base.latencyMs = Date.now() - started;
            return base;
        }
        if (initRpc.error) {
            base.error = { code: initRpc.error.code, message: initRpc.error.message };
            base.latencyMs = Date.now() - started;
            return base;
        }
        if (initRpc.jsonrpc !== '2.0' || typeof initRpc.result !== 'object') {
            base.transportError = 'initialize response is not valid JSON-RPC 2.0';
            base.latencyMs = Date.now() - started;
            return base;
        }
        const result = initRpc.result;
        base.protocolVersion = typeof result.protocolVersion === 'string' ? result.protocolVersion : undefined;
        const info = result.serverInfo;
        if (info && typeof info.name === 'string') {
            base.serverInfo = {
                name: info.name,
                version: typeof info.version === 'string' ? info.version : undefined,
                title: typeof info.title === 'string' ? info.title : undefined,
            };
        }
        if (typeof result.instructions === 'string')
            base.serverInstructions = result.instructions;
        // notifications/initialized — notification, no id; clean 202/200 expected.
        try {
            const notif = await postJsonRpc(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId);
            base.notificationsAcked = notif.status === 202 || notif.status === 200;
        }
        catch {
            base.notificationsAcked = false;
        }
        const toolsRes = await postJsonRpc(url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sessionId);
        const toolsRpc = parseStreamableBody(toolsRes.text);
        if (toolsRes.status < 200 || toolsRes.status >= 300 || !toolsRpc) {
            base.transportError = `tools/list HTTP ${toolsRes.status} (no parseable JSON-RPC body)`;
            base.latencyMs = Date.now() - started;
            return base;
        }
        if (toolsRpc.error) {
            base.error = { code: toolsRpc.error.code, message: toolsRpc.error.message };
            base.latencyMs = Date.now() - started;
            return base;
        }
        const toolsResult = toolsRpc.result;
        const tools = toolsResult?.tools;
        if (!Array.isArray(tools)) {
            base.transportError = 'tools/list result has no tools array';
            base.latencyMs = Date.now() - started;
            return base;
        }
        base.tools = tools.filter((t) => t && typeof t.name === 'string');
        base.ok = true;
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        base.transportError = msg.length > 300 ? msg.slice(0, 300) : msg;
    }
    base.oauthProtectedResource = await checkOAuthProtectedResource(url);
    base.latencyMs = Date.now() - started;
    return base;
}
/** Polite per-host delay helper for sweep scripts. */
export function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
//# sourceMappingURL=probe.js.map