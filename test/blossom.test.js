import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex } from '../public/core.js';
import { uploadBlob, buildUploadAuthEvent, createUploadAuthorization, publishEventToRelay } from '../public/blossom.js';

async function signedEvent(unsigned) {
  const event = { ...unsigned, pubkey: 'a'.repeat(64), id: '', sig: 'b'.repeat(128) };
  event.id = await sha256Hex(new TextEncoder().encode(JSON.stringify([
    0, event.pubkey, event.created_at, event.kind, event.tags, event.content,
  ])));
  return event;
}

const signer = { signEvent: signedEvent };
const blob = new Blob(['vault-payload'], { type: 'text/plain' });

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

test('Blossom upload uses BUD-13 only after OPTIONS advertises PUT in both method headers', async () => {
  const expectedHash = await sha256Hex(blob);
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET' });
    if (options.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        Allow: 'GET, HEAD, PUT, OPTIONS',
        'Access-Control-Allow-Methods': 'GET, HEAD, PUT, DELETE',
      } });
    }
    if (options.method === 'PUT') return new Response(null, { status: 201 });
    if (String(url).endsWith(`/${expectedHash}`)) return new Response(blob, { status: 200 });
    throw new Error(`Unexpected request: ${url}`);
  };
  const result = await uploadBlob('https://blossom.example', blob, signer, { fetchImpl });
  assert.equal(result.hash, expectedHash);
  assert.equal(result.uploadMethod, 'BUD-13');
  assert.deepEqual(calls.map(({ method }) => method), ['OPTIONS', 'PUT', 'GET']);
});

test('Blossom upload falls back to BUD-02 when BUD-13 is not advertised', async () => {
  const expectedHash = await sha256Hex(blob);
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET' });
    if (options.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        Allow: 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Methods': 'GET, HEAD',
      } });
    }
    if (options.method === 'PUT' && String(url).endsWith('/upload')) {
      return jsonResponse({ url: `https://blossom.example/${expectedHash}.txt`, sha256: expectedHash, size: blob.size, type: 'text/plain', uploaded: 2_000_000_000 }, 201);
    }
    if (String(url).endsWith(`/${expectedHash}`)) return new Response(blob, { status: 200 });
    throw new Error(`Unexpected request: ${url}`);
  };
  const result = await uploadBlob('https://blossom.example', blob, signer, { fetchImpl });
  assert.equal(result.uploadMethod, 'BUD-02');
  assert.equal(result.hash, expectedHash);
  assert.deepEqual(calls.map(({ method, url }) => [method, url.replace('https://blossom.example', '')]), [
    ['OPTIONS', `/${expectedHash}`], ['PUT', '/upload'], ['GET', `/${expectedHash}`],
  ]);
});

test('Blossom BUD-02 fallback rejects a mismatched descriptor hash', async () => {
  const expectedHash = await sha256Hex(blob);
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'OPTIONS') return new Response(null, { status: 204, headers: { Allow: 'GET', 'Access-Control-Allow-Methods': 'GET' } });
    if (options.method === 'PUT') return jsonResponse({ url: `https://blossom.example/${expectedHash}`, sha256: 'f'.repeat(64) }, 201);
    throw new Error('Read-back must not start for a mismatched descriptor.');
  };
  await assert.rejects(() => uploadBlob('https://blossom.example', blob, signer, { fetchImpl }), /descriptor hash does not match/i);
});

test('one BUD-11 token can be scoped to several hashes and explicitly configured server domains', async () => {
  const hashes = ['a'.repeat(64), 'b'.repeat(64)];
  const event = buildUploadAuthEvent({
    hashes,
    serverHostnames: ['blossom-one.example', 'blossom-two.example'],
    nowSeconds: 2_000_000_000,
  });
  assert.deepEqual(event.tags, [
    ['t', 'upload'],
    ['expiration', '2000000300'],
    ['x', hashes[0]],
    ['x', hashes[1]],
    ['server', 'blossom-one.example'],
    ['server', 'blossom-two.example'],
  ]);
  let signerCalls = 0;
  const provider = { signEvent: async (unsigned) => { signerCalls += 1; return signedEvent(unsigned); } };
  const auth = await createUploadAuthorization(provider, ['https://blossom-one.example', 'https://blossom-two.example'], hashes);
  assert.equal(signerCalls, 1);
  assert.match(auth, /^Nostr [A-Za-z0-9_-]+$/);
});


test('relay publisher rejects cleanly when the socket closes before an OK acknowledgement', async () => {
  class CloseBeforeAckSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => this.emit('close', {}));
    }
    addEventListener(type, handler) {
      const handlers = this.listeners.get(type) || [];
      handlers.push(handler);
      this.listeners.set(type, handlers);
    }
    emit(type, payload) {
      for (const handler of this.listeners.get(type) || []) handler(payload);
    }
    send() {}
    close() {}
  }

  await assert.rejects(
    () => publishEventToRelay('wss://relay.example', { id: 'event-1' }, 1000, { WebSocketImpl: CloseBeforeAckSocket }),
    /closed the connection before acknowledging/i,
  );
});

test('relay publisher resolves only on an OK receipt for the event ID', async () => {
  class AckSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => this.emit('open', {}));
    }
    addEventListener(type, handler) {
      const handlers = this.listeners.get(type) || [];
      handlers.push(handler);
      this.listeners.set(type, handlers);
    }
    emit(type, payload) {
      for (const handler of this.listeners.get(type) || []) handler(payload);
    }
    send(payload) {
      const [, event] = JSON.parse(payload);
      queueMicrotask(() => this.emit('message', { data: JSON.stringify(['OK', event.id, true, 'saved']) }));
    }
    close() {}
  }

  const receipt = await publishEventToRelay('wss://relay.example', { id: 'event-2' }, 1000, { WebSocketImpl: AckSocket });
  assert.deepEqual(receipt, { relay: 'wss://relay.example/', accepted: true, message: 'saved' });
});
