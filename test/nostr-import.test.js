import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCatalog } from '../public/core.js';
import { normalizeNostrPublication, searchNostrPublications } from '../public/nostr-import.js';

const PUBKEY = 'a'.repeat(64);
const EVENT_ID = 'b'.repeat(64);
const SIGNATURE = 'c'.repeat(128);

function publication(overrides = {}) {
  return {
    id: EVENT_ID,
    pubkey: PUBKEY,
    created_at: 1_798_000_000,
    kind: 30023,
    tags: [
      ['d', 'paper-identifier'],
      ['t', 'nostrxiv'],
      ['title', 'A Decentralized Knowledge Network'],
      ['author', 'Ada Example'],
      ['author', 'Grace Example'],
      ['published_at', '1798000000'],
      ['doi', '10.5555/example.42'],
      ['venue', 'Open Research Journal'],
      ['t', 'distributed systems'],
      ['t', 'preservation'],
      ['summary', 'This abstract must not be copied into the catalogue.'],
      ['url', 'https://files.example/private-paper.pdf'],
    ],
    content: 'Full paper body must never be copied into catalogue metadata.',
    sig: SIGNATURE,
    ...overrides,
  };
}

test('normalizes a verified NostrXiv NIP-23 event as metadata-only provenance', async () => {
  const record = await normalizeNostrPublication(publication(), { verifyEvent: async () => true });

  assert.equal(record.title, 'A Decentralized Knowledge Network');
  assert.deepEqual(record.authors, ['Ada Example', 'Grace Example']);
  assert.equal(record.year, '2026');
  assert.equal(record.venue, 'Open Research Journal');
  assert.equal(record.identifier, '10.5555/example.42');
  assert.equal(record.sourceUrl, 'https://doi.org/10.5555/example.42');
  assert.equal(record.sourceProvider, 'nostrxiv');
  assert.equal(record.sourceRecordId, '30023:' + PUBKEY + ':paper-identifier');
  assert.equal(record.sourceEventId, EVENT_ID);
  assert.equal(record.sourceEventKind, 30023);
  assert.equal(record.sourcePubkey, PUBKEY);
  assert.equal(record.sourceCreatedAt, 1_798_000_000);
  assert.equal(record.license, 'unknown');
  assert.equal(record.distributionAllowed, false);
  assert.equal(record.fileHash, undefined);
  assert.equal(record.openAccessUrl, '');
  assert.doesNotMatch(record.notes, /This abstract must not be copied/);
  assert.doesNotMatch(record.notes, /Full paper body/);
  assert.deepEqual(record.subjects, ['distributed systems', 'preservation']);
});

test('normalizes the Paper Relay archive marker without conflating it with NIP-23', async () => {
  const event = publication({
    kind: 35359,
    tags: publication().tags.map((tag) => tag[0] === 't' && tag[1] === 'nostrxiv' ? ['t', 'nostr-archive'] : tag),
  });
  const record = await normalizeNostrPublication(event, { verifyEvent: async () => true });

  assert.equal(record.sourceProvider, 'nostr-archive');
  assert.equal(record.sourceEventKind, 35359);
  assert.equal(record.sourceRecordId, '35359:' + PUBKEY + ':paper-identifier');
  assert.equal(record.license, 'unknown');
  assert.equal(record.distributionAllowed, false);
});

test('rejects oversized event content before spending time on signature verification', async () => {
  let verificationCalled = false;
  await assert.rejects(
    () => normalizeNostrPublication(publication({ content: 'x'.repeat(16_385) }), {
      verifyEvent: async () => { verificationCalled = true; return true; },
    }),
    /size limit/i,
  );
  assert.equal(verificationCalled, false);
});

test('rejects archive events with excessive tag counts before signature verification', async () => {
  let verificationCalled = false;
  await assert.rejects(
    () => normalizeNostrPublication(publication({
      tags: Array.from({ length: 129 }, (_, index) => ['x', String(index)]),
    }), {
      verifyEvent: async () => { verificationCalled = true; return true; },
    }),
    /size limit/i,
  );
  assert.equal(verificationCalled, false);
});

test('rejects generic long-form posts and unmarked addressable events', async () => {
  await assert.rejects(
    () => normalizeNostrPublication(publication({ tags: [['d', 'x'], ['title', 'Not an archive record']] }), { verifyEvent: async () => true }),
    /not a supported archive publication/i,
  );
});

test('rejects events whose Nostr signature or event identity does not verify', async () => {
  await assert.rejects(
    () => normalizeNostrPublication(publication(), { verifyEvent: async () => false }),
    /signature verification failed/i,
  );
});

test('rejects archive records without stable addressable identifiers or titles', async () => {
  await assert.rejects(
    () => normalizeNostrPublication(publication({ tags: [['t', 'nostrxiv'], ['title', 'Missing d tag']] }), { verifyEvent: async () => true }),
    /stable d tag/i,
  );
  await assert.rejects(
    () => normalizeNostrPublication(publication({ tags: [['d', 'paper'], ['t', 'nostrxiv']] }), { verifyEvent: async () => true }),
    /title/i,
  );
});

test('catalogue normalization preserves Nostr event provenance without granting file rights', async () => {
  const record = await normalizeNostrPublication(publication(), { verifyEvent: async () => true });
  const imported = normalizeCatalog({ schemaVersion: 1, records: [{ ...record, id: 'nostr-import-1' }] }).records[0];

  assert.equal(imported.sourceProvider, 'nostrxiv');
  assert.equal(imported.sourceEventId, EVENT_ID);
  assert.equal(imported.sourcePubkey, PUBKEY);
  assert.equal(imported.sourceCoordinate, '30023:' + PUBKEY + ':paper-identifier');
  assert.equal(imported.venue, 'Open Research Journal');
  assert.equal(imported.license, 'unknown');
  assert.equal(imported.distributionAllowed, false);
  assert.equal(imported.fileHash, '');
});

test('relay search merges verified results, deduplicates versions and filters locally', async () => {
  const older = publication({ id: 'd'.repeat(64), created_at: 1_700_000_000, tags: [
    ['d', 'paper-identifier'], ['t', 'nostrxiv'], ['title', 'Decentralized Knowledge Network'],
  ] });
  const newer = publication({ id: 'e'.repeat(64), created_at: 1_800_000_000 });
  const unrelated = publication({ id: 'f'.repeat(64), tags: [
    ['d', 'other'], ['t', 'nostrxiv'], ['title', 'Marine Biology'],
  ] });
  const result = await searchNostrPublications('decentralized knowledge', ['wss://relay.one', 'wss://relay.two'], {
    verifyEvent: async () => true,
    queryRelayEvents: async (relay) => ({
      relay,
      events: relay.includes('one') ? [older, unrelated] : [newer],
      partial: false,
    }),
  });

  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].sourceEventId, 'e'.repeat(64));
  assert.equal(result.provider, 'nostr');
  assert.equal(result.relaysQueried, 2);
});

test('relay search matches the structured publication venue without searching boilerplate notes', async () => {
  const result = await searchNostrPublications('Open Research Journal', ['wss://relay.one'], {
    verifyEvent: async () => true,
    queryRelayEvents: async (relay) => ({ relay, events: [publication()], partial: false }),
  });

  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].venue, 'Open Research Journal');
});

test('relay search reports failure only when every configured relay fails', async () => {
  await assert.rejects(
    () => searchNostrPublications('archive', ['wss://relay.one', 'wss://relay.two'], {
      verifyEvent: async () => true,
      queryRelayEvents: async () => { throw new Error('offline'); },
    }),
    /could not query any configured relay/i,
  );
});

test('relay search distinguishes incomplete relay responses from connection failures', async () => {
  const result = await searchNostrPublications('decentralized knowledge', ['wss://relay.one', 'wss://relay.two'], {
    verifyEvent: async () => true,
    queryRelayEvents: async (relay) => ({
      relay,
      events: relay.includes('one') ? [publication()] : [],
      partial: relay.includes('two'),
      timedOut: false,
    }),
  });

  assert.equal(result.partial, true);
  assert.equal(result.relaysQueried, 2);
  assert.equal(result.relaysFailed, 0);
  assert.equal(result.relaysIncomplete, 1);
});

test('relay search rejects invalid and excessive relay inputs before connecting', async () => {
  await assert.rejects(
    () => searchNostrPublications('archive', ['https://not-a-relay.example'], {
      verifyEvent: async () => true,
      queryRelayEvents: async () => { throw new Error('must not connect'); },
    }),
    /valid nostr relay/i,
  );
  await assert.rejects(
    () => searchNostrPublications('archive', Array.from({ length: 10 }, (_, index) => 'wss://r' + index + '.example'), {
      verifyEvent: async () => true,
      queryRelayEvents: async () => { throw new Error('must not connect'); },
    }),
    /maximum of 8 relays/i,
  );
});
