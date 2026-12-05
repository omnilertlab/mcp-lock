#!/usr/bin/env node
/**
 * mcp-lock CLI — pin exact SHA-256 hashes of MCP server tool schemas in
 * mcp-lock.json and verify them in CI. Companion CLI for the OmniLertLab
 * MCP Trust Ledger (https://omnilert-mcp-ledger.pages.dev).
 *
 * Commands:
 *   mcp-lock init [--config <path>] [--api <url>] [--out <path>]
 *     Scan IDE MCP configs — .mcp.json (Claude Code project), .cursor/mcp.json
 *     + ~/.cursor/mcp.json (Cursor), .vscode/mcp.json + ~/.config/Code/User/mcp.json
 *     (VS Code), ~/.claude.json (Claude Code user), ~/.codeium/windsurf/mcp_config.json
 *     (Windsurf), Claude Desktop — look up each remote server in the Ledger
 *     API (falling back to a live read-only probe), and write a deterministic
 *     mcp-lock.json pinning exact SHA-256 tool hashes.
 *   mcp-lock verify [--lockfile <path>] [--api <url>] [--live] [--strict]
 *     Compare pinned hashes against the Ledger API (default) or live probes
 *     (--live). Exit 0 = all pass, 1 = drift found (or unknown server with
 *     --strict), 2 = usage / lockfile error. Unknown (not yet indexed)
 *     servers warn but do not fail unless --strict.
 *   mcp-lock update <server> [--lockfile <path>] [--api <url>] [--live]
 *     Refresh one server's pinned hash after reviewing the change.
 *
 * Every output links to the server's public dossier on the Trust Ledger.
 * Verification is read-only: initialize + tools/list only, never tools/call
 * on third-party servers.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  probeServer,
  hashTools,
  bundleHash,
  LEDGER_USER_AGENT,
} from '../../verifier/src/index.js';
import type { Baseline } from '../../verifier/src/index.js';

const VERSION = '0.2.0';
const DEFAULT_API = 'https://omnilert-mcp-ledger-api.yazduniaca.workers.dev';
const DEFAULT_PAGES = 'https://omnilert-mcp-ledger.pages.dev';

const [cmd, ...rest] = process.argv.slice(2);

function usage(): void {
  console.log(`mcp-lock ${VERSION} — OmniLertLab MCP Trust Ledger
Usage:
  mcp-lock init [--config <path>] [--api <url>] [--out <path>]
  mcp-lock verify [--lockfile <path>] [--api <url>] [--live] [--strict]
  mcp-lock update <server> [--lockfile <path>] [--api <url>] [--live]

Ledger API: ${DEFAULT_API}
Directory:  ${DEFAULT_PAGES}`);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function dossierUrl(slug: string): string {
  return `${DEFAULT_PAGES}/server/${slug}`;
}

function fail(msg: string, code = 2): never {
  console.error(`mcp-lock: ${msg}`);
  process.exit(code);
}

interface ApiServer {
  slug: string;
  name: string;
  url: string;
  grade: { letter: string; score: number };
  bundleHash: string;
  tools: Array<{ name: string; toolHash: string }>;
  toolCount: number;
}

interface LockfileServer {
  url: string;
  bundleHash: string;
  grade?: string;
  tools?: Record<string, string>;
}

interface Lockfile {
  version: 1;
  generatedAt: string;
  ledgerApi: string;
  servers: Record<string, LockfileServer>;
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { 'User-Agent': LEDGER_USER_AGENT } });
  if (!res.ok) throw new Error(`Ledger API ${res.status} for ${url}`);
  return res.json() as Promise<unknown>;
}

/** Fetch the indexed-server list once; match config servers by URL, else by slugified name. */
async function loadIndex(api: string): Promise<{ byUrl: Map<string, ApiServer>; bySlug: Map<string, ApiServer> }> {
  const data = (await fetchJson(`${api}/v1/servers?limit=100`)) as { servers: ApiServer[] };
  const byUrl = new Map<string, ApiServer>();
  const bySlug = new Map<string, ApiServer>();
  for (const s of data.servers ?? []) {
    byUrl.set(s.url.replace(/\/$/, ''), s);
    bySlug.set(s.slug, s);
  }
  return { byUrl, bySlug };
}

async function lookupServer(api: string, index: Awaited<ReturnType<typeof loadIndex>>, name: string, url: string): Promise<ApiServer | null> {
  const byUrl = index.byUrl.get(url.replace(/\/$/, ''));
  if (byUrl) return byUrl;
  const slug = slugify(name);
  const bySlug = index.bySlug.get(slug);
  if (bySlug) return bySlug;
  try {
    const data = (await fetchJson(`${api}/v1/server/${slug}`)) as ApiServer & { error?: string };
    if (!data.error) return data;
  } catch {
    // not indexed (or API hiccup) — caller reports it as unknown
  }
  return null;
}

interface ConfigServer {
  name: string;
  url?: string;
  command?: string;
  source: string;
}

function discoverConfigs(explicit?: string): ConfigServer[] {
  const candidates = explicit
    ? [explicit]
    : [
        '.mcp.json', // Claude Code project / generic
        '.cursor/mcp.json', // Cursor project
        join(homedir(), '.cursor', 'mcp.json'), // Cursor user-level
        '.vscode/mcp.json', // VS Code workspace
        join(homedir(), '.config', 'Code', 'User', 'mcp.json'), // VS Code user-level
        join(homedir(), '.claude.json'), // Claude Code user-level
        join(homedir(), '.codeium', 'windsurf', 'mcp_config.json'), // Windsurf
        join(homedir(), '.config', 'Claude', 'claude_desktop_config.json'), // Claude Desktop
        join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
      ];
  const found: ConfigServer[] = [];
  const seen = new Set<string>();
  for (const path of candidates) {
    const abs = resolve(path);
    if (!existsSync(abs)) continue;
    let cfg: Record<string, unknown>;
    try {
      cfg = JSON.parse(readFileSync(abs, 'utf8')) as Record<string, unknown>;
    } catch (err) {
      console.error(`warning: could not parse ${path}: ${(err as Error).message}`);
      continue;
    }
    const servers = (cfg.mcpServers ?? cfg.servers ?? {}) as Record<string, Record<string, unknown>>;
    for (const [name, s] of Object.entries(servers)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const url = typeof s.url === 'string' ? s.url : undefined;
      const command = typeof s.command === 'string' ? s.command : undefined;
      found.push({ name, url, command, source: path });
    }
  }
  return found;
}

async function init(args: string[]): Promise<void> {
  const api = flag(args, '--api') ?? DEFAULT_API;
  const out = flag(args, '--out') ?? 'mcp-lock.json';
  const configs = discoverConfigs(flag(args, '--config'));
  if (configs.length === 0) {
    fail('no MCP servers found — no .mcp.json, .cursor/mcp.json, ~/.cursor/mcp.json, .vscode/mcp.json, ~/.config/Code/User/mcp.json, ~/.claude.json, ~/.codeium/windsurf/mcp_config.json, or Claude Desktop config in scope. Pass --config <path>.');
  }
  console.log(`mcp-lock init: ${configs.length} server(s) from config, Ledger API ${api}`);
  let index;
  try {
    index = await loadIndex(api);
  } catch (err) {
    fail(`could not reach the Ledger API (${(err as Error).message}). Check --api or your network.`);
  }
  const lockfile: Lockfile = {
    version: 1,
    generatedAt: new Date().toISOString(),
    ledgerApi: api,
    servers: {},
  };
  let pinned = 0;
  let unknown = 0;
  let skippedLocal = 0;
  for (const s of configs) {
    if (!s.url) {
      console.log(`  - ${s.name}: local command (${s.command ?? '?'}) — not pinned (local servers are not graded).`);
      skippedLocal++;
      continue;
    }
    const hit = await lookupServer(api, index, s.name, s.url);
    if (hit) {
      // /v1/servers list items carry no per-tool hashes — fetch the full record.
      const full = hit.tools
        ? hit
        : ((await fetchJson(`${api}/v1/server/${hit.slug}`)) as ApiServer);
      lockfile.servers[s.name] = {
        url: s.url,
        bundleHash: full.bundleHash,
        grade: `${full.grade.letter} (${full.grade.score})`,
        tools: Object.fromEntries(full.tools.map((t) => [t.name, t.toolHash])),
      };
      pinned++;
      console.log(`  + ${s.name} (from ${s.source}): ${full.grade.letter} (${full.grade.score}) · ${full.toolCount} tools · bundle ${full.bundleHash.slice(0, 16)}… · ${dossierUrl(full.slug)}`);
    } else {
      // Fall back to a live read-only probe so init still pins the server.
      console.log(`  ? ${s.name}: not indexed in the Ledger yet — probing live (read-only)…`);
      const probe = await probeServer(s.url);
      if (!probe.ok) {
        console.log(`    ! probe failed (${probe.transportError ?? probe.error?.message ?? 'unknown'}) — skipped, not pinned.`);
        unknown++;
        continue;
      }
      const toolHashes = hashTools(probe.tools);
      lockfile.servers[s.name] = {
        url: s.url,
        bundleHash: bundleHash(toolHashes),
        tools: Object.fromEntries(toolHashes.map((t) => [t.name, t.toolHash])),
      };
      pinned++;
      console.log(`    + pinned from live probe: ${probe.tools.length} tools · bundle ${lockfile.servers[s.name].bundleHash.slice(0, 16)}… (ungraded — not indexed yet)`);
    }
  }
  writeFileSync(out, JSON.stringify(lockfile, null, 2) + '\n');
  console.log(`\nWrote ${out}: ${pinned} pinned, ${unknown} unpinned (unreachable/unindexed), ${skippedLocal} local skipped.`);
  console.log('Verify any time: mcp-lock verify');
}

function readLockfile(path: string): Lockfile {
  if (!existsSync(path)) fail(`lockfile not found: ${path} (run 'mcp-lock init' first).`);
  let parsed: Lockfile;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as Lockfile;
  } catch (err) {
    fail(`could not parse ${path}: ${(err as Error).message}`);
  }
  if (!parsed.servers || typeof parsed.servers !== 'object') fail(`${path} has no "servers" map.`);
  return parsed;
}

async function verify(args: string[]): Promise<void> {
  const lockPath = flag(args, '--lockfile') ?? 'mcp-lock.json';
  const api = flag(args, '--api') ?? DEFAULT_API;
  const live = hasFlag(args, '--live');
  const strict = hasFlag(args, '--strict');
  const lockfile = readLockfile(lockPath);
  const names = Object.keys(lockfile.servers);
  if (names.length === 0) fail(`${lockPath} has no servers pinned.`);
  console.log(`mcp-lock verify: ${names.length} server(s) from ${lockPath} (${live ? 'live probes' : `Ledger API ${api}`})`);
  let index;
  if (!live) {
    try {
      index = await loadIndex(api);
    } catch (err) {
      fail(`could not reach the Ledger API (${(err as Error).message}). Retry, or use --live.`);
    }
  }
  let drift = 0;
  let unknown = 0;
  for (const name of names) {
    const pinned = lockfile.servers[name];
    const slug = slugify(name);
    let liveHash: string | null = null;
    let grade: string | undefined;
    let status: 'pass' | 'drift' | 'unknown' | 'error' = 'unknown';
    let note = '';
    if (live) {
      const probe = await probeServer(pinned.url);
      if (!probe.ok) {
        status = 'error';
        note = probe.transportError ?? probe.error?.message ?? 'probe failed';
      } else {
        liveHash = bundleHash(hashTools(probe.tools));
        status = liveHash.toLowerCase() === pinned.bundleHash.toLowerCase() ? 'pass' : 'drift';
      }
    } else {
      const hit = await lookupServer(api, index!, name, pinned.url);
      if (hit) {
        liveHash = hit.bundleHash;
        grade = `${hit.grade.letter} (${hit.grade.score})`;
        status = liveHash.toLowerCase() === pinned.bundleHash.toLowerCase() ? 'pass' : 'drift';
      }
    }
    if (status === 'pass') {
      console.log(`  PASS  ${name}${grade ? ` · ${grade}` : ''} · bundle ${pinned.bundleHash.slice(0, 16)}… · ${dossierUrl(slug)}`);
    } else if (status === 'drift') {
      drift++;
      console.log(`  DRIFT ${name}${grade ? ` · now ${grade}` : ''} · pinned ${pinned.bundleHash.slice(0, 16)}… → live ${String(liveHash).slice(0, 16)}… · ${dossierUrl(slug)}`);
      console.log(`        Review the diff, then run: mcp-lock update ${name}`);
    } else if (status === 'unknown') {
      unknown++;
      console.log(`  UNKNOWN ${name} — not indexed in the Trust Ledger yet, cannot verify. · ${dossierUrl(slug)}`);
    } else {
      unknown++;
      console.log(`  ERROR ${name} — ${note}`);
    }
  }
  if (drift > 0) {
    console.log(`\nFAIL: ${drift} server(s) drifted from the pinned lockfile. Review each diff before running 'mcp-lock update'.`);
    process.exit(1);
  }
  if (unknown > 0 && strict) {
    console.log(`\nFAIL (--strict): ${unknown} server(s) could not be verified.`);
    process.exit(1);
  }
  console.log(`\nOK: ${names.length - unknown} passed, ${unknown} unknown (not failing).`);
}

async function update(args: string[]): Promise<void> {
  const target = args.find((a) => !a.startsWith('--') && a !== flag(args, '--lockfile') && a !== flag(args, '--api'));
  if (!target) fail('usage: mcp-lock update <server> [--lockfile <path>] [--api <url>] [--live]');
  const lockPath = flag(args, '--lockfile') ?? 'mcp-lock.json';
  const api = flag(args, '--api') ?? DEFAULT_API;
  const live = hasFlag(args, '--live');
  const lockfile = readLockfile(lockPath);
  const pinned = lockfile.servers[target];
  if (!pinned) fail(`server "${target}" is not in ${lockPath}. Pinned servers: ${Object.keys(lockfile.servers).join(', ') || '(none)'}.`);
  const slug = slugify(target);
  let freshHash: string;
  let grade: string | undefined;
  if (live) {
    const probe = await probeServer(pinned.url);
    if (!probe.ok) fail(`live probe failed for ${target}: ${probe.transportError ?? probe.error?.message ?? 'unknown'}`);
    freshHash = bundleHash(hashTools(probe.tools));
  } else {
    const index = await loadIndex(api);
    const hit = await lookupServer(api, index, target, pinned.url);
    if (!hit) fail(`${target} is not indexed in the Trust Ledger yet — cannot update from the API. Try --live (read-only probe).`);
    freshHash = hit.bundleHash;
    grade = `${hit.grade.letter} (${hit.grade.score})`;
    // /v1/servers list items carry no per-tool hashes — fetch the full record.
    const full = hit.tools
      ? hit
      : ((await fetchJson(`${api}/v1/server/${hit.slug}`)) as ApiServer);
    lockfile.servers[target].tools = Object.fromEntries(full.tools.map((t) => [t.name, t.toolHash]));
  }
  if (freshHash.toLowerCase() === pinned.bundleHash.toLowerCase()) {
    console.log(`${target}: already up to date (bundle ${freshHash.slice(0, 16)}…). No change written.`);
    return;
  }
  console.log(`${target}: ${pinned.bundleHash.slice(0, 16)}… → ${freshHash.slice(0, 16)}…${grade ? ` · grade now ${grade}` : ''}`);
  console.log(`Dossier (review the change timeline first): ${dossierUrl(slug)}`);
  lockfile.servers[target].bundleHash = freshHash;
  if (grade) lockfile.servers[target].grade = grade;
  lockfile.generatedAt = new Date().toISOString();
  writeFileSync(lockPath, JSON.stringify(lockfile, null, 2) + '\n');
  console.log(`Updated ${lockPath}. Run 'mcp-lock verify' to confirm a clean pass.`);
}

async function main(): Promise<void> {
  switch (cmd) {
    case 'init':
      await init(rest);
      break;
    case 'verify':
      await verify(rest);
      break;
    case 'update':
      await update(rest);
      break;
    case '--help':
    case '-h':
    case undefined:
      usage();
      process.exit(cmd ? 2 : 0);
      break;
    default:
      usage();
      process.exit(2);
  }
}

main().catch((err) => {
  console.error(`mcp-lock: ${(err as Error).message}`);
  process.exit(2);
});

// Keep the Baseline type import used (re-exported for consumers).
export type { Baseline };
