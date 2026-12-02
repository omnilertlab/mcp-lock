# @omnilertlab/mcp-verifier

Polite, read-only verification engine for the OmniLertLab MCP Trust Ledger.
Runs in the VM at $0 compute cost; the Cloudflare Worker only serves cached
results. Never executes `tools/call` on third-party servers.

## What it does

- **Polite probe** (`src/probe.ts`): Streamable HTTP handshake only —
  `initialize` → `notifications/initialized` → `tools/list`. 10s timeouts,
  `User-Agent: OmniLert-MCPLedger/1.0 (+https://github.com/omnilertlab/mcp-lock)`,
  parses both plain JSON and SSE `data:` frames, checks
  `/.well-known/oauth-protected-resource`.
- **Deterministic hashing** (`src/canonical.ts`, `src/hash.ts`): recursive
  key-sorted canonical JSON → SHA-256 per-tool hash; bundle hash is the
  SHA-256 of the name-sorted `{name, toolHash}` list (Merkle-style).
  Reordered keys or reordered `tools/list` entries never change a hash.
- **Semantic drift classifier** (`src/diff.ts`): exactly four tiers —
  `COSMETIC_DOCS`, `SCHEMA_UPDATE`, `PERMISSION_OR_SCOPE_SHIFT`,
  `HIGH_PRIORITY_DIRECTIVE_DRIFT`. Structured comparison (added/removed
  tools, canonical inputSchema diff, sentence-level imperative analysis,
  new URL / credential-path detection, auth-metadata changes), not noisy
  keyword regex alone. Highest-severity signal wins.
- **Transparent grading** (`src/grade.ts`): A+ to F, 100 points —
  Protocol Conformance 30, Schema Stability & Integrity 35, Auth &
  Governance Hygiene 20, Availability & Latency 15. Every point is
  derived from the live probe; the only placeholder is 3/15 availability
  points for 30-day uptime until 30 days of history exist (stated in the
  grade notes, never hidden).

## Grading rubric

| Area | Points | How earned |
|---|---|---|
| Valid JSON-RPC 2.0 initialize + tools/list | 10 | handshake `ok` |
| Clean 202/200 on notifications/initialized | 5 | `notificationsAcked` |
| HTTPS/TLS endpoint | 5 | `https://` URL |
| Valid JSON Schema in every tool inputSchema | 10 | proportional |
| Deterministic, parseable schema (clean baseline) | 10 | handshake `ok` |
| No directive/credential anomalies in descriptions | 15 | sentence-level analysis |
| No silent high-priority drift events on record | 10 | history count |
| OAuth protected-resource metadata present | 8 | `/.well-known/oauth-protected-resource` |
| Public documentation URL | 6 | registry `websiteUrl` |
| Source repository link discoverable | 6 | github/gitlab host |
| Handshake succeeded | 8 | `ok` |
| Latency < 1s / < 3s | 4 / 2 | measured |
| Rolling 30-day uptime | 3 | placeholder until history exists |

Letter bands: A+ ≥95, A ≥90, A- ≥85, B+ ≥80, B ≥75, B- ≥70, C+ ≥65,
C ≥60, C- ≥55, D ≥45, F <45.

## Drift classifier heuristics

1. Added/removed tool, inputSchema change, or annotation change →
   `SCHEMA_UPDATE`.
2. New external URL in a description or inputSchema, or OAuth metadata
   change → `PERMISSION_OR_SCOPE_SHIFT`.
3. Imperative sentence (starts with ignore/disregard/override/exfiltrate/
   reveal/…) targeting prior instructions, system prompt, safety, or
   credentials — or any new credential/local-env reference
   (`~/.aws`, `.env`, `/etc/passwd`, `process.env`, `*_KEY`/`*_TOKEN`) →
   `HIGH_PRIORITY_DIRECTIVE_DRIFT`.
4. Anything else (wording, typo fixes, whitespace) → `COSMETIC_DOCS`.

Non-imperative prose that merely mentions "instructions" (e.g. "See the
usage instructions in the README") stays cosmetic — calibrated by fixtures
in `tests/diff.test.ts`.

## Run

```bash
npm install
npm test        # Vitest unit + regression suite
npm run build   # tsc -> dist/
```
