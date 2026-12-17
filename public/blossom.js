import { sha256Hex, buildNsiteManifest, buildNsiteSnapshot } from './core.js';

function encodeBase64Url(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/=/g, '').split('+').join('-').split('/').join('_');
}

async function assertSignedEventId(event, expectedKind) {
  if (!event || event.kind !== expectedKind || !event.pubkey || !event.id || !event.sig || !Array.isArray(event.tags)) {
    throw new Error('The signer did not return a complete kind-' + expectedKind + ' event.');
  }
  const serialized = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
  const expectedId = await sha256Hex(new TextEncoder().encode(serialized));
  if (expectedId !== event.id) throw new Error('The Nostr signer returned an event whose ID does not match its signed fields.');
}

function normalizeBlossomServer(value) {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Enter an HTTPS Blossom server origin only, without credentials or a path.');
  }
  return { origin: url.origin, hostname: url.hostname.toLowerCase() };
}

function includesMethod(value, method) {
  return String(value || '').split(',').some((item) => item.trim().toUpperCase() === method);
}

export async function supportsBud13(server, hash, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(server.origin + '/' + hash, { method: 'OPTIONS' });
    return response.ok &&
      includesMethod(response.headers.get('Allow'), 'PUT') &&
      includesMethod(response.headers.get('Access-Control-Allow-Methods'), 'PUT');
  } catch {
    return false;
  }
}

export async function probeBlossomServer(serverValue, { fetchImpl = fetch } = {}) {
  const server = normalizeBlossomServer(serverValue);
  const probeHash = '0'.repeat(64);
  let response;
  try {
    response = await fetchImpl(server.origin + '/' + probeHash, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/octet-stream' },
    });
  } catch (error) {
    throw new Error(`${server.origin} could not be reached from this browser (network or CORS): ${error.message || 'request blocked'}.`);
  }
  if (![200, 404, 405].includes(response.status)) {
    throw new Error(`${server.origin} returned an unexpected status (${response.status}) for the read probe.`);
  }
  const bud13 = await supportsBud13(server, probeHash, fetchImpl);
  return {
    server: server.origin,
    reachable: true,
    readEndpoint: 'responsive',
    bud13,
    uploadPlan: bud13 ? 'BUD-13 path upload advertised' : 'BUD-02 /upload fallback will be tested during the first upload',
  };
}

export async function fetchUserBlossomServers(relayValue, pubkey, {
  WebSocketImpl = globalThis.WebSocket,
  timeoutMs = 9000,
  subscriptionId = 'open-knowledge-vault-servers',
} = {}) {
  const relay = new URL(relayValue.trim());
  if (relay.protocol !== 'wss:' && relay.protocol !== 'ws:') throw new Error('A wss:// or ws:// relay is required to discover BUD-03 servers.');
  if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error('A valid 64-character Nostr public key is required.');
  if (typeof WebSocketImpl !== 'function') throw new Error('WebSocket is not available in this browser.');

  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer;
    let foundEvent = null;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (socket?.readyState === 1) socket.send(JSON.stringify(['CLOSE', subscriptionId]));
        socket?.close();
      } catch { /* The request has already settled. */ }
      callback(value);
    };

    const finishWithResults = async () => {
      try {
        const result = foundEvent ? await parseEvent(foundEvent, pubkey) : [];
        finish(resolve, result);
      } catch (error) {
        finish(reject, error);
      }
    };

    try {
      socket = new WebSocketImpl(relay.toString());
    } catch (error) {
      reject(new Error(`Could not connect to ${relay.host}: ${error.message || 'connection failed'}.`));
      return;
    }

    timer = setTimeout(() => { void finishWithResults(); }, timeoutMs);

    socket.addEventListener('open', () => {
      try {
        socket.send(JSON.stringify(['REQ', subscriptionId, {
          kinds: [10063],
          authors: [pubkey],
          limit: 1,
        }]));
      } catch (error) {
        finish(reject, new Error(`Could not request the BUD-03 server list from ${relay.host}: ${error.message || 'send failed'}.`));
      }
    });
    socket.addEventListener('message', (message) => {
      let frame;
      try { frame = JSON.parse(message.data); } catch { return; }
      if (!Array.isArray(frame) || frame[1] !== subscriptionId) return;
      if (frame[0] === 'EVENT' && frame[2]?.kind === 10063 && frame[2]?.pubkey === pubkey) {
        foundEvent = frame[2];
      }
      if (frame[0] === 'EOSE') void finishWithResults();
    });
    socket.addEventListener('error', () => {
      finish(reject, new Error(`Could not read the user's BUD-03 server list from ${relay.host}.`));
    });
    socket.addEventListener('close', () => {
      if (!settled) finish(reject, new Error(`${relay.host} closed before the server list was returned.`));
    });
  });
}

async function parseEvent(event, expectedPubkey) {
  if (!event || event.kind !== 10063 || event.pubkey !== expectedPubkey ||
      !Array.isArray(event.tags) || !Number.isSafeInteger(event.created_at) ||
      typeof event.content !== 'string' || !/^[a-f0-9]{64}$/.test(event.id || '') ||
      !/^[a-f0-9]{128}$/.test(event.sig || '')) {
    throw new Error('The relay returned an invalid kind-10063 server-list event.');
  }
  const serialized = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
  const expectedId = await sha256Hex(new TextEncoder().encode(serialized));
  if (expectedId !== event.id) throw new Error('The BUD-03 event ID does not match its signed fields.');
  const servers = [];
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag[0] !== 'server' || typeof tag[1] !== 'string') continue;
    try {
      const server = normalizeBlossomServer(tag[1]);
      if (!servers.includes(server.origin)) servers.push(server.origin);
    } catch { /* Invalid or non-HTTPS server hints are ignored. */ }
  }
  return servers;
}

export async function fetchUserWriteRelays(relayValue, pubkey, {
  WebSocketImpl = globalThis.WebSocket,
  timeoutMs = 9000,
  subscriptionId = 'open-knowledge-vault-relays',
} = {}) {
  const relay = new URL(relayValue.trim());
  if (relay.protocol !== 'wss:' && relay.protocol !== 'ws:') throw new Error('A wss:// or ws:// bootstrap relay is required to discover NIP-65 relays.');
  if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error('A valid 64-character Nostr public key is required.');
  if (typeof WebSocketImpl !== 'function') throw new Error('WebSocket is not available in this browser.');

  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer;
    let foundEvent = null;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (socket?.readyState === 1) socket.send(JSON.stringify(['CLOSE', subscriptionId]));
        socket?.close();
      } catch { /* The request has already settled. */ }
      callback(value);
    };

    const finishWithResults = async () => {
      try {
        const result = foundEvent ? await parseNip65Event(foundEvent, pubkey) : [];
        finish(resolve, result);
      } catch (error) {
        finish(reject, error);
      }
    };

    try {
      socket = new WebSocketImpl(relay.toString());
    } catch (error) {
      reject(new Error(`Could not connect to ${relay.host}: ${error.message || 'connection failed'}.`));
      return;
    }

    timer = setTimeout(() => { void finishWithResults(); }, timeoutMs);
    socket.addEventListener('open', () => {
      try {
        socket.send(JSON.stringify(['REQ', subscriptionId, {
          kinds: [10002],
          authors: [pubkey],
          limit: 1,
        }]));
      } catch (error) {
        finish(reject, new Error(`Could not request the NIP-65 relay list from ${relay.host}: ${error.message || 'send failed'}.`));
      }
    });
    socket.addEventListener('message', (message) => {
      let frame;
      try { frame = JSON.parse(message.data); } catch { return; }
      if (!Array.isArray(frame) || frame[1] !== subscriptionId) return;
      if (frame[0] === 'EVENT' && frame[2]?.kind === 10002 && frame[2]?.pubkey === pubkey) {
        foundEvent = frame[2];
      }
      if (frame[0] === 'EOSE') void finishWithResults();
    });
    socket.addEventListener('error', () => {
      finish(reject, new Error(`Could not read the user's NIP-65 relay list from ${relay.host}.`));
    });
    socket.addEventListener('close', () => {
      if (!settled) finish(reject, new Error(`${relay.host} closed before the NIP-65 relay list was returned.`));
    });
  });
}

async function parseNip65Event(event, expectedPubkey) {
  if (!event || event.kind !== 10002 || event.pubkey !== expectedPubkey ||
      !Array.isArray(event.tags) || !Number.isSafeInteger(event.created_at) ||
      typeof event.content !== 'string' || !/^[a-f0-9]{64}$/.test(event.id || '') ||
      !/^[a-f0-9]{128}$/.test(event.sig || '')) {
    throw new Error('The relay returned an invalid kind-10002 relay-list event.');
  }
  const serialized = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
  const expectedId = await sha256Hex(new TextEncoder().encode(serialized));
  if (expectedId !== event.id) throw new Error('The NIP-65 event ID does not match its signed fields.');
  const relays = [];
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag[0] !== 'r' || typeof tag[1] !== 'string') continue;
    const marker = tag[2] || '';
    if (marker === 'read' || (marker && marker !== 'write')) continue;
    try {
      const url = new URL(tag[1]);
      if ((url.protocol !== 'wss:' && url.protocol !== 'ws:') || url.username || url.password || url.hash) continue;
      const canonical = url.toString();
      if (!relays.includes(canonical)) relays.push(canonical);
    } catch { /* Invalid relay URLs are ignored. */ }
  }
  return relays;
}

export async function probeNostrRelay(relayValue, { WebSocketImpl = globalThis.WebSocket, timeoutMs = 7000 } = {}) {
  const url = new URL(relayValue.trim());
  if (url.protocol !== 'wss:' && url.protocol !== 'ws:') throw new Error('Relay URLs must use wss:// or ws://.');
  if (typeof WebSocketImpl !== 'function') throw new Error('WebSocket is not available in this browser.');
  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* Probe has already settled. */ }
      callback(value);
    };
    try {
      socket = new WebSocketImpl(url.toString());
    } catch (error) {
      reject(new Error(`${url.host} connection failed: ${error.message || 'connection refused'}.`));
      return;
    }
    timer = setTimeout(() => finish(reject, new Error(`${url.host} did not complete its WebSocket handshake in time.`)), timeoutMs);
    socket.addEventListener('open', () => finish(resolve, { relay: url.toString(), connected: true }));
    socket.addEventListener('error', () => finish(reject, new Error(`${url.host} WebSocket connection failed.`)));
    socket.addEventListener('close', () => {
      if (!settled) finish(reject, new Error(`${url.host} closed before the connection was established.`));
    });
  });
}

export function buildUploadAuthEvent({ hash, hashes, serverHostname, serverHostnames, nowSeconds = Math.floor(Date.now() / 1000) }) {
  const normalizedHashes = [...new Set(hashes || (hash ? [hash] : []))];
  const normalizedServers = [...new Set(serverHostnames || (serverHostname ? [serverHostname] : []))];
  if (!normalizedHashes.length || normalizedHashes.some((value) => !/^[a-f0-9]{64}$/.test(value))) {
    throw new Error('Upload authorization requires one or more lowercase SHA-256 hashes.');
  }
  if (!normalizedServers.length || normalizedServers.some((value) => !/^[a-z0-9.-]+$/.test(value) || value !== value.toLowerCase())) {
    throw new Error('Upload authorization requires one or more lowercase server hostnames.');
  }
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 2) throw new Error('Upload authorization clock is invalid.');
  return {
    kind: 24242,
    created_at: nowSeconds - 1,
    content: 'Upload Blob',
    tags: [
      ['t', 'upload'],
      ['expiration', String(nowSeconds + 300)],
      ...normalizedHashes.map((value) => ['x', value]),
      ...normalizedServers.map((value) => ['server', value]),
    ],
  };
}

export async function createUploadAuthorization(provider, serverValues, hashes) {
  if (!provider || typeof provider.signEvent !== 'function') throw new Error('A NIP-07 signer is required for Blossom upload authorization.');
  const servers = [...new Set(serverValues.map(normalizeBlossomServer))];
  const unsigned = buildUploadAuthEvent({ hashes, serverHostnames: servers.map((server) => server.hostname) });
  const signed = await provider.signEvent(unsigned);
  await assertSignedEventId(signed, 24242);
  return 'Nostr ' + encodeBase64Url(signed);
}

async function signBuds11Upload(provider, server, hash) {
  return createUploadAuthorization(provider, [server.origin], [hash]);
}

function validateBlobDescriptor(descriptor, hash) {
  if (!descriptor || descriptor.sha256 !== hash) throw new Error('The BUD-02 blob descriptor hash does not match the uploaded file.');
  if (typeof descriptor.url !== 'string') throw new Error('The BUD-02 server returned no public blob URL in its descriptor.');
  let url;
  try { url = new URL(descriptor.url); } catch { throw new Error('The BUD-02 server returned an invalid blob URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || !url.pathname.toLowerCase().includes(hash)) {
    throw new Error('The BUD-02 descriptor must contain an HTTPS blob URL with the matching content hash.');
  }
}

async function verifyReadBack(server, hash, fetchImpl, path = '/' + hash) {
  const response = await fetchImpl(server.origin + path, { method: 'GET', cache: 'no-store' });
  if (!response.ok) throw new Error('Upload was accepted by ' + server.origin + ', but read-back verification failed (' + response.status + ').');
  const actualHash = await sha256Hex(await response.arrayBuffer());
  if (actualHash !== hash) throw new Error('The returned blob from ' + server.origin + ' did not match its SHA-256 address.');
}

export async function uploadBlob(serverValue, blob, provider, { fetchImpl = fetch, authorization: suppliedAuthorization } = {}) {
  const server = normalizeBlossomServer(serverValue);
  if (!(blob instanceof Blob)) throw new Error('A Blob or File is required for upload.');
  const hash = await sha256Hex(blob);
  const authorization = suppliedAuthorization || await signBuds11Upload(provider, server, hash);
  const supportsPathUpload = await supportsBud13(server, hash, fetchImpl);
  let uploadMethod = 'BUD-02';

  if (supportsPathUpload) {
    const response = await fetchImpl(server.origin + '/' + hash, {
      method: 'PUT',
      headers: {
        Authorization: authorization,
        'Content-Type': blob.type || 'application/octet-stream',
        'X-SHA-256': hash,
      },
      body: blob,
    });
    if (response.ok) uploadMethod = 'BUD-13';
    else if (![404, 405, 501].includes(response.status)) {
      const reason = response.headers.get('X-Reason');
      throw new Error('BUD-13 upload to ' + server.origin + ' failed (' + response.status + ')' + (reason ? ': ' + reason : '') + '.');
    }
  }

  if (uploadMethod === 'BUD-02') {
    const response = await fetchImpl(server.origin + '/upload', {
      method: 'PUT',
      headers: {
        Authorization: authorization,
        'Content-Type': blob.type || 'application/octet-stream',
        'X-SHA-256': hash,
      },
      body: blob,
    });
    if (![200, 201].includes(response.status)) {
      const reason = response.headers.get('X-Reason');
      throw new Error('BUD-02 upload to ' + server.origin + ' failed (' + response.status + ')' + (reason ? ': ' + reason : '') + '.');
    }
    let descriptor;
    try { descriptor = await response.json(); }
    catch { throw new Error('The BUD-02 server did not return a valid JSON blob descriptor.'); }
    validateBlobDescriptor(descriptor, hash);
  }

  await verifyReadBack(server, hash, fetchImpl);
  return { server: server.origin, hash, verified: true, uploadMethod };
}

export async function publishEventToRelay(relayUrl, event, timeoutMs = 12000, { WebSocketImpl = globalThis.WebSocket } = {}) {
  const url = new URL(relayUrl.trim());
  if (url.protocol !== 'wss:' && url.protocol !== 'ws:') throw new Error('Relay URLs must use wss:// or ws://.');
  if (typeof WebSocketImpl !== 'function') throw new Error('WebSocket is not available in this environment.');

  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer;

    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* The promise is already being settled. */ }
      callback(value);
    };

    try {
      socket = new WebSocketImpl(url.toString());
    } catch (error) {
      reject(new Error(`Could not connect to relay ${url.host}: ${error.message || 'connection failed'}.`));
      return;
    }

    timer = setTimeout(() => {
      finish(reject, new Error(`${url.host} did not acknowledge the event in time.`));
    }, timeoutMs);

    socket.addEventListener('open', () => {
      try {
        socket.send(JSON.stringify(['EVENT', event]));
      } catch (error) {
        finish(reject, new Error(`Could not send the event to relay ${url.host}: ${error.message || 'send failed'}.`));
      }
    });
    socket.addEventListener('message', (message) => {
      let frame;
      try { frame = JSON.parse(message.data); } catch { return; }
      if (!Array.isArray(frame) || frame[0] !== 'OK' || frame[1] !== event.id) return;
      if (frame[2] === true) {
        finish(resolve, { relay: url.toString(), accepted: true, message: frame[3] || '' });
      } else {
        finish(reject, new Error(`${url.host} rejected the event: ${frame[3] || 'unspecified reason'}`));
      }
    });
    socket.addEventListener('error', () => {
      finish(reject, new Error(`Could not connect to relay ${url.host}.`));
    });
    socket.addEventListener('close', () => {
      finish(reject, new Error(`${url.host} closed the connection before acknowledging the event.`));
    });
  });
}

export async function publishNsite({ provider, serverValues, relayValues, assets, siteId = 'vault', title, description, source }) {
  if (!provider || typeof provider.signEvent !== 'function') throw new Error('A NIP-07 compatible Nostr signer is required.');
  const servers = [...new Set(serverValues.map(normalizeBlossomServer).map((server) => server.origin))];
  const relays = [...new Set(relayValues.map((value) => value.trim()).filter(Boolean))];
  if (!servers.length) throw new Error('Configure at least one Blossom server.');
  if (!relays.length) throw new Error('Configure at least one Nostr relay.');
  if (!Array.isArray(assets) || !assets.length) throw new Error('At least one static site asset is required.');

  const preparedAssets = await Promise.all(assets.map(async (asset) => {
    const blob = asset.blob instanceof Blob ? asset.blob : new Blob([asset.data], { type: asset.type || 'application/octet-stream' });
    return { path: asset.path, blob, sha256: await sha256Hex(blob) };
  }));
  const uploadAuthorization = await createUploadAuthorization(provider, servers, preparedAssets.map((asset) => asset.sha256));
  const results = await Promise.all(preparedAssets.map(async (asset) => {
    const replicas = await Promise.allSettled(servers.map((server) => uploadBlob(server, asset.blob, provider, { authorization: uploadAuthorization })));
    const verifiedServers = replicas.filter((result) => result.status === 'fulfilled').map((result) => result.value.server);
    if (!verifiedServers.length) throw new Error('No Blossom server stored and verified ' + asset.path + '.');
    return { path: asset.path, sha256: asset.sha256, servers: verifiedServers };
  }));

  const commonServers = servers.filter((server) => results.every((asset) => asset.servers.includes(server)));
  const serverHints = commonServers.length ? commonServers : [...new Set(results.flatMap((asset) => asset.servers))];
  const manifest = await buildNsiteManifest({
    assets: results.map(({ path, sha256 }) => ({ path, sha256 })),
    d: siteId,
    title,
    description,
    servers: serverHints,
  });
  if (source) manifest.tags.push(['source', source]);
  const signed = await provider.signEvent({
    kind: manifest.kind,
    created_at: manifest.created_at,
    content: manifest.content,
    tags: manifest.tags,
  });
  await assertSignedEventId(signed, 35128);

  const snapshotUnsigned = buildNsiteSnapshot({ manifest: signed, pubkey: signed.pubkey });
  const snapshot = await provider.signEvent(snapshotUnsigned);
  await assertSignedEventId(snapshot, 5128);

  const publications = await Promise.allSettled(relays.map(async (relay) => {
    const manifestReceipt = await publishEventToRelay(relay, signed);
    await publishEventToRelay(relay, snapshot);
    return { relay: manifestReceipt.relay, manifestAccepted: true, snapshotAccepted: true };
  }));
  const accepted = publications.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  if (!accepted.length) {
    throw new Error('The site assets were uploaded, but no configured relay acknowledged both the Nsite manifest and its immutable snapshot. The signed events remain available only in this browser session; retry publication.');
  }
  return { event: signed, snapshot, assets: results, relays: accepted, serverHints };
}

export function getNostrExtension() {
  if (typeof window === 'undefined' || !window.nostr || typeof window.nostr.signEvent !== 'function') {
    throw new Error('No NIP-07 signer detected. Unlock a Nostr browser extension, then retry.');
  }
  return window.nostr;
}
