import { LICENSES, CATALOG_SCHEMA_VERSION, canDistribute, validateRecord, sha256Hex, normalizeCatalog, validateNamedSiteId, buildNamedSiteUrl } from './core.js';
import { getNostrExtension, uploadBlob, publishNsite, createUploadAuthorization, probeBlossomServer, probeNostrRelay, fetchUserBlossomServers, fetchUserWriteRelays } from './blossom.js';
import { searchMetadata } from './discovery.js';

const $ = (selector) => document.querySelector(selector);
const STORAGE_KEY = 'open-knowledge-vault.catalog.v1';
const SETTINGS_KEY = 'open-knowledge-vault.settings.v1';
const DB_NAME = 'open-knowledge-vault-files';
const DB_STORE = 'objects';
let records = [];
let activeFilter = 'all';
let settings = { servers: [], relays: [], siteId: 'vault', siteTitle: 'Open Knowledge Vault' };
let editingRecordId = null;
let toastTimer;
let discoveryState = { provider: 'openalex', query: '', results: [], nextToken: null, total: null, loading: false };

function showToast(message, type = 'success') {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.toggle('error', type === 'error');
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 4200);
}

function safeText(value) {
  return String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim();
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(DB_STORE)) database.createObjectStore(DB_STORE, { keyPath: 'recordId' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local file storage.'));
  });
}

async function withObjectStore(mode, callback) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(DB_STORE, mode);
    const store = transaction.objectStore(DB_STORE);
    let result;
    try { result = callback(store); } catch (error) { reject(error); database.close(); return; }
    transaction.oncomplete = () => { database.close(); resolve(result?.result); };
    transaction.onerror = () => { database.close(); reject(transaction.error || new Error('Local file operation failed.')); };
    transaction.onabort = () => { database.close(); reject(transaction.error || new Error('Local file operation was aborted.')); };
  });
}

async function saveLocalFile(recordId, file) {
  await withObjectStore('readwrite', (store) => store.put({
    recordId,
    blob: file,
    fileName: file.name,
    size: file.size,
    type: file.type || 'application/octet-stream',
  }));
}

async function getLocalFile(recordId) {
  return withObjectStore('readonly', (store) => store.get(recordId));
}

async function removeLocalFile(recordId) {
  return withObjectStore('readwrite', (store) => store.delete(recordId));
}

function catalogSnapshot() {
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    records: records.map((record) => ({ ...record })),
  };
}

function saveCatalog() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(catalogSnapshot()));
    render();
    return true;
  } catch (error) {
    showToast(`Could not save catalogue metadata in this browser: ${error.message}. Export a backup and free browser storage.`, 'error');
    return false;
  }
}

async function loadCatalog() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      records = normalizeCatalog(JSON.parse(saved)).records;
      return;
    } catch (error) {
      console.warn('Saved catalogue could not be loaded; the stored value was left untouched for recovery.', error);
      showToast('Saved catalogue could not be read. Import a backup or export the stored data before clearing browser storage.', 'error');
      return;
    }
  }
  try {
    const response = await fetch('/catalog.json', { cache: 'no-store' });
    if (response.ok) {
      const imported = normalizeCatalog(await response.json());
      records = imported.records;
    }
  } catch (error) {
    console.info('No published catalogue snapshot was available.', error);
  }
  saveCatalog();
}

function loadSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return {
      servers: Array.isArray(stored.servers) ? stored.servers : [],
      relays: Array.isArray(stored.relays) ? stored.relays : [],
      siteId: typeof stored.siteId === 'string' ? stored.siteId : 'vault',
      siteTitle: typeof stored.siteTitle === 'string' ? stored.siteTitle : 'Open Knowledge Vault',
      gatewayHost: typeof stored.gatewayHost === 'string' ? stored.gatewayHost : 'nsite.lol',
    };
  } catch {
    return { servers: [], relays: [], siteId: 'vault', siteTitle: 'Open Knowledge Vault', gatewayHost: 'nsite.lol' };
  }
}

function openDialog(id) {
  const dialog = document.getElementById(id);
  if (dialog && !dialog.open) dialog.showModal();
}

function closeDialog(id) {
  document.getElementById(id)?.close();
}

function openRecordDialog(record = null) {
  const form = $('#recordForm');
  form.reset();
  editingRecordId = record?.id || null;
  $('#recordDialogTitle').textContent = record ? 'Edit catalogue record' : 'New catalogue record';
  form.elements.title.value = record?.title || '';
  form.elements.authors.value = (record?.authors || []).join('; ');
  form.elements.year.value = record?.year || '';
  form.elements.identifier.value = record?.identifier || '';
  form.elements.sourceUrl.value = record?.sourceUrl || '';
  form.elements.license.value = record?.license || 'unknown';
  form.elements.rightsEvidence.value = record?.rightsEvidence || '';
  form.elements.notes.value = record?.notes || '';
  form.elements.distributionAllowed.checked = record?.distributionAllowed === true;
  const fileHelp = form.querySelector('.file-field small');
  fileHelp.textContent = record?.fileHash
    ? `Current file: ${record.fileName || 'attached object'} · SHA-256 ${record.fileHash.slice(0, 12)}… Leave empty to keep it; selecting a file replaces it.`
    : 'Optional. Binary upload is blocked until rights are explicitly attested.';
  openDialog('recordDialog');
}

function setText(selector, value) {
  const element = $(selector);
  if (element) element.textContent = value;
}

function setNetworkIndicator(value) {
  const element = $('.network-indicator');
  if (!element) return;
  const dot = document.createElement('i');
  element.replaceChildren(dot, document.createTextNode(` ${value}`));
}

function makeTag(text, className = '') {
  const tag = document.createElement('span');
  tag.className = `tag ${className}`.trim();
  tag.textContent = text;
  return tag;
}

function makeAction(label, symbol, recordId, action, extraClass = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `mini-action ${extraClass}`.trim();
  button.dataset.action = action;
  button.dataset.id = recordId;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.textContent = symbol;
  return button;
}

function recordMatches(record, query) {
  const haystack = [record.title, ...(record.authors || []), record.identifier, record.year, record.notes, record.sourceUrl, record.rightsEvidence, record.fileName, record.fileHash]
    .join(' ').toLowerCase();
  return haystack.includes(query.toLowerCase());
}

function visibleRecords() {
  const query = $('#searchInput').value.trim();
  return records.filter((record) => {
    if (query && !recordMatches(record, query)) return false;
    if (activeFilter === 'cleared' && !canDistribute(record)) return false;
    if (activeFilter === 'metadata' && record.fileHash) return false;
    if (activeFilter === 'replicated' && !(record.replicas || []).length) return false;
    return true;
  });
}

function metadataDuplicate(record) {
  if (record.sourceProvider && record.sourceRecordId && records.some((item) =>
    item.sourceProvider === record.sourceProvider && item.sourceRecordId === record.sourceRecordId
  )) return true;
  const doi = (value) => String(value || '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:/i, '').trim().toLowerCase();
  const incomingDoi = doi(record.identifier);
  return Boolean(incomingDoi && /^10\./.test(incomingDoi) && records.some((item) =>
    doi(item.identifier) === incomingDoi
  ));
}

function importMetadataRecord(record) {
  if (metadataDuplicate(record)) return false;
  const imported = {
    ...record,
    id: crypto.randomUUID(),
    license: 'unknown',
    distributionAllowed: false,
    fileName: '',
    fileSize: null,
    mimeType: '',
    fileHash: '',
    replicas: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  records.push(imported);
  return true;
}

function sourceLabel(provider) {
  return ({
    openalex: 'OPENALEX · CC0 METADATA',
    crossref: 'CROSSREF · PUBLIC BIBLIOGRAPHIC METADATA',
    'project-gutenberg': 'PROJECT GUTENBERG · CATALOGUE METADATA',
  })[provider] || String(provider || 'PUBLIC INDEX').toUpperCase();
}

function importMetadataPage() {
  let imported = 0;
  let duplicates = 0;
  for (const record of discoveryState.results) {
    if (metadataDuplicate(record)) {
      duplicates += 1;
      continue;
    }
    if (importMetadataRecord(record)) imported += 1;
  }
  if (imported && !saveCatalog()) {
    // Metadata remains in memory if the browser storage quota is exhausted; do not claim persistence.
    showToast('Imported records are only in memory because browser storage failed. Export a backup immediately.', 'error');
  } else {
    showToast(`Imported ${imported} metadata record(s)${duplicates ? `; skipped ${duplicates} duplicate(s)` : ''}. No full-text files were copied.`);
  }
  renderDiscovery();
}

function renderDiscovery() {
  const container = $('#discoveryResults');
  if (!container) return;
  container.replaceChildren();
  $('#discoveryCount').textContent = discoveryState.total === null
    ? (discoveryState.results.length ? `${discoveryState.results.length} results loaded` : '')
    : `${discoveryState.total.toLocaleString()} matching records`;

  for (const result of discoveryState.results) {
    const card = document.createElement('article');
    card.className = 'discovery-card';
    const copy = document.createElement('div');
    copy.className = 'discovery-copy';
    const title = document.createElement('h3');
    title.textContent = result.title;
    const meta = document.createElement('p');
    meta.textContent = `${result.authors?.slice(0, 4).join(', ') || 'Author not indexed'}${result.year ? ` · ${result.year}` : ''}${result.identifier ? ` · ${result.identifier}` : ''}`;
    const source = document.createElement('p');
    source.className = 'discovery-source';
    source.textContent = `${sourceLabel(result.sourceProvider)} · METADATA ONLY`;
    copy.append(title, meta, source);
    if (result.usCopyrightStatus === 'reported-public-domain-us') {
      const rightsNote = document.createElement('p');
      rightsNote.className = 'discovery-rights-note';
      rightsNote.textContent = 'Project Gutenberg reports public domain in the US only. Check local copyright before preserving or redistributing the file.';
      copy.append(rightsNote);
    }
    if (result.openAccessUrl || result.sourceUrl) {
      const links = document.createElement('div');
      links.className = 'record-links';
      const openLabel = result.sourceProvider === 'project-gutenberg' ? 'Read / download at source ↗' : 'Possible open-access location ↗';
      for (const [label, href] of [['Source record ↗', result.sourceUrl], [openLabel, result.openAccessUrl]]) {
        if (!href) continue;
        const link = document.createElement('a');
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = label;
        links.append(link);
      }
      copy.append(links);
    }
    const actions = document.createElement('div');
    actions.className = 'discovery-actions';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-small button-outline';
    const exists = metadataDuplicate(result);
    button.disabled = exists;
    button.textContent = exists ? 'Already catalogued' : '+ Add metadata';
    button.addEventListener('click', () => {
      if (importMetadataRecord(result)) {
        if (!saveCatalog()) return;
        showToast('Metadata imported. The underlying work remains metadata-only.');
        renderDiscovery();
      } else {
        showToast('This record is already in your catalogue.');
      }
    });
    actions.append(button);
    card.append(copy, actions);
    container.append(card);
  }
  $('#discoveryMore').hidden = !discoveryState.nextToken || discoveryState.loading;
  $('#discoveryImportPage').hidden = !discoveryState.results.length || discoveryState.loading;
  $('#discoverySearch').disabled = discoveryState.loading;
  $('#discoveryProvider').disabled = discoveryState.loading;
  $('#discoveryQuery').disabled = discoveryState.loading;
}

async function runMetadataSearch(loadMore = false) {
  const query = $('#discoveryQuery').value.trim();
  const provider = $('#discoveryProvider').value;
  if (query.length < 2) {
    showToast('Enter at least two characters to search public metadata.', 'error');
    return;
  }
  if (loadMore && !discoveryState.nextToken) return;
  discoveryState.loading = true;
  $('#discoveryStatus').textContent = loadMore ? 'Loading the next metadata page…' : 'Searching public metadata…';
  renderDiscovery();
  try {
    const result = await searchMetadata(provider, query, {
      cursor: loadMore ? discoveryState.nextToken : null,
      perPage: 20,
    });
    discoveryState.provider = provider;
    discoveryState.query = query;
    discoveryState.results = loadMore
      ? [...discoveryState.results, ...result.records]
      : result.records;
    discoveryState.nextToken = result.nextToken;
    discoveryState.total = result.total;
    const providerName = provider === 'openalex' ? 'OpenAlex' : provider === 'crossref' ? 'Crossref' : 'Project Gutenberg';
    $('#discoveryStatus').textContent = discoveryState.results.length
      ? `Loaded ${discoveryState.results.length} metadata records from ${providerName}. Full-text content was not downloaded.`
      : 'No records matched that search. Try another title, author or subject.';
  } catch (error) {
    $('#discoveryStatus').textContent = error.message || 'Metadata search failed.';
    showToast(error.message || 'Metadata search failed.', 'error');
  } finally {
    discoveryState.loading = false;
    renderDiscovery();
  }
}

function renderMetrics() {
  const cleared = records.filter(canDistribute).length;
  const replicas = records.reduce((sum, record) => sum + (record.replicas || []).filter((replica) => replica.verifiedAt > 0).length, 0);
  setText('#metricRecords', String(records.length));
  setText('#metricFiles', String(records.filter((record) => record.fileHash && canDistribute(record)).length));
  setText('#metricReplicas', String(replicas));
  setText('#countAll', String(records.length));
  setText('#countCleared', String(cleared));
  setText('#countMetadata', String(records.filter((record) => !record.fileHash).length));
  setText('#countReplicated', String(records.filter((record) => (record.replicas || []).some((replica) => replica.verifiedAt > 0)).length));
}

function renderRecord(record) {
  const card = document.createElement('article');
  card.className = 'record-card';

  const primary = document.createElement('div');
  const title = document.createElement('h3');
  title.className = 'record-title';
  title.textContent = record.title;
  const subtitle = document.createElement('p');
  subtitle.className = 'record-subtitle';
  const authors = (record.authors || []).join(', ') || 'Author not specified';
  subtitle.textContent = `${authors}${record.year ? ` · ${record.year}` : ''}${record.identifier ? ` · ${record.identifier}` : ''}`;
  const tags = document.createElement('div');
  tags.className = 'record-tags';
  tags.append(makeTag(LICENSES[record.license] || 'Unknown rights', canDistribute(record) ? 'lime' : 'warn'));
  tags.append(makeTag(canDistribute(record) ? 'REDISTRIBUTION ATTESTED' : 'METADATA ONLY'));
  if (record.fileHash) tags.append(makeTag(`SHA-256 ${record.fileHash.slice(0, 10)}…`));
  primary.append(title, subtitle, tags);
  if (record.sourceUrl || record.rightsEvidence) {
    const links = document.createElement('div');
    links.className = 'record-links';
    for (const [label, href] of [['Open source ↗', record.sourceUrl], ['Rights evidence ↗', record.rightsEvidence]]) {
      if (!href) continue;
      const link = document.createElement('a');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = label;
      links.append(link);
    }
    primary.append(links);
  }

  const fileMeta = document.createElement('div');
  fileMeta.className = 'record-meta';
  const fileLabel = document.createElement('small');
  fileLabel.textContent = 'OBJECT';
  const fileValue = document.createElement('strong');
  fileValue.textContent = record.fileHash ? (record.fileName || 'Attached file') : 'No binary attached';
  fileMeta.append(fileLabel, fileValue);

  const replicaMeta = document.createElement('div');
  replicaMeta.className = 'record-meta';
  const replicaLabel = document.createElement('small');
  replicaLabel.textContent = 'VERIFIED REPLICAS';
  const replicaValue = document.createElement('strong');
  const verifiedReplicaCount = (record.replicas || []).filter((replica) => replica.verifiedAt > 0).length;
  replicaValue.textContent = `${verifiedReplicaCount} / ${settings.servers.length || '—'} servers`;
  replicaMeta.append(replicaLabel, replicaValue);

  const actions = document.createElement('div');
  actions.className = 'record-actions';
  actions.append(makeAction('Edit record', '✎', record.id, 'edit'));
  if (record.fileHash) {
    actions.append(makeAction('Verify SHA-256 integrity', '✓', record.id, 'verify'));
    actions.append(makeAction('Download local file', '↓', record.id, 'download'));
    actions.append(makeAction('Replicate to Blossom', '◈', record.id, 'replicate'));
  }
  actions.append(makeAction('Remove record', '×', record.id, 'delete', 'danger'));

  card.append(primary, fileMeta, replicaMeta, actions);
  return card;
}

function render() {
  renderMetrics();
  const list = $('#recordsList');
  list.replaceChildren();
  const visible = visibleRecords();
  if (!visible.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const symbol = document.createElement('div');
    symbol.className = 'empty-symbol';
    symbol.textContent = records.length ? '⌕' : '＋';
    const heading = document.createElement('h3');
    heading.textContent = records.length ? 'No matching records' : 'No records yet';
    const description = document.createElement('p');
    description.textContent = records.length
      ? 'Try another search or filter.'
      : 'Start with public-domain or openly licensed material. Metadata can be catalogued separately; binary files require an explicit redistribution rights attestation.';
    empty.append(symbol, heading, description);
    if (!records.length) {
      const button = document.createElement('button');
      button.className = 'button button-primary';
      button.id = 'emptyAdd';
      button.textContent = 'Create your first record';
      button.addEventListener('click', () => openDialog('recordDialog'));
      empty.append(button);
    }
    list.append(empty);
    return;
  }
  visible.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  visible.forEach((record) => list.append(renderRecord(record)));
}

function downloadJson(snapshot, filename) {
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function splitLines(value) {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

async function handleRecordSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const file = data.get('file');
  const rights = data.get('license');
  const distributionAllowed = data.get('distributionAllowed') === 'on';
  const existing = editingRecordId ? records.find((item) => item.id === editingRecordId) : null;
  const id = existing?.id || crypto.randomUUID();
  const hasNewFile = file instanceof File && file.size > 0;
  let fileHash = existing?.fileHash || '';

  if (hasNewFile) {
    if (!canDistribute({ license: rights, distributionAllowed })) {
      showToast('File attachment blocked: select an appropriate rights basis and explicitly attest to redistribution rights.', 'error');
      return;
    }
    fileHash = await sha256Hex(file);
  }

  const record = {
    ...(existing || {}),
    id,
    title: safeText(data.get('title')).slice(0, 500),
    authors: safeText(data.get('authors')).split(';').map((author) => author.trim()).filter(Boolean).slice(0, 50),
    year: safeText(data.get('year')).slice(0, 20),
    identifier: safeText(data.get('identifier')).slice(0, 200),
    sourceUrl: safeText(data.get('sourceUrl')).slice(0, 2000),
    license: rights,
    rightsEvidence: safeText(data.get('rightsEvidence')).slice(0, 2000),
    distributionAllowed,
    notes: safeText(data.get('notes')).slice(0, 4000),
    fileName: hasNewFile ? file.name : (existing?.fileName || ''),
    fileSize: hasNewFile ? file.size : (existing?.fileSize ?? null),
    mimeType: hasNewFile ? (file.type || 'application/octet-stream') : (existing?.mimeType || ''),
    fileHash,
    replicas: hasNewFile ? [] : (existing?.replicas || []),
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  const validation = validateRecord(record);
  if (!validation.valid) {
    showToast(validation.errors.join(' '), 'error');
    return;
  }
  try {
    Object.assign(record, normalizeCatalog({ schemaVersion: CATALOG_SCHEMA_VERSION, records: [record] }).records[0]);
  } catch (error) {
    showToast(error.message || 'Check the source and rights-evidence URLs.', 'error');
    return;
  }

  if (hasNewFile) {
    try { await saveLocalFile(id, file); }
    catch (error) { showToast(`Could not save the selected file locally: ${error.message}`, 'error'); return; }
  }
  if (existing) records = records.map((item) => item.id === id ? record : item);
  else records.push(record);
  const saved = saveCatalog();
  if (!saved) return;
  form.reset();
  editingRecordId = null;
  closeDialog('recordDialog');
  showToast(hasNewFile ? 'Record saved and file fingerprinted locally.' : existing ? 'Catalogue record updated.' : 'Metadata record saved locally.');
}

async function verifyRecord(record) {
  if (!record.fileHash) throw new Error('This record has no attached file.');
  const local = await getLocalFile(record.id);
  let localVerified = false;
  if (local?.blob) {
    const hash = await sha256Hex(local.blob);
    if (hash !== record.fileHash) throw new Error('The local file does not match the stored SHA-256 digest.');
    localVerified = true;
  }
  const verified = [];
  for (const replica of record.replicas || []) {
    const server = replica.server;
    try {
      const response = await fetch(`${server}/${record.fileHash}`, { cache: 'no-store' });
      if (!response.ok) continue;
      const hash = await sha256Hex(await response.arrayBuffer());
      if (hash === record.fileHash) verified.push({ server, verifiedAt: Date.now() });
    } catch { /* An unreachable replica is not counted. */ }
  }
  record.replicas = verified;
  saveCatalog();
  if (!localVerified && !verified.length) throw new Error('No local file or reachable remote replica could be verified.');
  return `${localVerified ? 'Local file verified. ' : ''}${verified.length} remote replica(s) re-verified.`;
}

async function replicateRecord(record) {
  if (!canDistribute(record)) throw new Error('Redistribution is blocked until rights are explicitly attested.');
  if (!settings.servers.length) throw new Error('Configure one or more Blossom servers first.');
  const stored = await getLocalFile(record.id);
  if (!stored?.blob) throw new Error('The original file is not present in this browser. Re-attach it from a trusted source.');
  const actualHash = await sha256Hex(stored.blob);
  if (actualHash !== record.fileHash) throw new Error('Local file integrity check failed; upload stopped.');
  const provider = getNostrExtension();
  const authorization = await createUploadAuthorization(provider, settings.servers, [record.fileHash]);
  const results = await Promise.allSettled(settings.servers.map((server) => uploadBlob(server, stored.blob, provider, { authorization })));
  const verified = results.filter((result) => result.status === 'fulfilled').map((result) => result.value.server);
  if (!verified.length) throw new Error(results.map((result) => result.status === 'rejected' ? result.reason.message : '').filter(Boolean).join(' '));
  const merged = new Map((record.replicas || []).map((replica) => [replica.server, replica]));
  for (const server of verified) merged.set(server, { server, verifiedAt: Date.now() });
  record.replicas = [...merged.values()];
  saveCatalog();
  const failed = results.length - verified.length;
  return `Verified ${verified.length} replica(s)${failed ? `; ${failed} server(s) failed` : ''}.`;
}

async function handleRecordAction(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const record = records.find((item) => item.id === button.dataset.id);
  if (!record) return;
  const action = button.dataset.action;
  button.disabled = true;
  try {
    if (action === 'edit') {
      openRecordDialog(record);
    } else if (action === 'delete') {
      if (!confirm(`Remove “${record.title}” from this browser's catalogue? This does not delete remote replicas.`)) return;
      records = records.filter((item) => item.id !== record.id);
      await removeLocalFile(record.id);
      saveCatalog();
      showToast('Record removed locally. Remote replicas were not deleted.');
    } else if (action === 'verify') {
      showToast(await verifyRecord(record));
    } else if (action === 'download') {
      const stored = await getLocalFile(record.id);
      if (!stored?.blob) throw new Error('No local copy is attached. Download the file from a trusted replica instead.');
      const url = URL.createObjectURL(stored.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = stored.fileName || record.fileName || 'preserved-file';
      anchor.click();
      URL.revokeObjectURL(url);
    } else if (action === 'replicate') {
      showToast('Uploading and verifying replicas…');
      showToast(await replicateRecord(record));
    }
  } catch (error) {
    showToast(error.message || 'The operation failed.', 'error');
  } finally {
    button.disabled = false;
  }
}

function populateSettingsForm() {
  const form = $('#settingsForm');
  form.elements.servers.value = settings.servers.join('\n');
  form.elements.relays.value = settings.relays.join('\n');
  form.elements.siteId.value = settings.siteId;
  form.elements.siteTitle.value = settings.siteTitle;
  form.elements.gatewayHost.value = settings.gatewayHost || 'nsite.lol';
}

function handleSettingsSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const serverValues = splitLines(form.elements.servers.value);
  const relayValues = splitLines(form.elements.relays.value);
  const siteId = form.elements.siteId.value.trim();
  const siteTitle = safeText(form.elements.siteTitle.value).slice(0, 100);
  const gatewayHost = form.elements.gatewayHost.value.trim().toLowerCase();
  if (!validateNamedSiteId(siteId)) {
    showToast('The Nsite identifier must be 1–13 lowercase letters, digits or hyphens, and cannot end in a hyphen.', 'error');
    return;
  }
  try {
    buildNamedSiteUrl('a'.repeat(64), siteId, gatewayHost);
  } catch (error) {
    showToast(error.message || 'Invalid Nsite gateway hostname.', 'error');
    return;
  }
  for (const server of serverValues) {
    try {
      const url = new URL(server);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
        showToast(`Invalid Blossom server origin: ${server}`, 'error');
        return;
      }
    } catch {
      showToast(`Invalid Blossom server origin: ${server}`, 'error');
      return;
    }
  }
  for (const relay of relayValues) {
    try {
      const url = new URL(relay);
      if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
        showToast(`Invalid relay URL: ${relay}`, 'error');
        return;
      }
    } catch {
      showToast(`Invalid relay URL: ${relay}`, 'error');
      return;
    }
  }
  settings = { servers: [...new Set(serverValues)], relays: [...new Set(relayValues)], siteId, siteTitle, gatewayHost };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  setNetworkIndicator(settings.servers.length && settings.relays.length ? 'NETWORK CONFIGURED' : 'LOCAL WORKSPACE');
  closeDialog('settingsDialog');
  render();
  showToast('Network configuration saved in this browser.');
}

function renderSetupResults(rows, state) {
  const container = $('#nsiteSetupResults');
  container.replaceChildren();
  rows.forEach((row, index) => {
    const item = document.createElement('div');
    item.className = 'setup-row';
    const mark = document.createElement('span');
    mark.className = 'setup-mark';
    mark.textContent = String(index + 1).padStart(2, '0');
    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = row.title;
    const detail = document.createElement('small');
    detail.textContent = row.detail;
    copy.append(title, detail);
    const status = document.createElement('span');
    status.className = 'setup-status ' + (row.ok ? 'ok' : 'bad');
    status.textContent = row.ok ? 'Ready' : 'Needs attention';
    item.append(mark, copy, status);
    container.append(item);
  });
  const stateElement = $('#nsiteSetupState');
  stateElement.textContent = state;
  stateElement.classList.toggle('ready', state === 'READY TO PUBLISH');
  stateElement.classList.toggle('problem', state !== 'READY TO PUBLISH');
}

async function discoverBlossomServers() {
  const button = $('#discoverBlossomServers');
  const status = $('#serverDiscoveryStatus');
  const form = $('#settingsForm');
  const relays = [...new Set(splitLines(form.elements.relays.value))];
  if (!relays.length) {
    status.textContent = 'Add one or more read relays first.';
    showToast('Add a Nostr relay before discovering your BUD-03 server list.', 'error');
    return;
  }
  button.disabled = true;
  button.textContent = 'Reading kind-10063…';
  status.textContent = 'Checking your own server-list event on the configured relays…';
  try {
    const signer = getNostrExtension();
    if (typeof signer.getPublicKey !== 'function') throw new Error('Your NIP-07 signer does not expose getPublicKey().');
    const pubkey = await signer.getPublicKey();
    if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error('The signer returned an invalid public key.');
    const results = await Promise.allSettled(relays.map((relay) => fetchUserBlossomServers(relay, pubkey)));
    const discovered = [...new Set(results
      .filter((result) => result.status === 'fulfilled')
      .flatMap((result) => result.value))];
    const failures = results.filter((result) => result.status === 'rejected').length;
    if (!discovered.length) {
      status.textContent = failures === relays.length
        ? 'No readable BUD-03 list found. Check relay connectivity and event availability.'
        : 'No kind-10063 server list was found for this pubkey on the configured relays.';
      showToast('No BUD-03 Blossom servers were discovered. You can still add server origins manually.', 'error');
      return;
    }
    const current = splitLines(form.elements.servers.value);
    const merged = [...new Set([...current, ...discovered])];
    form.elements.servers.value = merged.join('\n');
    status.textContent = `Found ${discovered.length} HTTPS server suggestion(s). ${failures ? failures + ' relay(s) could not be queried. ' : ''}Review the list, run the pre-flight checks and save it yourself. Event signatures are not cryptographically verified by this client.`;
    showToast(`Added ${discovered.length} BUD-03 server suggestion(s) to the editable field. Nothing was saved or uploaded.`);
  } catch (error) {
    status.textContent = error.message || 'BUD-03 server discovery failed.';
    showToast(status.textContent, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Discover my BUD-03 servers ↗';
  }
}

async function discoverNostrRelays() {
  const button = $('#discoverNostrRelays');
  const status = $('#relayDiscoveryStatus');
  const form = $('#settingsForm');
  const bootstrapRelays = [...new Set(splitLines(form.elements.relays.value))];
  if (!bootstrapRelays.length) {
    status.textContent = 'Add one bootstrap relay first; NIP-65 discovery queries it.';
    showToast('Add a Nostr bootstrap relay before discovering your NIP-65 relay list.', 'error');
    return;
  }
  button.disabled = true;
  button.textContent = 'Reading kind-10002…';
  status.textContent = 'Checking your own NIP-65 relay-list event on the configured bootstrap relays…';
  try {
    const signer = getNostrExtension();
    if (typeof signer.getPublicKey !== 'function') throw new Error('Your NIP-07 signer does not expose getPublicKey().');
    const pubkey = await signer.getPublicKey();
    if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error('The signer returned an invalid public key.');
    const results = await Promise.allSettled(bootstrapRelays.map((relay) => fetchUserWriteRelays(relay, pubkey)));
    const discovered = [...new Set(results
      .filter((result) => result.status === 'fulfilled')
      .flatMap((result) => result.value))];
    const failures = results.filter((result) => result.status === 'rejected').length;
    if (!discovered.length) {
      status.textContent = failures === bootstrapRelays.length
        ? 'No readable NIP-65 relay list found. Check bootstrap relay connectivity and event availability.'
        : 'No kind-10002 write relay list was found for this pubkey on the configured bootstrap relays.';
      showToast('No NIP-65 write relays were discovered. You can still add relay URLs manually.', 'error');
      return;
    }
    const current = splitLines(form.elements.relays.value);
    const merged = [...new Set([...current, ...discovered])];
    form.elements.relays.value = merged.join('\n');
    status.textContent = `Found ${discovered.length} write-capable relay suggestion(s). ${failures ? failures + ' bootstrap relay(s) could not be queried. ' : ''}Review the list, run the pre-flight checks and save it yourself. Event signatures are not cryptographically verified by this client.`;
    showToast(`Added ${discovered.length} NIP-65 relay suggestion(s) to the editable field. Nothing was saved or published.`);
  } catch (error) {
    status.textContent = error.message || 'NIP-65 relay discovery failed.';
    showToast(status.textContent, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Discover my NIP-65 relays ↗';
  }
}

async function runNsiteSetupChecks() {
  const button = $('#checkNsiteSetup');
  button.disabled = true;
  button.textContent = 'Checking endpoints…';
  $('#nsiteSetupState').textContent = 'CHECKING';
  const form = $('#settingsForm');
  const servers = [...new Set(splitLines(form.elements.servers.value))];
  const relays = [...new Set(splitLines(form.elements.relays.value))];
  const rows = [];

  let signerOk = false;
  try {
    const signer = getNostrExtension();
    if (typeof signer.getPublicKey !== 'function') throw new Error('The NIP-07 extension does not expose getPublicKey().');
    const pubkey = await signer.getPublicKey();
    if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error('The signer returned an invalid public key.');
    signerOk = true;
    rows.push({ title: 'NIP-07 signer', detail: 'Unlocked signer detected · pubkey …' + pubkey.slice(-8) + '. No signing request was made.', ok: true });
  } catch (error) {
    rows.push({ title: 'NIP-07 signer', detail: error.message || 'Unlock a NIP-07 compatible browser signer.', ok: false });
  }

  if (!servers.length) {
    rows.push({ title: 'Blossom storage', detail: 'Add at least one HTTPS Blossom server. No upload was attempted.', ok: false });
  } else {
    const serverResults = await Promise.allSettled(servers.map((server) => probeBlossomServer(server)));
    serverResults.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        const value = result.value;
        rows.push({
          title: value.server,
          detail: value.bud13
            ? 'Read probe passed · BUD-13 path upload advertised. Real upload and read-back verification still required.'
            : 'Read probe passed · BUD-13 not advertised. BUD-02 fallback will be tested during the first real upload.',
          ok: true,
        });
      } else {
        rows.push({
          title: servers[index],
          detail: result.reason?.message || 'Storage probe failed or browser CORS blocked the request.',
          ok: false,
        });
      }
    });
  }

  if (!relays.length) {
    rows.push({ title: 'Nostr relays', detail: 'Add at least one wss:// relay. No event was published.', ok: false });
  } else {
    const relayResults = await Promise.allSettled(relays.map((relay) => probeNostrRelay(relay)));
    relayResults.forEach((result, index) => {
      rows.push(result.status === 'fulfilled'
        ? { title: result.value.relay, detail: 'WebSocket handshake succeeded. No event was published.', ok: true }
        : { title: relays[index], detail: result.reason?.message || 'Relay handshake failed.', ok: false });
    });
  }

  const storageOk = rows.some((row) => row.title.startsWith('https://') && row.ok);
  const relaysOk = rows.some((row) => (row.title.startsWith('wss://') || row.title.startsWith('ws://')) && row.ok);
  const allReady = signerOk && storageOk && relaysOk;
  renderSetupResults(rows, allReady ? 'READY TO PUBLISH' : 'NEEDS ATTENTION');
  button.disabled = false;
  button.textContent = 'Run read-only setup check ↗';
  if (allReady) {
    showToast('Nsite prerequisites passed. No files have been uploaded and no events have been signed or published.');
  } else {
    showToast('Nsite setup needs attention. Review the failed checks above.', 'error');
  }
  return allReady;
}

async function prepareNsiteAssets() {
  const staticPaths = [
    ['/index.html', 'text/html; charset=utf-8'],
    ['/styles.css', 'text/css; charset=utf-8'],
    ['/core.js', 'text/javascript; charset=utf-8'],
    ['/blossom.js', 'text/javascript; charset=utf-8'],
    ['/app.js', 'text/javascript; charset=utf-8'],
    ['/sw.js', 'text/javascript; charset=utf-8'],
  ];
  const assets = await Promise.all(staticPaths.map(async ([path, type]) => {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Could not read site asset ${path} (${response.status}).`);
    return { path, blob: new Blob([await response.arrayBuffer()], { type }) };
  }));
  const catalog = new Blob([JSON.stringify(catalogSnapshot(), null, 2)], { type: 'application/json' });
  assets.push({ path: '/catalog.json', blob: catalog });
  const manifest = new Blob([JSON.stringify({ name: 'Open Knowledge Vault', short_name: 'Knowledge Vault', start_url: '/', display: 'standalone', background_color: '#101210', theme_color: '#101210', icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }] }, null, 2)], { type: 'application/manifest+json' });
  assets.push({ path: '/manifest.webmanifest', blob: manifest });
  const iconResponse = await fetch('/favicon.svg', { cache: 'no-store' });
  if (iconResponse.ok) assets.push({ path: '/favicon.svg', blob: await iconResponse.blob() });
  return assets;
}

async function runNsitePublication() {
  const resultElement = $('#publishResult');
  const button = $('#publishButton');
  const prereq = $('#publishPrereq');
  resultElement.hidden = false;
  resultElement.classList.remove('error');
  resultElement.textContent = 'Preparing file hashes…';
  button.disabled = true;
  try {
    if (!settings.servers.length || !settings.relays.length) throw new Error('Configure at least one Blossom server and one Nostr relay in Network Configuration.');
    const attached = records.filter((record) => record.fileHash);
    for (const record of attached) {
      await verifyRecord(record);
      if (!(record.replicas || []).length) throw new Error(`“${record.title}” has no currently reachable replica. Replicate it successfully before publishing the public catalogue.`);
    }
    const provider = getNostrExtension();
    resultElement.textContent = 'Preparing static site and catalogue snapshot…';
    const assets = await prepareNsiteAssets();
    resultElement.textContent = `Uploading and verifying ${assets.length} site assets…`;
    const result = await publishNsite({
      provider,
      serverValues: settings.servers,
      relayValues: settings.relays,
      assets,
      siteId: settings.siteId,
      title: settings.siteTitle,
      description: 'Independent rights-aware catalogue for public-domain, openly licensed and explicitly authorized works.',
      source: 'https://github.com/SIP-01/Open-Knowledge-Vault',
    });
    const namedSiteUrl = buildNamedSiteUrl(result.event.pubkey, settings.siteId, settings.gatewayHost || 'nsite.lol');
    resultElement.textContent = `PUBLISHED · NIP-5A named site\nManifest · kind 35128 · d=${settings.siteId}\n${result.event.id}\nSnapshot · kind 5128\n${result.snapshot.id}\n\nGateway URL · ${namedSiteUrl}\nSite assets read-back verified: ${result.assets.length}\nBlossom hints: ${result.serverHints.join(', ')}\nRelays acknowledged: ${result.relays.map((relay) => relay.relay).join(', ')}\n\nBoth signed events are ready to copy from this browser session.`;
    const gatewayLink = document.createElement('a');
    gatewayLink.href = namedSiteUrl;
    gatewayLink.target = '_blank';
    gatewayLink.rel = 'noopener noreferrer';
    gatewayLink.className = 'gateway-result-link';
    gatewayLink.textContent = 'Open published Nsite ↗';
    resultElement.append(gatewayLink, document.createElement('br'));
    const copy = document.createElement('button');
    copy.className = 'button button-small button-outline';
    copy.type = 'button';
    copy.textContent = 'Copy manifest + snapshot JSON';
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(JSON.stringify({ manifest: result.event, snapshot: result.snapshot }, null, 2));
      showToast('Both signed Nsite events copied.');
    });
    resultElement.append(copy);
    setText('#metricStatus', 'PUBLISHED');
    setText('#metricStatusCaption', 'Nsite manifest acknowledged by relay(s)');
    prereq.textContent = 'The site snapshot is published. Later edits require another publication.';
  } catch (error) {
    resultElement.classList.add('error');
    resultElement.textContent = error.message || 'Nsite publication failed.';
    showToast(error.message || 'Nsite publication failed.', 'error');
  } finally {
    button.disabled = false;
  }
}

function wireEvents() {
  $('#addOpen').addEventListener('click', () => openRecordDialog());
  $('#discoveryForm').addEventListener('submit', (event) => {
    event.preventDefault();
    runMetadataSearch(false);
  });
  $('#discoveryMore').addEventListener('click', () => runMetadataSearch(true));
  $('#discoveryImportPage').addEventListener('click', importMetadataPage);
  $('#checkNsiteSetup').addEventListener('click', runNsiteSetupChecks);
  $('#discoverBlossomServers').addEventListener('click', discoverBlossomServers);
  $('#discoverNostrRelays').addEventListener('click', discoverNostrRelays);
  $('#settingsOpen').addEventListener('click', () => { populateSettingsForm(); openDialog('settingsDialog'); });
  $('#publishOpen').addEventListener('click', () => openDialog('publishDialog'));
  $('#workflowSettingsOpen').addEventListener('click', () => { populateSettingsForm(); openDialog('settingsDialog'); });
  $('#workflowPublishOpen').addEventListener('click', () => openDialog('publishDialog'));
  $('#recordForm').addEventListener('submit', handleRecordSubmit);
  $('#settingsForm').addEventListener('submit', handleSettingsSubmit);
  $('#publishButton').addEventListener('click', runNsitePublication);
  $('#recordsList').addEventListener('click', handleRecordAction);
  $('#searchInput').addEventListener('input', render);
  document.querySelectorAll('[data-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      activeFilter = button.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((item) => {
        item.classList.toggle('active', item === button);
        item.setAttribute('aria-pressed', String(item === button));
      });
      render();
    });
  });
  $('#importOpen').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const imported = normalizeCatalog(JSON.parse(await file.text()));
      const byId = new Map(records.map((record) => [record.id, record]));
      for (const record of imported.records) byId.set(record.id, record);
      records = [...byId.values()];
      saveCatalog();
      showToast(`Imported ${imported.records.length} catalogue record(s). File bytes are not included in JSON exports.`);
    } catch (error) {
      showToast(error.message || 'Could not import this catalogue file.', 'error');
    } finally {
      event.target.value = '';
    }
  });
  $('#exportButton').addEventListener('click', () => {
    downloadJson(catalogSnapshot(), `open-knowledge-vault-${new Date().toISOString().slice(0, 10)}.json`);
    showToast('Catalogue metadata exported. Binary objects are stored separately.');
  });
  document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => closeDialog(button.dataset.close)));
  document.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  });
}

async function init() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch((error) => console.info('Offline cache was not registered.', error));
  }
  settings = loadSettings();
  await loadCatalog();
  wireEvents();
  render();
  populateSettingsForm();
  setNetworkIndicator(settings.servers.length && settings.relays.length ? 'NETWORK CONFIGURED' : 'LOCAL WORKSPACE');
}

init().catch((error) => {
  console.error(error);
  showToast(`Application initialization failed: ${error.message}`, 'error');
});
