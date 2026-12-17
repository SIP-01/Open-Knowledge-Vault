import { sha256Hex, buildNsiteManifest, buildNsiteSnapshot, verifyNostrEvent } from './core.js';

function encodeBase64Url(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/=/g, '').split('+').join('-').split('/').join('_');
}

async function assertSignedEventId(event, expectedKind, expectedPubkey = '') {
  if (!event || event.kind !== expectedKind) {
    throw new Error('The signer did not return the expected kind-' + expectedKind + ' event.');
  }
  if (expectedPubkey && event.pubkey !== expectedPubkey) {
    throw new Error('The signer returned an event for a different Nostr account.');
  }
  if (!(await verifyNostrEvent(event))) {
    throw new Error('The signer returned an event with an invalid Nostr event ID or Schnorr signature.');
  }
  return event;
}

export function buildNip55RequestUri({ type, payload = '', callbackUrl, currentUser = '', returnType = 'event', compressionType = 'none' }) {
  const allowedTypes = new Set(['get_public_key', 'sign_event']);
  if (!allowedTypes.has(type)) throw new Error('Unsupported NIP-55 request type.');
  if (typeof callbackUrl !== 'string' || !/^https:\/\//.test(callbackUrl)) {
    throw new Error('NIP-55 web requests require an HTTPS callback URL.');
  }
  if (type === 'sign_event' && (!payload || typeof payload !== 'string')) {
    throw new Error('NIP-55 sign_event requires a serialized event payload.');
  }
  if (type === 'get_public_key' && payload) throw new Error('NIP-55 get_public_key does not accept a payload.');
  if (currentUser && !/^[a-f0-9]{64}$/.test(currentUser)) throw new Error('NIP-55 current_user must be a 64-character hexadecimal pubkey.');
  const params = new URLSearchParams({
    type,
    callbackUrl,
    ...(currentUser ? { current_user: currentUser } : {}),
    ...(type === 'sign_event' ? { returnType, compressionType } : {}),
  });
  return 'nostrsigner:' + (payload ? encodeURIComponent(payload) : '') + '?' + params.toString();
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

export async function supportsBud13(server, hash, fetchImpl = fetch, { signal } = {}) {
  try {
    const response = await fetchImpl(server.origin + '/' + hash, { method: 'OPTIONS', signal });
    return response.ok &&
      includesMethod(response.headers.get('Allow'), 'PUT') &&
      includesMethod(response.headers.get('Access-Control-Allow-Methods'), 'PUT');
  } catch {
    return false;
  }
}

export async function probeBlossomServer(serverValue, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  const server = normalizeBlossomServer(serverValue);
  const probeHash = '0'.repeat(64);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeoutDuration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 5000;
  const timeout = controller ? setTimeout(() => controller.abort(), timeoutDuration) : null;
  try {
    let response;
    try {
      response = await fetchImpl(server.origin + '/' + probeHash, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/octet-stream' },
        signal: controller?.signal,
      });
    } catch (error) {
      if (controller?.signal.aborted) {
        throw new Error(`${server.origin} did not answer the read probe within ${timeoutDuration} ms.`);
      }
      throw new Error(`${server.origin} could not be reached from this browser (network or CORS): ${error.message || 'request blocked'}.`);
    }
    if (![200, 404, 405].includes(response.status)) {
      throw new Error(`${server.origin} returned an unexpected status (${response.status}) for the read probe.`);
    }
    const bud13 = await supportsBud13(server, probeHash, fetchImpl, { signal: controller?.signal });
    return {
      server: server.origin,
      reachable: true,
      readEndpoint: 'responsive',
      bud13,
      uploadPlan: bud13 ? 'BUD-13 path upload advertised' : 'BUD-02 /upload fallback will be tested during the first upload',
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function normalizeRelayUrl(value, { secureOnly = false } = {}) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new Error('Enter a valid Nostr relay WebSocket URL.'); }
  if ((url.protocol !== 'wss:' && url.protocol !== 'ws:') ||
      (secureOnly && url.protocol !== 'wss:') ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Relay URLs must use ws:// or wss:// without credentials, query strings or fragments.');
  }
  return url.toString();
}

export async function queryRelayEvents(relayValue, subscriptionId, filter, {
  WebSocketImpl = globalThis.WebSocket,
  timeoutMs = 9000,
} = {}) {
  const relayUrl = normalizeRelayUrl(relayValue);
  if (typeof WebSocketImpl !== 'function') throw new Error('WebSocket is not available in this browser.');
  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer;
    const events = [];
    const finish = (ok, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (socket?.readyState === 1) socket.send(JSON.stringify(['CLOSE', subscriptionId]));
        socket?.close();
      } catch { /* The request has already settled. */ }
      if (ok) resolve(value);
      else reject(value);
    };
    const partialOrReject = (error) => {
      if (events.length) finish(true, { relay: relayUrl, events, partial: true, error: error.message });
      else finish(false, error);
    };
    try {
      socket = new WebSocketImpl(relayUrl);
    } catch (error) {
      reject(new Error('Could not connect to ' + new URL(relayUrl).host + ': ' + (error.message || 'connection failed') + '.'));
      return;
    }
    timer = setTimeout(() => finish(true, { relay: relayUrl, events, timedOut: true }), timeoutMs);
    socket.addEventListener('open', () => {
      try {
        socket.send(JSON.stringify(['REQ', subscriptionId, filter]));
      } catch (error) {
        partialOrReject(new Error('Could not query ' + new URL(relayUrl).host + ': ' + (error.message || 'send failed') + '.'));
      }
    });
    socket.addEventListener('message', (message) => {
      let frame;
      try { frame = JSON.parse(message.data); } catch { return; }
      if (!Array.isArray(frame) || frame[1] !== subscriptionId) return;
      if (frame[0] === 'EVENT' && frame[2] && typeof frame[2] === 'object') events.push(frame[2]);
      if (frame[0] === 'EOSE') finish(true, { relay: relayUrl, events, partial: false });
      if (frame[0] === 'CLOSED') partialOrReject(new Error(String(frame[2] || 'Relay closed the subscription.')));
    });
    socket.addEventListener('error', () => partialOrReject(new Error('Could not query ' + new URL(relayUrl).host + '; the relay connection failed.')));
    socket.addEventListener('close', () => {
      if (!settled) partialOrReject(new Error(new URL(relayUrl).host + ' closed before the query completed.'));
    });
  });
}

async function eventIdMatches(event) {
  if (!event || !Number.isSafeInteger(event.created_at) ||
      event.created_at > Math.floor(Date.now() / 1000) + 300) return false;
  return verifyNostrEvent(event);
}

function parseBlossomServerEvent(event, expectedPubkey, sourceRelay = '') {
  if (!event || event.kind !== 10063 || event.pubkey !== expectedPubkey || !Array.isArray(event.tags)) return null;
  const servers = [];
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag[0] !== 'server' || typeof tag[1] !== 'string') continue;
    try {
      const url = new URL(tag[1]);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
          (url.pathname !== '/' && url.pathname !== '')) continue;
      if (!servers.includes(url.origin)) servers.push(url.origin);
    } catch { /* Invalid or non-HTTPS server hints are ignored. */ }
  }
  return {
    servers,
    createdAt: event.created_at,
    eventId: event.id,
    sourceRelay,
  };
}

export async function fetchUserBlossomServerList(relayValue, pubkey, { subscriptionId = 'open-knowledge-vault-servers', ...options } = {}) {
  if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error('A valid 64-character Nostr public key is required.');
  const result = await queryRelayEvents(relayValue, subscriptionId, {
    kinds: [10063],
    authors: [pubkey],
    limit: 10,
  }, options);
  const candidates = [];
  let invalidEventCount = 0;
  for (const event of result.events) {
    if (event.kind !== 10063 || event.pubkey !== pubkey) continue;
    if (!(await eventIdMatches(event))) { invalidEventCount++; continue; }
    const parsed = parseBlossomServerEvent(event, pubkey, result.relay);
    if (parsed) candidates.push(parsed);
  }
  candidates.sort((a, b) => b.createdAt - a.createdAt || a.eventId.localeCompare(b.eventId));
  if (!candidates.length) {
    return invalidEventCount || result.timedOut || result.partial
      ? { servers: [], createdAt: 0, invalidEventCount, invalidOnly: invalidEventCount > 0, emptyOnly: true,
          partial: result.partial === true, timedOut: result.timedOut === true }
      : null;
  }
  return { ...candidates[0], invalidEventCount, partial: result.partial === true, timedOut: result.timedOut === true };
}

export async function fetchUserBlossomServers(relayValue, pubkey, options = {}) {
  const result = await fetchUserBlossomServerList(relayValue, pubkey, options);
  return result?.servers || [];
}

function parseNip65Event(event, expectedPubkey, sourceRelay = '') {
  if (!event || event.kind !== 10002 || event.pubkey !== expectedPubkey || !Array.isArray(event.tags)) return null;
  const roles = new Map();
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag[0] !== 'r' || typeof tag[1] !== 'string') continue;
    const marker = tag[2] || '';
    if (marker && marker !== 'read' && marker !== 'write') continue;
    try {
      const canonical = normalizeRelayUrl(tag[1], { secureOnly: true });
      const role = roles.get(canonical) || { read: false, write: false };
      if (!marker) { role.read = true; role.write = true; }
      else role[marker] = true;
      roles.set(canonical, role);
    } catch { /* Invalid, insecure or credential-bearing URLs are ignored. */ }
  }
  const bothRelays = [...roles].filter(([, role]) => role.read && role.write).map(([url]) => url);
  const readRelays = [...roles].filter(([, role]) => role.read).map(([url]) => url);
  const writeRelays = [...roles].filter(([, role]) => role.write).map(([url]) => url);
  return {
    readRelays,
    writeRelays,
    bothRelays,
    createdAt: event.created_at,
    eventId: event.id,
    sourceRelay,
  };
}

export async function fetchUserNip65RelayList(relayValue, pubkey, { subscriptionId = 'open-knowledge-vault-relays', ...options } = {}) {
  if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error('A valid 64-character Nostr public key is required.');
  const result = await queryRelayEvents(relayValue, subscriptionId, {
    kinds: [10002],
    authors: [pubkey],
    limit: 10,
  }, options);
  const candidates = [];
  let invalidEventCount = 0;
  for (const event of result.events) {
    if (event.kind !== 10002 || event.pubkey !== pubkey) continue;
    if (!(await eventIdMatches(event))) { invalidEventCount++; continue; }
    const parsed = parseNip65Event(event, pubkey, result.relay);
    if (parsed) candidates.push(parsed);
  }
  candidates.sort((a, b) => b.createdAt - a.createdAt || a.eventId.localeCompare(b.eventId));
  if (!candidates.length) {
    return invalidEventCount || result.timedOut || result.partial
      ? { readRelays: [], writeRelays: [], bothRelays: [], createdAt: 0, invalidEventCount,
          invalidOnly: invalidEventCount > 0, emptyOnly: true, partial: result.partial === true, timedOut: result.timedOut === true }
      : null;
  }
  return { ...candidates[0], invalidEventCount, partial: result.partial === true, timedOut: result.timedOut === true };
}

export async function fetchUserWriteRelays(relayValue, pubkey, options = {}) {
  const result = await fetchUserNip65RelayList(relayValue, pubkey, options);
  return result?.writeRelays || [];
}

export async function discoverNip66Relays(relayValue, {
  WebSocketImpl = globalThis.WebSocket,
  subscriptionId = 'open-knowledge-vault-nip66',
  timeoutMs = 10000,
  limit = 160,
  sinceSeconds = 30 * 24 * 60 * 60,
} = {}) {
  const since = Math.max(0, Math.floor(Date.now() / 1000) - sinceSeconds);
  const result = await queryRelayEvents(relayValue, subscriptionId, {
    kinds: [30166],
    since,
    limit,
  }, { WebSocketImpl, timeoutMs });
  const byUrl = new Map();
  let invalidEventCount = 0;
  for (const event of result.events) {
    if (event.kind !== 30166) continue;
    if (!(await eventIdMatches(event))) { invalidEventCount++; continue; }
    const dTag = event.tags.find((tag) => Array.isArray(tag) && tag[0] === 'd' && typeof tag[1] === 'string');
    if (!dTag) continue;
    let relay;
    try { relay = normalizeRelayUrl(dTag[1], { secureOnly: true }); }
    catch { continue; }
    const network = event.tags.find((tag) => Array.isArray(tag) && tag[0] === 'n')?.[1] || '';
    const numberTag = (name) => {
      const value = Number(event.tags.find((tag) => Array.isArray(tag) && tag[0] === name)?.[1]);
      return Number.isFinite(value) && value >= 0 ? value : null;
    };
    let nip11 = {};
    try {
      const parsed = event.content ? JSON.parse(event.content) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) nip11 = parsed;
    } catch { /* NIP-11 content is optional; the relay's tags still provide discovery hints. */ }
    const existing = byUrl.get(relay) || {
      url: relay,
      monitorCount: 0,
      lastReportedAt: 0,
      rttOpenMs: null,
      rttReadMs: null,
      rttWriteMs: null,
      supportedNips: [],
      relayTypes: [],
      requirements: [],
      networkTypes: [],
      monitorPubkeys: [],
      name: '',
      description: '',
      software: '',
      version: '',
    };
    if (!existing.monitorPubkeys.includes(event.pubkey)) existing.monitorPubkeys.push(event.pubkey);
    existing.monitorCount = existing.monitorPubkeys.length;
    if (network && !existing.networkTypes.includes(network)) existing.networkTypes.push(network);
    if (event.created_at > existing.lastReportedAt ||
        (event.created_at === existing.lastReportedAt && (!existing.lastEventId || event.id < existing.lastEventId))) {
      existing.lastReportedAt = event.created_at;
      existing.lastEventId = event.id;
      existing.rttOpenMs = numberTag('rtt-open');
      existing.rttReadMs = numberTag('rtt-read');
      existing.rttWriteMs = numberTag('rtt-write');
      const taggedNips = event.tags
        .filter((tag) => Array.isArray(tag) && tag[0] === 'N' && /^\d+$/.test(tag[1] || ''))
        .map((tag) => Number(tag[1]));
      existing.supportedNips = taggedNips.length ? taggedNips :
        (Array.isArray(nip11.supported_nips) ? nip11.supported_nips.filter(Number.isSafeInteger) : []);
      existing.relayTypes = event.tags
        .filter((tag) => Array.isArray(tag) && tag[0] === 'T' && typeof tag[1] === 'string')
        .map((tag) => tag[1]);
      existing.requirements = event.tags
        .filter((tag) => Array.isArray(tag) && tag[0] === 'R' && typeof tag[1] === 'string')
        .map((tag) => tag[1]);
      existing.limitations = nip11.limitation && typeof nip11.limitation === 'object' ? nip11.limitation : {};
      existing.name = typeof nip11.name === 'string' ? nip11.name.slice(0, 100) : existing.name;
      existing.description = typeof nip11.description === 'string' ? nip11.description.slice(0, 500) : existing.description;
      existing.software = typeof nip11.software === 'string' ? nip11.software.slice(0, 200) : existing.software;
      existing.version = typeof nip11.version === 'string' ? nip11.version.slice(0, 80) : existing.version;
    }
    byUrl.set(relay, existing);
  }
  const relays = [...byUrl.values()]
    .sort((a, b) => b.monitorCount - a.monitorCount || b.lastReportedAt - a.lastReportedAt)
    .map((item) => ({ ...item, sourceRelay: result.relay, directoryPartial: result.partial === true }));
  relays.invalidEventCount = invalidEventCount;
  relays.partial = result.partial === true;
  relays.timedOut = result.timedOut === true;
  return relays;
}

export async function fetchNip11Info(relayValue, {
  fetchImpl = fetch,
  timeoutMs = 6500,
} = {}) {
  const relay = new URL(normalizeRelayUrl(relayValue, { secureOnly: true }));
  relay.protocol = 'https:';
  relay.hash = '';
  relay.search = '';
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(relay.toString(), {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/nostr+json, application/json;q=0.9' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok) throw new Error('NIP-11 returned HTTP ' + response.status + '.');
    const info = await response.json();
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('NIP-11 response was not a JSON object.');
    return {
      name: typeof info.name === 'string' ? info.name.slice(0, 100) : '',
      description: typeof info.description === 'string' ? info.description.slice(0, 500) : '',
      software: typeof info.software === 'string' ? info.software.slice(0, 200) : '',
      version: typeof info.version === 'string' ? info.version.slice(0, 80) : '',
      supportedNips: Array.isArray(info.supported_nips) ? info.supported_nips.filter(Number.isSafeInteger) : [],
      limitation: info.limitation && typeof info.limitation === 'object' ? info.limitation : {},
      source: 'self-reported NIP-11',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function probeNostrRelay(relayValue, { WebSocketImpl = globalThis.WebSocket, timeoutMs = 7000 } = {}) {
  const relayUrl = normalizeRelayUrl(relayValue);
  if (typeof WebSocketImpl !== 'function') throw new Error('WebSocket is not available in this browser.');
  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer;
    const startedAt = Date.now();
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* Probe has already settled. */ }
      callback(value);
    };
    try {
      socket = new WebSocketImpl(relayUrl);
    } catch (error) {
      reject(new Error(new URL(relayUrl).host + ' connection failed: ' + (error.message || 'connection refused') + '.'));
      return;
    }
    timer = setTimeout(() => finish(reject, new Error(new URL(relayUrl).host + ' did not complete its WebSocket handshake in time.')), timeoutMs);
    socket.addEventListener('open', () => finish(resolve, {
      relay: relayUrl,
      connected: true,
      latencyMs: Date.now() - startedAt,
    }));
    socket.addEventListener('error', () => finish(reject, new Error(new URL(relayUrl).host + ' WebSocket connection failed.')));
    socket.addEventListener('close', () => {
      if (!settled) finish(reject, new Error(new URL(relayUrl).host + ' closed before the connection was established.'));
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

export async function createUploadAuthorization(provider, serverValues, hashes, { expectedPubkey = '' } = {}) {
  if (!provider || typeof provider.signEvent !== 'function') throw new Error('A Nostr signer is required for Blossom upload authorization.');
  const servers = [...new Set(serverValues.map(normalizeBlossomServer))];
  const unsigned = buildUploadAuthEvent({ hashes, serverHostnames: servers.map((server) => server.hostname) });
  const signed = await provider.signEvent(unsigned);
  await assertSignedEventId(signed, 24242, expectedPubkey);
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

export async function publishNsite({ provider, expectedPubkey = '', serverValues, relayValues, assets, siteId = 'vault', title, description, source }) {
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
  const uploadAuthorization = await createUploadAuthorization(provider, servers, preparedAssets.map((asset) => asset.sha256), { expectedPubkey });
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
  await assertSignedEventId(signed, 35128, expectedPubkey);

  const snapshotUnsigned = buildNsiteSnapshot({ manifest: signed, pubkey: signed.pubkey });
  const snapshot = await provider.signEvent(snapshotUnsigned);
  await assertSignedEventId(snapshot, 5128, signed.pubkey);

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
