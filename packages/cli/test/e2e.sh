#!/usr/bin/env bash
# mcp-lock end-to-end test — runs the CLI against the LIVE Ledger API
# (https://omnilert-mcp-ledger-api.yazduniaca.workers.dev) and live probes
# of our own 3 Edge MCP servers. Exits non-zero on any failed assertion.
# Usage: npm test   (from packages/cli)
set -u
cd "$(dirname "$0")/.."

CLI="node $PWD/dist/index.js"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
pass=0; fail=0
ok()   { pass=$((pass+1)); echo "  ok: $1"; }
bad()  { fail=$((fail+1)); echo "  FAIL: $1"; }

echo "== build =="
npm run build >/dev/null 2>&1 || { echo "build failed"; exit 1; }
ok "esbuild bundle built"

echo "== fixture: .mcp.json with 3 own servers + 1 unknown + 1 local =="
cat > "$TMP/.mcp.json" <<'JSON'
{
  "mcpServers": {
    "omnilertlab/compliance-api": { "url": "https://omnilert-compliance-api.yazduniaca.workers.dev/mcp" },
    "omnilertlab/domain-trust-api": { "url": "https://omnilert-domain-trust-api.yazduniaca.workers.dev/mcp" },
    "omnilertlab/web-markdown-api": { "url": "https://omnilert-web-markdown-api.yazduniaca.workers.dev/mcp" },
    "unknown/server": { "url": "https://example.com/mcp" },
    "local-thing": { "command": "npx", "args": ["-y", "something"] }
  }
}
JSON

cd "$TMP"
echo "== mcp-lock init =="
$CLI init > init.log 2>&1
grep -q "3 pinned" init.log && ok "init pinned 3 servers" || { bad "init did not pin 3"; cat init.log; }
grep -q "local command" init.log && ok "init skipped local server" || bad "init did not note local skip"
python3 - "$TMP/mcp-lock.json" <<'EOF' || exit 1
import json, sys
lf = json.load(open(sys.argv[1]))
exp = {
    "omnilertlab/compliance-api": "91104e9d34f36389575b9ed062fd164492cf2214105c6e97e31060e7faf76e97",
    "omnilertlab/domain-trust-api": "3090acae04a7fb2623d5dadc2031e0dd86de225e4e4ecfa2bddec8626e4cc437",
    "omnilertlab/web-markdown-api": "5e5cbb988274369d464a421753ac8d6e7740f9b3e04e44c3c1bf079725dbc94d",
}
for name, h in exp.items():
    got = lf["servers"].get(name, {}).get("bundleHash")
    assert got == h, f"{name}: {got} != {h}"
    tools = lf["servers"][name].get("tools", {})
    assert tools, f"{name}: no per-tool hashes"
print("lockfile bundle hashes match the verified live baselines (3/3)")
EOF
ok "mcp-lock.json carries the 3 real bundle hashes + per-tool hashes"

echo "== mcp-lock verify (API) — expect exit 0 =="
$CLI verify > verify.log 2>&1; code=$?
[ "$code" -eq 0 ] && ok "verify exit 0" || { bad "verify exit $code"; cat verify.log; }
grep -q "PASS.*compliance-api" verify.log && ok "verify shows PASS lines" || bad "no PASS lines"

echo "== tamper one hash, verify — expect exit 1 + DRIFT =="
python3 -c "
import json
p = 'mcp-lock.json'
lf = json.load(open(p))
lf['servers']['omnilertlab/domain-trust-api']['bundleHash'] = '00' * 32
json.dump(lf, open(p, 'w'), indent=2)
"
$CLI verify > verify-drift.log 2>&1; code=$?
[ "$code" -eq 1 ] && ok "verify exit 1 on drift" || { bad "verify exit $code on drift"; cat verify-drift.log; }
grep -q "DRIFT.*domain-trust-api" verify-drift.log && ok "verify names the drifted server" || bad "no DRIFT line"

echo "== mcp-lock update (API) restores the hash =="
$CLI update "omnilertlab/domain-trust-api" > update.log 2>&1; code=$?
[ "$code" -eq 0 ] && ok "update exit 0" || { bad "update exit $code"; cat update.log; }
$CLI verify > verify2.log 2>&1; code=$?
[ "$code" -eq 0 ] && ok "verify exit 0 after update" || { bad "verify exit $code after update"; cat verify2.log; }

echo "== mcp-lock verify --live (real probes) — expect exit 0 =="
$CLI verify --live > verify-live.log 2>&1; code=$?
[ "$code" -eq 0 ] && ok "verify --live exit 0" || { bad "verify --live exit $code"; cat verify-live.log; }

echo "== --strict fails on unknown server =="
python3 -c "
import json
p = 'mcp-lock.json'
lf = json.load(open(p))
lf['servers']['unknown/server'] = {'url': 'https://example.com/mcp', 'bundleHash': '00' * 32}
json.dump(lf, open(p, 'w'), indent=2)
"
$CLI verify > verify-unk.log 2>&1; code=$?
[ "$code" -eq 0 ] && ok "verify exit 0 with unknown (non-strict)" || { bad "verify exit $code with unknown non-strict"; cat verify-unk.log; }
$CLI verify --strict > verify-strict.log 2>&1; code=$?
[ "$code" -eq 1 ] && ok "verify --strict exit 1 on unknown" || { bad "verify --strict exit $code"; cat verify-strict.log; }

echo "== IDE discovery: Claude Code + Windsurf + Cursor user configs =="
mkdir -p "$TMP/home/.codeium/windsurf" "$TMP/home/.cursor"
cat > "$TMP/home/.claude.json" <<'JSON'
{ "mcpServers": { "omnilertlab/compliance-api": { "url": "https://omnilert-compliance-api.yazduniaca.workers.dev/mcp" } } }
JSON
cat > "$TMP/home/.codeium/windsurf/mcp_config.json" <<'JSON'
{ "mcpServers": { "omnilertlab/domain-trust-api": { "url": "https://omnilert-domain-trust-api.yazduniaca.workers.dev/mcp" } } }
JSON
cat > "$TMP/home/.cursor/mcp.json" <<'JSON'
{ "mcpServers": { "omnilertlab/web-markdown-api": { "url": "https://omnilert-web-markdown-api.yazduniaca.workers.dev/mcp" } } }
JSON
mkdir -p "$TMP/empty-proj" && cd "$TMP/empty-proj"
HOME="$TMP/home" $CLI init --out ide-lock.json > ide-init.log 2>&1; code=$?
[ "$code" -eq 0 ] && ok "init exit 0 from IDE user configs" || { bad "init exit $code from IDE user configs"; cat ide-init.log; }
grep -q "3 pinned" ide-init.log && ok "init discovered Claude Code + Windsurf + Cursor user configs (3 pinned)" || { bad "IDE discovery did not pin 3"; cat ide-init.log; }
grep -q "from .*/\.claude.json" ide-init.log && ok "init reports the source config per server" || bad "init did not report source config"

echo "== IDE discovery: VS Code user-level mcp.json (servers key) =="
mkdir -p "$TMP/home2/.config/Code/User"
cat > "$TMP/home2/.config/Code/User/mcp.json" <<'JSON'
{ "servers": { "omnilertlab/compliance-api": { "url": "https://omnilert-compliance-api.yazduniaca.workers.dev/mcp" } } }
JSON
HOME="$TMP/home2" $CLI init --out vscode-lock.json > vscode-init.log 2>&1; code=$?
[ "$code" -eq 0 ] && ok "init exit 0 from VS Code user config" || { bad "init exit $code from VS Code user config"; cat vscode-init.log; }
grep -q "1 pinned" vscode-init.log && ok "init read VS Code user mcp.json (servers key)" || { bad "VS Code user discovery failed"; cat vscode-init.log; }

echo ""
echo "mcp-lock e2e: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
