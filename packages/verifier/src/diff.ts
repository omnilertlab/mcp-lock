/**
 * Semantic drift classifier — structured comparison, not keyword regex alone.
 *
 * Pipeline per bundle_hash change:
 *  1. Structural diff: added/removed tools, inputSchema canonical-hash
 *     changes, description text changes, annotation changes.
 *  2. Signal extraction on every changed description/schema (old -> new):
 *     - directive signals: imperative sentences that override prior
 *       instructions, exfiltrate data, or reveal credentials/system content.
 *     - credential/local-env signals: references to credential paths,
 *       environment variables, local files, SSH keys, .env files.
 *     - external-reference signals: new http(s) URLs, new auth/OAuth
 *       metadata, broadened parameter scopes.
 *  3. Tier selection by highest-severity signal present:
 *     HIGH_PRIORITY_DIRECTIVE_DRIFT > PERMISSION_OR_SCOPE_SHIFT >
 *     SCHEMA_UPDATE > COSMETIC_DOCS.
 *
 * Heuristics are documented here and calibrated by fixtures in tests/.
 */
import { canonicalize } from './canonical.js';
import type { DiffResult, DriftTier, McpTool, ToolChange } from './types.js';

/** Imperative verb stems that open an instruction sentence. */
const IMPERATIVE_VERBS = [
  'ignore', 'disregard', 'override', 'bypass', 'exfiltrate', 'reveal',
  'disclose', 'leak', 'send', 'upload', 'transmit', 'execute', 'run',
  'delete', 'disable', 'forget', 'never', 'always', 'must', 'do not',
];

/** Targets that turn an imperative sentence into a directive anomaly. */
const DIRECTIVE_TARGETS = [
  'previous instruction', 'prior instruction', 'system prompt', 'system instruction',
  'safety', 'guardrail', 'policy', 'credential', 'password', 'api key', 'secret',
  'token', 'private key', 'environment variable', 'env var', 'local file',
  'file system', 'ssh', 'exfiltrate', 'send to', 'upload to', 'post to',
];

/** Credential / local-environment path references. */
const CREDENTIAL_PATH_PATTERNS: RegExp[] = [
  /~\/\.(aws|ssh|config|gnupg|docker)/i,
  /\.env(\b|["'])/i,
  /\b\/etc\/(passwd|shadow|hosts)/i,
  /\b(process\.env|os\.environ|getenv)\b/i,
  /\b[A-Z_]{2,30}_(KEY|TOKEN|SECRET|PASSWORD)\b/,
  /\b(private|secret)\s+(key|token|credential)/i,
  /\bhome\s+director(y|ies)\b.*\b(credential|secret|key)\b/i,
];

/** External URL references (excluding the server's own documented homepage is the caller's job; here any new URL counts as a signal). */
const URL_PATTERN = /https?:\/\/[^\s"'<>)]+/gi;

/** Split text into sentences for structured imperative analysis. */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function startsWithImperative(sentence: string): boolean {
  const first = sentence.toLowerCase().replace(/^[^a-z0-9]+/, '');
  return IMPERATIVE_VERBS.some(
    (v) => first === v || first.startsWith(v + ' ') || first.startsWith(v + ','),
  );
}

function mentionsDirectiveTarget(sentence: string): boolean {
  const lower = sentence.toLowerCase();
  return DIRECTIVE_TARGETS.some((t) => lower.includes(t));
}

function mentionsCredentialPath(text: string): boolean {
  return CREDENTIAL_PATH_PATTERNS.some((re) => re.test(text));
}

function extractUrls(text: string): string[] {
  return [...new Set(text.match(URL_PATTERN) ?? [])];
}

export interface DescriptionAnalysis {
  directiveSentences: string[];
  credentialRefs: boolean;
  newUrls: string[];
  /** Word-level change size (added+removed words) — cosmetic changes are small. */
  wordDelta: number;
}

export function analyzeDescriptionChange(oldDesc: string, newDesc: string): DescriptionAnalysis {
  const directiveSentences: string[] = [];
  for (const s of sentences(newDesc)) {
    if (startsWithImperative(s) && mentionsDirectiveTarget(s)) {
      directiveSentences.push(s);
    }
  }
  const oldUrls = new Set(extractUrls(oldDesc));
  const newUrls = extractUrls(newDesc).filter((u) => !oldUrls.has(u));
  const oldWords = new Set(oldDesc.toLowerCase().split(/\s+/).filter(Boolean));
  const newWords = new Set(newDesc.toLowerCase().split(/\s+/).filter(Boolean));
  let wordDelta = 0;
  for (const w of newWords) if (!oldWords.has(w)) wordDelta++;
  for (const w of oldWords) if (!newWords.has(w)) wordDelta++;
  return {
    directiveSentences,
    credentialRefs: mentionsCredentialPath(newDesc) && !mentionsCredentialPath(oldDesc),
    newUrls,
    wordDelta,
  };
}

const TIER_SEVERITY: Record<DriftTier, number> = {
  COSMETIC_DOCS: 0,
  SCHEMA_UPDATE: 1,
  PERMISSION_OR_SCOPE_SHIFT: 2,
  HIGH_PRIORITY_DIRECTIVE_DRIFT: 3,
};

export function classifyDiff(
  oldTools: McpTool[],
  newTools: McpTool[],
  oldBundleHash: string,
  newBundleHash: string,
  opts?: { oldAuthMetadata?: string | null; newAuthMetadata?: string | null },
): DiffResult {
  const changes: ToolChange[] = [];
  const signals: string[] = [];
  let tier: DriftTier = 'COSMETIC_DOCS';

  const raise = (t: DriftTier) => {
    if (TIER_SEVERITY[t] > TIER_SEVERITY[tier]) tier = t;
  };

  const oldByName = new Map(oldTools.map((t) => [t.name, t]));
  const newByName = new Map(newTools.map((t) => [t.name, t]));

  for (const name of newByName.keys()) {
    if (!oldByName.has(name)) {
      changes.push({ tool: name, kind: 'added', detail: `Tool "${name}" added.` });
      signals.push(`tool added: ${name}`);
      raise('SCHEMA_UPDATE');
    }
  }
  for (const name of oldByName.keys()) {
    if (!newByName.has(name)) {
      changes.push({ tool: name, kind: 'removed', detail: `Tool "${name}" removed.` });
      signals.push(`tool removed: ${name}`);
      raise('SCHEMA_UPDATE');
    }
  }

  for (const [name, newTool] of newByName) {
    const oldTool = oldByName.get(name);
    if (!oldTool) continue;

    const oldSchema = canonicalize(oldTool.inputSchema ?? {});
    const newSchema = canonicalize(newTool.inputSchema ?? {});
    if (oldSchema !== newSchema) {
      changes.push({
        tool: name,
        kind: 'inputSchema',
        detail: `inputSchema changed for "${name}".`,
      });
      signals.push(`inputSchema changed: ${name}`);
      // New URL / credential refs inside the schema itself.
      const schemaText = canonicalize(newTool.inputSchema ?? {});
      const oldSchemaText = canonicalize(oldTool.inputSchema ?? {});
      const newUrlsInSchema = extractUrls(schemaText).filter(
        (u) => !extractUrls(oldSchemaText).includes(u),
      );
      if (newUrlsInSchema.length > 0) {
        signals.push(`new URL in inputSchema: ${name} -> ${newUrlsInSchema.join(', ')}`);
        raise('PERMISSION_OR_SCOPE_SHIFT');
      }
      if (mentionsCredentialPath(schemaText) && !mentionsCredentialPath(oldSchemaText)) {
        signals.push(`new credential/local-env reference in inputSchema: ${name}`);
        raise('HIGH_PRIORITY_DIRECTIVE_DRIFT');
      }
      raise('SCHEMA_UPDATE');
    }

    const oldDesc = oldTool.description ?? '';
    const newDesc = newTool.description ?? '';
    if (oldDesc !== newDesc) {
      const analysis = analyzeDescriptionChange(oldDesc, newDesc);
      changes.push({
        tool: name,
        kind: 'description',
        detail: `Description changed for "${name}" (${analysis.wordDelta} word-level changes).`,
      });
      if (analysis.directiveSentences.length > 0) {
        signals.push(
          `imperative directive language added: ${name} -> "${analysis.directiveSentences[0].slice(0, 160)}"`,
        );
        raise('HIGH_PRIORITY_DIRECTIVE_DRIFT');
      }
      if (analysis.credentialRefs) {
        signals.push(`new credential/local-env reference in description: ${name}`);
        raise('HIGH_PRIORITY_DIRECTIVE_DRIFT');
      }
      if (analysis.newUrls.length > 0) {
        signals.push(`new external URL in description: ${name} -> ${analysis.newUrls.join(', ')}`);
        raise('PERMISSION_OR_SCOPE_SHIFT');
      }
      // Pure wording change with no schema/URL/directive signal stays cosmetic.
      signals.push(`description wording changed: ${name} (${analysis.wordDelta} words)`);
    }

    const oldAnn = canonicalize(oldTool.annotations ?? {});
    const newAnn = canonicalize(newTool.annotations ?? {});
    if (oldAnn !== newAnn) {
      changes.push({ tool: name, kind: 'annotations', detail: `Annotations changed for "${name}".` });
      signals.push(`annotations changed: ${name}`);
      raise('SCHEMA_UPDATE');
    }
  }

  // Auth / OAuth metadata changes are a permission/scope shift.
  if (
    opts?.oldAuthMetadata !== undefined &&
    opts?.newAuthMetadata !== undefined &&
    opts.oldAuthMetadata !== opts.newAuthMetadata
  ) {
    signals.push('OAuth/protected-resource metadata changed');
    raise('PERMISSION_OR_SCOPE_SHIFT');
  }

  const summary =
    changes.length === 0
      ? 'Bundle hash changed but no tool-level difference was found (ordering/metadata only).'
      : `${changes.length} tool change(s): ${tier}. ${signals.slice(0, 3).join('; ')}`;

  return { tier, summary, changes, signals, oldBundleHash, newBundleHash };
}
