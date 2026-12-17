export const CATALOG_SCHEMA_VERSION = 1;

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
      sourceProvider: ['openalex', 'crossref', 'europeana', 'project-gutenberg', 'internet-archive'].includes(record.sourceProvider) ? record.sourceProvider : '',
      sourceRecordId: String(record.sourceRecordId || '').slice(0, 300),
      sourceMetadataLicense: String(record.sourceMetadataLicense || '').slice(0, 200),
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
