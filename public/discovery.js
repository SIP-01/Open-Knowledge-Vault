const OPENALEX_BASE = 'https://api.openalex.org';
const CROSSREF_BASE = 'https://api.crossref.org';
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

function clean(value, maxLength = 500) {
  return String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, maxLength);
}

function normalizeDoi(value) {
  const raw = clean(value, 300);
  if (!raw) return '';
  return raw.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:/i, '').trim();
}

function safeHttpUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    return url.toString();
  } catch {
    return '';
  }
}

function normalizeAuthors(authors) {
  if (!Array.isArray(authors)) return [];
  return authors.map((author) => clean(
    typeof author === 'string'
      ? author
      : author?.author?.display_name || [author?.given, author?.family].filter(Boolean).join(' '),
    160
  )).filter(Boolean).slice(0, 50);
}

export function normalizeOpenAlexWork(work) {
  if (!work || typeof work !== 'object') throw new Error('Invalid OpenAlex work record.');
  const title = clean(work.title || work.display_name);
  if (!title) throw new Error('OpenAlex returned a work without a title.');
  const doi = normalizeDoi(work.doi);
  const primaryLocation = work.primary_location || {};
  const sourceUrl = safeHttpUrl(doi ? 'https://doi.org/' + doi : primaryLocation.landing_page_url || work.id);
  const openAccessUrl = safeHttpUrl(primaryLocation.landing_page_url || work.best_oa_location?.landing_page_url);
  const sourceRecordId = clean(work.id || (doi ? 'https://doi.org/' + doi : ''), 300);
  return {
    id: '',
    title,
    authors: normalizeAuthors(work.authorships),
    year: Number.isInteger(work.publication_year) ? String(work.publication_year) : '',
    identifier: doi || sourceRecordId,
    sourceUrl,
    openAccessUrl,
    license: 'unknown',
    rightsEvidence: '',
    distributionAllowed: false,
    notes: 'Imported from OpenAlex. Bibliographic metadata only; no full-text payload copied. Open-access status is not a redistribution license.',
    sourceProvider: 'openalex',
    sourceRecordId,
    sourceMetadataLicense: 'CC0 1.0 (OpenAlex metadata)',
  };
}

export function normalizeCrossrefWork(work) {
  if (!work || typeof work !== 'object') throw new Error('Invalid Crossref work record.');
  const title = clean(Array.isArray(work.title) ? work.title[0] : work.title);
  if (!title) throw new Error('Crossref returned a work without a title.');
  const doi = normalizeDoi(work.DOI);
  const publishedParts = work.published?.['date-parts']?.[0] || work['published-print']?.['date-parts']?.[0] || [];
  const year = publishedParts.length && Number.isInteger(Number(publishedParts[0])) ? String(publishedParts[0]) : '';
  const sourceRecordId = clean(doi ? 'doi:' + doi : work.URL || '', 300);
  return {
    id: '',
    title,
    authors: normalizeAuthors(work.author),
    year,
    identifier: doi || sourceRecordId,
    sourceUrl: safeHttpUrl(doi ? 'https://doi.org/' + doi : work.URL),
    openAccessUrl: '',
    license: 'unknown',
    rightsEvidence: '',
    distributionAllowed: false,
    notes: 'Imported from Crossref. Bibliographic metadata only; abstracts and full-text payloads are intentionally excluded.',
    sourceProvider: 'crossref',
    sourceRecordId,
    sourceMetadataLicense: 'Crossref public metadata; individual abstracts may have separate rights',
  };
}

function boundedPageSize(value) {
  const number = Number(value);
  return Number.isInteger(number) ? Math.min(MAX_PAGE_SIZE, Math.max(1, number)) : DEFAULT_PAGE_SIZE;
}

async function parseJsonResponse(response, sourceName) {
  if (!response.ok) {
    throw new Error(sourceName + ' request failed (' + response.status + ').');
  }
  try {
    return await response.json();
  } catch {
    throw new Error(sourceName + ' returned invalid JSON.');
  }
}

export async function searchOpenAlex(query, { cursor = '*', perPage = DEFAULT_PAGE_SIZE, fetchImpl = fetch, signal } = {}) {
  const normalizedQuery = clean(query, 250);
  if (normalizedQuery.length < 2) throw new Error('Enter at least two characters to search.');
  const params = new URLSearchParams({
    search: normalizedQuery,
    per_page: String(boundedPageSize(perPage)),
    cursor: cursor || '*',
    select: 'id,doi,title,display_name,publication_year,authorships,primary_location,best_oa_location,type',
  });
  const response = await fetchImpl(OPENALEX_BASE + '/works?' + params.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });
  const data = await parseJsonResponse(response, 'OpenAlex');
  return {
    provider: 'openalex',
    records: Array.isArray(data.results) ? data.results.map(normalizeOpenAlexWork) : [],
    nextToken: data.meta?.next_cursor || null,
    total: Number.isFinite(data.meta?.count) ? data.meta.count : null,
  };
}

export async function searchCrossref(query, { offset = 0, perPage = DEFAULT_PAGE_SIZE, fetchImpl = fetch, signal } = {}) {
  const normalizedQuery = clean(query, 250);
  if (normalizedQuery.length < 2) throw new Error('Enter at least two characters to search.');
  const size = boundedPageSize(perPage);
  const params = new URLSearchParams({
    query: normalizedQuery,
    rows: String(size),
    offset: String(Math.max(0, Number(offset) || 0)),
    select: 'DOI,title,author,published,published-print,URL,type,container-title',
  });
  const response = await fetchImpl(CROSSREF_BASE + '/works?' + params.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });
  const data = await parseJsonResponse(response, 'Crossref');
  const message = data.message || {};
  const items = Array.isArray(message.items) ? message.items : [];
  const nextOffset = Number(offset) + items.length;
  const total = Number.isFinite(message['total-results']) ? message['total-results'] : null;
  return {
    provider: 'crossref',
    records: items.map(normalizeCrossrefWork),
    nextToken: items.length === size && (total === null || nextOffset < total) ? String(nextOffset) : null,
    total,
  };
}

export async function searchMetadata(provider, query, options = {}) {
  if (provider === 'openalex') return searchOpenAlex(query, options);
  if (provider === 'crossref') return searchCrossref(query, { ...options, offset: Number(options.cursor || 0) });
  throw new Error('Unsupported metadata provider.');
}
