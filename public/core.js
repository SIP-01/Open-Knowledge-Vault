export const CATALOG_SCHEMA_VERSION = 1;

export const STARTER_BLOSSOM_SERVERS = Object.freeze([
  'https://blossom.nostr.build',
  'https://cdn.nostrcheck.me',
]);

export const STARTER_READ_RELAYS = Object.freeze([
  'wss://relay.primal.net/',
  'wss://relay.damus.io/',
  'wss://nos.lol/',
  'wss://relay.ditto.pub/',
]);

export const STARTER_WRITE_RELAYS = Object.freeze([
  'wss://relay.primal.net/',
  'wss://nos.lol/',
  'wss://relay.damus.io/',
]);

export function resolveNetworkSettings(storedValue, { hasSavedSettings = false } = {}) {
  const stored = storedValue && typeof storedValue === 'object' && !Array.isArray(storedValue)
    ? storedValue
    : {};
  const legacyRelays = Array.isArray(stored.relays) ? stored.relays : [];

  return {
    servers: Array.isArray(stored.servers)
      ? [...stored.servers]
      : hasSavedSettings
        ? []
        : [...STARTER_BLOSSOM_SERVERS],
    readRelays: Array.isArray(stored.readRelays)
      ? [...stored.readRelays]
      : legacyRelays.length
        ? [...legacyRelays]
        : [...STARTER_READ_RELAYS],
    relays: Array.isArray(stored.relays)
      ? [...stored.relays]
      : hasSavedSettings
        ? []
        : [...STARTER_WRITE_RELAYS],
    siteId: typeof stored.siteId === 'string' ? stored.siteId : 'vault',
    siteTitle: typeof stored.siteTitle === 'string' ? stored.siteTitle : 'Open Knowledge Vault',
    gatewayHost: typeof stored.gatewayHost === 'string' ? stored.gatewayHost : 'nsite.lol',
  };
}

export const LICENSES = Object.freeze({
  'public-domain': 'Public domain',
  'cc0': 'CC0 1.0',
  'cc-by-4.0': 'CC BY 4.0',
  'cc-by-sa-4.0': 'CC BY-SA 4.0',
  'cc-by-nc-4.0': 'CC BY-NC 4.0',
  'cc-by-nd-4.0': 'CC BY-ND 4.0',
  'permission': 'Explicit permission',
  'own-work': 'My own work',
  'unknown': 'Unknown / metadata only',
});

export function canDistribute(record) {
  return Boolean(
    record &&
    record.distributionAllowed === true &&
    typeof record.license === 'string' &&
    Object.hasOwn(LICENSES, record.license) &&
    record.license !== 'unknown'
  );
}

export function validateRecord(record) {
  const errors = [];
  if (!record || typeof record !== 'object') return { valid: false, errors: ['Record must be an object.'] };
  if (typeof record.title !== 'string' || !record.title.trim()) errors.push('A title is required.');
  if (typeof record.license !== 'string' || !Object.hasOwn(LICENSES, record.license)) errors.push('Choose a supported rights label.');
  if (record.distributionAllowed === true && record.license === 'unknown') {
    errors.push('Unknown rights cannot be marked for redistribution.');
  }
  if (record.fileHash && !canDistribute(record)) {
    errors.push('A binary file can only be attached when redistribution rights are explicitly attested.');
  }
  if (record.fileHash && !/^[a-f0-9]{64}$/.test(record.fileHash)) errors.push('The file hash must be a SHA-256 hex digest.');
  return { valid: errors.length === 0, errors };
}

export async function sha256Hex(input) {
  const bytes = input instanceof ArrayBuffer
    ? input
    : ArrayBuffer.isView(input)
      ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
      : input instanceof Blob
        ? await input.arrayBuffer()
        : new TextEncoder().encode(String(input)).buffer;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}


const SECP256K1_P = (1n << 256n) - (1n << 32n) - 977n;
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP256K1_G = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};
const SECP256K1_INFINITY = { X: 0n, Y: 1n, Z: 0n };

function modCurve(value, modulus = SECP256K1_P) {
  const result = value % modulus;
  return result < 0n ? result + modulus : result;
}

function powCurve(base, exponent, modulus = SECP256K1_P) {
  let value = modCurve(base, modulus);
  let result = 1n;
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * value) % modulus;
    value = (value * value) % modulus;
    power >>= 1n;
  }
  return result;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function bytesToBigInt(bytes) {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function jacobianDouble(point) {
  if (point.Z === 0n || point.Y === 0n) return SECP256K1_INFINITY;
  const a = (point.X * point.X) % SECP256K1_P;
  const b = (point.Y * point.Y) % SECP256K1_P;
  const c = (b * b) % SECP256K1_P;
  const d = modCurve(2n * modCurve((point.X + b) ** 2n - a - c));
  const e = (3n * a) % SECP256K1_P;
  const f = (e * e) % SECP256K1_P;
  const x = modCurve(f - 2n * d);
  const y = modCurve(e * modCurve(d - x) - 8n * c);
  const z = (2n * point.Y * point.Z) % SECP256K1_P;
  return { X: x, Y: y, Z: z };
}

function jacobianAdd(left, right) {
  if (left.Z === 0n) return right;
  if (right.Z === 0n) return left;
  const z1z1 = (left.Z * left.Z) % SECP256K1_P;
  const z2z2 = (right.Z * right.Z) % SECP256K1_P;
  const u1 = (left.X * z2z2) % SECP256K1_P;
  const u2 = (right.X * z1z1) % SECP256K1_P;
  const s1 = (left.Y * right.Z * z2z2) % SECP256K1_P;
  const s2 = (right.Y * left.Z * z1z1) % SECP256K1_P;
  if (u1 === u2) return s1 === s2 ? jacobianDouble(left) : SECP256K1_INFINITY;
  const h = modCurve(u2 - u1);
  const i = (2n * h % SECP256K1_P) ** 2n % SECP256K1_P;
  const j = (h * i) % SECP256K1_P;
  const r = (2n * modCurve(s2 - s1)) % SECP256K1_P;
  const v = (u1 * i) % SECP256K1_P;
  const x = modCurve(r * r - j - 2n * v);
  const y = modCurve(r * modCurve(v - x) - 2n * s1 * j);
  const z = modCurve(((left.Z + right.Z) ** 2n - z1z1 - z2z2) * h);
  return { X: x, Y: y, Z: z };
}

function scalarMultiplyCurve(scalar, point) {
  let value = scalar;
  let result = SECP256K1_INFINITY;
  let addend = { X: point.x, Y: point.y, Z: 1n };
  while (value > 0n) {
    if (value & 1n) result = jacobianAdd(result, addend);
    addend = jacobianDouble(addend);
    value >>= 1n;
  }
  return result;
}

function jacobianToAffine(point) {
  if (point.Z === 0n) return null;
  const inverse = powCurve(point.Z, SECP256K1_P - 2n);
  const inverseSquared = (inverse * inverse) % SECP256K1_P;
  return {
    x: (point.X * inverseSquared) % SECP256K1_P,
    y: (point.Y * inverseSquared % SECP256K1_P * inverse) % SECP256K1_P,
  };
}

function liftXEven(x) {
  if (x >= SECP256K1_P) return null;
  const square = modCurve(x * x % SECP256K1_P * x + 7n);
  const yCandidate = powCurve(square, (SECP256K1_P + 1n) / 4n);
  if (yCandidate * yCandidate % SECP256K1_P !== square) return null;
  const y = (yCandidate & 1n) === 0n ? yCandidate : SECP256K1_P - yCandidate;
  return { x, y };
}

async function bip340TaggedHash(tag, message) {
  const tagHash = hexToBytes(await sha256Hex(new TextEncoder().encode(tag)));
  const input = new Uint8Array(tagHash.length * 2 + message.length);
  input.set(tagHash, 0);
  input.set(tagHash, tagHash.length);
  input.set(message, tagHash.length * 2);
  return hexToBytes(await sha256Hex(input));
}

/**
 * Verify a BIP-340 Schnorr signature over secp256k1.
 * messageHex is the 32-byte Nostr event ID; pubkeyHex is the x-only key.
 */
export async function verifySchnorrSignature(messageHex, signatureHex, pubkeyHex) {
  if (!/^[a-f0-9]{64}$/.test(messageHex || '') ||
      !/^[a-f0-9]{128}$/.test(signatureHex || '') ||
      !/^[a-f0-9]{64}$/.test(pubkeyHex || '')) return false;
  try {
    const message = hexToBytes(messageHex);
    const signature = hexToBytes(signatureHex);
    const publicKeyBytes = hexToBytes(pubkeyHex);
    const publicKey = liftXEven(bytesToBigInt(publicKeyBytes));
    if (!publicKey) return false;

    const r = bytesToBigInt(signature.subarray(0, 32));
    const s = bytesToBigInt(signature.subarray(32, 64));
    if (r >= SECP256K1_P || s >= SECP256K1_N) return false;

    const challengeInput = new Uint8Array(96);
    challengeInput.set(signature.subarray(0, 32), 0);
    challengeInput.set(publicKeyBytes, 32);
    challengeInput.set(message, 64);
    const challenge = bytesToBigInt(await bip340TaggedHash('BIP0340/challenge', challengeInput)) % SECP256K1_N;

    const sG = scalarMultiplyCurve(s, SECP256K1_G);
    const minusEP = scalarMultiplyCurve((SECP256K1_N - challenge) % SECP256K1_N, publicKey);
    const point = jacobianToAffine(jacobianAdd(sG, minusEP));
    return Boolean(point && (point.y & 1n) === 0n && point.x === r);
  } catch {
    return false;
  }
}

export async function verifyNostrEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event) ||
      !/^[a-f0-9]{64}$/.test(event.pubkey || '') ||
      !/^[a-f0-9]{64}$/.test(event.id || '') ||
      !/^[a-f0-9]{128}$/.test(event.sig || '') ||
      !Number.isSafeInteger(event.created_at) || event.created_at < 0 ||
      !Number.isSafeInteger(event.kind) || event.kind < 0 || event.kind > 65535 ||
      typeof event.content !== 'string' ||
      !Array.isArray(event.tags) ||
      event.tags.some((tag) => !Array.isArray(tag) || tag.some((value) => typeof value !== 'string'))) return false;

  const serialized = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
  const calculatedId = await sha256Hex(new TextEncoder().encode(serialized));
  if (calculatedId !== event.id) return false;
  return verifySchnorrSignature(event.id, event.sig, event.pubkey);
}

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function bech32Polymod(values) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) checksum ^= generators[i];
    }
  }
  return checksum >>> 0;
}

function bech32HrpExpand(hrp) {
  return [
    ...[...hrp].map((character) => character.charCodeAt(0) >>> 5),
    0,
    ...[...hrp].map((character) => character.charCodeAt(0) & 31),
  ];
}

function convertBits(data, fromBits, toBits, pad = true) {
  let accumulator = 0;
  let bitCount = 0;
  const output = [];
  const maxValue = (1 << toBits) - 1;
  const maxAccumulator = (1 << (fromBits + toBits - 1)) - 1;
  for (const value of data) {
    if (value < 0 || (value >>> fromBits) !== 0) throw new Error('Invalid public key data for npub encoding.');
    accumulator = ((accumulator << fromBits) | value) & maxAccumulator;
    bitCount += fromBits;
    while (bitCount >= toBits) {
      bitCount -= toBits;
      output.push((accumulator >>> bitCount) & maxValue);
    }
  }
  if (pad) {
    if (bitCount) output.push((accumulator << (toBits - bitCount)) & maxValue);
  } else if (bitCount >= fromBits || ((accumulator << (toBits - bitCount)) & maxValue)) {
    throw new Error('Invalid padding while encoding the Nostr public key.');
  }
  return output;
}

function bech32Encode(hrp, words) {
  const values = [...bech32HrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0];
  const polymod = bech32Polymod(values) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, index) => (polymod >>> (5 * (5 - index))) & 31);
  return hrp + '1' + [...words, ...checksum].map((word) => BECH32_CHARSET[word]).join('');
}

export function encodeNpub(pubkeyHex) {
  if (typeof pubkeyHex !== 'string' || !/^[a-f0-9]{64}$/.test(pubkeyHex)) {
    throw new Error('A Nostr public key must be 64 lowercase hexadecimal characters.');
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(pubkeyHex.slice(i * 2, i * 2 + 2), 16);
  return bech32Encode('npub', convertBits(bytes, 8, 5, true));
}

export function validateNamedSiteId(value) {
  return typeof value === 'string' && /^[a-z0-9-]{1,13}$/.test(value) && !value.endsWith('-');
}

export function buildNamedSiteUrl(pubkey, d = 'vault', gatewayHost = 'nsite.lol') {
  if (!/^[a-f0-9]{64}$/.test(pubkey || '')) {
    throw new Error('Named-site URL requires a 64-character hexadecimal public key.');
  }
  if (!validateNamedSiteId(d)) throw new Error('A valid Nsite identifier is required.');
  const hostValue = String(gatewayHost || '').trim().toLowerCase();
  let host;
  try { host = new URL('https://' + hostValue); } catch { throw new Error('Gateway must be a hostname only, without a scheme or path.'); }
  if (host.protocol !== 'https:' || host.username || host.password || host.port ||
      host.pathname !== '/' || host.search || host.hash || host.hostname !== hostValue ||
      !hostValue.includes('.')) {
    throw new Error('Gateway must be a hostname only, without a scheme or path.');
  }
  const pubkeyB36 = BigInt('0x' + pubkey).toString(36).padStart(50, '0');
  if (pubkeyB36.length !== 50) throw new Error('Public key could not be encoded as a canonical NIP-5A label.');
  return 'https://' + pubkeyB36 + d + '.' + hostValue + '/';
}

export async function buildNsiteManifest({ assets, d = 'vault', title = 'Open Knowledge Vault', description = '', servers = [], createdAt = Math.floor(Date.now() / 1000) }) {
  if (!validateNamedSiteId(d)) throw new Error('Nsite ID must be 1–13 lowercase letters, digits or hyphens, and cannot end in a hyphen.');
  if (!Array.isArray(assets) || assets.length === 0) throw new Error('At least one site asset is required.');

  const normalized = assets.map((asset) => {
    const path = asset?.path;
    let decodedPath = '';
    try { decodedPath = decodeURIComponent(path); } catch { /* malformed escapes are rejected below */ }
    const unsafePath = typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') ||
      path.includes('\\') || path.includes('?') || path.includes('#') || path.includes('\0') ||
      !decodedPath || /[\u0000-\u001f\u007f]/.test(decodedPath) ||
      decodedPath.split('/').some((part) => part === '.' || part === '..') ||
      !/\.[^./]+$/.test(decodedPath.split('/').pop() || '') ||
      /%(?:2f|5c)/i.test(path);
    if (unsafePath) throw new Error('Every Nsite asset must use a safe absolute path.');
    if (!/^[a-f0-9]{64}$/.test(asset.sha256 || '')) throw new Error(`Invalid SHA-256 hash for ${path}.`);
    return { path, sha256: asset.sha256 };
  });

  if (new Set(normalized.map((asset) => asset.path)).size !== normalized.length) {
    throw new Error('Nsite asset paths must be unique.');
  }

  const pathTags = normalized
    .map(({ path, sha256 }) => ['path', path, sha256])
    .sort((a, b) => a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
  const aggregateInput = pathTags
    .map(([, path, sha256]) => `${sha256} ${path}\n`)
    .sort()
    .join('');
  const aggregateHash = await sha256Hex(new TextEncoder().encode(aggregateInput));
  const normalizedServers = [...new Set(servers)].map((server) => {
    let url;
    try { url = new URL(server); } catch { throw new Error('Every Nsite server hint must be an HTTPS origin.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
      throw new Error('Every Nsite server hint must be an HTTPS origin.');
    }
    return url.origin;
  });
  const tags = [
    ['d', d],
    ...pathTags,
    ['x', aggregateHash, 'aggregate'],
    ...normalizedServers.map((server) => ['server', server]),
    ['title', title],
  ];
  if (description) tags.push(['description', description]);

  return {
    kind: 35128,
    created_at: createdAt,
    content: '',
    tags,
    aggregateHash,
  };
}

export function buildNsiteSnapshot({ manifest, pubkey, createdAt = Math.floor(Date.now() / 1000) }) {
  if (!manifest || ![15128, 35128].includes(manifest.kind) || !Array.isArray(manifest.tags)) {
    throw new Error('A valid NIP-5A root or named-site manifest is required.');
  }
  if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error("Snapshot requires the signing author’s 64-character hexadecimal public key.");
  const pathTags = manifest.tags.filter((tag) => tag[0] === 'path');
  const aggregateTags = manifest.tags.filter((tag) => tag[0] === 'x' && tag[2] === 'aggregate');
  if (!pathTags.length || aggregateTags.length !== 1 || !/^[a-f0-9]{64}$/.test(aggregateTags[0][1] || '')) {
    throw new Error('The source manifest must contain path tags and exactly one aggregate hash.');
  }
  const dTag = manifest.kind === 35128 ? manifest.tags.find((tag) => tag[0] === 'd') : null;
  if (manifest.kind === 35128 && (!dTag || !validateNamedSiteId(dTag[1]))) {
    throw new Error('The named-site manifest must contain a valid d identifier.');
  }
  const identifier = manifest.kind === 35128 ? dTag[1] : '';
  const address = `${manifest.kind}:${pubkey}:${identifier}`;
  const tags = [
    ['a', address],
    ...pathTags.map((tag) => [...tag]),
    [...aggregateTags[0]],
  ];
  const lineageTag = manifest.tags.find((tag) => tag[0] === 'A');
  if (lineageTag) tags.push([...lineageTag]);
  for (const name of ['server', 'title', 'description', 'source']) {
    for (const tag of manifest.tags.filter((item) => item[0] === name)) tags.push([...tag]);
  }
  return { kind: 5128, created_at: createdAt, content: '', tags };
}

function normalizeProvenanceUrl(value, fieldName, title) {
  const raw = String(value || '').trim().slice(0, 2000);
  if (!raw) return '';
  let url;
  try { url = new URL(raw); }
  catch { throw new Error(`Record “${title}” has an invalid ${fieldName} URL.`); }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    throw new Error(`Record “${title}”: ${fieldName} URL must use HTTP or HTTPS and cannot contain credentials.`);
  }
  return url.toString();
}

export function normalizeCatalog(value) {
  if (!value || typeof value !== 'object' || value.schemaVersion !== CATALOG_SCHEMA_VERSION || !Array.isArray(value.records)) {
    throw new Error('Unsupported catalogue file. Expected Open Knowledge Vault schema version 1.');
  }
  const ids = new Set();
  const records = value.records.map((record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('Imported catalogue record must be an object.');
    }
    const title = String(record.title || '').trim().slice(0, 500);
    if (!title) throw new Error('Imported catalogue contains a record with no title.');
    const id = String(record.id || crypto.randomUUID()).slice(0, 100);
    if (ids.has(id)) throw new Error(`Imported catalogue contains duplicate record ID “${id}”.`);
    ids.add(id);
    const normalized = {
      id,
      title,
      authors: Array.isArray(record.authors) ? record.authors.map((author) => String(author).slice(0, 160)).slice(0, 50) : [],
      year: String(record.year || '').slice(0, 20),
      identifier: String(record.identifier || '').slice(0, 200),
      sourceUrl: normalizeProvenanceUrl(record.sourceUrl, 'source', title),
      openAccessUrl: normalizeProvenanceUrl(record.openAccessUrl, 'open-access landing page', title),
      sourceProvider: ['openalex', 'crossref', 'europeana', 'project-gutenberg', 'internet-archive', 'nostrxiv', 'nostr-archive'].includes(record.sourceProvider) ? record.sourceProvider : '',
      sourceEventId: /^[a-f0-9]{64}$/.test(record.sourceEventId || '') ? record.sourceEventId : '',
      sourceEventKind: [30023, 35359].includes(record.sourceEventKind) ? record.sourceEventKind : null,
      sourcePubkey: /^[a-f0-9]{64}$/.test(record.sourcePubkey || '') ? record.sourcePubkey : '',
      sourceCreatedAt: Number.isSafeInteger(record.sourceCreatedAt) && record.sourceCreatedAt >= 0 ? record.sourceCreatedAt : 0,
      sourceCoordinate: String(record.sourceCoordinate || '').slice(0, 300),
      subjects: Array.isArray(record.subjects) ? [...new Set(record.subjects.map((subject) => String(subject).trim().slice(0, 100)).filter(Boolean))].slice(0, 20) : [],
      sourceRecordId: String(record.sourceRecordId || '').slice(0, 300),
      sourceMetadataLicense: String(record.sourceMetadataLicense || '').slice(0, 200),
      venue: String(record.venue || '').trim().slice(0, 200),
      usCopyrightStatus: ['reported-public-domain-us', 'reported-copyrighted', 'unknown'].includes(record.usCopyrightStatus) ? record.usCopyrightStatus : 'unknown',
      license: Object.hasOwn(LICENSES, record.license) ? record.license : 'unknown',
      rightsEvidence: normalizeProvenanceUrl(record.rightsEvidence, 'rights evidence', title),
      distributionAllowed: record.distributionAllowed === true,
      notes: String(record.notes || '').slice(0, 4000),
      fileName: record.fileName ? String(record.fileName).slice(0, 255) : '',
      fileSize: Number.isFinite(record.fileSize) ? record.fileSize : null,
      mimeType: String(record.mimeType || '').slice(0, 160),
      fileHash: /^[a-f0-9]{64}$/.test(record.fileHash || '') ? record.fileHash : '',
      replicas: Array.isArray(record.replicas) ? record.replicas.slice(0, 10).flatMap((replica) => {
        const rawServer = typeof replica === 'string' ? replica : replica?.server;
        if (typeof rawServer !== 'string') return [];
        try {
          const url = new URL(rawServer);
          if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return [];
          return [{ server: url.origin, verifiedAt: typeof replica === 'object' && Number.isFinite(replica.verifiedAt) ? replica.verifiedAt : 0 }];
        } catch { return []; }
      }) : [],
      createdAt: Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
    };
    if (record.fileHash && !/^[a-f0-9]{64}$/.test(String(record.fileHash))) throw new Error(`Record “${normalized.title}” contains an invalid file hash.`);
    if (normalized.fileHash && !canDistribute(normalized)) throw new Error(`Record “${normalized.title}” contains a file hash without an explicit distribution attestation.`);
    return normalized;
  });
  return { schemaVersion: CATALOG_SCHEMA_VERSION, exportedAt: value.exportedAt || new Date().toISOString(), records };
}
