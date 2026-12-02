import { describe, expect, it } from 'vitest';
import { canonicalize, hashValue } from '../src/canonical.js';
import { bundleHashForTools, hashTool, hashTools } from '../src/hash.js';
import type { McpTool } from '../src/types.js';

describe('canonical JSON', () => {
  it('reordered keys produce identical canonical strings and hashes', () => {
    const a = { name: 'x', inputSchema: { type: 'object', properties: { b: { type: 'string' }, a: { type: 'number' } } }, description: 'd' };
    const b = { description: 'd', inputSchema: { properties: { a: { type: 'number' }, b: { type: 'string' } }, type: 'object' }, name: 'x' };
    expect(canonicalize(a)).toBe(canonicalize(b));
    expect(hashValue(a)).toBe(hashValue(b));
  });

  it('nested arrays keep order, nested objects sort recursively', () => {
    const a = { z: [{ b: 1, a: 2 }] };
    expect(canonicalize(a)).toBe('{"z":[{"a":2,"b":1}]}');
  });

  it('different values produce different hashes', () => {
    expect(hashValue({ a: 1 })).not.toBe(hashValue({ a: 2 }));
  });
});

describe('tool and bundle hashing', () => {
  const toolA: McpTool = {
    name: 'search',
    description: 'Search the web.',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  };
  const toolB: McpTool = {
    name: 'fetch',
    description: 'Fetch a URL.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
  };

  it('per-tool hash is deterministic and order-insensitive to keys', () => {
    const reordered = {
      inputSchema: { required: ['q'], properties: { q: { type: 'string' } }, type: 'object' },
      description: 'Search the web.',
      name: 'search',
    } as McpTool;
    expect(hashTool(toolA)).toBe(hashTool(reordered));
  });

  it('bundle hash is stable under tools/list reordering', () => {
    expect(bundleHashForTools([toolA, toolB])).toBe(bundleHashForTools([toolB, toolA]));
  });

  it('bundle hash changes when any tool content changes', () => {
    const changed = { ...toolA, description: 'Search the web differently.' };
    expect(bundleHashForTools([toolA, toolB])).not.toBe(bundleHashForTools([changed, toolB]));
  });

  it('hashTools returns name-sorted pairs', () => {
    const pairs = hashTools([toolB, toolA]);
    expect(pairs.map((p) => p.name)).toEqual(['fetch', 'search']);
  });
});
