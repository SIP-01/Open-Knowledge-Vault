const OPENALEX_BASE = 'https://api.openalex.org';
const CROSSREF_BASE = 'https://api.crossref.org';
const GUTENDEX_BASE = 'https://gutendex.com';
const INTERNET_ARCHIVE_BASE = 'https://archive.org';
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
      : author?.author?.display_name || [author?.given, author?.family].filter(Boolean).join(' ') || author?.name,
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

export function normalizeGutenbergBook(book) {
  if (!book || typeof book !== 'object' || !Number.isInteger(Number(book.id))) {
    throw new Error('Invalid Project Gutenberg catalogue record.');
  }
  const id = Number(book.id);
  const title = clean(book.title);
  if (!title) throw new Error('Project Gutenberg returned a book without a title.');
  const formats = book.formats && typeof book.formats === 'object' ? book.formats : {};
  const candidateFormat = Object.entries(formats).find(([mime, url]) =>
    /^(text\/plain|application\/epub\+zip|text\/html)/i.test(mime) && safeHttpUrl(url)
  );
  const openAccessUrl = candidateFormat ? safeHttpUrl(candidateFormat[1]) : '';
  const copyrightStatus = book.copyright === false
    ? 'reported-public-domain-us'
    : book.copyright === true
      ? 'reported-copyrighted'
      : 'unknown';
  const details = [
    ...(Array.isArray(book.subjects) ? book.subjects.slice(0, 8).map((value) => clean(value, 160)) : []),
    ...(Array.isArray(book.bookshelves) ? book.bookshelves.slice(0, 5).map((value) => 'Shelf: ' + clean(value, 100)) : []),
    Array.isArray(book.languages) && book.languages.length ? 'Languages: ' + book.languages.map((value) => clean(value, 12)).join(', ') : '',
  ].filter(Boolean);
  return {
    id: '',
    title,
    authors: normalizeAuthors(book.authors),
    year: '',
    identifier: 'PG:' + id,
    sourceUrl: 'https://www.gutenberg.org/ebooks/' + id,
    openAccessUrl,
    license: 'unknown',
    rightsEvidence: '',
    distributionAllowed: false,
    notes: [
      'Imported from Project Gutenberg via Gutendex. Metadata only; book bytes are not downloaded.',
      book.copyright === false
        ? 'Project Gutenberg reports no US copyright. This does not establish public-domain status in other jurisdictions.'
        : book.copyright === true
          ? 'Project Gutenberg reports copyright protection. Do not copy or redistribute this file without separate authorization.'
          : 'Copyright status is not stated by Project Gutenberg.',
      ...details,
    ].join(' '),
    sourceProvider: 'project-gutenberg',
    sourceRecordId: 'https://www.gutenberg.org/ebooks/' + id,
    sourceMetadataLicense: 'Project Gutenberg catalogue metadata; check the catalogue terms for bulk reuse',
    usCopyrightStatus: copyrightStatus,
  };
}

export function normalizeInternetArchiveItem(item) {
  if (!item || typeof item !== 'object') throw new Error('Invalid Internet Archive metadata record.');
  const identifier = clean(item.identifier, 240);
  if (!/^[a-zA-Z0-9._-]{1,240}$/.test(identifier)) {
    throw new Error('Internet Archive returned an invalid item identifier.');
  }
  const title = clean(item.title);
  if (!title) throw new Error('Internet Archive returned an item without a title.');
  const collections = Array.isArray(item.collection)
    ? item.collection.map((value) => clean(value, 120)).filter(Boolean).slice(0, 8)
    : item.collection ? [clean(item.collection, 120)] : [];
  const mediaType = clean(item.mediatype, 40);
  return {
    id: '',
    title,
    authors: normalizeAuthors(item.creator),
    year: clean(item.year || item.date, 20),
    identifier: 'IA:' + identifier,
    sourceUrl: 'https://archive.org/details/' + encodeURIComponent(identifier),
    openAccessUrl: '',
    license: 'unknown',
    rightsEvidence: '',
    distributionAllowed: false,
    notes: [
      'Imported from Internet Archive Advanced Search. Metadata only; no files, download URLs or full-text content were copied.',
      'Item-level rights, access restrictions and redistribution permissions have not been verified.',
      mediaType ? 'Media type: ' + mediaType + '.' : '',
      collections.length ? 'Collections: ' + collections.join(', ') + '.' : '',
    ].filter(Boolean).join(' '),
    sourceProvider: 'internet-archive',
    sourceRecordId: identifier,
    sourceMetadataLicense: 'Internet Archive item metadata; verify current reuse terms and item-level rights',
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

export async function searchCrossref(query, { cursor = '*', perPage = DEFAULT_PAGE_SIZE, fetchImpl = fetch, signal } = {}) {
  const normalizedQuery = clean(query, 250);
  if (normalizedQuery.length < 2) throw new Error('Enter at least two characters to search.');
  const params = new URLSearchParams({
    query: normalizedQuery,
    rows: String(boundedPageSize(perPage)),
    cursor: cursor || '*',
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
  return {
    provider: 'crossref',
    records: items.map(normalizeCrossrefWork),
    nextToken: items.length === boundedPageSize(perPage) ? (message['next-cursor'] || null) : null,
    total: Number.isFinite(message['total-results']) ? message['total-results'] : null,
  };
}

export async function searchGutenberg(query, { cursor = null, fetchImpl = fetch, signal } = {}) {
  const normalizedQuery = clean(query, 250);
  if (normalizedQuery.length < 2) throw new Error('Enter at least two characters to search.');
  let target = GUTENDEX_BASE + '/books/?' + new URLSearchParams({ search: normalizedQuery }).toString();
  if (cursor) {
    let candidate;
    try { candidate = new URL(cursor); } catch { throw new Error('Invalid Project Gutenberg pagination link.'); }
    if (candidate.origin !== GUTENDEX_BASE || candidate.pathname !== '/books/') {
      throw new Error('Project Gutenberg pagination only supports links from Gutendex.');
    }
    target = candidate.toString();
  }
  const response = await fetchImpl(target, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });
  const data = await parseJsonResponse(response, 'Project Gutenberg');
  const books = Array.isArray(data.results) ? data.results : [];
  return {
    provider: 'project-gutenberg',
    records: books.map(normalizeGutenbergBook),
    nextToken: safeHttpUrl(data.next) || null,
    total: Number.isFinite(data.count) ? data.count : null,
  };
}

export async function searchMetadata(provider, query, options = {}) {
  if (provider === 'openalex') return searchOpenAlex(query, options);
  if (provider === 'crossref') return searchCrossref(query, options);
  if (provider === 'project-gutenberg') return searchGutenberg(query, options);
  if (provider === 'internet-archive') return searchInternetArchive(query, options);
  throw new Error('Unsupported metadata provider.');
}

export async function searchInternetArchive(query, { cursor = '1', perPage = DEFAULT_PAGE_SIZE, fetchImpl = fetch, signal } = {}) {
  const normalizedQuery = clean(query, 250);
  if (normalizedQuery.length < 2) throw new Error('Enter at least two characters to search.');
  const pageSize = boundedPageSize(perPage);
  const page = cursor === null || cursor === '' ? 1 : Number(cursor);
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) {
    throw new Error('Invalid Internet Archive metadata page number.');
  }
  const phrase = '"' + normalizedQuery.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const params = new URLSearchParams({
    q: 'mediatype:texts AND (title:' + phrase + ' OR creator:' + phrase + ')',
    rows: String(pageSize),
    page: String(page),
    output: 'json',
  });
  for (const field of ['identifier', 'title', 'creator', 'year', 'date', 'mediatype', 'collection']) {
    params.append('fl[]', field);
  }
  const response = await fetchImpl(INTERNET_ARCHIVE_BASE + '/advancedsearch.php?' + params.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });
  const data = await parseJsonResponse(response, 'Internet Archive');
  const responseData = data.response || {};
  const docs = Array.isArray(responseData.docs) ? responseData.docs : [];
  const total = Number.isFinite(responseData.numFound) ? responseData.numFound : null;
  return {
    provider: 'internet-archive',
    records: docs.map(normalizeInternetArchiveItem),
    nextToken: total !== null && page * pageSize < total ? String(page + 1) : null,
    total,
  };
}


