import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const schema = JSON.parse(await readFile(new URL('../schemas/okv-catalog-v1.schema.json', import.meta.url), 'utf8'));
const fixture = JSON.parse(await readFile(new URL('../docs/fixtures/okv-catalog-v1-metadata-only.json', import.meta.url), 'utf8'));

function resolveRef(root, ref) {
  if (!ref.startsWith('#/')) throw new Error('Unsupported schema reference: ' + ref);
  return ref.slice(2).split('/').reduce((value, part) => value?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], root);
}

// Deliberately small test validator for the JSON Schema keywords used by the
// committed contract. This keeps the fixture checks dependency-free; it is
// not advertised as a general-purpose JSON Schema implementation.
function schemaErrors(rule, value, root = schema, path = '$') {
  if (!rule || typeof rule !== 'object') return [];
  if (rule.$ref) return schemaErrors(resolveRef(root, rule.$ref), value, root, path);
  const errors = [];
  const fail = (message) => errors.push(path + ': ' + message);

  if (Object.hasOwn(rule, 'const') && !Object.is(value, rule.const)) fail('must equal ' + String(rule.const));
  if (rule.enum && !rule.enum.includes(value)) fail('must be one of ' + rule.enum.join(', '));

  const actualType = Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value;
  if (rule.type) {
    const allowed = Array.isArray(rule.type) ? rule.type : [rule.type];
    const compatible = allowed.includes(actualType) || (actualType === 'integer' && allowed.includes('number'));
    if (!compatible) return [path + ': expected ' + allowed.join('|') + ', got ' + actualType];
  }

  if (typeof value === 'string') {
    if (rule.minLength !== undefined && value.length < rule.minLength) fail('is shorter than minLength');
    if (rule.pattern && !(new RegExp(rule.pattern)).test(value)) fail('does not match pattern');
    if (rule.format === 'date-time' && !Number.isFinite(Date.parse(value))) fail('is not a date-time');
    if (rule.format === 'uri') {
      try { new URL(value); } catch { fail('is not an absolute URI'); }
    }
  }
  if (typeof value === 'number' && rule.minimum !== undefined && value < rule.minimum) fail('is below minimum');
  if (Array.isArray(value)) {
    if (rule.minItems !== undefined && value.length < rule.minItems) fail('has too few items');
    if (rule.items) value.forEach((item, index) => errors.push(...schemaErrors(rule.items, item, root, path + '[' + index + ']')));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of rule.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(path + ': missing required property ' + key);
    }
    for (const [key, childRule] of Object.entries(rule.properties ?? {})) {
      if (Object.hasOwn(value, key)) errors.push(...schemaErrors(childRule, value[key], root, path + '.' + key));
    }
  }
  for (const child of rule.allOf ?? []) errors.push(...schemaErrors(child, value, root, path));
  if (rule.if) {
    const conditionMatches = schemaErrors(rule.if, value, root, path).length === 0;
    if (conditionMatches && rule.then) errors.push(...schemaErrors(rule.then, value, root, path));
    if (!conditionMatches && rule.else) errors.push(...schemaErrors(rule.else, value, root, path));
  }
  if (rule.not && schemaErrors(rule.not, value, root, path).length === 0) fail('matches a forbidden schema');
  return errors;
}

test('OKV catalog metadata-only fixture validates against the committed v1 schema subset', () => {
  assert.deepEqual(schemaErrors(schema, fixture), []);
});

test('OKV catalog export declares the v1 contract and all four entity collections', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.properties.format.const, 'okv-catalog/1');
  for (const key of ['works', 'editions', 'assets', 'collections']) {
    assert.ok(schema.required.includes(key), key + ' must be required');
    assert.equal(schema.properties[key].type, 'array');
  }
  assert.equal(schema.additionalProperties, true, 'unknown additive v1 fields must be tolerated');
});

test('metadata-only fixture remains bibliographic and does not contain binary assets or replicas', () => {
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
  const invalidRights = {
    status: 'restricted', basis: 'permission', distribution_allowed: true,
    territories: ['US'], evidence: [], attestation: {
      attester_pubkey: 'a'.repeat(64), attested_at: '2026-12-17T00:00:00Z',
      asset_sha256: 'b'.repeat(64), statement: 'fixture'
    }
  };
  assert.notDeepEqual(schemaErrors(schema.$defs.rights, invalidRights), []);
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
