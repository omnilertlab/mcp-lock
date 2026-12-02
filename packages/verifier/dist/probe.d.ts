/**
 * Polite, read-only Streamable HTTP MCP probe.
 *
 * Handshake only: initialize -> notifications/initialized -> tools/list.
 * Never tools/call on third-party servers. Strict 10s timeout per request,
 * identifying User-Agent, one in-flight request per host at a time is the
 * caller's responsibility (the sweep script serializes per host).
 */
import type { ProbeResult } from './types.js';
export declare const LEDGER_USER_AGENT = "OmniLert-MCPLedger/1.0 (+https://github.com/omnilertlab/mcp-lock)";
export declare const PROBE_TIMEOUT_MS = 10000;
export declare const PROTOCOL_VERSION = "2025-06-18";
interface JsonRpcResponse {
    jsonrpc?: string;
    id?: number | string;
    result?: Record<string, unknown>;
    error?: {
        code?: number;
        message: string;
    };
}
/** Parse a Streamable HTTP body: plain JSON, or SSE `data:` frames. */
export declare function parseStreamableBody(text: string): JsonRpcResponse | null;
export declare function probeServer(url: string): Promise<ProbeResult>;
/** Polite per-host delay helper for sweep scripts. */
export declare function sleep(ms: number): Promise<void>;
export {};
