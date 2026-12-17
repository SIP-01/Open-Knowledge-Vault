# Nsite publishing model

Open Knowledge Vault publishes a named Nsite, not the user's root Nsite. The default identifier is `vault`, so the event is kind `35128` with a `d=vault` tag.

## Publication sequence

1. Build the public website asset list: HTML, CSS, core/Blossom/discovery/app JavaScript modules, service worker, web manifest, favicon, primary brand SVG, maskable brand SVG and catalogue JSON snapshot.
2. Compute SHA-256 for each exact byte sequence.
3. Sign a short-lived BUD-11 kind-24242 upload authorization scoped to the content hashes and configured Blossom hostnames.
4. Upload each object using BUD-13 where the server advertises the path-based `PUT` endpoint, otherwise BUD-02.
5. Retrieve each uploaded object and verify its bytes against the original SHA-256 digest.
6. Sign and publish the kind-35128 named-site manifest with `d`, one `path` tag per asset, the aggregate `x` tag, and `server`, `title`, `description` and `source` hints.
7. Sign and publish the kind-5128 immutable snapshot. The snapshot copies the source path tags, includes the same aggregate hash and references the named-site coordinate using an `a` tag.

## Integrity rules

The aggregate hash uses only `path` tags. For each path tag, write `<sha256> <absolute-path>\n`, sort all lines lexicographically, concatenate them as UTF-8 bytes and SHA-256 the result. Tag order and descriptive tags do not change the aggregate identity.

A snapshot must preserve the source manifest's path tags, include exactly one matching aggregate `x` tag, and include exactly one `a` reference to the source site. The `created_at` on kind 5128 identifies the snapshot version.

## Gateway expectations

A compatible gateway locates the named-site event, maps the requested path to its content hash, retrieves the blob using the manifest's Blossom server hints and verifies the bytes before serving. For directory requests, NIP-5A gateways fall back to `index.html`.

The website assets and the catalogue snapshot are public. Do not include private notes, personal data, credentials, signing keys or private collection metadata in `catalog.json`.

## Operational notes

A published snapshot is immutable. Editing a record changes the local working catalogue; publish again to make the new public catalogue visible. Keep exported JSON backups and original file bytes outside browser storage. A relay acknowledgement proves that the relay accepted an event, not that every relay or gateway has indexed it or that a Blossom provider will retain every object permanently.


## Readiness check

Before the first publication, open **Configure network → Nsite readiness**. The pre-flight check is read-only:

- NIP-07 / NIP-55: verifies that the connected browser or Android signer can return a 64-character public key. It does not ask the signer to sign.
- Blossom: checks browser read access to a content-addressed endpoint and reports whether the server advertises BUD-13 path uploads. If it does not, BUD-02 fallback is attempted during the actual upload. The check never uploads a probe file.
- Relays: verifies a WebSocket handshake and closes the socket without publishing an event.

A successful pre-flight check is not a storage write test, a signature test, or a gateway resolution test. The actual publisher still validates signed events, uploads each asset, reads it back and verifies the digest, then requires relay acknowledgements for both the manifest and snapshot.

## Canonical named-site address

NIP-5A's canonical named-site address format is:

`https://<pubkeyB36><dTag>.<gateway-host>/`

The public key is the author's 32-byte public key encoded as a 50-character lowercase base36 label. The short `d` identifier is appended directly to that label. The application builds this URL from the public key returned by the signer, the configured Nsite identifier and the selected gateway hostname.

The default gateway hostname is `nsite.lol`, but it is configurable. The hostname is only a gateway choice; the signed Nsite manifest and Blossom object hashes remain independent of it. A gateway may be unavailable, may delay indexing, or may apply its own access/logging policy. Keep the Nsite manifest and verified Blossom copies so another compatible gateway can serve the same site.

Do not confuse the Vercel production URL with the Nsite gateway URL. They are separate hosting paths for the same static assets.


## Account-owned relay and storage discovery

From **Configure network**, the operator can query two Nostr account metadata events through an already configured bootstrap relay:

- **NIP-65 kind 10002:** parses the user's relay list into separate read-only, write-only and both-role suggestions. Unmarked entries are treated as read/write. Automatically suggested relays must use `wss://`.
- **BUD-03 kind 10063:** suggests the user's Blossom servers. Only plain HTTPS origins are retained.
- **NIP-66 kind 30166:** combines monitor reports from configured discovery sources, retains clearnet/Tor/I2P/Loki network labels, and enriches candidates with NIP-11 metadata and live WebSocket probes. Reports from independent monitor keys are counted only after signature verification.

The client checks author identity, canonical NIP-01 event ID and BIP-340 Schnorr signature for each NIP-65, BUD-03 and NIP-66 event. NIP-07/NIP-55 signed event responses are also cryptographically verified and must match the connected signer public key.

These results are untrusted operator suggestions, not credentials or guarantees of operator trust. Valid signatures prove who published a report/list, not whether its contents are honest or whether the relay will accept writes. They are placed in editable text areas only. The app does not silently alter NIP-65/BUD-03 account metadata, persist the suggestions, or upload content to discovered servers. The operator must review the list, run the read-only readiness checks and explicitly save the desired endpoints.
