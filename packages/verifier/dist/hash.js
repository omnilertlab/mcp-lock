/**
 * Per-tool and per-server (bundle/Merkle) hashing.
 *
 * - toolHash: SHA-256 of the canonicalized tool object (name, description,
 *   inputSchema, annotations, and any other fields the server returned).
 * - bundleHash: SHA-256 of the canonicalized, name-sorted list of
 *   {name, toolHash} pairs — a Merkle-style bundle digest. Reordering tools
 *   in tools/list does not change the bundle hash; any tool content change
 *   does.
 */
import { canonicalize, sha256Hex } from './canonical.js';
export function hashTool(tool) {
    return sha256Hex(canonicalize(tool));
}
export function hashTools(tools) {
    return tools
        .map((t) => ({ name: t.name, toolHash: hashTool(t) }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
export function bundleHash(toolHashes) {
    return sha256Hex(canonicalize(toolHashes));
}
export function bundleHashForTools(tools) {
    return bundleHash(hashTools(tools));
}
//# sourceMappingURL=hash.js.map