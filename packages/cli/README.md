# mcp-lock — CLI (working, staged for public repo)

Pin exact SHA-256 hashes of MCP server tool schemas in `mcp-lock.json` and
verify them in CI. Companion CLI for the
[OmniLertLab MCP Trust Ledger](https://omnilert-mcp-ledger.pages.dev).

**Status:** implemented and tested end-to-end against the LIVE Ledger API
(2026-12-02). The public repo `omnilertlab/mcp-lock` is **staged** at
`staged/mcp-lock/` in this workspace — it is NOT created on GitHub yet
(the GitHub App cannot create repos under a personal account; Yuto's single
approval/click is needed — see `staged/mcp-lock/` + the Phase 2 report).

## Commands

```bash
mcp-lock init              # scan IDE configs (Claude Code, Cursor, Windsurf, VS Code, Claude Desktop), write mcp-lock.json
mcp-lock verify            # CI: live schemas vs pinned hashes; non-zero exit on drift
mcp-lock update <server>   # refresh a pinned hash after reviewing the diff
```

`init` scans, in order: `.mcp.json` (Claude Code project / generic),
`.cursor/mcp.json` + `~/.cursor/mcp.json` (Cursor), `.vscode/mcp.json` +
`~/.config/Code/User/mcp.json` (VS Code, `servers` or `mcpServers` key),
`~/.claude.json` (Claude Code user), `~/.codeium/windsurf/mcp_config.json`
(Windsurf), Claude Desktop config. Each pinned line names its source config.

Flags: `--config <path>`, `--lockfile <path>`, `--api <url>`,
`--live` (probe servers directly, read-only), `--strict` (fail on unindexed servers).

## How it verifies

- **Default (API mode):** compares pinned `bundleHash` against the hash pinned
  by the Trust Ledger. No probing of third-party servers.
- **`--live`:** read-only handshake (`initialize` → `notifications/initialized`
  → `tools/list`, 10 s timeout, never `tools/call`) + the same deterministic
  canonicalizer as the Ledger (`packages/verifier/`).
- Unknown (not yet indexed) servers warn but do not fail `verify` unless `--strict`.

## Tests (verified 2026-12-02)

- `npm run typecheck` — clean (`tsc --noEmit`).
- `npm test` — `test/e2e.sh`, **18/18 assertions passed** against the live API:
  init pins the 3 real own-server bundle hashes, verify exit 0, tampered hash
  → exit 1 + DRIFT, update restores + verify exit 0, `verify --live` exit 0,
  `--strict` fails on unknown, plus IDE discovery: Claude Code
  (`~/.claude.json`), Windsurf (`~/.codeium/windsurf/mcp_config.json`),
  Cursor user (`~/.cursor/mcp.json`), VS Code user (`~/.config/Code/User/mcp.json`,
  `servers` key) — each pinned from its own fixture home, with the source
  config named per server.
- Verifier: Vitest **38/38** (`packages/verifier/`).

## Build

```bash
npm install && npm run build   # esbuild → dist/index.js (single-file bundle, Node ≥ 22)
```

`dist/index.js` is committed deliberately in the staged repo — the GitHub
Action (`action.yml`, composite) runs it directly.

## Example mcp-lock.json (real hashes, live)

```json
{
  "version": 1,
  "generatedAt": "2026-12-02T09:24:32Z",
  "servers": {
    "omnilertlab/compliance-api": {
      "url": "https://omnilert-compliance-api.yazduniaca.workers.dev/mcp",
      "bundleHash": "91104e9d34f36389575b9ed062fd164492cf2214105c6e97e31060e7faf76e97",
      "grade": "A (90)",
      "tools": {
        "screen_sanctions": "e44193a3dbfe…",
        "validate_eu_vat": "dd29d0fb8e1e…",
        "validate_iban": "c53beac43d48…"
      }
    }
  }
}
```

Full sample (3 own servers): `staged/mcp-lock/mcp-lock.json`.
Dossiers: https://omnilert-mcp-ledger.pages.dev/server/omnilertlab-compliance-api
