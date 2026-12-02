/**
 * Deterministic JSON canonicalization + SHA-256 hashing.
 *
 * Canonical form: recursively sort object keys (code-unit order), drop
 * `undefined` values, preserve array order, JSON.stringify with no
 * whitespace. Two schemas that differ only by key order canonicalize to
 * the identical string and therefore the identical hash.
 */
import { createHash } from 'node:crypto';

export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return '[' + value.map((v) => canonicalize(v)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return (
    '{' +
    keys.map((k) => JSON.stringify(k) + ':' + canonicalize(obj[k])).join(',') +
    '}'
  );
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Canonical JSON string of a value, hashed with SHA-256. */
export function hashValue(value: unknown): string {
  return sha256Hex(canonicalize(value));
}
