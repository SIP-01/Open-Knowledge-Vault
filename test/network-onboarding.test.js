import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STARTER_BLOSSOM_SERVERS,
  STARTER_READ_RELAYS,
  STARTER_WRITE_RELAYS,
  resolveNetworkSettings,
} from '../public/core.js';

test('a fresh OKV install starts with editable Blossom and Nostr relay suggestions', () => {
  const settings = resolveNetworkSettings({}, { hasSavedSettings: false });
  assert.deepEqual(settings.servers, STARTER_BLOSSOM_SERVERS);
  assert.deepEqual(settings.readRelays, STARTER_READ_RELAYS);
  assert.deepEqual(settings.relays, STARTER_WRITE_RELAYS);
  assert.equal(settings.servers.length >= 2, true);
  assert.ok(settings.servers.includes('https://cdn.nostrcheck.me'));
  assert.ok(settings.servers.includes('https://blossom.nostr.build'));
  assert.equal(settings.readRelays.length >= 2, true);
  assert.equal(settings.relays.length >= 2, true);
});

test('saved empty server and relay lists stay empty instead of being repopulated', () => {
  const settings = resolveNetworkSettings({
    servers: [],
    readRelays: [],
    relays: [],
  }, { hasSavedSettings: true });
  assert.deepEqual(settings.servers, []);
  assert.deepEqual(settings.readRelays, []);
  assert.deepEqual(settings.relays, []);
});


test('unreadable saved settings never restore Blossom uploads or public write destinations', () => {
  const settings = resolveNetworkSettings({}, { hasSavedSettings: true });
  assert.deepEqual(settings.servers, []);
  assert.deepEqual(settings.readRelays, STARTER_READ_RELAYS);
  assert.deepEqual(settings.relays, []);
});

test('legacy saved relay settings remain available in both read and write roles', () => {
  const legacy = ['wss://relay.example'];
  const settings = resolveNetworkSettings({ relays: legacy }, { hasSavedSettings: true });
  assert.deepEqual(settings.readRelays, legacy);
  assert.deepEqual(settings.relays, legacy);
  assert.deepEqual(settings.servers, []);
});

test('an existing configuration with no Blossom server field does not silently add upload destinations', () => {
  const settings = resolveNetworkSettings({ readRelays: ['wss://read.example'], relays: [] }, { hasSavedSettings: true });
  assert.deepEqual(settings.servers, []);
  assert.deepEqual(settings.readRelays, ['wss://read.example']);
  assert.deepEqual(settings.relays, []);
});

test('starter settings are cloned so editing one user list cannot mutate global defaults', () => {
  const first = resolveNetworkSettings({}, { hasSavedSettings: false });
  first.servers.pop();
  first.readRelays.pop();
  first.relays.pop();
  const second = resolveNetworkSettings({}, { hasSavedSettings: false });
  assert.deepEqual(second.servers, STARTER_BLOSSOM_SERVERS);
  assert.deepEqual(second.readRelays, STARTER_READ_RELAYS);
  assert.deepEqual(second.relays, STARTER_WRITE_RELAYS);
});
