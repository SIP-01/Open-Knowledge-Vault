import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeOpenAlexWork,
  normalizeCrossrefWork,
  searchOpenAlex,
  searchCrossref,
  searchMetadata,
} from '../public/discovery.js';
import { normalizeCatalog, canDistribute } from '../public/core.js';

test('OpenAlex records become metadata-only records with CC0 metadata provenance', () => {
  const record = normalizeOpenAlexWork({
    id: 'https://openalex.org/W123',
    doi: 'https://doi.org/10.1234/EXAMPLE',
    title: 'The Open Knowledge Example',
    publication_year: 2024,
    authorships: [{ author: { display_name: 'Ada Example' } }, { author: { display_name: 'Grace Example' } }],
    primary_location: { landing_page_url: 'https://publisher.example/article' },
  });
  assert.equal(record.title, 'The Open Knowledge Example');
  assert.deepEqual(record.authors, ['Ada Example', 'Grace Example']);
  assert.equal(record.year, '2024');
  assert.equal(record.identifier, '10.1234/EXAMPLE');
  assert.equal(record.sourceProvider, 'openalex');
  assert.equal(record.sourceMetadataLicense, 'CC0 1.0 (OpenAlex metadata)');
  assert.equal(record.license, 'unknown');
  assert.equal(record.distributionAllowed, false);
  assert.equal(record.fileHash, undefined);
});

test('Crossref imports bibliographic fields but never imports abstract or file payloads', () => {
  const record = normalizeCrossrefWork({
    DOI: '10.5555/work-1',
    title: ['A Crossref Example'],
    author: [{ given: 'Katherine', family: 'Johnson' }],
    published: { 'date-parts': [[1962, 4, 1]] },
    URL: 'https://api.crossref.org/works/10.5555/work-1',
    abstract: '<p>Copyrighted abstract that must not be copied.</p>',
  });
  assert.equal(record.title, 'A Crossref Example');
  assert.deepEqual(record.authors, ['Katherine Johnson']);
  assert.equal(record.year, '1962');
  assert.equal(record.identifier, '10.5555/work-1');
  assert.equal(record.sourceProvider, 'crossref');
  assert.equal(record.abstract, undefined);
  assert.equal(record.license, 'unknown');
  assert.equal(record.distributionAllowed, false);
});

test('OpenAlex search uses bounded page sizes and returns a next cursor', async () => {
  let requested;
  const fetchImpl = async (url) => {
    requested = new URL(url);
    return new Response(JSON.stringify({
      meta: { count: 100, next_cursor: 'cursor-next' },
      results: [{ id: 'https://openalex.org/W1', title: 'A result' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const result = await searchOpenAlex('decentralized preservation', { perPage: 500, fetchImpl });
  assert.equal(requested.searchParams.get('per_page'), '50');
  assert.equal(result.total, 100);
  assert.equal(result.nextToken, 'cursor-next');
  assert.equal(result.records[0].sourceProvider, 'openalex');
});

test('Crossref search uses offset pagination and excludes abstract from select fields', async () => {
  let requested;
  const fetchImpl = async (url) => {
    requested = new URL(url);
    return new Response(JSON.stringify({
      message: { 'total-results': 45, items: [{ DOI: '10.1/test', title: ['Work'] }] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const result = await searchCrossref('open archives', { offset: 20, perPage: 20, fetchImpl });
  assert.equal(requested.searchParams.get('offset'), '20');
  assert.equal(requested.searchParams.get('rows'), '20');
  assert.equal(requested.searchParams.get('select').includes('abstract'), false);
  assert.equal(result.nextToken, '21');
});

test('search metadata rejects unknown providers and short queries', async () => {
  await assert.rejects(() => searchMetadata('unknown', 'books'), /unsupported metadata provider/i);
  await assert.rejects(() => searchOpenAlex('x', { fetchImpl: async () => { throw new Error('should not fetch'); } }), /at least two characters/i);
});

test('imported OpenAlex and Crossref metadata survives catalogue normalization without becoming redistributable', () => {
  const openAlex = normalizeOpenAlexWork({
    id: 'https://openalex.org/W555',
    title: 'Metadata survives',
    publication_year: 2025,
    authorships: [],
  });
  const crossref = normalizeCrossrefWork({
    DOI: '10.5555/preserved',
    title: ['Crossref survives'],
    author: [],
  });
  const catalog = normalizeCatalog({
    schemaVersion: 1,
    records: [
      { ...openAlex, id: 'oa-555' },
      { ...crossref, id: 'cr-555' },
    ],
  });
  assert.equal(catalog.records[0].sourceProvider, 'openalex');
  assert.equal(catalog.records[0].sourceMetadataLicense, 'CC0 1.0 (OpenAlex metadata)');
  assert.equal(catalog.records[1].sourceProvider, 'crossref');
  assert.equal(canDistribute(catalog.records[0]), false);
  assert.equal(canDistribute(catalog.records[1]), false);
});
