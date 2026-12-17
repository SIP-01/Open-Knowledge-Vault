# Open Knowledge Vault

An independent, rights-aware preservation workspace for public-domain, openly licensed and explicitly authorized works.

**This is preservation software, not a copy or continuation of Anna's Archive.** It does not scrape, mirror, download or redistribute that service's catalogue or copyrighted collection. Unclear-rights items remain metadata-only; binary uploads require an explicit redistribution attestation.

## First-release capabilities

- Local bibliographic catalogue with search and rights-status filters.
- Metadata-only records when redistribution status is unknown.
- Browser-local binary storage using IndexedDB.
- SHA-256 fingerprints and verification before a replica is counted.
- Versioned JSON catalogue import/export with validation.
- Blossom replication to configured servers. The current client uses BUD-13 content-addressed uploads and BUD-11 signed authorization; it requires compatible server support and browser CORS.
- NIP-5A named-site publication (kind `35128`) through a NIP-07 signer, including path tags, aggregate hash and Blossom server hints.
- Static hosting and basic offline shell caching.

## Architecture boundary

The app shell and published catalogue snapshot are static website content. Binary objects are stored separately on Blossom servers. The browser's catalogue is stored in `localStorage` and file bytes in IndexedDB; these are per-browser stores, not a shared database. Export the catalogue regularly and retain independent backups of original files.

## Run locally

Requires Node.js 20+ for tests. The app itself is static.

```bash
npm test
npm run check
python3 -m http.server 4173 --directory public
```

Open `http://localhost:4173`. Browser file and catalogue features work on localhost. Blossom and Nsite publication require a NIP-07 signer, configured Blossom servers and Nostr relays.

## Deploy to Vercel

Import this repository into Vercel, use the repository root, leave the build command empty, and set the output directory to `public` (also defined in `vercel.json`). No server environment variables are required for the static app.

## Configure Blossom and Nostr

In **Configure network**, enter HTTPS Blossom server origins, Nostr relay URLs, and a Nsite identifier (default `vault`). Use independent operators where possible. The current Blossom client requires BUD-13, BUD-11 and browser CORS support; BUD-02 fallback and capability discovery are not yet implemented.

Unlock a NIP-07 browser signer. The app requests signing of short-lived kind-24242 upload authorization events and the NIP-5A kind-35128 manifest. It never requests an `nsec`.

## Publish an Nsite

1. Add catalogue records and attach only files you are authorized to redistribute.
2. Replicate eligible files to configured Blossom servers.
3. Configure relays and unlock your NIP-07 signer.
4. Select **Publish Nsite**. The app hashes the static shell and catalogue snapshot, uploads assets, reads them back and verifies their SHA-256 digests, then signs and publishes a kind-35128 named-site event.

A catalogue update requires a new Nsite publication. The app does not currently publish the optional immutable kind-5128 snapshot event.

## Rights and provenance

- `unknown` is metadata-only.
- Public-domain, CC, explicit-permission and own-work labels are available as rights bases.
- Attaching or uploading a file requires a non-unknown rights basis and an explicit attestation.
- Evidence URLs are stored as provenance but are not independently verified.
- Imported records are untrusted and validated before use.

This is a technical safeguard, not legal advice. Verify rights for the exact edition, scan, translation and file in the relevant jurisdiction.

## Current limitations

- No centralized multi-user database; each browser has its own editable working catalogue.
- No crawler or bulk-ingestion connector for shadow libraries.
- No automated license determination, DRM circumvention or paywall access.
- No erasure coding or built-in archival repair/parity layer.
- No production backup guarantee; operators must configure durable storage and test restoration.
- Blossom support is currently limited to BUD-13/BUD-11; server capability discovery and BUD-02 fallback remain on the roadmap.
- Nsite publication has not yet been validated against independent live gateways and relays.

## License

The software is MIT-licensed. Catalogue contents and files supplied by users remain subject to their own rights and licenses; the software license does not grant rights to any work.
