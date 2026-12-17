import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeOpenAlexWork,
  normalizeCrossrefWork,
  searchOpenAlex,
  searchCrossref,
  normalizeGutenbergBook,
  searchGutenberg,
  normalizeInternetArchiveItem,
  searchInternetArchive,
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

test('Crossref search uses deep cursor pagination and excludes abstracts from selected fields', async () => {
  let requested;
  const fetchImpl = async (url) => {
    requested = new URL(url);
    return new Response(JSON.stringify({
      message: {
        'total-results': 45,
        'next-cursor': 'deep-page-token',
        items: Array.from({ length: 20 }, (_, index) => ({ DOI: `10.1/test-${index}`, title: [`Work ${index}`] })),
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const result = await searchCrossref('open archives', { cursor: 'resume-token', perPage: 20, fetchImpl });
  assert.equal(requested.searchParams.get('cursor'), 'resume-token');
  assert.equal(requested.searchParams.get('rows'), '20');
  assert.equal(requested.searchParams.get('offset'), null);
  assert.equal(requested.searchParams.get('select').includes('abstract'), false);
  assert.equal(result.nextToken, 'deep-page-token');
  assert.equal(result.records.length, 20);
});

test('Project Gutenberg metadata stays metadata-only and distinguishes US copyright status', () => {
  const record = normalizeGutenbergBook({
    id: 1342,
    title: 'Pride and Prejudice',
    authors: [{ name: 'Austen, Jane', birth_year: 1775, death_year: 1817 }],
    subjects: ['England -- Social life and customs -- 19th century'],
    bookshelves: ['Best Books Ever Listings'],
    languages: ['en'],
    copyright: false,
    formats: {
      'text/plain; charset=us-ascii': 'https://www.gutenberg.org/cache/epub/1342/pg1342.txt',
      'application/epub+zip': 'https://www.gutenberg.org/ebooks/1342.epub.images',
    },
  });
  assert.equal(record.title, 'Pride and Prejudice');
  assert.equal(record.authors[0], 'Austen, Jane');
  assert.equal(record.identifier, 'PG:1342');
  assert.equal(record.sourceProvider, 'project-gutenberg');
  assert.equal(record.usCopyrightStatus, 'reported-public-domain-us');
  assert.equal(record.license, 'unknown');
  assert.equal(record.distributionAllowed, false);
  assert.equal(record.fileHash, undefined);
});

test('Gutendex search paginates only within the trusted Gutendex host', async () => {
  let requested;
  const fetchImpl = async (url) => {
    requested = new URL(url);
    return new Response(JSON.stringify({
      count: 40,
      next: 'https://gutendex.com/books/?search=history&page=2',
      results: [{ id: 1342, title: 'Pride and Prejudice', authors: [], copyright: false, formats: {} }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const result = await searchGutenberg('history', { fetchImpl });
  assert.equal(requested.origin, 'https://gutendex.com');
  assert.equal(result.nextToken, 'https://gutendex.com/books/?search=history&page=2');
  assert.equal(result.records[0].sourceProvider, 'project-gutenberg');
  await assert.rejects(() => searchGutenberg('history', {
    cursor: 'https://attacker.example/steal',
    fetchImpl: async (url) => {
      assert.equal(String(url).startsWith('https://gutendex.com/'), true);
      throw new Error('test guard reached');
    },
  }), /pagination only supports links from gutendex/i);
});

test('Internet Archive records become metadata-only and preserve only a safe item-page pointer', () => {
  const record = normalizeInternetArchiveItem({
    identifier: 'frankenstein-example',
    title: 'Frankenstein: The Modern Prometheus',
    creator: ['Mary Shelley', 'Archive editor'],
    year: 1818,
    mediatype: 'texts',
    collection: ['opensource', 'americana'],
    download: 'https://archive.org/download/frankenstein-example/frankenstein.pdf',
  });
  assert.equal(record.title, 'Frankenstein: The Modern Prometheus');
  assert.deepEqual(record.authors, ['Mary Shelley', 'Archive editor']);
  assert.equal(record.year, '1818');
  assert.equal(record.identifier, 'IA:frankenstein-example');
  assert.equal(record.sourceUrl, 'https://archive.org/details/frankenstein-example');
  assert.equal(record.openAccessUrl, '');
  assert.equal(record.sourceProvider, 'internet-archive');
  assert.match(record.notes, /no files, download URLs or full-text content were copied/i);
  assert.equal(record.license, 'unknown');
  assert.equal(record.distributionAllowed, false);
  assert.equal(record.fileHash, undefined);
  assert.equal(record.download, undefined);
  assert.throws(() => normalizeInternetArchiveItem({ identifier: '../private', title: 'Unsafe' }), /invalid item identifier/i);
});

test('Internet Archive metadata search bounds results, restricts mediatype and paginates safely', async () => {
  let requested;
  const fetchImpl = async (url) => {
    requested = new URL(url);
    return new Response(JSON.stringify({
      response: {
        numFound: 153,
        docs: [
          { identifier: 'frankenstein-01', title: 'Frankenstein', creator: 'Mary Shelley', year: '1818', mediatype: 'texts' },
        ],
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const result = await searchInternetArchive('Frankenstein', { cursor: '2', perPage: 500, fetchImpl });
  assert.equal(requested.origin, 'https://archive.org');
  assert.equal(requested.pathname, '/advancedsearch.php');
  assert.equal(requested.searchParams.get('rows'), '50');
  assert.equal(requested.searchParams.get('page'), '2');
  assert.match(requested.searchParams.get('q'), /mediatype:texts/);
  assert.match(requested.searchParams.get('q'), /title:/);
  assert.match(requested.searchParams.get('q'), /creator:/);
  assert.deepEqual(requested.searchParams.getAll('fl[]'), [
    'identifier', 'title', 'creator', 'year', 'date', 'mediatype', 'collection',
  ]);
  assert.equal(result.provider, 'internet-archive');
  assert.equal(result.total, 153);
  assert.equal(result.nextToken, '3');
  assert.equal(result.records[0].sourceProvider, 'internet-archive');
  assert.equal(result.records[0].openAccessUrl, '');
  await assert.rejects(() => searchInternetArchive('Frankenstein', {
    cursor: 'https://attacker.example/1',
    fetchImpl: async () => { throw new Error('fetch must not run'); },
  }), /invalid Internet Archive metadata page/i);
});

test('Internet Archive is routed by the metadata provider selector', async () => {
  const result = await searchMetadata('internet-archive', 'Frankenstein', {
    fetchImpl: async () => new Response(JSON.stringify({
      response: {
        numFound: 1,
        docs: [{ identifier: 'ia-frankenstein', title: 'Frankenstein', creator: 'Mary Shelley', year: 1818 }],
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  assert.equal(result.provider, 'internet-archive');
  assert.equal(result.records[0].identifier, 'IA:ia-frankenstein');
  assert.equal(result.records[0].distributionAllowed, false);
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
  const internetArchive = normalizeInternetArchiveItem({ identifier: 'sample-ia', title: 'Sample IA Record' });
  const withInternetArchive = normalizeCatalog({ schemaVersion: 1, records: [{ ...internetArchive, id: 'ia-sample' }] });
  assert.equal(withInternetArchive.records[0].sourceProvider, 'internet-archive');
  assert.equal(canDistribute(withInternetArchive.records[0]), false);
});
