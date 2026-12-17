import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex } from '../public/core.js';
import { schnorr } from '@noble/curves/secp256k1';
import { uploadBlob, buildUploadAuthEvent, createUploadAuthorization, publishEventToRelay, probeBlossomServer, probeNostrRelay, fetchUserBlossomServers, fetchUserWriteRelays, fetchUserNip65RelayList, discoverNip66Relays, fetchNip11Info, buildNip55RequestUri } from '../public/blossom.js';

function testSecretKey(index = 3) {
  const key = new Uint8Array(32);
  key[31] = index;
  return key;
}

function testPubkey(index = 3) {
  return Buffer.from(schnorr.getPublicKey(testSecretKey(index))).toString('hex');
}

async function makeSignedEvent(unsigned, keyIndex = 3) {
  const pubkey = testPubkey(keyIndex);
  const event = { ...unsigned, pubkey };
  event.id = await sha256Hex(new TextEncoder().encode(JSON.stringify([
    0, event.pubkey, event.created_at, event.kind, event.tags, event.content,
  ])));
  event.sig = Buffer.from(schnorr.sign(Buffer.from(event.id, 'hex'), testSecretKey(keyIndex))).toString('hex');
  return event;
}

async function signedEvent(unsigned) {
  return makeSignedEvent(unsigned, 3);
}

const signer = { signEvent: signedEvent };
const TEST_NOW = Math.floor(Date.now() / 1000) - 60;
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


test('BUD-11 authorization rejects a signer that returns a different account public key', async () => {
  const wrongAccountSigner = { signEvent: (unsigned) => makeSignedEvent(unsigned, 3) };
  await assert.rejects(
    () => createUploadAuthorization(
      wrongAccountSigner,
      ['https://blossom.example'],
      ['a'.repeat(64)],
      { expectedPubkey: testPubkey(1) },
    ),
    /different Nostr account/i,
  );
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


test('Nsite preflight reports Blossom read access and BUD-13 capability without uploading', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET' });
    if (options.method === 'GET') return new Response(null, { status: 404 });
    if (options.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        Allow: 'GET, HEAD, PUT, OPTIONS',
        'Access-Control-Allow-Methods': 'GET, HEAD, PUT, OPTIONS',
      } });
    }
    throw new Error('Preflight must not upload any content.');
  };
  const result = await probeBlossomServer('https://blossom.example', { fetchImpl });
  assert.equal(result.reachable, true);
  assert.equal(result.bud13, true);
  assert.deepEqual(calls.map((item) => item.method), ['GET', 'OPTIONS']);
});


test('Blossom server read checks time out instead of hanging the setup wizard', async () => {
  const neverResponds = (_url, options = {}) => new Promise((_resolve, reject) => {
    options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  });
  await assert.rejects(
    () => probeBlossomServer('https://blossom.example', { fetchImpl: neverResponds, timeoutMs: 15 }),
    /did not answer the read probe within 15 ms/i
  );
});

test('Nsite preflight does not claim BUD-02 is verified when BUD-13 is not advertised', async () => {
  const fetchImpl = async (_url, options = {}) => {
    if (options.method === 'GET') return new Response(null, { status: 404 });
    return new Response(null, { status: 204, headers: {
      Allow: 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    } });
  };
  const result = await probeBlossomServer('https://blossom.example', { fetchImpl });
  assert.equal(result.reachable, true);
  assert.equal(result.bud13, false);
  assert.match(result.uploadPlan, /BUD-02.*tested during the first upload/i);
});

test('Nsite preflight verifies a Nostr relay WebSocket handshake without publishing an event', async () => {
  class OpenSocket {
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
    close() {}
  }
  const result = await probeNostrRelay('wss://relay.example', { WebSocketImpl: OpenSocket });
  assert.equal(result.relay, 'wss://relay.example/');
  assert.equal(result.connected, true);
  assert.equal(Number.isFinite(result.latencyMs), true);
});

test('Nsite relay preflight reports a connection that closes before opening', async () => {
  class ClosedSocket {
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
    close() {}
  }
  await assert.rejects(() => probeNostrRelay('wss://relay.example', { WebSocketImpl: ClosedSocket }), /closed before the connection was established/i);
});


test('NIP-55 request builder encodes signer payload and HTTPS callback safely', () => {
  const callbackUrl = 'https://vault.example/?nostr55_state=abc&nostr55_event=';
  const event = { kind: 1, created_at: 2_000_000_000, tags: [], content: 'hello & goodbye' };
  const uri = buildNip55RequestUri({
    type: 'sign_event',
    payload: JSON.stringify(event),
    callbackUrl,
    currentUser: 'a'.repeat(64),
    returnType: 'event',
    compressionType: 'none',
  });
  assert.match(uri, /^nostrsigner:/);
  const query = new URLSearchParams(uri.slice(uri.indexOf('?') + 1));
  assert.equal(query.get('type'), 'sign_event');
  assert.equal(query.get('callbackUrl'), callbackUrl);
  assert.equal(query.get('current_user'), 'a'.repeat(64));
  assert.equal(query.get('returnType'), 'event');
  assert.equal(decodeURIComponent(uri.slice('nostrsigner:'.length, uri.indexOf('?'))), JSON.stringify(event));
  assert.throws(() => buildNip55RequestUri({ type: 'get_public_key', callbackUrl: 'http://localhost/callback' }), /HTTPS callback/i);
  assert.throws(() => buildNip55RequestUri({ type: 'sign_event', callbackUrl, payload: '' }), /requires a serialized event/i);
  assert.throws(() => buildNip55RequestUri({ type: 'sign_event', callbackUrl, payload: '{}', currentUser: 'bad' }), /current_user/i);
});

test('NIP-11 fetch maps the relay WebSocket URL to HTTPS and returns safe display metadata', async () => {
  let requestUrl = '';
  let accept = '';
  const info = await fetchNip11Info('wss://relay.example', {
    fetchImpl: async (url, options) => {
      requestUrl = String(url);
      accept = options.headers.Accept;
      return jsonResponse({
        name: 'Example Relay',
        description: '<unsafe html is rendered as text>',
        software: 'strfry',
        version: '1.2.3',
        supported_nips: [1, 11, 65, 'bad'],
        limitation: { auth_required: true },
      });
    },
  });
  assert.equal(requestUrl, 'https://relay.example/');
  assert.match(accept, /application\/nostr\+json/);
  assert.equal(info.name, 'Example Relay');
  assert.equal(info.description, '<unsafe html is rendered as text>');
  assert.equal(info.software, 'strfry');
  assert.equal(info.version, '1.2.3');
  assert.deepEqual(info.supportedNips, [1, 11, 65]);
  assert.equal(info.limitation.auth_required, true);
  assert.equal(info.source, 'self-reported NIP-11');
});

async function makeBuds03Event(keyIndex, tags, createdAt = TEST_NOW) {
  return makeSignedEvent({ kind: 10063, created_at: createdAt, content: '', tags }, keyIndex);
}

test('BUD-03 discovery returns only canonical HTTPS server origins from the signer pubkey event', async () => {
  const pubkey = testPubkey(1);
  const event = await makeBuds03Event(1, [
    ['server', 'https://blossom-one.example'],
    ['server', 'https://blossom-one.example/'],
    ['server', 'http://insecure.example'],
    ['server', 'https://blossom-two.example/path'],
    ['server', 'https://user:pass@blossom-three.example'],
  ]);

  class BUD03Socket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-servers', event]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-servers']) });
      });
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

  const servers = await fetchUserBlossomServers('wss://relay.example', pubkey, { WebSocketImpl: BUD03Socket });
  assert.deepEqual(servers, ['https://blossom-one.example']);
});

test('BUD-03 discovery ignores events not authored by the requested pubkey', async () => {
  const pubkey = testPubkey(1);
  const event = await makeBuds03Event(2, [['server', 'https://other.example']]);

  class OtherAuthorSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-servers', event]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-servers']) });
      });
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

  const servers = await fetchUserBlossomServers('wss://relay.example', pubkey, { WebSocketImpl: OtherAuthorSocket });
  assert.deepEqual(servers, []);
});

test('BUD-03 discovery ignores an event with a valid ID but an invalid Schnorr signature', async () => {
  const pubkey = testPubkey(1);
  const event = await makeBuds03Event(1, [['server', 'https://blossom.example']]);
  event.sig = '00'.repeat(64);

  class InvalidSignatureSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-servers', event]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-servers']) });
      });
    }
    addEventListener(type, handler) {
      const handlers = this.listeners.get(type) || [];
      handlers.push(handler);
      this.listeners.set(type, handlers);
    }
    emit(type, payload) { for (const handler of this.listeners.get(type) || []) handler(payload); }
    send() {}
    close() {}
  }

  assert.deepEqual(await fetchUserBlossomServers('wss://relay.example', pubkey, { WebSocketImpl: InvalidSignatureSocket }), []);
});

test('BUD-03 discovery ignores an event whose id does not match its signed fields', async () => {
  const pubkey = testPubkey(1);
  const event = await makeBuds03Event(1, [['server', 'https://blossom.example']]);
  event.id = 'f'.repeat(64);

  class InvalidEventSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-servers', event]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-servers']) });
      });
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

  assert.deepEqual(await fetchUserBlossomServers('wss://relay.example', pubkey, { WebSocketImpl: InvalidEventSocket }), []);
});


async function makeNip65Event(keyIndex, tags, createdAt = TEST_NOW) {
  return makeSignedEvent({ kind: 10002, created_at: createdAt, content: '', tags }, keyIndex);
}

test('NIP-65 relay discovery suggests write and unmarked relays but skips read-only or invalid URLs', async () => {
  const pubkey = testPubkey(1);
  const event = await makeNip65Event(1, [
    ['r', 'wss://write-one.example', 'write'],
    ['r', 'wss://read-only.example', 'read'],
    ['r', 'wss://both.example'],
    ['r', 'wss://write-one.example/', 'write'],
    ['r', 'ws://insecure.example', 'write'],
    ['r', 'wss://user:pass@bad.example', 'write'],
  ]);

  class Nip65Socket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-relays', event]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-relays']) });
      });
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

  const relays = await fetchUserWriteRelays('wss://bootstrap.example', pubkey, { WebSocketImpl: Nip65Socket });
  assert.deepEqual(relays, ['wss://write-one.example/', 'wss://both.example/']);
});

test('NIP-65 relay discovery ignores event IDs that do not match event fields', async () => {
  const pubkey = testPubkey(1);
  const event = await makeNip65Event(1, [['r', 'wss://relay.example', 'write']]);
  event.id = 'f'.repeat(64);

  class InvalidNip65Socket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-relays', event]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-relays']) });
      });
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

  assert.deepEqual(await fetchUserWriteRelays('wss://bootstrap.example', pubkey, { WebSocketImpl: InvalidNip65Socket }), []);
});

test('NIP-65 discovery ignores an event with a valid ID but an invalid Schnorr signature', async () => {
  const pubkey = testPubkey(1);
  const event = await makeNip65Event(1, [['r', 'wss://forged.example', 'write']]);
  event.sig = '00'.repeat(64);

  class InvalidSignatureSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-relays', event]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-relays']) });
      });
    }
    addEventListener(type, handler) {
      const handlers = this.listeners.get(type) || [];
      handlers.push(handler);
      this.listeners.set(type, handlers);
    }
    emit(type, payload) { for (const handler of this.listeners.get(type) || []) handler(payload); }
    send() {}
    close() {}
  }

  const result = await fetchUserNip65RelayList('wss://bootstrap.example', pubkey, { WebSocketImpl: InvalidSignatureSocket });
  assert.equal(result.invalidOnly, true);
  assert.equal(result.invalidEventCount, 1);
  assert.deepEqual(result.writeRelays, []);
});

test('NIP-65 discovery separates read and write relay roles from both-marker and unmarked tags', async () => {
  const pubkey = testPubkey(1);
  const event = await makeNip65Event(1, [
    ['r', 'wss://read.example', 'read'],
    ['r', 'wss://write.example', 'write'],
    ['r', 'wss://both.example'],
    ['r', 'ws://insecure.example', 'write'],
  ], TEST_NOW + 10);
  class RoleSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-relays', event]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-relays']) });
      });
    }
    addEventListener(type, handler) {
      const handlers = this.listeners.get(type) || [];
      handlers.push(handler);
      this.listeners.set(type, handlers);
    }
    emit(type, payload) { for (const handler of this.listeners.get(type) || []) handler(payload); }
    send() {}
    close() {}
  }
  const result = await fetchUserNip65RelayList('wss://bootstrap.example', pubkey, { WebSocketImpl: RoleSocket });
  assert.deepEqual(result.readRelays, ['wss://read.example/', 'wss://both.example/']);
  assert.deepEqual(result.writeRelays, ['wss://write.example/', 'wss://both.example/']);
  assert.deepEqual(result.bothRelays, ['wss://both.example/']);
  assert.equal(result.createdAt, TEST_NOW + 10);
});

test('NIP-65 discovery chooses the newest valid replaceable event from one relay', async () => {
  const pubkey = testPubkey(1);
  const older = await makeNip65Event(1, [['r', 'wss://old.example', 'write']], TEST_NOW);
  const newer = await makeNip65Event(1, [['r', 'wss://new.example', 'write']], TEST_NOW + 10);
  class NewestSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-relays', newer]) });
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-relays', older]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-relays']) });
      });
    }
    addEventListener(type, handler) {
      const handlers = this.listeners.get(type) || [];
      handlers.push(handler);
      this.listeners.set(type, handlers);
    }
    emit(type, payload) { for (const handler of this.listeners.get(type) || []) handler(payload); }
    send() {}
    close() {}
  }
  const result = await fetchUserNip65RelayList('wss://bootstrap.example', pubkey, { WebSocketImpl: NewestSocket });
  assert.deepEqual(result.writeRelays, ['wss://new.example/']);
  assert.equal(result.eventId, newer.id);
});

test('NIP-65 replaceable-list selection uses the lowest event ID when timestamps tie', async () => {
  const oldestId = await makeNip65Event(1, [['r', 'wss://lexically-first.example', 'write']], TEST_NOW);
  const laterId = await makeNip65Event(1, [['r', 'wss://lexically-second.example', 'write']], TEST_NOW);
  const expected = [oldestId, laterId].sort((a, b) => a.id.localeCompare(b.id))[0];

  class TieSocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-relays', laterId]) });
        this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-relays', oldestId]) });
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-relays']) });
      });
    }
    addEventListener(type, handler) {
      const handlers = this.listeners.get(type) || [];
      handlers.push(handler);
      this.listeners.set(type, handlers);
    }
    emit(type, payload) { for (const handler of this.listeners.get(type) || []) handler(payload); }
    send() {}
    close() {}
  }
  const selected = await fetchUserNip65RelayList('wss://bootstrap.example', testPubkey(1), { WebSocketImpl: TieSocket });
  assert.equal(selected.eventId, expected.id);
  assert.deepEqual(selected.writeRelays, expected.tags.map((tag) => tag[1] + '/'));
});

test('NIP-66 discovery preserves Tor candidates and rejects unsigned monitor reports', async () => {
  const eventA = await makeSignedEvent({
    kind: 30166, created_at: TEST_NOW + 100,
    content: JSON.stringify({ name: 'Relay One', software: 'strfry', version: '1.0' }),
    tags: [['d', 'wss://relay-one.example'], ['n', 'clearnet'], ['rtt-open', '42'], ['rtt-read', '50'], ['rtt-write', '70'], ['T', 'Public'], ['R', '!payment'], ['N', '65']],
  }, 1);
  const eventB = await makeSignedEvent({
    kind: 30166, created_at: TEST_NOW + 110, content: '',
    tags: [['d', 'wss://relay-one.example/'], ['n', 'clearnet'], ['rtt-open', '38'], ['N', '65']],
  }, 2);
  const torEvent = await makeSignedEvent({
    kind: 30166, created_at: TEST_NOW + 120, content: '',
    tags: [['d', 'wss://relay-onion.example/'], ['n', 'tor'], ['rtt-open', '55'], ['R', 'auth']],
  }, 4);
  const forgedEvent = await makeSignedEvent({
    kind: 30166, created_at: TEST_NOW + 130, content: '',
    tags: [['d', 'wss://relay-one.example/'], ['n', 'clearnet'], ['rtt-open', '12']],
  }, 5);
  forgedEvent.sig = '00'.repeat(64);

  class DirectorySocket {
    constructor() {
      this.listeners = new Map();
      queueMicrotask(() => {
        this.emit('open', {});
        for (const event of [eventA, eventB, torEvent, forgedEvent]) {
          this.emit('message', { data: JSON.stringify(['EVENT', 'open-knowledge-vault-nip66', event]) });
        }
        this.emit('message', { data: JSON.stringify(['EOSE', 'open-knowledge-vault-nip66']) });
      });
    }
    addEventListener(type, handler) {
      const handlers = this.listeners.get(type) || [];
      handlers.push(handler);
      this.listeners.set(type, handlers);
    }
    emit(type, payload) { for (const handler of this.listeners.get(type) || []) handler(payload); }
    send() {}
    close() {}
  }
  const result = await discoverNip66Relays('wss://directory.example', { WebSocketImpl: DirectorySocket });
  assert.equal(result.length, 2);
  const clearnet = result.find((item) => item.url === 'wss://relay-one.example/');
  const tor = result.find((item) => item.url === 'wss://relay-onion.example/');
  assert.ok(clearnet);
  assert.ok(tor);
  assert.equal(clearnet.monitorCount, 2);
  assert.equal(clearnet.rttOpenMs, 38);
  assert.equal(clearnet.rttReadMs, null);
  assert.deepEqual(clearnet.supportedNips, [65]);
  assert.deepEqual(clearnet.relayTypes, []);
  assert.equal(clearnet.name, 'Relay One');
  assert.equal(clearnet.software, 'strfry');
  assert.equal(clearnet.version, '1.0');
  assert.deepEqual(tor.networkTypes, ['tor']);
  assert.deepEqual(tor.requirements, ['auth']);
  assert.equal(result.invalidEventCount, 1);
});
