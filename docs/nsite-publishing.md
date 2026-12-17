# Nsite publishing model

Open Knowledge Vault publishes a named Nsite, not the user's root Nsite. The default identifier is `vault`, so the event is kind `35128` with a `d=vault` tag.

## Publication sequence

1. Build the public website asset list: HTML, CSS, JavaScript modules, service worker, web manifest, favicon and catalogue JSON snapshot.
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
