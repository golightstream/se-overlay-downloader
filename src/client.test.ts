// src/client.test.ts
import { describe, test, expect, beforeEach } from 'bun:test';
import { SEClient, SEApiError } from './client.js';

// Valid non-expired JWT for channelId '12345'
const PAYLOAD_B64 = btoa(JSON.stringify({ channel: '12345', role: 'owner', exp: 9999999999 }))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const TEST_JWT = `eyJhbGciOiJIUzI1NiJ9.${PAYLOAD_B64}.fakesig`;

function makeFetch(body: unknown, status = 200): typeof fetch {
  return async (url: string | URL | Request, init?: RequestInit) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: new Headers(),
  } as unknown as Response);
}

let capturedUrl: string;
let capturedInit: RequestInit | undefined;

beforeEach(() => {
  capturedUrl = '';
  capturedInit = undefined;
});

describe('SEClient constructor', () => {
  test('extracts channelId from JWT', () => {
    const client = new SEClient(TEST_JWT);
    expect(client.channelId).toBe('12345');
  });
  test('throws for invalid JWT', () => {
    expect(() => new SEClient('bad')).toThrow();
  });
});

describe('listOverlays', () => {
  test('calls correct URL with Authorization header', async () => {
    global.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return { ok: true, status: 200, json: async () => ({ docs: [] }), headers: new Headers() } as unknown as Response;
    };
    const client = new SEClient(TEST_JWT);
    await client.listOverlays();
    expect(capturedUrl).toBe('https://api.streamelements.com/kappa/v2/overlays/12345');
    expect((capturedInit?.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${TEST_JWT}`);
  });
  test('returns the docs array from the response', async () => {
    const docs = [{ _id: 'o1', name: 'Overlay 1', type: 'overlay', createdAt: '', updatedAt: '' }];
    global.fetch = makeFetch({ docs });
    const client = new SEClient(TEST_JWT);
    const result = await client.listOverlays();
    expect(result).toEqual(docs);
  });
  test('throws SEApiError on 401', async () => {
    global.fetch = makeFetch({ message: 'Unauthorized' }, 401);
    const client = new SEClient(TEST_JWT);
    await expect(client.listOverlays()).rejects.toBeInstanceOf(SEApiError);
    await expect(client.listOverlays()).rejects.toMatchObject({ status: 401 });
  });
});

describe('getOverlay', () => {
  test('calls correct URL with overlay ID', async () => {
    global.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ _id: 'o1', widgets: [] }), headers: new Headers() } as unknown as Response;
    };
    const client = new SEClient(TEST_JWT);
    await client.getOverlay('o1');
    expect(capturedUrl).toBe('https://api.streamelements.com/kappa/v2/overlays/12345/o1');
  });
  test('returns the full overlay object', async () => {
    const overlay = { _id: 'o1', name: 'My Overlay', widgets: [] };
    global.fetch = makeFetch(overlay);
    const client = new SEClient(TEST_JWT);
    const result = await client.getOverlay('o1');
    expect(result._id).toBe('o1');
  });
});

describe('listMedia', () => {
  test('paginates until uploads array is smaller than page size', async () => {
    let callCount = 0;
    global.fetch = async () => {
      callCount++;
      // First call: full page of 100; second call: partial page of 2 → stop
      const uploads = callCount === 1
        ? Array.from({ length: 100 }, (_, i) => ({ _id: `m${i}`, uuid: `u${i}`, name: `f${i}`, type: 'image/png', size: 100 }))
        : [{ _id: 'm100', uuid: 'u100', name: 'f100', type: 'image/png', size: 100 },
           { _id: 'm101', uuid: 'u101', name: 'f101', type: 'image/png', size: 100 }];
      return { ok: true, status: 200, json: async () => ({ uploads, total: 102 }), headers: new Headers() } as unknown as Response;
    };
    const client = new SEClient(TEST_JWT);
    const items = [];
    for await (const item of client.listMedia()) items.push(item);
    expect(items).toHaveLength(102);
    expect(callCount).toBe(2);
  });
  test('passes type filter as query param', async () => {
    global.fetch = async (url: string | URL | Request) => {
      capturedUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ uploads: [], total: 0 }), headers: new Headers() } as unknown as Response;
    };
    const client = new SEClient(TEST_JWT);
    for await (const _ of client.listMedia({ type: 'image' })) { /* drain */ }
    expect(capturedUrl).toContain('type=image');
  });
});
