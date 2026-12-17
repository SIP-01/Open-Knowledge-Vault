import { verifyNostrEvent } from './core.js';
import { queryRelayEvents } from './blossom.js';

const ARCHIVE_MARKERS = Object.freeze({
  30023: { marker: 'nostrxiv', provider: 'nostrxiv', label: 'NostrXiv' },
  35359: { marker: 'nostr-archive', provider: 'nostr-archive', label: "Nostr's Archive" },
});
const MAX_RELAYS = 8;
const MAX_RESULTS = 100;
const MAX_QUERY_LENGTH = 250;
const MAX_EVENT_CONTENT_CHARS = 16_384;
const MAX_EVENT_TAGS = 128;
const MAX_EVENT_TAG_CHARS = 32_768;

function clean(value, maxLength = 500) {
  return String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, maxLength);
}

function tagValues(event, name) {
  return event.tags
    .filter((tag) => Array.isArray(tag) && tag[0] === name && typeof tag[1] === 'string')
    .map((tag) => clean(tag[1], 1000))
    .filter(Boolean);
}

function normalizeDoi(value) {
  const raw = clean(value, 500)
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:/i, '')
    .trim();
  return /^10\.\d{4,9}\/\S+$/i.test(raw) ? raw : '';
}

function normalizeRelay(value) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new Error('Enter a valid Nostr relay WebSocket URL.'); }
  if ((url.protocol !== 'wss:' && url.protocol !== 'ws:') ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid Nostr relay URL. Entries must use ws:// or wss:// without credentials, queries or fragments.');
  }
  return url.toString();
}

function publicationYear(event) {
  const publishedAt = tagValues(event, 'published_at')[0];
  const seconds = publishedAt && /^\d{1,12}$/.test(publishedAt)
    ? Number(publishedAt)
    : event.created_at;
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 8_640_000_000) return '';
  const year = new Date(seconds * 1000).getUTCFullYear();
  return Number.isInteger(year) && year >= 1970 && year <= 9999 ? String(year) : '';
}

/**
 * Converts a cryptographically verified Nostr archive publication into an
 * OKV metadata-only catalogue record. Event content, abstracts, file URLs,
 * Blossom hints and binary hashes are deliberately not imported.
 */
export async function normalizeNostrPublication(event, { verifyEvent = verifyNostrEvent } = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event) ||
      !Number.isSafeInteger(event.kind) ||
      !Number.isSafeInteger(event.created_at) ||
      !/^[a-f0-9]{64}$/.test(event.id || '') ||
      !/^[a-f0-9]{64}$/.test(event.pubkey || '') ||
      !/^[a-f0-9]{128}$/.test(event.sig || '') ||
      !Array.isArray(event.tags) ||
      event.tags.some((tag) => !Array.isArray(tag) || tag.some((value) => typeof value !== 'string')) ||
      typeof event.content !== 'string') {
    throw new Error('Invalid Nostr publication event.');
  }

  const tagCharacters = event.tags.reduce(
    (total, tag) => total + tag.reduce((subtotal, value) => subtotal + value.length, 0),
    0,
  );
  if (event.content.length > MAX_EVENT_CONTENT_CHARS ||
      event.tags.length > MAX_EVENT_TAGS ||
      tagCharacters > MAX_EVENT_TAG_CHARS) {
    throw new Error('Nostr publication exceeds the supported event size limit.');
  }

  const profile = ARCHIVE_MARKERS[event.kind];
  if (!profile || !event.tags.some((tag) => tag[0] === 't' && tag[1] === profile.marker)) {
    throw new Error('Event is not a supported archive publication.');
  }

  let verified = false;
  try { verified = await verifyEvent(event); } catch { verified = false; }
  if (verified !== true) throw new Error('Nostr event signature verification failed.');

  const d = tagValues(event, 'd')[0]?.slice(0, 200);
  if (!d) throw new Error('Archive publication is missing a stable d tag.');
  const title = tagValues(event, 'title')[0]?.slice(0, 500);
  if (!title) throw new Error('Archive publication is missing a title.');

  const authors = [...new Set(tagValues(event, 'author').map((value) => value.slice(0, 160)))].slice(0, 50);
  const subjects = [...new Set(tagValues(event, 't')
    .filter((value) => value !== profile.marker)
    .map((value) => value.slice(0, 100)))].slice(0, 20);
  const doiTags = [
    ...tagValues(event, 'doi'),
    ...event.tags.filter((tag) => tag[0] === 'i').map((tag) => tag[1] || ''),
  ];
  const doi = doiTags.map(normalizeDoi).find(Boolean) || '';
  const venue = tagValues(event, 'venue')[0]?.slice(0, 200) || '';
  const coordinate = event.kind + ':' + event.pubkey + ':' + d;
  const sourceUrl = doi ? 'https://doi.org/' + encodeURIComponent(doi).replace(/%2F/gi, '/') : '';

  return {
    id: '',
    title,
    authors,
    year: publicationYear(event),
    identifier: doi || 'nostr:' + coordinate,
    sourceUrl,
    openAccessUrl: '',
    license: 'unknown',
    rightsEvidence: '',
    distributionAllowed: false,
    notes: [
      'Imported from ' + profile.label + ' as metadata only. The publisher-supplied author and bibliographic fields have not been independently verified.',
      'Nostr signature verifies the publishing key and event integrity, not copyright, licensing or authority to redistribute the work.',
      'The event body, abstract, file URLs, Blossom references and file bytes were not copied.',
      venue ? 'Venue: ' + venue + '.' : '',
      subjects.length ? 'Subjects: ' + subjects.join('; ') + '.' : '',
    ].filter(Boolean).join(' '),
    sourceProvider: profile.provider,
    sourceRecordId: coordinate,
    venue,
    sourceMetadataLicense: 'No metadata reuse license asserted by the Nostr publisher.',
    subjects,
    sourceEventId: event.id,
    sourceEventKind: event.kind,
    sourcePubkey: event.pubkey,
    sourceCreatedAt: event.created_at,
    sourceCoordinate: coordinate,
  };
}

/**
 * Queries a bounded set of configured read relays. Results are signature
 * verified, filtered locally, and deduplicated by the addressable event
 * coordinate. This is a recent-results discovery adapter, not a bulk crawler.
 */
export async function searchNostrPublications(query, relayValues, {
  queryRelayEvents: queryRelayEventsImpl = queryRelayEvents,
  verifyEvent = verifyNostrEvent,
  timeoutMs = 8000,
  limit = MAX_RESULTS,
} = {}) {
  const normalizedQuery = clean(query, MAX_QUERY_LENGTH);
  if (normalizedQuery.length < 2) throw new Error('Enter at least two characters to search Nostr publications.');
  if (!Array.isArray(relayValues) || !relayValues.length) {
    throw new Error('Configure at least one read/discovery relay before searching Nostr publications.');
  }
  if (relayValues.length > MAX_RELAYS) throw new Error('Nostr publication search supports a maximum of 8 relays per request.');

  const relays = [...new Set(relayValues.map(normalizeRelay))];
  const resultLimit = Number.isSafeInteger(limit) ? Math.min(MAX_RESULTS, Math.max(1, limit)) : MAX_RESULTS;
  const filter = {
    kinds: [30023, 35359],
    '#t': ['nostrxiv', 'nostr-archive'],
    limit: resultLimit,
  };

  const responses = await Promise.allSettled(relays.map((relay, index) =>
    queryRelayEventsImpl(relay, 'okv-publication-search-' + index, filter, { timeoutMs })
  ));
  const successful = responses.filter((response) => response.status === 'fulfilled');
  if (!successful.length) {
    throw new Error('Could not query any configured relay for Nostr publications. Check the relay list and browser connectivity.');
  }

  const searchTerm = normalizedQuery.toLocaleLowerCase();
  const byCoordinate = new Map();
  for (const response of successful) {
    for (const event of response.value.events || []) {
      let record;
      try { record = await normalizeNostrPublication(event, { verifyEvent }); }
      catch { continue; }
      const haystack = [
        record.title,
        ...record.authors,
        record.identifier,
        ...record.subjects,
        record.venue,
      ].join(' ').toLocaleLowerCase();
      if (!haystack.includes(searchTerm)) continue;

      const previous = byCoordinate.get(record.sourceCoordinate);
      if (!previous ||
          record.sourceCreatedAt > previous.sourceCreatedAt ||
          (record.sourceCreatedAt === previous.sourceCreatedAt && record.sourceEventId < previous.sourceEventId)) {
        byCoordinate.set(record.sourceCoordinate, record);
      }
    }
  }

  const records = [...byCoordinate.values()]
    .sort((left, right) => right.sourceCreatedAt - left.sourceCreatedAt || left.title.localeCompare(right.title));

  const relaysFailed = responses.filter((response) => response.status === 'rejected').length;
  const relaysIncomplete = responses.filter((response) =>
    response.status === 'fulfilled' && (response.value?.partial === true || response.value?.timedOut === true)
  ).length;

  return {
    provider: 'nostr',
    records,
    nextToken: null,
    total: records.length,
    relaysQueried: successful.length,
    relaysFailed,
    relaysIncomplete,
    partial: relaysFailed > 0 || relaysIncomplete > 0,
  };
}
