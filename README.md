# Open Knowledge Vault

**Preserve what belongs to everyone. Verify every copy.**

**Live site:** https://open-knowledge-vault-sip-01.vercel.app · [CI status](https://github.com/SIP-01/Open-Knowledge-Vault/actions/workflows/ci.yml)

Open Knowledge Vault is an independent, rights-aware preservation workspace for public-domain, openly licensed and explicitly authorized knowledge. It gives an individual or community operator a local catalogue, content-integrity checks, independent Blossom replicas and a signed Nsite publication path.

> This is preservation software, not a copy or continuation of Anna's Archive or any other shadow library. It does not scrape, mirror, download or redistribute their collections. Unclear-rights works remain metadata-only; binary preservation requires an explicit rights basis and an attestation from the uploader.

## What is in the first release

- **Catalogue:** searchable bibliographic records, author/year/identifier fields, source and rights-evidence links, notes, JSON import/export and metadata editing.
- **Federated discovery:** live metadata search across OpenAlex, Crossref and Project Gutenberg, with cursor/page navigation, duplicate detection and page-level metadata import. Abstracts and full-text payloads are intentionally excluded.
- **Rights gates:** unknown rights are metadata-only. File attachments and replication require a recognized rights basis and an explicit attestation for the exact file.
- **Local-first storage:** catalogue metadata stays in the browser; original file bytes are held in IndexedDB. No central account or database is required.
- **Integrity:** SHA-256 fingerprints for every attached file. Uploads are read back and hashed before a replica is counted.
- **Blossom compatibility:** BUD-13 support is discovered with `OPTIONS` first. The client falls back to BUD-02 `PUT /upload` when path-based upload is not advertised. Both paths use scoped, short-lived BUD-11 authorization. BUD-03 kind-10063 and NIP-65 kind-10002 helpers can read your own Blossom and write-relay lists from a bootstrap relay and place valid HTTPS/WSS origins into editable setup fields; suggestions are never auto-trusted or auto-saved.
- **Nostr publication:** NIP-07 signing without exposing an `nsec`; a NIP-5A named-site manifest (kind `35128`) plus an immutable manifest snapshot (kind `5128`). A read-only readiness check probes the signer, Blossom read endpoint and Nostr WebSocket relays before publication; it does not sign or upload.
- **Nsite addressing:** canonical base36 named-site URLs are generated from the signing pubkey, `d` identifier and configurable gateway hostname.
- **Static and offline:** Vercel-compatible static output and a service-worker shell cache for offline access to already cached application assets.

## Architecture

```text
Browser workspace
  ├─ localStorage  ── catalogue metadata and network settings
  ├─ IndexedDB     ── original file bytes
  ├─ WebCrypto     ── SHA-256 content identities
  └─ NIP-07 signer ── BUD-11 auth + NIP-5A events

Independent infrastructure
  ├─ Blossom servers ── immutable, content-addressed binary objects
  └─ Nostr relays    ── signed named-site manifest + snapshot

Static website
  └─ Vercel or any Nsite-compatible gateway
```

The published Nsite is a static application and public catalogue snapshot. It is not a shared live database. Each browser has its own working catalogue; publishing creates a public versioned snapshot. Binary payloads are stored separately on Blossom. The project should remain usable with independent relays, independent Blossom operators and any compatible static host.

See [architecture](docs/architecture.md), [data sources and rights](docs/data-sources.md), [Nsite publication](docs/nsite-publishing.md), [Blossom compatibility](docs/blossom-compatibility.md) and the [recovery runbook](docs/recovery-runbook.md).

## Run locally

Requires Node.js 20 or newer. The browser app is static and has no runtime package dependencies.

```bash
npm test
npm run check
python3 -m http.server 4173 --directory public
```

Open `http://localhost:4173`. Browser-local catalogue and file features work on localhost. Network publication requires an HTTPS Blossom server, Nostr relay URLs and an unlocked NIP-07 signer.

## Deploy to Vercel

Import `SIP-01/Open-Knowledge-Vault` into the `SIP-01` Vercel team. The project is static:

- Framework preset: **Other**
- Build command: empty
- Output directory: `public`
- Install command: empty
- Environment variables: none required

`vercel.json` contains the output configuration. The Git integration can deploy subsequent pushes automatically.

Any static host that serves the `public/` directory can be used instead. Vercel is a convenience, not a protocol dependency.

## Configure Blossom and Nostr

Open **Configure network** and add one HTTPS Blossom origin and one or more `wss://` relay URLs. Select the named-site ID (default `vault`) and a public Nsite gateway hostname (default `nsite.lol`). Run the read-only **Nsite readiness** check before publication. Prefer more than one independently operated storage provider for important collections. A server hostname must be a plain origin; path prefixes and embedded credentials are rejected.

The client checks BUD-13 support using `OPTIONS /<sha256>`. It uses BUD-13 `PUT /<sha256>` only when both `Allow` and `Access-Control-Allow-Methods` advertise `PUT`; otherwise it uses the BUD-02 `PUT /upload` endpoint. A valid BUD-02 blob descriptor is required. In both cases the client retrieves the object again from the server and checks its SHA-256 digest.

Unlock a NIP-07 signer. A single upload authorization can be scoped to the exact content hashes and configured hostnames for a publication. The app does not request, store or transmit your private key. Blossom servers must permit browser CORS for the application's origin.

## Publish an Nsite

1. Add catalogue entries. Keep works with unclear rights metadata-only.
2. Attach only files you are authorized to preserve and redistribute.
3. Replicate each attached file to Blossom. Keep the original file available in this browser until upload and read-back verification complete.
4. Configure relays and unlock your NIP-07 signer.
5. Select **Publish Nsite**. The client re-checks existing file replicas, builds a static snapshot, uploads each website asset, reads it back and verifies the digest.
6. The signer publishes the named-site kind `35128` manifest and the corresponding immutable kind `5128` snapshot. The app reports relay acknowledgements and both event IDs.

A later catalogue or website change requires another Nsite publication. Historical snapshots remain addressable by event ID. The Nsite gateway resolves the signed manifest and retrieves the referenced asset hashes from Blossom servers.

## Rights and provenance

- `unknown` is metadata-only.
- Public domain, CC0, Creative Commons variants, explicit permission and own-work declarations are represented as rights bases.
- Attaching or uploading a binary requires both a non-unknown rights basis and an explicit redistribution attestation.
- Source and rights-evidence URLs are provenance, not independent legal verification.
- Imported JSON is untrusted input and is normalized and validated before use.

This is a technical safeguard, not legal advice. Verify the rights for the exact edition, scan, translation and file in the relevant jurisdiction. A rights attestation is a user assertion; it is not proof of ownership or permission.

## Current limitations

- No centralized multi-user write database or collaborative editing protocol.
- No bulk metadata snapshot downloader yet. Current discovery is live search with pagination and page-level import; large-scale offline corpus ingestion is a separate operator workflow.
- No crawler or bulk-ingestion connector for shadow libraries.
- No automated license determination, DRM circumvention or paywall access.
- No erasure coding or built-in archival repair/parity layer.
- No guarantee of permanent retention. Operators must review provider policies, maintain independent replicas and run scheduled restoration tests.
- BUD-13/BUD-02 compatibility still depends on each server's support, CORS policy, limits and authorization configuration.
- Nsite publication needs independent live-gateway testing with the specific Blossom servers and relays an operator chooses. The readiness check does not prove that the configured gateway has indexed the published events.

## Development

```bash
npm test
npm run check
```

Pull requests should include regression tests for behavior changes. Keep network and signer operations behind explicit user actions, avoid collecting private keys, and preserve the metadata-only default when rights are unclear. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

The software is MIT-licensed. Catalogue contents and files supplied by users remain subject to their own rights and licenses; this software license does not grant rights to any work.
