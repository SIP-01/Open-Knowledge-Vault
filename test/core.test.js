import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canDistribute,
  validateRecord,
  sha256Hex,
  buildNsiteManifest,
  validateNamedSiteId,
  buildNsiteSnapshot,
  buildNamedSiteUrl,
  encodeNpub,
  verifySchnorrSignature,
  verifyNostrEvent,
  normalizeCatalog,
} from '../public/core.js';

test('distribution requires an explicit rights attestation and a recognized rights basis', () => {
  assert.equal(canDistribute({ license: 'public-domain', distributionAllowed: true }), true);
  assert.equal(canDistribute({ license: 'cc-by-4.0', distributionAllowed: true }), true);
  assert.equal(canDistribute({ license: 'permission', distributionAllowed: true }), true);
  assert.equal(canDistribute({ license: 'unknown', distributionAllowed: true }), false);
  assert.equal(canDistribute({ license: 'public-domain', distributionAllowed: false }), false);
  assert.equal(canDistribute({ license: 'public-domain' }), false);
});

test('metadata-only records are allowed but unknown rights cannot carry files or redistribution claims', () => {
  assert.equal(validateRecord({ title: 'A book', license: 'public-domain', distributionAllowed: true }).valid, true);
  assert.equal(validateRecord({ title: 'A metadata record', license: 'unknown', distributionAllowed: false }).valid, true);
  assert.equal(validateRecord({ title: '', license: 'public-domain', distributionAllowed: true }).valid, false);
  assert.equal(validateRecord({ title: 'A book', license: 'unknown', distributionAllowed: true }).valid, false);
  assert.equal(validateRecord({ title: 'A book', license: 'unknown', distributionAllowed: false, fileHash: 'a'.repeat(64) }).valid, false);
});

test('SHA-256 helper returns the standard lowercase digest', async () => {
  assert.equal(
    await sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
});

test('named nsite identifiers follow the NIP-5A label rules', () => {
  assert.equal(validateNamedSiteId('vault'), true);
  assert.equal(validateNamedSiteId('a1-b2'), true);
  assert.equal(validateNamedSiteId(''), false);
  assert.equal(validateNamedSiteId('BadCase'), false);
  assert.equal(validateNamedSiteId('ends-'), false);
  assert.equal(validateNamedSiteId('fourteen-char-id'), false);
});

test('Nsite aggregate hash is independent of path-tag input order', async () => {
  const assets = [
    { path: '/index.html', sha256: 'a'.repeat(64) },
    { path: '/app.js', sha256: 'b'.repeat(64) },
  ];
  const first = await buildNsiteManifest({ assets, d: 'vault', title: 'Open Knowledge Vault' });
  const second = await buildNsiteManifest({ assets: [...assets].reverse(), d: 'vault', title: 'Open Knowledge Vault' });
  assert.equal(first.aggregateHash, second.aggregateHash);
  assert.deepEqual(first.tags.filter((tag) => tag[0] === 'path'), second.tags.filter((tag) => tag[0] === 'path'));
  assert.deepEqual(first.tags.find((tag) => tag[0] === 'x'), ['x', first.aggregateHash, 'aggregate']);
});

test('Nsite manifest includes required path tags and server hints', async () => {
  const result = await buildNsiteManifest({
    assets: [{ path: '/index.html', sha256: 'a'.repeat(64) }],
    d: 'vault',
    title: 'Open Knowledge Vault',
    description: 'Rights-aware preservation catalogue',
    servers: ['https://blossom.example'],
  });
  assert.equal(result.kind, 35128);
  assert.ok(result.tags.some((tag) => tag[0] === 'd' && tag[1] === 'vault'));
  assert.ok(result.tags.some((tag) => tag[0] === 'server' && tag[1] === 'https://blossom.example'));
  assert.ok(result.tags.some((tag) => tag[0] === 'path' && tag[1] === '/index.html'));
});

test('catalogue import rejects malformed hashes and does not trust non-HTTPS replica origins', () => {
  const catalog = normalizeCatalog({
    schemaVersion: 1,
    records: [{
      id: 'one', title: 'Public domain item', license: 'public-domain', distributionAllowed: true,
      fileHash: 'a'.repeat(64),
      replicas: ['http://insecure.example', 'https://storage.example/path', 'https://storage.example'],
    }],
  });
  assert.deepEqual(catalog.records[0].replicas, [{ server: 'https://storage.example', verifiedAt: 0 }]);
  assert.throws(() => normalizeCatalog({ schemaVersion: 1, records: [{ title: 'Broken', license: 'public-domain', distributionAllowed: true, fileHash: 'not-a-hash' }] }), /invalid file hash/i);
});

test('catalogue import blocks file payload references without explicit rights', () => {
  assert.throws(() => normalizeCatalog({
    schemaVersion: 1,
    records: [{ title: 'Unknown rights', license: 'unknown', distributionAllowed: false, fileHash: 'a'.repeat(64) }],
  }), /explicit distribution attestation/i);
});

test('BUD-11 upload authorization is human-readable, time-bounded and scoped to one hash and hostname', async () => {
  const { buildUploadAuthEvent } = await import('../public/blossom.js');
  const event = buildUploadAuthEvent({ hash: 'a'.repeat(64), serverHostname: 'blossom.example', nowSeconds: 2_000_000_000 });
  assert.equal(event.kind, 24242);
  assert.equal(event.created_at, 1_999_999_999);
  assert.equal(event.content, 'Upload Blob');
  assert.deepEqual(event.tags, [
    ['t', 'upload'],
    ['expiration', '2000000300'],
    ['x', 'a'.repeat(64)],
    ['server', 'blossom.example'],
  ]);
  assert.throws(() => buildUploadAuthEvent({ hash: 'not-a-hash', serverHostname: 'blossom.example', nowSeconds: 2_000_000_000 }), /sha-256/i);
});

test('catalogue import rejects null, array and non-object records with a useful error', () => {
  for (const record of [null, [], 'not-a-record']) {
    assert.throws(() => normalizeCatalog({ schemaVersion: 1, records: [record] }), /record must be an object/i);
  }
});

test('catalogue import rejects unsafe provenance URLs', () => {
  assert.throws(() => normalizeCatalog({
    schemaVersion: 1,
    records: [{ title: 'Unsafe source', license: 'unknown', sourceUrl: 'javascript:alert(1)' }],
  }), /source url must use http or https/i);
  assert.throws(() => normalizeCatalog({
    schemaVersion: 1,
    records: [{ title: 'Unsafe evidence', license: 'unknown', rightsEvidence: 'data:text/html,hi' }],
  }), /rights evidence url must use http or https/i);
});

test('catalogue import normalizes safe provenance URLs and rejects duplicate IDs', () => {
  const normalized = normalizeCatalog({ schemaVersion: 1, records: [{
    id: 'source-1', title: 'Safe source', license: 'unknown',
    sourceUrl: 'https://example.org/work', rightsEvidence: 'http://example.org/license',
  }] });
  assert.equal(normalized.records[0].sourceUrl, 'https://example.org/work');
  assert.throws(() => normalizeCatalog({ schemaVersion: 1, records: [
    { id: 'same', title: 'One', license: 'unknown' },
    { id: 'same', title: 'Two', license: 'unknown' },
  ] }), /duplicate record id/i);
});

test('Nsite manifests reject encoded traversal and non-canonical asset paths', async () => {
  for (const path of ['/../secret', '/%2e%2e/secret', '/folder%2f..%2fsecret', '//evil.example/file', '/asset.js?x=1', '/asset.js#fragment']) {
    await assert.rejects(() => buildNsiteManifest({ assets: [{ path, sha256: 'a'.repeat(64) }] }), /safe absolute path/i, path);
  }
});

test('Nsite manifests reject non-HTTPS or non-origin server hints', async () => {
  for (const server of ['http://blossom.example', 'https://user:pass@blossom.example', 'https://blossom.example/path']) {
    await assert.rejects(() => buildNsiteManifest({
      assets: [{ path: '/index.html', sha256: 'a'.repeat(64) }], servers: [server],
    }), /server hint must be an https origin/i, server);
  }
});

test('Nsite snapshot copies path tags, one aggregate hash, and the named-site coordinate', async () => {
  const manifest = await buildNsiteManifest({
    assets: [{ path: '/index.html', sha256: 'a'.repeat(64) }, { path: '/app.js', sha256: 'b'.repeat(64) }],
    d: 'vault', title: 'Open Knowledge Vault', servers: ['https://blossom.example'],
  });
  const snapshot = buildNsiteSnapshot({ manifest, pubkey: 'c'.repeat(64), createdAt: 2_000_000_001 });
  assert.equal(snapshot.kind, 5128);
  assert.equal(snapshot.created_at, 2_000_000_001);
  assert.deepEqual(snapshot.tags.filter((tag) => tag[0] === 'path'), manifest.tags.filter((tag) => tag[0] === 'path'));
  assert.deepEqual(snapshot.tags.filter((tag) => tag[0] === 'x'), manifest.tags.filter((tag) => tag[0] === 'x'));
  assert.equal(snapshot.tags.filter((tag) => tag[0] === 'x').length, 1);
  assert.deepEqual(snapshot.tags.find((tag) => tag[0] === 'a'), ['a', `35128:${'c'.repeat(64)}:vault`]);
});

test('Nsite snapshot builder refuses a manifest without one canonical aggregate hash', () => {
  assert.throws(() => buildNsiteSnapshot({ manifest: { kind: 35128, tags: [['d', 'vault'], ['path', '/index.html', 'a'.repeat(64)]], created_at: 1 }, pubkey: 'c'.repeat(64) }), /exactly one aggregate hash/i);
});

test('Nsite asset paths must resolve to file names with extensions', async () => {
  for (const path of ['/', '/docs/', '/about', '/%00hidden.js']) {
    await assert.rejects(() => buildNsiteManifest({ assets: [{ path, sha256: 'a'.repeat(64) }] }), /safe absolute path/i, path);
  }
  await assert.doesNotReject(() => buildNsiteManifest({ assets: [{ path: '/docs/index.html', sha256: 'a'.repeat(64) }] }));
});


test('BIP-340 Schnorr verification passes the official valid vector and rejects a tampered signature', async () => {
  const publicKey = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
  const message = '00'.repeat(32);
  const signature = 'e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0';
  assert.equal(await verifySchnorrSignature(message, signature, publicKey), true);
  assert.equal(await verifySchnorrSignature(message, '00'.repeat(64), publicKey), false);
  assert.equal(await verifySchnorrSignature(message, signature, 'ff'.repeat(32)), false);
  assert.equal(await verifySchnorrSignature('not-an-id', signature, publicKey), false);
});

test('full Nostr event verification checks canonical event ID and Schnorr signature', async () => {
  const event = {
    pubkey: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
    created_at: 1,
    kind: 1,
    tags: [],
    content: 'test',
    id: '00'.repeat(32),
    sig: '00'.repeat(64),
  };
  assert.equal(await verifyNostrEvent(event), false);
  assert.equal(await verifyNostrEvent({ ...event, pubkey: 'bad' }), false);
  assert.equal(await verifyNostrEvent(null), false);
});

test('npub encoding matches the Nostr bech32 public-key encoding', () => {
  const pubkey = '266815e0c9210dfa324c6cba3573b14bee49da4209a9456f9484e5106cd408a5';
  assert.equal(encodeNpub(pubkey), 'npub1ye5ptcxfyyxl5vjvdjar2ua3f0hynkjzpx552mu5snj3qmx5pzjscpknpr');
  assert.throws(() => encodeNpub('not-a-public-key'), /64 lowercase hexadecimal/i);
});

test('named-site gateway URL follows the NIP-5A 50-character base36 pubkey address', () => {
  const pubkey = '266815e0c9210dfa324c6cba3573b14bee49da4209a9456f9484e5106cd408a5';
  const url = new URL(buildNamedSiteUrl(pubkey, 'vault', 'nsite.lol'));
  assert.equal(url.protocol, 'https:');
  assert.equal(url.hostname.endsWith('.nsite.lol'), true);
  assert.equal(url.hostname.split('.')[0].length, 55);
  assert.equal(url.hostname.split('.')[0].slice(50), 'vault');
  assert.throws(() => buildNamedSiteUrl('bad-key', 'vault', 'nsite.lol'), /64-character .*public key/i);
  assert.throws(() => buildNamedSiteUrl(pubkey, 'Invalid', 'nsite.lol'), /valid Nsite identifier/i);
  assert.throws(() => buildNamedSiteUrl(pubkey, 'vault', 'https://evil.example/path'), /hostname only/i);
});
