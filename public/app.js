import { LICENSES, CATALOG_SCHEMA_VERSION, canDistribute, validateRecord, sha256Hex, normalizeCatalog, validateNamedSiteId, buildNamedSiteUrl, encodeNpub, verifyNostrEvent, STARTER_BLOSSOM_SERVERS, STARTER_READ_RELAYS, STARTER_WRITE_RELAYS, resolveNetworkSettings } from './core.js';
let blossomModulePromise;
let discoveryModulePromise;
let nostrImportModulePromise;

function loadBlossom() {
  if (!blossomModulePromise) {
    blossomModulePromise = import('./blossom.js').catch((error) => {
      blossomModulePromise = null;
      throw error;
    });
  }
  return blossomModulePromise;
}

function loadDiscovery() {
  if (!discoveryModulePromise) {
    discoveryModulePromise = import('./discovery.js').catch((error) => {
      discoveryModulePromise = null;
      throw error;
    });
  }
  return discoveryModulePromise;
}

function loadNostrImport() {
  if (!nostrImportModulePromise) {
    nostrImportModulePromise = import('./nostr-import.js').catch((error) => {
      nostrImportModulePromise = null;
      throw error;
    });
  }
  return nostrImportModulePromise;
}

const $ = (selector) => document.querySelector(selector);
const STORAGE_KEY = 'open-knowledge-vault.catalog.v1';
const SETTINGS_KEY = 'open-knowledge-vault.settings.v1';
const ACCOUNT_KEY = 'open-knowledge-vault.account.v1';
const NIP55_PENDING_KEY = 'open-knowledge-vault.nip55.pending.v1';
const NIP55_COMPLETE_KEY = 'open-knowledge-vault.nip55.complete.v1';
const DB_NAME = 'open-knowledge-vault-files';
const DB_STORE = 'objects';
let records = [];
let activeFilter = 'all';
let settings = { servers: [], readRelays: [], relays: [], siteId: 'vault', siteTitle: 'Open Knowledge Vault' };
let nostrAccount = null;
let accountConnected = false;
let relayDirectoryResults = [];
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


function loadRememberedAccount() {
  try {
    const saved = JSON.parse(localStorage.getItem(ACCOUNT_KEY) || 'null');
    if (!saved || !/^[a-f0-9]{64}$/.test(saved.pubkey || '')) return null;
    return {
      pubkey: saved.pubkey,
      npub: encodeNpub(saved.pubkey),
      signerMode: saved.signerMode === 'nip55' ? 'nip55' : 'nip07',
      connectedAt: Number(saved.connectedAt) || 0,
    };
  } catch {
    return null;
  }
}

function persistRememberedAccount() {
  if (!nostrAccount?.pubkey) return;
  try {
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify({
      pubkey: nostrAccount.pubkey,
      signerMode: nostrAccount.signerMode || 'nip07',
      connectedAt: nostrAccount.connectedAt || Date.now(),
    }));
  } catch {
    // The signer still works when local storage is unavailable.
  }
}

function renderAccountState() {
  const hasIdentity = Boolean(nostrAccount?.pubkey);
  const led = $('#accountStatusLed');
  if (led) led.classList.toggle('connected', accountConnected);
  const modeLabel = nostrAccount?.signerMode === 'nip55' ? 'Amber · NIP-55' : 'Browser extension · NIP-07';
  setText('#accountStatus', accountConnected ? 'Signer connected' : hasIdentity ? 'Identity remembered · reconnect to sign' : 'Not connected');
  setText('#accountStatusDetail', accountConnected
    ? modeLabel + ' responded with your public key. Secret key material stays inside the signer.'
    : hasIdentity
      ? 'This browser remembers your public identity only. Reconnect your signer before signing or publishing.'
      : 'Connect an existing signer or create a new identity inside a supported wallet.');
  const identity = $('#accountIdentity');
  if (identity) identity.hidden = !hasIdentity;
  if (hasIdentity) {
    setText('#accountPubkeyShort', nostrAccount.pubkey.slice(0, 16) + '…' + nostrAccount.pubkey.slice(-12));
    const input = $('#accountNpub');
    if (input) input.value = nostrAccount.npub;
  }
  const disconnect = $('#disconnectNostr');
  if (disconnect) disconnect.hidden = !hasIdentity;
  const openButton = $('#accountOpen');
  if (openButton) openButton.textContent = accountConnected ? 'Nostr · connected' : hasIdentity ? 'Nostr · reconnect' : 'Connect Nostr';
}

function nip55CallbackUrl(resultName, state) {
  const callback = new URL(location.pathname, location.origin);
  callback.searchParams.set('nostr55_state', state);
  callback.searchParams.set(resultName, '');
  return callback.toString();
}

async function beginNip55PublicKeyRequest() {
  const currentPending = readNip55StoredValue(NIP55_PENDING_KEY);
  if (currentPending?.action === 'sign_event' && Date.now() - Number(currentPending.createdAt || 0) <= 10 * 60 * 1000) {
    throw new Error('An Amber signing request is already in progress. Approve or reject that request before reconnecting.');
  }
  const state = crypto.randomUUID();
  try {
    localStorage.setItem(NIP55_PENDING_KEY, JSON.stringify({
      action: 'get_public_key',
      state,
      createdAt: Date.now(),
    }));
  } catch {
    throw new Error('Session storage is unavailable; the Android signer return flow cannot be secured.');
  }
  const callbackUrl = nip55CallbackUrl('nostr55_pubkey', state);
  const { buildNip55RequestUri } = await loadBlossom();
  const request = buildNip55RequestUri({ type: 'get_public_key', callbackUrl });
  setText('#accountInlineStatus', 'Opening Amber. Approve the public-key request, then return to this page.');
  location.href = request;
}

async function verifyNip55SignedEvent(event, unsigned) {
  if (!event || event.kind !== unsigned.kind || event.created_at !== unsigned.created_at ||
      event.content !== unsigned.content || event.pubkey !== nostrAccount?.pubkey ||
      !Array.isArray(event.tags) || JSON.stringify(event.tags) !== JSON.stringify(unsigned.tags)) {
    throw new Error('Amber returned a signed event that does not match the pending request.');
  }
  if (!(await verifyNostrEvent(event))) {
    throw new Error('Amber returned an event with an invalid Nostr event ID or Schnorr signature.');
  }
  return event;
}

function readNip55StoredValue(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); }
  catch { return null; }
}

function sameNip55SigningIntent(previous, next) {
  if (!previous || !next || previous.kind !== next.kind || previous.content !== next.content ||
      !Array.isArray(previous.tags) || !Array.isArray(next.tags)) return false;
  const normalizeTags = (event) => event.kind === 24242
    ? event.tags.filter((tag) => !(Array.isArray(tag) && tag[0] === 'expiration'))
    : event.tags;
  return JSON.stringify(normalizeTags(previous)) === JSON.stringify(normalizeTags(next));
}

function loadNip55CompletedEvents() {
  const saved = readNip55StoredValue(NIP55_COMPLETE_KEY);
  const events = saved && Array.isArray(saved.events) ? saved.events : [];
  const fresh = events.filter((entry) => Date.now() - Number(entry.createdAt || 0) <= 10 * 60 * 1000);
  if (fresh.length !== events.length) {
    try { localStorage.setItem(NIP55_COMPLETE_KEY, JSON.stringify({ events: fresh })); } catch { /* Optional callback cache. */ }
  }
  return fresh;
}

function saveNip55CompletedEvent(entry) {
  const events = loadNip55CompletedEvents().filter((item) => item.unsigned?.kind !== entry.unsigned?.kind);
  events.push(entry);
  localStorage.setItem(NIP55_COMPLETE_KEY, JSON.stringify({ events }));
}

function createNip55Provider() {
  return {
    async getPublicKey() {
      if (!nostrAccount?.pubkey || nostrAccount.signerMode !== 'nip55') {
        throw new Error('Connect Amber with NIP-55 before using the Android signer.');
      }
      return nostrAccount.pubkey;
    },
    async signEvent(unsigned) {
      const completed = loadNip55CompletedEvents();
      const cached = completed.find((entry) => sameNip55SigningIntent(entry.unsigned, unsigned));
      if (cached) {
        const signed = await verifyNip55SignedEvent(cached.event, cached.unsigned);
        if (unsigned.kind === 24242) {
          const expiration = Number(cached.event.tags.find((tag) => Array.isArray(tag) && tag[0] === 'expiration')?.[1] || 0);
          if (!Number.isSafeInteger(expiration) || expiration <= Math.floor(Date.now() / 1000) + 15) {
            const remaining = completed.filter((entry) => entry !== cached);
            localStorage.setItem(NIP55_COMPLETE_KEY, JSON.stringify({ events: remaining }));
          } else {
            return signed;
          }
        } else {
          return signed;
        }
      }

      const existing = readNip55StoredValue(NIP55_PENDING_KEY);
      if (existing?.action === 'sign_event') {
        if (Date.now() - Number(existing.createdAt || 0) > 10 * 60 * 1000) {
          localStorage.removeItem(NIP55_PENDING_KEY);
        } else if (sameNip55SigningIntent(existing.unsigned, unsigned)) {
          throw new Error('Amber signing request is pending. Approve it in Amber, return to this page, then press the action again to continue.');
        } else {
          throw new Error('Another Amber signing request is still pending. Approve or reject it before starting a different action.');
        }
      }

      const state = crypto.randomUUID();
      try {
        localStorage.setItem(NIP55_PENDING_KEY, JSON.stringify({
          action: 'sign_event',
          state,
          unsigned,
          createdAt: Date.now(),
        }));
      } catch {
        throw new Error('Session storage is unavailable; the Android signing return flow cannot be secured.');
      }
      const callbackUrl = nip55CallbackUrl('nostr55_event', state);
      const { buildNip55RequestUri } = await loadBlossom();
      const request = buildNip55RequestUri({
        type: 'sign_event',
        payload: JSON.stringify(unsigned),
        callbackUrl,
        currentUser: nostrAccount.pubkey,
        returnType: 'event',
        compressionType: 'none',
      });
      setText('#accountInlineStatus', 'Opening Amber for a signing approval. Approve the event, return here, then press the action again to resume.');
      location.href = request;
      throw new Error('Amber approval opened. Return to the Vault after approving, then press the action again to resume.');
    },
  };
}

async function getActiveSigner() {
  if (nostrAccount?.signerMode === 'nip55') return createNip55Provider();
  if (typeof window !== 'undefined' && window.nostr &&
      typeof window.nostr.getPublicKey === 'function' && typeof window.nostr.signEvent === 'function') {
    return window.nostr;
  }
  return (await loadBlossom()).getNostrExtension();
}

async function processNip55Callback() {
  const url = new URL(location.href);
  const state = url.searchParams.get('nostr55_state');
  if (!state) return;
  const pending = readNip55StoredValue(NIP55_PENDING_KEY);
  if (!pending || pending.state !== state || Date.now() - Number(pending.createdAt || 0) > 10 * 60 * 1000) {
    try { localStorage.removeItem(NIP55_PENDING_KEY); } catch { /* Optional callback state. */ }
    history.replaceState(null, '', location.pathname + location.hash);
    showToast('Ignored an unmatched NIP-55 callback. No account or event was changed.', 'error');
    return;
  }
  if (url.searchParams.get('rejected') === 'true') {
    localStorage.removeItem(NIP55_PENDING_KEY);
    history.replaceState(null, '', location.pathname + location.hash);
    showToast('The Nostr signer request was rejected.', 'error');
    return;
  }
  if (pending.action === 'get_public_key') {
    const pubkey = url.searchParams.get('nostr55_pubkey') || url.searchParams.get('result') || '';
    if (!/^[a-f0-9]{64}$/.test(pubkey)) {
      localStorage.removeItem(NIP55_PENDING_KEY);
      history.replaceState(null, '', location.pathname + location.hash);
      showToast('Amber did not return a valid public key. Reconnect and approve the request.', 'error');
      return;
    }
    nostrAccount = { pubkey, npub: encodeNpub(pubkey), signerMode: 'nip55', connectedAt: Date.now() };
    accountConnected = true;
    persistRememberedAccount();
    localStorage.removeItem(NIP55_PENDING_KEY);
    history.replaceState(null, '', location.pathname + location.hash);
    return;
  }
  if (pending.action === 'sign_event') {
    const raw = url.searchParams.get('nostr55_event') || url.searchParams.get('event') || url.searchParams.get('result') || '';
    let event;
    try { event = JSON.parse(raw); }
    catch {
      localStorage.removeItem(NIP55_PENDING_KEY);
      history.replaceState(null, '', location.pathname + location.hash);
      showToast('Amber returned an unreadable event. Re-open the pending action and approve it again.', 'error');
      return;
    }
    try {
      await verifyNip55SignedEvent(event, pending.unsigned);
      saveNip55CompletedEvent({ state, unsigned: pending.unsigned, event, createdAt: Date.now() });
      accountConnected = true;
      persistRememberedAccount();
      renderAccountState();
      localStorage.removeItem(NIP55_PENDING_KEY);
      history.replaceState(null, '', location.pathname + location.hash);
      showToast('Amber approved the signing request. Return to the action and press it again to continue.');
    } catch (error) {
      localStorage.removeItem(NIP55_PENDING_KEY);
      history.replaceState(null, '', location.pathname + location.hash);
      showToast(error.message || 'The Android signer response did not match the request.', 'error');
    }
  }
}

async function requireCurrentIdentity(preferredMode = '') {
  const signer = preferredMode === 'nip07' ? window.nostr : preferredMode === 'nip55' ? createNip55Provider() : await getActiveSigner();
  if (!signer || typeof signer.getPublicKey !== 'function' || typeof signer.signEvent !== 'function') {
    throw new Error('No compatible signer is available. Install a NIP-07 browser extension or use Amber on Android.');
  }
  const pubkey = await signer.getPublicKey();
  if (!/^[a-f0-9]{64}$/.test(pubkey || '')) throw new Error('The signer returned an invalid 64-character public key.');
  const signerMode = preferredMode || (signer === window.nostr ? 'nip07' : (nostrAccount?.signerMode || 'nip07'));
  const wasConnected = accountConnected && nostrAccount?.pubkey === pubkey && nostrAccount?.signerMode === signerMode;
  nostrAccount = { pubkey, npub: encodeNpub(pubkey), signerMode, connectedAt: Date.now() };
  // Amber's remembered pubkey is a local identity hint, not proof the Android signer is currently reachable.
  accountConnected = signerMode === 'nip55' ? wasConnected : true;
  persistRememberedAccount();
  renderAccountState();
  return { signer, pubkey };
}

async function connectNostrAccount() {
  const button = $('#connectNostr');
  const status = $('#accountInlineStatus');
  button.disabled = true;
  button.textContent = 'Connecting signer…';
  status.textContent = 'Requesting your public key from the selected Nostr signer. No private key is requested.';
  try {
    if (!window.nostr && /Android/i.test(navigator.userAgent)) {
      await beginNip55PublicKeyRequest();
      return;
    }
    await requireCurrentIdentity('nip07');
    status.textContent = 'Connected. Your public npub is available below; private keys remain in your signer.';
    showToast('Nostr signer connected. Only your public identity is shown in this app.');
  } catch (error) {
    accountConnected = false;
    status.textContent = error.message || 'Could not connect a NIP-07 signer.';
    showToast(status.textContent, 'error');
  } finally {
    button.disabled = false;
    button.textContent = accountConnected ? 'Refresh signer connection' : 'Connect Nostr account';
    renderAccountState();
  }
}

async function connectAmberAccount() {
  try {
    if (!/Android/i.test(navigator.userAgent)) {
      setText('#accountInlineStatus', 'Amber NIP-55 is designed for Android. Use a NIP-07 browser extension here, or open this PWA on Android.');
      showToast("Amber NIP-55 handoff is available on Android.", "error");
      return;
    }
    await beginNip55PublicKeyRequest();
  } catch (error) {
    setText('#accountInlineStatus', error.message || 'Could not start the Amber connection.');
    showToast(error.message || 'Could not start Amber connection.', 'error');
  }
}

function disconnectNostrAccount() {
  try { localStorage.removeItem(ACCOUNT_KEY); } catch { /* Local storage may be disabled. */ }
  try {
    const pending = readNip55StoredValue(NIP55_PENDING_KEY);
    if (pending?.action === 'sign_event') localStorage.removeItem(NIP55_PENDING_KEY);
    localStorage.removeItem(NIP55_COMPLETE_KEY);
  } catch { /* Session storage may be disabled. */ }
  nostrAccount = null;
  accountConnected = false;
  setText('#accountInlineStatus', 'Disconnected from this app. Your signer account and keys were not changed.');
  renderAccountState();
}

async function copyNpub() {
  if (!nostrAccount?.npub) return;
  try {
    await navigator.clipboard.writeText(nostrAccount.npub);
    showToast('npub copied.');
  } catch {
    const input = $('#accountNpub');
    input.focus();
    input.select();
    showToast('Select the npub text and copy it manually.', 'error');
  }
}

function normalizeRelayInput(value, { secureOnly = false } = {}) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new Error('Enter a valid relay URL.'); }
  if ((url.protocol !== 'wss:' && url.protocol !== 'ws:') || (secureOnly && url.protocol !== 'wss:') ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Relay URLs must use ws:// or wss:// without credentials, query strings or fragments.');
  }
  return url.toString();
}

function addRelayValues(field, values) {
  const current = splitLines(field.value);
  const merged = [...new Set([...current, ...values])];
  field.value = merged.join('\n');
  return merged.length - current.length;
}

function renderRelayDirectoryResults(items) {
  const container = $('#relayDirectoryResults');
  if (!container) return;
  container.replaceChildren();
  for (const item of items) {
    const card = document.createElement('article');
    card.className = 'relay-directory-card';
    const copy = document.createElement('div');
    copy.className = 'relay-directory-copy';
    const title = document.createElement('strong');
    title.textContent = (item.name ? item.name + ' · ' : '') + item.url;
    const meta = document.createElement('small');
    const monitor = item.monitorCount ? item.monitorCount + ' signed monitor report(s)' : 'No signed monitor reports';
    const reportTime = item.lastReportedAt ? new Date(item.lastReportedAt * 1000).toLocaleString() : 'No directory timestamp';
    const sourceCount = item.sourceCount ? item.sourceCount + ' directory source(s)' : '';
    const network = item.networkTypes?.length ? 'Network: ' + item.networkTypes.join(', ') : '';
    const relayTypes = item.relayTypes?.length ? 'Type: ' + item.relayTypes.join(', ') : '';
    const nip11 = [item.software, item.version].filter(Boolean).join(' · ');
    const supported = item.supportedNips?.length ? 'NIPs ' + item.supportedNips.slice(0, 10).join(', ') : '';
    const requirements = item.requirements?.map((value) =>
      value.startsWith('!') ? value.slice(1) + ' not required' : value + ' required') || [];
    const readRtt = item.rttReadMs !== null && item.rttReadMs !== undefined ? 'read RTT ' + item.rttReadMs + ' ms' : '';
    const writeRtt = item.rttWriteMs !== null && item.rttWriteMs !== undefined ? 'write RTT ' + item.rttWriteMs + ' ms' : '';
    const limits = [
      item.limitations?.auth_required ? 'auth required' : '',
      item.limitations?.payment_required ? 'payment required' : '',
      item.limitations?.restricted_writes ? 'restricted writes' : '',
      item.limitations?.min_pow_difficulty ? 'proof-of-work required' : '',
    ].filter(Boolean);
    const description = item.description ? String(item.description).slice(0, 140) : '';
    meta.textContent = [
      network, relayTypes, nip11, monitor, sourceCount, reportTime,
      item.rttOpenMs !== null && item.rttOpenMs !== undefined ? 'open RTT ' + item.rttOpenMs + ' ms' : '',
      readRtt, writeRtt, supported, ...requirements, ...limits, item.nip11Source, description,
    ].filter(Boolean).join(' · ');
    copy.append(title, meta);
    const status = document.createElement('span');
    status.className = 'relay-live-state ' + (item.live ? 'live' : 'unverified');
    status.textContent = item.live
      ? item.writeDisabled ? 'LIVE · READ ONLY' : 'LIVE · ' + item.latencyMs + ' ms'
      : item.probeError ? 'UNREACHABLE' : 'NOT TESTED';
    const actions = document.createElement('div');
    actions.className = 'relay-directory-actions';
    for (const [label, role] of [['＋ Read', 'read'], ['＋ Write', 'write'], ['＋ Both', 'both']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button button-outline button-small';
      button.dataset.directoryAction = role;
      button.dataset.relay = item.url;
      button.textContent = label;
      button.disabled = item.live !== true || (item.writeDisabled && (role === 'write' || role === 'both'));
      if (item.writeDisabled && (role === 'write' || role === 'both')) {
        button.title = item.writeBlockReason || 'This relay advertises a write restriction that this client cannot satisfy.';
      }
      actions.append(button);
    }
    const header = document.createElement('div');
    header.className = 'relay-directory-card-head';
    header.append(copy, status);
    card.append(header, actions);
    container.append(card);
  }
}

function handleRelayDirectoryAction(event) {
  const button = event.target.closest('button[data-directory-action]');
  if (!button) return;
  const relay = button.dataset.relay;
  if (!relay) return;
  const form = $('#settingsForm');
  const role = button.dataset.directoryAction;
  if (role === 'read' || role === 'both') addRelayValues(form.elements.readRelays, [relay]);
  if (role === 'write' || role === 'both') addRelayValues(form.elements.relays, [relay]);
  setText('#relayDirectoryStatus', relay + ' added as ' + role + ' relay suggestion(s). Save configuration to keep it.');
  showToast('Relay added to the editable ' + role + ' list. Save configuration to persist it.');
}

function addStarterReadRelays() {
  const form = $('#settingsForm');
  form.elements.readRelays.value = STARTER_READ_RELAYS.join('\n');
  setText('#relayDirectoryStatus', 'Starter read relays loaded as editable suggestions. Test them from this browser before relying on them.');
  showToast('Starter read relays loaded. Test them before relying on them.');
}

function addStarterWriteRelays() {
  const form = $('#settingsForm');
  form.elements.relays.value = STARTER_WRITE_RELAYS.join('\n');
  setText('#writeRelayStatus', 'Starter public write relays loaded as editable suggestions. Publishing sends signed public Nostr events to these relays; remove any you do not want to use.');
  showToast('Starter write relays loaded. Review the destinations before publishing.');
}

function normalizeBlossomServerInput(value) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new Error('Enter a valid Blossom HTTPS origin.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Blossom servers must be HTTPS origins without credentials, paths, queries or fragments.');
  }
  return url.origin;
}

function appendBlossomServers(values) {
  const form = $('#settingsForm');
  const current = splitLines(form.elements.servers.value);
  const known = new Set(current.map((value) => value.toLowerCase()));
  const added = [];
  for (const value of values) {
    const normalized = normalizeBlossomServerInput(value);
    if (known.has(normalized.toLowerCase())) continue;
    known.add(normalized.toLowerCase());
    added.push(normalized);
  }
  if (added.length) form.elements.servers.value = [...current, ...added].join('\n');
  return added.length;
}

function addStarterBlossomServers() {
  try {
    const added = appendBlossomServers(STARTER_BLOSSOM_SERVERS);
    setText('#blossomHealthStatus', added
      ? added + ' free/community starter server(s) added to the editable list. Run the read check before relying on them.'
      : 'The free/community starter servers are already in your editable list.');
    showToast(added ? 'Free Blossom starters added. Save configuration to keep them.' : 'Starter Blossom servers are already present.');
  } catch (error) {
    showToast(error.message || 'Could not add the starter Blossom servers.', 'error');
  }
}

function clearBlossomServers() {
  $('#settingsForm').elements.servers.value = '';
  $('#blossomHealthResults').replaceChildren();
  setText('#blossomHealthStatus', 'Blossom server list cleared in this unsaved form. Save configuration to persist the change.');
}

function handleBlossomProviderAction(event) {
  const button = event.target.closest('button[data-blossom-url]');
  if (!button) return;
  try {
    const added = appendBlossomServers([button.dataset.blossomUrl]);
    setText('#blossomHealthStatus', added
      ? button.dataset.blossomName + ' added to the editable list. Run the read check before relying on it.'
      : button.dataset.blossomName + ' is already in the editable list.');
    showToast(added ? 'Blossom server added. Save configuration to keep it.' : 'This Blossom server is already listed.');
  } catch (error) {
    showToast(error.message || 'Could not add that Blossom server.', 'error');
  }
}

function renderBlossomHealthResults(results) {
  const container = $('#blossomHealthResults');
  container.replaceChildren();
  results.forEach((result) => {
    const row = document.createElement('div');
    row.className = 'blossom-health-row' + (result.ok ? ' is-ok' : ' is-error');
    const copy = document.createElement('div');
    copy.className = 'blossom-health-copy';
    const title = document.createElement('strong');
    title.textContent = result.server;
    const detail = document.createElement('small');
    detail.textContent = result.detail;
    copy.append(title, detail);
    const status = document.createElement('span');
    status.className = 'blossom-health-status';
    status.textContent = result.ok ? 'READ OK' : 'UNREACHABLE';
    row.append(copy, status);
    container.append(row);
  });
}

async function checkBlossomServers() {
  const button = $('#checkBlossomServers');
  const form = $('#settingsForm');
  const servers = [...new Set(splitLines(form.elements.servers.value))];
  const status = $('#blossomHealthStatus');
  if (!servers.length) {
    status.textContent = 'Add a Blossom server or restore the free starters before checking.';
    showToast('There are no Blossom servers to check.', 'error');
    return;
  }
  const candidates = servers.slice(0, 12);
  button.disabled = true;
  button.textContent = 'Checking read endpoints…';
  status.textContent = 'Checking ' + candidates.length + ' configured Blossom server(s). This is a read-only probe; no upload or payment will be attempted.';
  try {
    const { probeBlossomServer } = await loadBlossom();
    const results = await Promise.all(candidates.map(async (server) => {
      try {
        const value = await probeBlossomServer(server);
        return {
          ok: true,
          server: value.server,
          detail: value.bud13
            ? 'Blob read path responds. BUD-13 path upload is advertised; authorization and a real write are not tested.'
            : 'Blob read path responds. BUD-02 upload will be attempted only when you explicitly upload; write access is not tested.',
        };
      } catch (error) {
        return { ok: false, server, detail: error.message || 'The browser could not verify this server.' };
      }
    }));
    renderBlossomHealthResults(results);
    const reachable = results.filter((result) => result.ok).length;
    status.textContent = reachable + ' of ' + results.length + ' read endpoint(s) responded. ' +
      (servers.length > candidates.length ? 'Only the first ' + candidates.length + ' entries were checked. ' : '') +
      'A read check does not guarantee upload authorization, quota or retention.';
    if (!reachable) showToast('No listed Blossom read endpoint passed. Review the errors or try another provider.', 'error');
  } catch (error) {
    status.textContent = error.message || 'Blossom server check failed.';
    showToast(status.textContent, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Check listed servers';
  }
}

async function testConfiguredRelays() {
  const form = $('#settingsForm');
  const button = $('#testConfiguredRelays');
  const readRelays = [...new Set(splitLines(form.elements.readRelays.value))];
  const writeRelays = [...new Set(splitLines(form.elements.relays.value))];
  const candidates = [
    ...readRelays.map((url) => ({ url, roles: ['READ'] })),
    ...writeRelays.map((url) => ({ url, roles: ['WRITE'] })),
  ];
  const byUrl = new Map();
  for (const item of candidates) {
    const prior = byUrl.get(item.url) || { url: item.url, roles: [] };
    prior.roles = [...new Set([...prior.roles, ...item.roles])];
    byUrl.set(item.url, prior);
  }
  if (!byUrl.size) {
    setText('#writeRelayStatus', 'Add at least one read or write relay to test.');
    return;
  }
  button.disabled = true;
  button.textContent = 'Testing WebSocket…';
  const { probeNostrRelay } = await loadBlossom();
  const results = await Promise.all([...byUrl.values()].map(async (item) => {
    try {
      const probe = await probeNostrRelay(item.url, { timeoutMs: 5500 });
      return { ...item, live: true, latencyMs: probe.latencyMs };
    } catch (error) {
      return { ...item, live: false, probeError: error.message };
    }
  }));
  relayDirectoryResults = results;
  renderRelayDirectoryResults(results);
  const alive = results.filter((item) => item.live).length;
  setText('#writeRelayStatus', alive + ' of ' + results.length + ' configured relay connection(s) passed. This checks only the WebSocket handshake, not write permission.');
  button.disabled = false;
  button.textContent = 'Test configured relays';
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
  const savedValue = localStorage.getItem(SETTINGS_KEY);
  try {
    const stored = JSON.parse(savedValue || '{}');
    return resolveNetworkSettings(stored, { hasSavedSettings: savedValue !== null });
  } catch {
    // A corrupted settings record should not leave a first-run user without useful starter choices.
    return resolveNetworkSettings({}, { hasSavedSettings: false });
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
  const haystack = [record.title, ...(record.authors || []), ...(record.subjects || []), record.venue, record.identifier, record.sourceCoordinate, record.year, record.notes, record.sourceUrl, record.rightsEvidence, record.fileName, record.fileHash]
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
    'internet-archive': 'INTERNET ARCHIVE · ITEM METADATA ONLY',
    nostrxiv: 'NOSTRXIV · SIGNED NOSTR PUBLICATION',
    'nostr-archive': 'NOSTR ARCHIVE · SIGNED NOSTR PUBLICATION',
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

async function importStarterMetadata() {
  const button = $('#emptyStarterImport');
  if (button) {
    button.disabled = true;
    button.textContent = 'Loading metadata…';
  }
  try {
    const response = await fetch('/catalog.json', { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not load the starter catalogue (' + response.status + ').');
    const starter = normalizeCatalog(await response.json());
    let imported = 0;
    let duplicates = 0;
    for (const record of starter.records) {
      if (metadataDuplicate(record)) {
        duplicates += 1;
        continue;
      }
      if (importMetadataRecord(record)) imported += 1;
    }
    const saved = imported ? saveCatalog() : true;
    if (!saved) throw new Error('Starter metadata is in memory only because browser storage failed. Export a backup immediately.');
    showToast('Added ' + imported + ' starter metadata record(s)' +
      (duplicates ? '; skipped ' + duplicates + ' duplicate(s)' : '') +
      '. No book files were downloaded and all rights remain unknown.');
  } catch (error) {
    showToast(error.message || 'Could not load starter metadata.', 'error');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'Load starter metadata';
    }
    render();
  }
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
    meta.textContent = `${result.authors?.slice(0, 4).join(', ') || 'Author not indexed'}${result.year ? ` · ${result.year}` : ''}${result.venue ? ` · ${result.venue}` : ''}${result.identifier ? ` · ${result.identifier}` : ''}`;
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
    const result = provider === 'nostr'
      ? await (await loadNostrImport()).searchNostrPublications(query, settings.readRelays, { verifyEvent: verifyNostrEvent })
      : await (await loadDiscovery()).searchMetadata(provider, query, {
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
    const providerName = provider === 'nostr' ? 'Nostr Archive / nostrXiv relays' : provider === 'openalex' ? 'OpenAlex' : provider === 'crossref' ? 'Crossref' : provider === 'project-gutenberg' ? 'Project Gutenberg' : provider === 'internet-archive' ? 'Internet Archive' : 'Public metadata';
    const relayWarning = provider === 'nostr' && result.partial
      ? ` ${result.relaysFailed} relay(s) failed; ${result.relaysIncomplete} returned incomplete results; ${result.relaysQueried} responded.`
      : '';
    $('#discoveryStatus').textContent = discoveryState.results.length
      ? `Loaded ${discoveryState.results.length} metadata records from ${providerName}.${relayWarning} Full-text content was not downloaded.`
      : `No records matched that search. Try another title, author or subject.${relayWarning}`;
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
  const { signer: provider, pubkey: expectedPubkey } = await requireCurrentIdentity();
  const { createUploadAuthorization, uploadBlob } = await loadBlossom();
  const authorization = await createUploadAuthorization(provider, settings.servers, [record.fileHash], { expectedPubkey });
  const results = await Promise.allSettled(settings.servers.map((server) => uploadBlob(server, stored.blob, provider, { authorization })));
  const verified = results.filter((result) => result.status === 'fulfilled').map((result) => result.value.server);
  if (!verified.length) throw new Error(results.map((result) => result.status === 'rejected' ? result.reason.message : '').filter(Boolean).join(' '));
  const merged = new Map((record.replicas || []).map((replica) => [replica.server, replica]));
  for (const server of verified) merged.set(server, { server, verifiedAt: Date.now() });
  record.replicas = [...merged.values()];
  saveCatalog();
  try { localStorage.removeItem(NIP55_COMPLETE_KEY); localStorage.removeItem(NIP55_PENDING_KEY); } catch { /* Optional session cache. */ }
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
  form.elements.readRelays.value = settings.readRelays.join('\n');
  form.elements.relays.value = settings.relays.join('\n');
  form.elements.siteId.value = settings.siteId;
  form.elements.siteTitle.value = settings.siteTitle;
  form.elements.gatewayHost.value = settings.gatewayHost || 'nsite.lol';
}

function handleSettingsSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const serverValues = splitLines(form.elements.servers.value);
  let readRelayValues;
  let writeRelayValues;
  try {
    readRelayValues = [...new Set(splitLines(form.elements.readRelays.value).map((relay) => normalizeRelayInput(relay, { secureOnly: true })))];
    writeRelayValues = [...new Set(splitLines(form.elements.relays.value).map((relay) => normalizeRelayInput(relay, { secureOnly: true })))];
  } catch (error) {
    showToast(error.message || 'Invalid Nostr relay URL.', 'error');
    return;
  }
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
        showToast('Invalid Blossom server origin: ' + server, 'error');
        return;
      }
    } catch {
      showToast('Invalid Blossom server origin: ' + server, 'error');
      return;
    }
  }
  settings = { servers: [...new Set(serverValues)], readRelays: readRelayValues, relays: writeRelayValues, siteId, siteTitle, gatewayHost };
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
  catch (error) { showToast('Could not save network settings in this browser: ' + error.message, 'error'); return; }
  setNetworkIndicator(settings.servers.length && settings.relays.length ? 'NETWORK · ' + settings.readRelays.length + ' READ / ' + settings.relays.length + ' WRITE' : 'LOCAL WORKSPACE');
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

async function discoveryBootstrapRelays(form) {
  // A user's replaceable account and server-list events may be published on either role.
  return [...new Set([
    ...splitLines(form.elements.readRelays.value),
    ...splitLines(form.elements.relays.value),
  ])];
}

async function discoverBlossomServers() {
  const button = $('#discoverBlossomServers');
  const status = $('#serverDiscoveryStatus');
  const form = $('#settingsForm');
  const relays = await discoveryBootstrapRelays(form);
  if (!relays.length) {
    status.textContent = 'Add a read/discovery relay first, or add a starter relay.';
    showToast('Add a bootstrap read relay before discovering BUD-03 servers.', 'error');
    return;
  }
  button.disabled = true;
  button.textContent = 'Reading kind 10063…';
  status.textContent = 'Querying your own BUD-03 event on ' + relays.length + ' bootstrap relay(s)…';
  try {
    const { pubkey } = await requireCurrentIdentity();
    const { fetchUserBlossomServerList } = await loadBlossom();
    const results = await Promise.allSettled(relays.map((relay) => fetchUserBlossomServerList(relay, pubkey)));
    const lists = results.filter((result) => result.status === 'fulfilled' && result.value && !result.value.invalidOnly && !result.value.emptyOnly)
      .map((result) => result.value).sort((left, right) => right.createdAt - left.createdAt || left.eventId.localeCompare(right.eventId));
    const failed = results.filter((result) => result.status === 'rejected').length;
    const invalidEvents = results.reduce((count, result) => count + (result.status === 'fulfilled' ? Number(result.value?.invalidEventCount || 0) : 0), 0);
    const partialSources = results.filter((result) => result.status === 'fulfilled' && (result.value?.partial || result.value?.timedOut)).length;
    if (!lists.length) {
      status.textContent = 'No valid kind-10063 list was found. Queried ' + relays.length + ' relay(s); ' + failed + ' query failure(s); ' + partialSources + ' partial/timeout source(s); ignored ' + invalidEvents + ' invalid event(s). You can enter HTTPS Blossom origins manually.';
      showToast('No BUD-03 server list found for this account.', 'error');
      return;
    }
    const latest = lists[0];
    addRelayValues(form.elements.servers, latest.servers);
    const date = latest.createdAt ? new Date(latest.createdAt * 1000).toLocaleString() : 'timestamp unavailable';
    status.textContent = 'Latest valid BUD-03 list from ' + latest.sourceRelay + ' · updated ' + date + ' · ' + latest.servers.length +
      ' HTTPS server(s). Queried ' + relays.length + ' relay(s); ' + failed + ' failed; ' + partialSources + ' partial/timeout source(s); ignored ' + invalidEvents + ' invalid event(s). Event ID and BIP-340 Schnorr signature verified. The event is still a user-published server hint; probe each server and review manually.';
    showToast('Latest BUD-03 server suggestions added to the editable field. Nothing uploaded or auto-saved.');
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
  const bootstrap = await discoveryBootstrapRelays(form);
  if (!bootstrap.length) {
    status.textContent = 'Add at least one read/discovery relay first.';
    showToast('Add a bootstrap read relay before NIP-65 lookup.', 'error');
    return;
  }
  button.disabled = true;
  button.textContent = 'Reading kind 10002…';
  status.textContent = 'Querying your NIP-65 list across ' + bootstrap.length + ' discovery source(s)…';
  try {
    const { pubkey } = await requireCurrentIdentity();
    const { fetchUserNip65RelayList } = await loadBlossom();
    const results = await Promise.allSettled(bootstrap.map((relay) => fetchUserNip65RelayList(relay, pubkey)));
    const lists = results.filter((result) => result.status === 'fulfilled' && result.value && !result.value.invalidOnly && !result.value.emptyOnly)
      .map((result) => result.value).sort((left, right) => right.createdAt - left.createdAt || left.eventId.localeCompare(right.eventId));
    const failed = results.filter((result) => result.status === 'rejected').length;
    const invalidEvents = results.reduce((count, result) => count + (result.status === 'fulfilled' ? Number(result.value?.invalidEventCount || 0) : 0), 0);
    const partialSources = results.filter((result) => result.status === 'fulfilled' && (result.value?.partial || result.value?.timedOut)).length;
    if (!lists.length) {
      status.textContent = 'No valid NIP-65 list found for this account. Queried ' + bootstrap.length + ' relay(s); ' + failed + ' failed; ' + partialSources + ' partial/timeout source(s); ignored ' + invalidEvents + ' invalid event(s). Add relays manually or use NIP-66 public discovery.';
      showToast('No NIP-65 relay list found. Your current relay settings were left untouched.', 'error');
      return;
    }
    const latest = lists[0];
    const addedRead = addRelayValues(form.elements.readRelays, latest.readRelays);
    const addedWrite = addRelayValues(form.elements.relays, latest.writeRelays);
    const date = latest.createdAt ? new Date(latest.createdAt * 1000).toLocaleString() : 'timestamp unavailable';
    status.textContent = 'Latest valid NIP-65 list from ' + latest.sourceRelay + ' · updated ' + date + '. ' +
      latest.readRelays.length + ' read, ' + latest.writeRelays.length + ' write, ' + latest.bothRelays.length + ' both-role relay(s). ' +
      addedRead + ' new read and ' + addedWrite + ' new write suggestion(s) added. ' + failed + ' source failure(s); ' + partialSources + ' partial/timeout source(s); ignored ' + invalidEvents + ' invalid event(s). Event ID and BIP-340 Schnorr signature verified. Review the separated relay roles and save manually.';
    setText('#relayDirectoryStatus', 'NIP-65 list found for npub ending ' + nostrAccount.npub.slice(-10) + '. Read and write roles have been separated.');
    showToast('NIP-65 read/write suggestions added to separate editable fields.');
  } catch (error) {
    status.textContent = error.message || 'NIP-65 discovery failed.';
    showToast(status.textContent, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Discover my NIP-65 list ↗';
  }
}

async function discoverPublicRelays() {
  const button = $('#discoverPublicRelays');
  const status = $('#relayDirectoryStatus');
  const form = $('#settingsForm');
  const bootstrap = await discoveryBootstrapRelays(form);
  if (!bootstrap.length) {
    status.textContent = 'Add starter read relays before searching the NIP-66 relay directory.';
    showToast('Add one or more read relays as NIP-66 directory sources first.', 'error');
    return;
  }
  button.disabled = true;
  button.textContent = 'Searching NIP-66…';
  status.textContent = 'Reading public kind-30166 monitor reports from ' + bootstrap.length + ' directory relay(s)…';
  try {
    const { discoverNip66Relays, probeNostrRelay, fetchNip11Info } = await loadBlossom();
    const results = await Promise.allSettled(bootstrap.map((relay) => discoverNip66Relays(relay, { limit: 180, timeoutMs: 7000 })));
    const failed = results.filter((result) => result.status === 'rejected').length;
    const invalidMonitorEvents = results.reduce((count, result) => count + (result.status === 'fulfilled' ? Number(result.value?.invalidEventCount || 0) : 0), 0);
    const partialDirectorySources = results.filter((result) => result.status === 'fulfilled' && (result.value?.partial || result.value?.timedOut)).length;
    const byUrl = new Map();
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      for (const candidate of result.value) {
        const previous = byUrl.get(candidate.url);
        if (!previous) {
          byUrl.set(candidate.url, {
            ...candidate,
            monitorPubkeys: [...(candidate.monitorPubkeys || [])],
            sourceCount: 1,
          });
          continue;
        }
        // Merge distinct, cryptographically verified monitor keys across directory sources.
        const reporters = new Set([...(previous.monitorPubkeys || []), ...(candidate.monitorPubkeys || [])]);
        const merged = {
          ...previous,
          monitorPubkeys: [...reporters],
          monitorCount: reporters.size,
          sourceCount: (previous.sourceCount || 1) + 1,
        };
        if (candidate.lastReportedAt > previous.lastReportedAt ||
            (candidate.lastReportedAt === previous.lastReportedAt && candidate.lastEventId && candidate.lastEventId < previous.lastEventId)) {
          Object.assign(merged, candidate, {
            monitorPubkeys: [...reporters],
            monitorCount: reporters.size,
            sourceCount: (previous.sourceCount || 1) + 1,
          });
        }
        byUrl.set(candidate.url, merged);
      }
    }
    const candidates = [...byUrl.values()].sort((left, right) =>
      right.monitorCount - left.monitorCount || right.lastReportedAt - left.lastReportedAt).slice(0, 30);
    if (!candidates.length) {
      relayDirectoryResults = [];
      renderRelayDirectoryResults([]);
      status.textContent = 'No kind-30166 relay monitor events were returned. You can still add a known relay URL manually.';
      showToast('No NIP-66 relay candidates found on the chosen sources.', 'error');
      return;
    }
    status.textContent = 'Found ' + candidates.length + ' candidate(s). Checking live WebSocket reachability before enabling role selection…';
    const tested = await Promise.all(candidates.slice(0, 24).map(async (candidate) => {
      try {
        const probe = await probeNostrRelay(candidate.url, { timeoutMs: 5000 });
        let nip11 = null;
        try { nip11 = await fetchNip11Info(candidate.url, { timeoutMs: 5000 }); } catch { /* NIP-11 may be blocked by CORS or disabled. */ }
        const limitations = nip11?.limitation && Object.keys(nip11.limitation).length
          ? nip11.limitation
          : (candidate.limitations || {});
        const requirements = candidate.requirements || [];
        const requirementBlocksWrites = requirements.some((value) =>
          !value.startsWith('!') && ['auth', 'writes', 'payment', 'pow'].includes(value));
        const limitationBlocksWrites = limitations.auth_required === true ||
          limitations.payment_required === true ||
          limitations.restricted_writes === true ||
          Number(limitations.min_pow_difficulty || 0) > 0;
        const writeBlockers = [];
        if (requirementBlocksWrites) writeBlockers.push('NIP-66 reports auth, restricted writes, payment or proof-of-work requirements');
        if (limitations.auth_required) writeBlockers.push('NIP-11 requires authentication');
        if (limitations.payment_required) writeBlockers.push('NIP-11 requires payment');
        if (limitations.restricted_writes) writeBlockers.push('NIP-11 advertises restricted writes');
        if (Number(limitations.min_pow_difficulty || 0) > 0) writeBlockers.push('NIP-11 requires proof of work');
        return {
          ...candidate,
          live: true,
          latencyMs: probe.latencyMs,
          name: nip11?.name || candidate.name || '',
          description: nip11?.description || candidate.description || '',
          software: nip11?.software || candidate.software || '',
          version: nip11?.version || candidate.version || '',
          supportedNips: nip11?.supportedNips?.length ? nip11.supportedNips : candidate.supportedNips || [],
          limitations,
          writeDisabled: requirementBlocksWrites || limitationBlocksWrites,
          writeBlockReason: writeBlockers.join('; '),
          nip11Source: nip11?.source || (candidate.nip11Source || 'NIP-66 monitor report only'),
        };
      } catch (error) {
        return { ...candidate, live: false, probeError: error.message };
      }
    }));
    relayDirectoryResults = tested;
    renderRelayDirectoryResults(tested);
    const liveCount = tested.filter((item) => item.live).length;
    status.textContent = 'NIP-66 reported ' + candidates.length + ' candidate(s); ' + liveCount + ' of ' + tested.length +
      ' passed a live WebSocket handshake. ' + failed + ' directory source(s) failed; ' + partialDirectorySources + ' partial/timeout source(s); ignored ' + invalidMonitorEvents + ' invalid monitor event(s). BIP-340 signatures and event IDs are verified; monitor reports and NIP-11 details remain self-reported. Write-restricted or auth/payment/PoW-gated relays are marked read-only because this client does not yet satisfy those policies.';
  } catch (error) {
    status.textContent = error.message || 'NIP-66 relay discovery failed.';
    showToast(status.textContent, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Explore public relays · NIP-66 ↗';
  }
}

async function runNsiteSetupChecks() {
  const button = $('#checkNsiteSetup');
  button.disabled = true;
  button.textContent = 'Checking endpoints…';
  $('#nsiteSetupState').textContent = 'CHECKING';
  const form = $('#settingsForm');
  const servers = [...new Set(splitLines(form.elements.servers.value))];
  const readRelays = [...new Set(splitLines(form.elements.readRelays.value))];
  const writeRelays = [...new Set(splitLines(form.elements.relays.value))];
  const rows = [];
  const { probeBlossomServer, probeNostrRelay } = await loadBlossom();

  let signerOk = false;
  try {
    const { pubkey } = await requireCurrentIdentity();
    signerOk = true;
    const signerLabel = nostrAccount?.signerMode === 'nip55' ? 'Amber NIP-55 identity linked' : 'NIP-07 browser signer detected';
    rows.push({ title: 'Nostr signer', detail: signerLabel + ' · pubkey …' + pubkey.slice(-8) + '. No signing request was made; Amber approval occurs only when an event needs signing.', ok: true });
  } catch (error) {
    rows.push({ title: 'Nostr signer', detail: error.message || 'Connect a NIP-07 or NIP-55 signer.', ok: false });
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

  if (!readRelays.length) {
    rows.push({ title: 'Read / discovery relays', detail: 'No bootstrap relays configured. NIP-65 and BUD-03 discovery will be unavailable.', ok: false });
  } else {
    const readResults = await Promise.allSettled(readRelays.map((relay) => probeNostrRelay(relay)));
    readResults.forEach((result, index) => {
      rows.push(result.status === 'fulfilled'
        ? { title: 'READ · ' + result.value.relay, detail: 'WebSocket handshake passed in ' + result.value.latencyMs + ' ms.', ok: true }
        : { title: 'READ · ' + readRelays[index], detail: result.reason?.message || 'Read relay handshake failed.', ok: false });
    });
  }

  if (!writeRelays.length) {
    rows.push({ title: 'Write / publish relays', detail: 'Add at least one wss:// relay to receive Nsite events. No event was published.', ok: false });
  } else {
    const writeResults = await Promise.allSettled(writeRelays.map((relay) => probeNostrRelay(relay)));
    writeResults.forEach((result, index) => {
      rows.push(result.status === 'fulfilled'
        ? { title: 'WRITE · ' + result.value.relay, detail: 'WebSocket handshake passed in ' + result.value.latencyMs + ' ms. Write authorization is not tested.', ok: true }
        : { title: 'WRITE · ' + writeRelays[index], detail: result.reason?.message || 'Write relay handshake failed.', ok: false });
    });
  }

  const storageOk = rows.some((row) => row.title.startsWith('https://') && row.ok);
  const relaysOk = rows.some((row) => row.title.startsWith('WRITE · ') && row.ok);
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
    ['/discovery.js', 'text/javascript; charset=utf-8'],
    ['/nostr-import.js', 'text/javascript; charset=utf-8'],
    ['/app.js', 'text/javascript; charset=utf-8'],
    ['/sw.js', 'text/javascript; charset=utf-8'],
    ['/favicon.svg', 'image/svg+xml'],
    ['/brand/okv-mark.svg', 'image/svg+xml'],
    ['/brand/okv-maskable.svg', 'image/svg+xml'],
  ];
  const assets = await Promise.all(staticPaths.map(async ([path, type]) => {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Could not read site asset ${path} (${response.status}).`);
    return { path, blob: new Blob([await response.arrayBuffer()], { type }) };
  }));
  const catalog = new Blob([JSON.stringify(catalogSnapshot(), null, 2)], { type: 'application/json' });
  assets.push({ path: '/catalog.json', blob: catalog });
  const manifest = new Blob([JSON.stringify({
    name: 'Open Knowledge Vault',
    short_name: 'Knowledge Vault',
    description: 'A decentralized, rights-aware workspace to discover, verify and preserve open knowledge.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#050807',
    theme_color: '#080d09',
    icons: [
      { src: '/brand/okv-mark.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/brand/okv-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
    ],
  }, null, 2)], { type: 'application/manifest+json' });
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
    const { signer: provider, pubkey: expectedPubkey } = await requireCurrentIdentity();
    resultElement.textContent = 'Preparing static site and catalogue snapshot…';
    const assets = await prepareNsiteAssets();
    resultElement.textContent = `Uploading and verifying ${assets.length} site assets…`;
    const { publishNsite } = await loadBlossom();
    const result = await publishNsite({
      provider,
      expectedPubkey,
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
    try { localStorage.removeItem(NIP55_COMPLETE_KEY); localStorage.removeItem(NIP55_PENDING_KEY); } catch { /* Optional session cache. */ }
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
  $('#emptyStarterImport')?.addEventListener('click', importStarterMetadata);
  $('#checkNsiteSetup').addEventListener('click', runNsiteSetupChecks);
  $('#accountOpen').addEventListener('click', () => { renderAccountState(); openDialog('accountDialog'); });
  $('#connectNostr').addEventListener('click', connectNostrAccount);
  $('#connectAmber').addEventListener('click', connectAmberAccount);
  $('#disconnectNostr').addEventListener('click', disconnectNostrAccount);
  $('#copyNpub').addEventListener('click', copyNpub);
  $('#addBootstrapRelays').addEventListener('click', addStarterReadRelays);
  $('#addStarterWriteRelays').addEventListener('click', addStarterWriteRelays);
  $('#addBlossomStarters').addEventListener('click', addStarterBlossomServers);
  $('#clearBlossomServers').addEventListener('click', clearBlossomServers);
  $('#checkBlossomServers').addEventListener('click', checkBlossomServers);
  $('#blossomProviderList').addEventListener('click', handleBlossomProviderAction);
  $('#discoverPublicRelays').addEventListener('click', discoverPublicRelays);
  $('#testConfiguredRelays').addEventListener('click', testConfiguredRelays);
  $('#relayDirectoryResults').addEventListener('click', handleRelayDirectoryAction);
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
  nostrAccount = loadRememberedAccount();
  accountConnected = false;
  await processNip55Callback();
  await loadCatalog();
  wireEvents();
  render();
  populateSettingsForm();
  renderAccountState();
  setNetworkIndicator(settings.servers.length && settings.relays.length ? 'NETWORK · ' + settings.readRelays.length + ' READ / ' + settings.relays.length + ' WRITE' : 'LOCAL WORKSPACE');
}

init().catch((error) => {
  console.error(error);
  showToast(`Application initialization failed: ${error.message}`, 'error');
});
