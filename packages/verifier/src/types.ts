/**
 * Shared types for the MCP Trust Ledger verifier.
 * All network contact is read-only: initialize, notifications/initialized,
 * tools/list. Never tools/call on third-party servers.
 */

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpServerInfo {
  name: string;
  version?: string;
  title?: string;
}

export interface ProbeResult {
  url: string;
  fetchedAt: string;
  ok: boolean;
  /** Milliseconds for the full initialize + tools/list handshake. */
  latencyMs: number;
  /**
   * Milliseconds for the initialize round-trip only. The latency band in
   * grading measures this, not the full probe (notifications + tools/list
   * + OAuth metadata fetch can dominate the total on slow servers).
   * Absent on probes recorded before 2026-12-05; graders fall back to
   * latencyMs in that case.
   */
  handshakeMs?: number;
  httpStatus?: number;
  protocolVersion?: string;
  serverInfo?: McpServerInfo;
  serverInstructions?: string;
  tools: McpTool[];
  /** Raw JSON-RPC error object when the handshake failed, if any. */
  error?: { code?: number; message: string };
  /** Transport-level failure (timeout, DNS, TLS, non-JSON, ...). */
  transportError?: string;
  /** True when the failure came from the VM egress proxy (HTTP body contains `policy_denied`), not from the probed server. */
  egressGate?: boolean;
  /** Whether notifications/initialized returned a clean 202/200. */
  notificationsAcked: boolean;
  /** Whether the origin serves /.well-known/oauth-protected-resource. */
  oauthProtectedResource: boolean | null;
  /** Whether the origin served a valid TLS/HTTPS endpoint (always true for https: URLs that respond). */
  https: boolean;
}

export interface ToolHash {
  name: string;
  toolHash: string;
}

export interface Baseline {
  slug: string;
  name: string;
  url: string;
  fetchedAt: string;
  serverVersion?: string;
  tools: McpTool[];
  toolHashes: ToolHash[];
  bundleHash: string;
  grade: Grade;
  latencyMs: number;
  /** Initialize-only round-trip (see ProbeResult.handshakeMs). */
  handshakeMs?: number;
}

export type GradeLetter = 'A+' | 'A' | 'A-' | 'B+' | 'B' | 'B-' | 'C+' | 'C' | 'C-' | 'D' | 'F';

export interface GradeBreakdown {
  protocolConformance: number; // /30
  schemaStability: number; // /35
  authGovernance: number; // /20
  availabilityLatency: number; // /15
}

export interface Grade {
  letter: GradeLetter;
  score: number; // 0-100
  breakdown: GradeBreakdown;
  notes: string[];
}

export type DriftTier =
  | 'COSMETIC_DOCS'
  | 'SCHEMA_UPDATE'
  | 'PERMISSION_OR_SCOPE_SHIFT'
  | 'HIGH_PRIORITY_DIRECTIVE_DRIFT';

export interface ToolChange {
  tool: string;
  kind: 'added' | 'removed' | 'inputSchema' | 'description' | 'annotations';
  detail: string;
}

export interface DiffResult {
  tier: DriftTier;
  summary: string;
  changes: ToolChange[];
  /** Structured signals that drove the classification (auditable, not regex-only). */
  signals: string[];
  oldBundleHash: string;
  newBundleHash: string;
}
