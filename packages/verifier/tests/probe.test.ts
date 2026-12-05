import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyIndicatesEgressGate, probeServer } from '../src/probe.js';

function jsonRpcResult(id: number, result: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

describe('egress-gate detection', () => {
  it('spots policy_denied in a denial body, and nothing else', () => {
    expect(
      bodyIndicatesEgressGate(
        '{"success":false,"errors":[{"code":1000,"message":"policy_denied: Too many approval requests are already pending for this task"}]}',
      ),
    ).toBe(true);
    expect(bodyIndicatesEgressGate('<html><body>Forbidden</body></html>')).toBe(false);
    expect(bodyIndicatesEgressGate('')).toBe(false);
  });
});

describe('probeServer against a local server', () => {
  let server: Server;
  let url: string;
  let mode: 'gate' | 'plain403' | 'ok';

  beforeEach(async () => {
    server = createServer((req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(404);
        res.end();
        return;
      }
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        if (mode === 'gate') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: false,
              errors: [
                {
                  code: 1000,
                  message:
                    'policy_denied: Too many approval requests are already pending for this task',
                },
              ],
            }),
          );
          return;
        }
        if (mode === 'plain403') {
          res.writeHead(403, { 'Content-Type': 'text/html' });
          res.end('<html><body>Forbidden</body></html>');
          return;
        }
        let method = '';
        try {
          method = (JSON.parse(body) as { method?: string }).method ?? '';
        } catch {
          // ignore unparseable body
        }
        if (method === 'initialize') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            jsonRpcResult(1, {
              protocolVersion: '2025-06-18',
              serverInfo: { name: 'local-test', version: '0.1.0' },
            }),
          );
        } else if (method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            jsonRpcResult(2, {
              tools: [
                {
                  name: 'ping',
                  description: 'Ping.',
                  inputSchema: { type: 'object', properties: {} },
                },
              ],
            }),
          );
        } else {
          res.writeHead(202);
          res.end();
        }
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    url = `http://127.0.0.1:${port}/mcp`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('flags a 403 whose body contains policy_denied as egressGate', async () => {
    mode = 'gate';
    const r = await probeServer(url);
    expect(r.ok).toBe(false);
    expect(r.egressGate).toBe(true);
    expect(r.httpStatus).toBe(403);
  });

  it('does not flag a plain 403 as egressGate', async () => {
    mode = 'plain403';
    const r = await probeServer(url);
    expect(r.ok).toBe(false);
    expect(r.egressGate).toBe(false);
  });

  it('probes a healthy local server OK', async () => {
    mode = 'ok';
    const r = await probeServer(url);
    expect(r.ok).toBe(true);
    expect(r.tools).toHaveLength(1);
    expect(r.egressGate).toBeFalsy();
  });
});
