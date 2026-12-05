# mcp-lock

[![MCP Trust Ledger](https://omnilert-mcp-ledger-api.yazduniaca.workers.dev/v1/badge/omnilertlab-compliance-api.svg)](https://omnilert-mcp-ledger.pages.dev/server/omnilertlab-compliance-api)

Pin exact SHA-256 hashes of MCP server tool schemas in `mcp-lock.json` and
verify them in CI — so an unannounced tool change on a server your agents
connect to fails the build instead of silently changing what your AI can do.

Companion CLI for the [OmniLertLab MCP Trust Ledger](https://omnilert-mcp-ledger.pages.dev),
which continuously verifies public MCP servers for protocol conformance,
deterministic schema integrity, and unannounced specification drift.

## Install

```bash
npm install -g @omnilertlab/mcp-lock   # installs the `mcp-lock` command
# or run without installing:
npx @omnilertlab/mcp-lock verify
```

Requires Node.js ≥ 22. (Until the first publish lands, the same commands work
from a checkout: `node packages/cli/dist/index.js …`.)

## Quick start

```bash
npx @omnilertlab/mcp-lock init      # scan .mcp.json / Cursor / VS Code / Claude configs, write mcp-lock.json
npx @omnilertlab/mcp-lock verify    # CI check: live schemas vs pinned hashes (exit 1 on drift)
npx @omnilertlab/mcp-lock update <server>  # refresh a pinned hash after reviewing the diff
```

With a global install the same commands are `mcp-lock init`,
`mcp-lock verify`, `mcp-lock update <server>`.

Useful flags: `--live` (probe servers directly, read-only, instead of the
Ledger API), `--strict` (fail on servers not yet indexed in the Ledger),
`--config <path>`, `--lockfile <path>`, `--api <url>`, `--out <path>`.

## Example `mcp-lock.json`

```json
{
  "version": 1,
  "generatedAt": "2026-12-02T09:24:32Z",
  "ledgerApi": "https://omnilert-mcp-ledger-api.yazduniaca.workers.dev",
  "servers": {
    "omnilertlab/compliance-api": {
      "url": "https://omnilert-compliance-api.yazduniaca.workers.dev/mcp",
      "bundleHash": "91104e9d34f36389575b9ed062fd164492cf2214105c6e97e31060e7faf76e97",
      "grade": "A (90)",
      "tools": {
        "screen_sanctions": "e44193a3dbfe22e1c7256f9c943ceff48c6a8b7d60f2d9475eb2c1d76480a0f7",
        "validate_eu_vat": "dd29d0fb8e1e64adabb3bf0aae6d8f2dc3a17083b9874aa1807cc68ad25e701a",
        "validate_iban": "c53beac43d480456339ad24f75aa892c9859411111fcb287aefbd7c4be68f5e0"
      }
    }
  }
}
```

(Hashes above are real, from the live Ledger. The full sample with our three
Edge MCP servers is [`mcp-lock.json`](./mcp-lock.json) in this repo.)

## GitHub Action

```yaml
jobs:
  verify-mcp:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: omnilertlab/mcp-lock@v1
        with:
          lockfile: mcp-lock.json
          # live: 'true'    # probe servers live instead of the Ledger API
          # strict: 'true'  # fail on servers not yet indexed in the Ledger
```

The Action runs the committed `packages/cli/dist/index.js` bundle directly —
no npm install needed. (npm releases are published by
`.github/workflows/publish.yml` on `v*` tags, once the `NPM_TOKEN` repository
secret is set.)

## How verification works

- **Default (API mode):** compares your pinned `bundleHash` against the hash
  pinned by the Trust Ledger (`POST /v1/verify-lockfile` semantics, one fast
  edge call per server). No probing of third-party servers.
- **`--live`:** probes each server directly with a read-only handshake
  (`initialize` → `notifications/initialized` → `tools/list`, 10 s timeout,
  never `tools/call`) and hashes the live schemas with the same deterministic
  canonicalizer as the Ledger.
- **Grading:** every dossier links to the server's public page, e.g.
  [omnilertlab/compliance-api — A (90)](https://omnilert-mcp-ledger.pages.dev/server/omnilertlab-compliance-api).
- **Unknown servers** (not indexed yet) warn but do not fail `verify` unless
  `--strict` is passed.

## Commands

| Command | What it does |
|---|---|
| `mcp-lock init [--config <path>] [--api <url>] [--out <path>]` | Scan configs, write `mcp-lock.json` |
| `mcp-lock verify [--lockfile <path>] [--api <url>] [--live] [--strict]` | Exit 0 = all pass, 1 = drift (or unknown with `--strict`), 2 = usage error |
| `mcp-lock update <server> [--lockfile <path>] [--api <url>] [--live]` | Refresh one pinned hash after review |

## Repo layout

```
mcp-lock/
├── .github/workflows/publish.yml  # publish @omnilertlab/mcp-lock to npm on v* tags
├── action.yml            # reusable GitHub Action (composite)
├── LICENSE               # MIT
├── mcp-lock.json         # sample lockfile (our 3 Edge MCP servers, real hashes)
├── packages/
│   ├── cli/              # @omnilertlab/mcp-lock CLI (src/index.ts, test/e2e.sh)
│   └── verifier/         # deterministic hashing, probe, semantic diff, grading (Vitest 27/27)
```

`packages/cli/dist/index.js` is committed deliberately — the GitHub Action runs
it directly, so the bundle must exist in the repo. Rebuild with
`npm run build` (esbuild, Node ≥ 22).

## Trust Ledger API

- Directory: https://omnilert-mcp-ledger.pages.dev
- API: https://omnilert-mcp-ledger-api.yazduniaca.workers.dev (`/v1/server/:slug`,
  `/v1/verify-lockfile`, `/v1/badge/:slug.svg`, `/v1/changes/recent`, `/rss.xml`,
  `/mcp`, `/openapi.json`, `/health`)
- Verifier: read-only, polite (10 s timeout, 1 in-flight probe per host).

## License

MIT — OmniLertLab. Support: omnilertlab@gmail.com.
