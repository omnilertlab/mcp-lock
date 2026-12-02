#!/usr/bin/env node

// src/index.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// ../verifier/src/canonical.ts
import { createHash } from "node:crypto";
function canonicalize(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return "[" + value.map((v) => canonicalize(v)).join(",") + "]";
  }
  const obj = value;
  const keys = Object.keys(obj).filter((k) => obj[k] !== void 0).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(obj[k])).join(",") + "}";
}
function sha256Hex(input) {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

// ../verifier/src/hash.ts
function hashTool(tool) {
  return sha256Hex(canonicalize(tool));
}
function hashTools(tools) {
  return tools.map((t) => ({ name: t.name, toolHash: hashTool(t) })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
function bundleHash(toolHashes) {
  return sha256Hex(canonicalize(toolHashes));
}

// ../verifier/src/probe.ts
var LEDGER_USER_AGENT = "OmniLert-MCPLedger/1.0 (+https://github.com/omnilertlab/mcp-lock)";
var PROBE_TIMEOUT_MS = 1e4;
var PROTOCOL_VERSION = "2025-06-18";
function parseStreamableBody(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  let last = null;
  for (const line of trimmed.split("\n")) {
    const m = line.match(/^data:\s*(.*)$/);
    if (!m) continue;
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && typeof parsed === "object") last = parsed;
    } catch {
    }
  }
  return last;
}
async function postJsonRpc(url, body, sessionId) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": LEDGER_USER_AGENT
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
  });
  const text = await res.text();
  const sid = res.headers.get("mcp-session-id") ?? res.headers.get("Mcp-Session-Id") ?? void 0;
  return { status: res.status, text, sessionId: sid };
}
async function checkOAuthProtectedResource(url) {
  try {
    const origin = new URL(url).origin;
    const res = await fetch(`${origin}/.well-known/oauth-protected-resource`, {
      method: "GET",
      headers: { "User-Agent": LEDGER_USER_AGENT },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    });
    if (res.status === 200) {
      try {
        const body = await res.json();
        return typeof body.resource === "string";
      } catch {
        return false;
      }
    }
    return false;
  } catch {
    return null;
  }
}
async function probeServer(url) {
  const started = Date.now();
  const fetchedAt = (/* @__PURE__ */ new Date()).toISOString();
  const https = url.startsWith("https://");
  const base = {
    url,
    fetchedAt,
    ok: false,
    latencyMs: 0,
    tools: [],
    notificationsAcked: false,
    oauthProtectedResource: null,
    https
  };
  let sessionId;
  try {
    const init2 = await postJsonRpc(url, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "OmniLert-MCPLedger", version: "1.0.0" }
      }
    });
    sessionId = init2.sessionId;
    base.httpStatus = init2.status;
    const initRpc = parseStreamableBody(init2.text);
    if (init2.status < 200 || init2.status >= 300 || !initRpc) {
      base.transportError = `initialize HTTP ${init2.status} (no parseable JSON-RPC body)`;
      base.latencyMs = Date.now() - started;
      return base;
    }
    if (initRpc.error) {
      base.error = { code: initRpc.error.code, message: initRpc.error.message };
      base.latencyMs = Date.now() - started;
      return base;
    }
    if (initRpc.jsonrpc !== "2.0" || typeof initRpc.result !== "object") {
      base.transportError = "initialize response is not valid JSON-RPC 2.0";
      base.latencyMs = Date.now() - started;
      return base;
    }
    const result = initRpc.result;
    base.protocolVersion = typeof result.protocolVersion === "string" ? result.protocolVersion : void 0;
    const info = result.serverInfo;
    if (info && typeof info.name === "string") {
      base.serverInfo = {
        name: info.name,
        version: typeof info.version === "string" ? info.version : void 0,
        title: typeof info.title === "string" ? info.title : void 0
      };
    }
    if (typeof result.instructions === "string") base.serverInstructions = result.instructions;
    try {
      const notif = await postJsonRpc(
        url,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        sessionId
      );
      base.notificationsAcked = notif.status === 202 || notif.status === 200;
    } catch {
      base.notificationsAcked = false;
    }
    const toolsRes = await postJsonRpc(
      url,
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      sessionId
    );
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
      base.transportError = "tools/list result has no tools array";
      base.latencyMs = Date.now() - started;
      return base;
    }
    base.tools = tools.filter((t) => t && typeof t.name === "string");
    base.ok = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    base.transportError = msg.length > 300 ? msg.slice(0, 300) : msg;
  }
  base.oauthProtectedResource = await checkOAuthProtectedResource(url);
  base.latencyMs = Date.now() - started;
  return base;
}

// src/index.ts
var VERSION = "0.2.0";
var DEFAULT_API = "https://omnilert-mcp-ledger-api.yazduniaca.workers.dev";
var DEFAULT_PAGES = "https://omnilert-mcp-ledger.pages.dev";
var [cmd, ...rest] = process.argv.slice(2);
function usage() {
  console.log(`mcp-lock ${VERSION} \u2014 OmniLertLab MCP Trust Ledger
Usage:
  mcp-lock init [--config <path>] [--api <url>] [--out <path>]
  mcp-lock verify [--lockfile <path>] [--api <url>] [--live] [--strict]
  mcp-lock update <server> [--lockfile <path>] [--api <url>] [--live]

Ledger API: ${DEFAULT_API}
Directory:  ${DEFAULT_PAGES}`);
}
function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : void 0;
}
function hasFlag(args, name) {
  return args.includes(name);
}
function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
function dossierUrl(slug) {
  return `${DEFAULT_PAGES}/server/${slug}`;
}
function fail(msg, code = 2) {
  console.error(`mcp-lock: ${msg}`);
  process.exit(code);
}
async function fetchJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": LEDGER_USER_AGENT } });
  if (!res.ok) throw new Error(`Ledger API ${res.status} for ${url}`);
  return res.json();
}
async function loadIndex(api) {
  const data = await fetchJson(`${api}/v1/servers?limit=100`);
  const byUrl = /* @__PURE__ */ new Map();
  const bySlug = /* @__PURE__ */ new Map();
  for (const s of data.servers ?? []) {
    byUrl.set(s.url.replace(/\/$/, ""), s);
    bySlug.set(s.slug, s);
  }
  return { byUrl, bySlug };
}
async function lookupServer(api, index, name, url) {
  const byUrl = index.byUrl.get(url.replace(/\/$/, ""));
  if (byUrl) return byUrl;
  const slug = slugify(name);
  const bySlug = index.bySlug.get(slug);
  if (bySlug) return bySlug;
  try {
    const data = await fetchJson(`${api}/v1/server/${slug}`);
    if (!data.error) return data;
  } catch {
  }
  return null;
}
function discoverConfigs(explicit) {
  const candidates = explicit ? [explicit] : [
    ".mcp.json",
    ".cursor/mcp.json",
    ".vscode/mcp.json",
    join(homedir(), ".config", "Claude", "claude_desktop_config.json"),
    join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json")
  ];
  const found = [];
  const seen = /* @__PURE__ */ new Set();
  for (const path of candidates) {
    const abs = resolve(path);
    if (!existsSync(abs)) continue;
    let cfg;
    try {
      cfg = JSON.parse(readFileSync(abs, "utf8"));
    } catch (err) {
      console.error(`warning: could not parse ${path}: ${err.message}`);
      continue;
    }
    const servers = cfg.mcpServers ?? cfg.servers ?? {};
    for (const [name, s] of Object.entries(servers)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const url = typeof s.url === "string" ? s.url : void 0;
      const command = typeof s.command === "string" ? s.command : void 0;
      found.push({ name, url, command, source: path });
    }
  }
  return found;
}
async function init(args) {
  const api = flag(args, "--api") ?? DEFAULT_API;
  const out = flag(args, "--out") ?? "mcp-lock.json";
  const configs = discoverConfigs(flag(args, "--config"));
  if (configs.length === 0) {
    fail("no MCP servers found \u2014 no .mcp.json, .cursor/mcp.json, .vscode/mcp.json, or Claude Desktop config in scope. Pass --config <path>.");
  }
  console.log(`mcp-lock init: ${configs.length} server(s) from config, Ledger API ${api}`);
  let index;
  try {
    index = await loadIndex(api);
  } catch (err) {
    fail(`could not reach the Ledger API (${err.message}). Check --api or your network.`);
  }
  const lockfile = {
    version: 1,
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    ledgerApi: api,
    servers: {}
  };
  let pinned = 0;
  let unknown = 0;
  let skippedLocal = 0;
  for (const s of configs) {
    if (!s.url) {
      console.log(`  - ${s.name}: local command (${s.command ?? "?"}) \u2014 not pinned (local servers are not graded).`);
      skippedLocal++;
      continue;
    }
    const hit = await lookupServer(api, index, s.name, s.url);
    if (hit) {
      const full = hit.tools ? hit : await fetchJson(`${api}/v1/server/${hit.slug}`);
      lockfile.servers[s.name] = {
        url: s.url,
        bundleHash: full.bundleHash,
        grade: `${full.grade.letter} (${full.grade.score})`,
        tools: Object.fromEntries(full.tools.map((t) => [t.name, t.toolHash]))
      };
      pinned++;
      console.log(`  + ${s.name}: ${full.grade.letter} (${full.grade.score}) \xB7 ${full.toolCount} tools \xB7 bundle ${full.bundleHash.slice(0, 16)}\u2026 \xB7 ${dossierUrl(full.slug)}`);
    } else {
      console.log(`  ? ${s.name}: not indexed in the Ledger yet \u2014 probing live (read-only)\u2026`);
      const probe = await probeServer(s.url);
      if (!probe.ok) {
        console.log(`    ! probe failed (${probe.transportError ?? probe.error?.message ?? "unknown"}) \u2014 skipped, not pinned.`);
        unknown++;
        continue;
      }
      const toolHashes = hashTools(probe.tools);
      lockfile.servers[s.name] = {
        url: s.url,
        bundleHash: bundleHash(toolHashes),
        tools: Object.fromEntries(toolHashes.map((t) => [t.name, t.toolHash]))
      };
      pinned++;
      console.log(`    + pinned from live probe: ${probe.tools.length} tools \xB7 bundle ${lockfile.servers[s.name].bundleHash.slice(0, 16)}\u2026 (ungraded \u2014 not indexed yet)`);
    }
  }
  writeFileSync(out, JSON.stringify(lockfile, null, 2) + "\n");
  console.log(`
Wrote ${out}: ${pinned} pinned, ${unknown} unpinned (unreachable/unindexed), ${skippedLocal} local skipped.`);
  console.log("Verify any time: mcp-lock verify");
}
function readLockfile(path) {
  if (!existsSync(path)) fail(`lockfile not found: ${path} (run 'mcp-lock init' first).`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    fail(`could not parse ${path}: ${err.message}`);
  }
  if (!parsed.servers || typeof parsed.servers !== "object") fail(`${path} has no "servers" map.`);
  return parsed;
}
async function verify(args) {
  const lockPath = flag(args, "--lockfile") ?? "mcp-lock.json";
  const api = flag(args, "--api") ?? DEFAULT_API;
  const live = hasFlag(args, "--live");
  const strict = hasFlag(args, "--strict");
  const lockfile = readLockfile(lockPath);
  const names = Object.keys(lockfile.servers);
  if (names.length === 0) fail(`${lockPath} has no servers pinned.`);
  console.log(`mcp-lock verify: ${names.length} server(s) from ${lockPath} (${live ? "live probes" : `Ledger API ${api}`})`);
  let index;
  if (!live) {
    try {
      index = await loadIndex(api);
    } catch (err) {
      fail(`could not reach the Ledger API (${err.message}). Retry, or use --live.`);
    }
  }
  let drift = 0;
  let unknown = 0;
  for (const name of names) {
    const pinned = lockfile.servers[name];
    const slug = slugify(name);
    let liveHash = null;
    let grade;
    let status = "unknown";
    let note = "";
    if (live) {
      const probe = await probeServer(pinned.url);
      if (!probe.ok) {
        status = "error";
        note = probe.transportError ?? probe.error?.message ?? "probe failed";
      } else {
        liveHash = bundleHash(hashTools(probe.tools));
        status = liveHash.toLowerCase() === pinned.bundleHash.toLowerCase() ? "pass" : "drift";
      }
    } else {
      const hit = await lookupServer(api, index, name, pinned.url);
      if (hit) {
        liveHash = hit.bundleHash;
        grade = `${hit.grade.letter} (${hit.grade.score})`;
        status = liveHash.toLowerCase() === pinned.bundleHash.toLowerCase() ? "pass" : "drift";
      }
    }
    if (status === "pass") {
      console.log(`  PASS  ${name}${grade ? ` \xB7 ${grade}` : ""} \xB7 bundle ${pinned.bundleHash.slice(0, 16)}\u2026 \xB7 ${dossierUrl(slug)}`);
    } else if (status === "drift") {
      drift++;
      console.log(`  DRIFT ${name}${grade ? ` \xB7 now ${grade}` : ""} \xB7 pinned ${pinned.bundleHash.slice(0, 16)}\u2026 \u2192 live ${String(liveHash).slice(0, 16)}\u2026 \xB7 ${dossierUrl(slug)}`);
      console.log(`        Review the diff, then run: mcp-lock update ${name}`);
    } else if (status === "unknown") {
      unknown++;
      console.log(`  UNKNOWN ${name} \u2014 not indexed in the Trust Ledger yet, cannot verify. \xB7 ${dossierUrl(slug)}`);
    } else {
      unknown++;
      console.log(`  ERROR ${name} \u2014 ${note}`);
    }
  }
  if (drift > 0) {
    console.log(`
FAIL: ${drift} server(s) drifted from the pinned lockfile. Review each diff before running 'mcp-lock update'.`);
    process.exit(1);
  }
  if (unknown > 0 && strict) {
    console.log(`
FAIL (--strict): ${unknown} server(s) could not be verified.`);
    process.exit(1);
  }
  console.log(`
OK: ${names.length - unknown} passed, ${unknown} unknown (not failing).`);
}
async function update(args) {
  const target = args.find((a) => !a.startsWith("--") && a !== flag(args, "--lockfile") && a !== flag(args, "--api"));
  if (!target) fail("usage: mcp-lock update <server> [--lockfile <path>] [--api <url>] [--live]");
  const lockPath = flag(args, "--lockfile") ?? "mcp-lock.json";
  const api = flag(args, "--api") ?? DEFAULT_API;
  const live = hasFlag(args, "--live");
  const lockfile = readLockfile(lockPath);
  const pinned = lockfile.servers[target];
  if (!pinned) fail(`server "${target}" is not in ${lockPath}. Pinned servers: ${Object.keys(lockfile.servers).join(", ") || "(none)"}.`);
  const slug = slugify(target);
  let freshHash;
  let grade;
  if (live) {
    const probe = await probeServer(pinned.url);
    if (!probe.ok) fail(`live probe failed for ${target}: ${probe.transportError ?? probe.error?.message ?? "unknown"}`);
    freshHash = bundleHash(hashTools(probe.tools));
  } else {
    const index = await loadIndex(api);
    const hit = await lookupServer(api, index, target, pinned.url);
    if (!hit) fail(`${target} is not indexed in the Trust Ledger yet \u2014 cannot update from the API. Try --live (read-only probe).`);
    freshHash = hit.bundleHash;
    grade = `${hit.grade.letter} (${hit.grade.score})`;
    const full = hit.tools ? hit : await fetchJson(`${api}/v1/server/${hit.slug}`);
    lockfile.servers[target].tools = Object.fromEntries(full.tools.map((t) => [t.name, t.toolHash]));
  }
  if (freshHash.toLowerCase() === pinned.bundleHash.toLowerCase()) {
    console.log(`${target}: already up to date (bundle ${freshHash.slice(0, 16)}\u2026). No change written.`);
    return;
  }
  console.log(`${target}: ${pinned.bundleHash.slice(0, 16)}\u2026 \u2192 ${freshHash.slice(0, 16)}\u2026${grade ? ` \xB7 grade now ${grade}` : ""}`);
  console.log(`Dossier (review the change timeline first): ${dossierUrl(slug)}`);
  lockfile.servers[target].bundleHash = freshHash;
  if (grade) lockfile.servers[target].grade = grade;
  lockfile.generatedAt = (/* @__PURE__ */ new Date()).toISOString();
  writeFileSync(lockPath, JSON.stringify(lockfile, null, 2) + "\n");
  console.log(`Updated ${lockPath}. Run 'mcp-lock verify' to confirm a clean pass.`);
}
async function main() {
  switch (cmd) {
    case "init":
      await init(rest);
      break;
    case "verify":
      await verify(rest);
      break;
    case "update":
      await update(rest);
      break;
    case "--help":
    case "-h":
    case void 0:
      usage();
      process.exit(cmd ? 2 : 0);
      break;
    default:
      usage();
      process.exit(2);
  }
}
main().catch((err) => {
  console.error(`mcp-lock: ${err.message}`);
  process.exit(2);
});
