import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const schema = JSON.parse(await readFile(new URL('../schemas/okv-catalog-v1.schema.json', import.meta.url), 'utf8'));
const fixture = JSON.parse(await readFile(new URL('../docs/fixtures/okv-catalog-v1-metadata-only.json', import.meta.url), 'utf8'));

test('OKV catalog export declares the v1 contract and all four entity collections', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.properties.format.const, 'okv-catalog/1');
  for (const key of ['works', 'editions', 'assets', 'collections']) {
    assert.ok(schema.required.includes(key), key + ' must be required');
    assert.equal(schema.properties[key].type, 'array');
  }
});

test('metadata-only fixture is valid-shaped and contains no binary assets or replicas', () => {
  assert.equal(fixture.format, 'okv-catalog/1');
  assert.ok(Number.isFinite(Date.parse(fixture.generated_at)));
  assert.match(fixture.publisher_pubkey, /^[0-9a-f]{64}$/);
  assert.equal(fixture.works.length, 1);
  assert.equal(fixture.editions.length, 1);
  assert.equal(fixture.assets.length, 0);
  assert.equal(fixture.collections.length, 0);
  assert.equal(fixture.editions[0].work_id, fixture.works[0].id);
});

test('schema forbids redistribution for unknown or restricted rights', () => {
  const rules = schema.$defs.rights.allOf;
  assert.ok(rules.some((rule) =>
    rule.if?.properties?.status?.enum?.includes('unknown') &&
    rule.if?.properties?.status?.enum?.includes('restricted') &&
    rule.then?.properties?.distribution_allowed?.const === false
  ));
  assert.ok(rules.some((rule) =>
    rule.if?.properties?.basis?.const === 'unknown' &&
    rule.then?.properties?.distribution_allowed?.const === false
  ));
});

test('schema requires evidence and file-specific attestation for distributable assets', () => {
  const rule = schema.$defs.rights.allOf.find((entry) =>
    entry.if?.properties?.distribution_allowed?.const === true
  );
  assert.ok(rule);
  assert.ok(rule.then.required.includes('attestation'));
  assert.equal(rule.then.properties.status.const, 'assessed');
  assert.equal(rule.then.properties.evidence.minItems, 1);
  assert.ok(schema.$defs.rights.properties.attestation.required.includes('asset_sha256'));
});

test('schema only treats a replica as verified when a timestamped GET hash is recorded', () => {
  const rule = schema.$defs.replica.allOf.find((entry) =>
    entry.if?.properties?.status?.const === 'verified'
  );
  assert.deepEqual(rule.then.required.sort(), ['last_checked_at', 'method', 'observed_sha256'].sort());
  assert.deepEqual(schema.$defs.replica.properties.method.enum, ['GET_SHA256']);
});
