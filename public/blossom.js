import { sha256Hex, buildNsiteManifest } from './core.js';

function encodeBase64Url(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function assertSignedEventId(event, expectedKind) {
  if (!event || event.kind !== expectedKind || !event.pubkey || !event.id || !event.sig || !Array.isArray(event.tags)) {
    throw new Error(`The signer did not return a complete kind-${expectedKind} event.`);
  }
  const serialized = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
  const expectedId = await sha256Hex(new TextEncoder().encode(serialized));
  if (expectedId !== event.id) throw new Error('The Nostr signer returned an event whose ID does not match its signed fields.');
}

function normalizeBlossomServer(value) {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:') throw new Error('Blossom servers must use HTTPS.');
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Enter a Blossom server origin only, for example https://blossom.example.');
  }
  return { origin: url.origin, hostname: url.hostname.toLowerCase() };
}

export function buildUploadAuthEvent({ hash, serverHostname, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (!/^[a-f0-9]{64}$/.test(hash || '')) throw new Error('Upload authorization requires a lowercase SHA-256 hash.');
  if (!/^[a-z0-9.-]+$/.test(serverHostname || '') || serverHostname !== serverHostname.toLowerCase()) {
    throw new Error('Upload authorization requires a lowercase server hostname.');
  }
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 2) throw new Error('Upload authorization clock is invalid.');
  return {
    kind: 24242,
    created_at: nowSeconds - 1,
    content: 'Upload Blob',
    tags: [
      ['t', 'upload'],
      ['expiration', String(nowSeconds + 300)],
      ['x', hash],
      ['server', serverHostname],
    ],
  };
}

async function signBuds11Upload(provider, server, hash) {
  const unsigned = buildUploadAuthEvent({ hash, serverHostname: server.hostname });
  const signed = await provider.signEvent(unsigned);
  await assertSignedEventId(signed, 24242);
  return `Nostr ${encodeBase64Url(signed)}`;
}

export async function uploadBlob(serverValue, blob, provider) {
  const server = normalizeBlossomServer(serverValue);
  const hash = await sha256Hex(blob);
  const authorization = await signBuds11Upload(provider, server, hash);
  const response = await fetch(`${server.origin}/${hash}`, {
    method: 'PUT',
    headers: {
      Authorization: authorization,
      'Content-Type': blob.type || 'application/octet-stream',
      'X-SHA-256': hash,
    },
    body: blob,
  });
  if (!response.ok) {
    const reason = response.headers.get('X-Reason');
    throw new Error(`Upload to ${server.origin} failed (${response.status})${reason ? `: ${reason}` : ''}.`);
  }

  const verify = await fetch(`${server.origin}/${hash}`, { method: 'GET' });
  if (!verify.ok) throw new Error(`Upload was accepted by ${server.origin}, but read-back verification failed (${verify.status}).`);
  const actualHash = await sha256Hex(await verify.arrayBuffer());
  if (actualHash !== hash) throw new Error(`The returned blob from ${server.origin} did not match its SHA-256 address.`);
  return { server: server.origin, hash, verified: true };
}

export async function publishEventToRelay(relayUrl, event, timeoutMs = 12000) {
  const url = new URL(relayUrl.trim());
  if (url.protocol !== 'wss:' && url.protocol !== 'ws:') throw new Error('Relay URLs must use wss:// or ws://.');

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url.toString());
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`${url.host} did not acknowledge the event in time.`));
    }, timeoutMs);

    socket.addEventListener('open', () => socket.send(JSON.stringify(['EVENT', event])));
    socket.addEventListener('message', (message) => {
      let frame;
      try { frame = JSON.parse(message.data); } catch { return; }
      if (frame[0] !== 'OK' || frame[1] !== event.id) return;
      clearTimeout(timer);
      socket.close();
      if (frame[2] === true) resolve({ relay: url.toString(), accepted: true, message: frame[3] || '' });
      else reject(new Error(`${url.host} rejected the event: ${frame[3] || 'unspecified reason'}`));
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error(`Could not connect to relay ${url.host}.`));
    });
  });
}

export async function publishNsite({ provider, serverValues, relayValues, assets, siteId = 'vault', title, description }) {
  if (!provider?.signEvent) throw new Error('A NIP-07 compatible Nostr signer is required.');
  const servers = [...new Set(serverValues.map(normalizeBlossomServer).map((server) => server.origin))];
  const relays = [...new Set(relayValues.map((value) => value.trim()).filter(Boolean))];
  if (!servers.length) throw new Error('Configure at least one Blossom server.');
  if (!relays.length) throw new Error('Configure at least one Nostr relay.');

  const results = await Promise.all(assets.map(async (asset) => {
    const blob = asset.blob instanceof Blob ? asset.blob : new Blob([asset.data], { type: asset.type || 'application/octet-stream' });
    const hash = await sha256Hex(blob);
    const replicas = await Promise.allSettled(servers.map((server) => uploadBlob(server, blob, provider)));
    const verifiedServers = replicas.filter((result) => result.status === 'fulfilled').map((result) => result.value.server);
    if (!verifiedServers.length) throw new Error(`No Blossom server stored and verified ${asset.path}.`);
    return { path: asset.path, sha256: hash, servers: verifiedServers };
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
  const signed = await provider.signEvent({
    kind: manifest.kind,
    created_at: manifest.created_at,
    content: manifest.content,
    tags: manifest.tags,
  });
  await assertSignedEventId(signed, 35128);

  const publications = await Promise.allSettled(relays.map((relay) => publishEventToRelay(relay, signed)));
  const accepted = publications.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  if (!accepted.length) {
    throw new Error('The site assets were uploaded, but no configured relay acknowledged the Nsite manifest. The signed event remains available to retry.');
  }
  return { event: signed, assets: results, relays: accepted, serverHints };
}

export function getNostrExtension() {
  if (typeof window === 'undefined' || !window.nostr || typeof window.nostr.signEvent !== 'function') {
    throw new Error('No NIP-07 signer detected. Unlock a Nostr browser extension, then retry.');
  }
  return window.nostr;
}
