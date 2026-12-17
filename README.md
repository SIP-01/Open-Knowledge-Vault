# Open Knowledge Vault

**Preserve what belongs to everyone. Verify every copy.**

**Live site:** https://open-knowledge-vault-sip-01.vercel.app · [CI status](https://github.com/SIP-01/Open-Knowledge-Vault/actions/workflows/ci.yml)

Open Knowledge Vault is an independent, rights-aware preservation workspace for public-domain, openly licensed and explicitly authorized knowledge. It gives an individual or community operator a local catalogue, content-integrity checks, independent Blossom replicas and a signed Nsite publication path.

> This is preservation software, not a copy or continuation of Anna's Archive or any other shadow library. It does not scrape, mirror, download or redistribute their collections. Unclear-rights works remain metadata-only; binary preservation requires an explicit rights basis and an attestation from the uploader.

## What is in the first release

- **Catalogue:** searchable bibliographic records, author/year/identifier fields, source and rights-evidence links, notes, JSON import/export and metadata editing. A fresh install starts with five Project Gutenberg catalogue examples; all are metadata-only and rights-unknown.
- **Federated discovery:** live metadata search across OpenAlex, Crossref, Project Gutenberg and Internet Archive, with cursor/page navigation, duplicate detection and page-level metadata import. Abstracts, file payloads and download URLs are intentionally excluded.
- **Rights gates:** unknown rights are metadata-only. File attachments and replication require a recognized rights basis and an explicit attestation for the exact file.
- **Local-first storage:** catalogue metadata stays in the browser; original file bytes are held in IndexedDB. No central account or database is required.
- **Integrity:** SHA-256 fingerprints for every attached file. Uploads are read back and hashed before a replica is counted.
- **Relay discovery:** separate read/discovery relays from write/publish relays. NIP-65 kind 10002 relay lists are parsed by role, BUD-03 kind 10063 lists suggest Blossom storage, and NIP-66 kind 30166 monitor reports are enriched with NIP-11 metadata and live WebSocket checks. The browser verifies NIP-01 event IDs and BIP-340 Schnorr signatures before trusting the events as signed data. Suggestions remain editable; they are never auto-trusted or auto-saved.
- **Network onboarding:** a fresh install starts with editable public read/write relay suggestions and two verified free/personal-use Blossom suggestions: nostr.build and nostrcheck.me. Lotus is presented as paid, not as a free default. Remove any line or clear a list to opt out. The settings panel links directly to 0xRelay Finder, NostrMap, community Blossom directories, and paid/managed storage and relay operators. Endpoint checks are read-only; they do not prove upload permission, quota, retention or event-write access, and paid services are never purchased or configured automatically.
- **Blossom compatibility:** BUD-13 support is discovered with `OPTIONS` first. The client falls back to BUD-02 `PUT /upload` when path-based upload is not advertised. Both paths use scoped, short-lived BUD-11 authorization.
- **Nostr identity and publication:** connect a NIP-07 browser signer or an Android NIP-55 signer such as Amber. The Vault stores only the public key and `npub`; key generation and private-key storage remain inside the signer. NIP-5A publication creates a named-site manifest (kind `35128`) plus an immutable snapshot (kind `5128`).
- **Nsite addressing:** canonical base36 named-site URLs are generated from the signing pubkey, `d` identifier and configurable gateway hostname.
- **Static and offline:** Vercel-compatible static output and a service-worker shell cache for offline access to already cached application assets. Nsite publication includes the discovery module and brand SVGs.

## Architecture

```text
Browser workspace
  ├─ localStorage  ── catalogue metadata and network settings
  ├─ IndexedDB     ── original file bytes
  ├─ WebCrypto     ── SHA-256 content identities
  └─ NIP-07 / NIP-55 signer ── BUD-11 auth + NIP-5A events

Independent infrastructure
  ├─ Blossom servers ── immutable, content-addressed binary objects
  └─ Nostr relays    ── signed named-site manifest + snapshot

Static website
  └─ Vercel or any Nsite-compatible gateway
```

The published Nsite is a static application and public catalogue snapshot. It is not a shared live database. Each browser has its own working catalogue; publishing creates a public versioned snapshot. Binary payloads are stored separately on Blossom. The project should remain usable with independent relays, independent Blossom operators and any compatible static host.

See [architecture](docs/architecture.md), [ecosystem integration](docs/ecosystem-integration.md), the [interoperability specification](docs/interoperability-spec.md) with its [JSON Schema](schemas/okv-catalog-v1.schema.json) and [metadata-only fixture](docs/fixtures/okv-catalog-v1-metadata-only.json), [data sources and rights](docs/data-sources.md), [Nsite publication](docs/nsite-publishing.md), [Blossom compatibility](docs/blossom-compatibility.md) and the [recovery runbook](docs/recovery-runbook.md).

## Anna's Archive references

The application shows the three domains last listed by Anna's Archive—annas-archive.gl, annas-archive.pk and annas-archive.gd—as historical external references only. On 17 December 2026, each returned HTTP 200 but served a farewell notice rather than the catalogue. The notice says the operators are locked out of their servers and cannot continue operations; it also warns that future claims should be authenticated by a PGP-signed official message. The Vault does not scrape the site, ingest its database, fetch book files, follow third-party file mirrors or treat any replacement domain as official.

- [Anna's Archive FAQ](https://annasarchive.io/faq)
- [Farewell notice on the last-listed .gl domain](https://annas-archive.gl/)
- [Independent status monitor (Open SLUM 2)](https://open-slum.pages.dev/)
- [Coverage of the shutdown report](https://torrentfreak.com/annas-archive-shuts-down-following-apparent-enforcement-action/)

The Vault's alternative discovery providers return bibliographic metadata only. A matching catalogue entry is not a right to copy the underlying work.

## Run locally

Requires Node.js 20 or newer. The browser app is static and has no runtime package dependencies.

```bash
npm test
npm run check
python3 -m http.server 4173 --directory public
```

Open `http://localhost:4173`. Browser-local catalogue and file features work on localhost. Network publication requires an HTTPS Blossom server, Nostr relay URLs and a connected NIP-07 or NIP-55 signer.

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

Open **Configure network**. The relay controls are split into:

- **Read / discovery relays:** bootstrap sources used to query your account's NIP-65 relay list and BUD-03 Blossom server list, and to read NIP-66 relay monitor reports. Both read and write endpoints are searched for these replaceable account lists.
- **Write / publish relays:** destinations that receive Nsite manifest and snapshot events.

The first visit suggests a small read-only bootstrap set: relay.primal.net, relay.damus.io, nos.lol and relay.ditto.pub. These are editable starting points, not trusted defaults. Test each relay from your own browser. The Vault probes the WebSocket handshake and, where browser CORS permits, reads its NIP-11 information document.

**Discover my NIP-65 list** reads the latest valid kind-10002 event from all configured discovery sources and separates read, write and unmarked (both-role) entries. **Explore public relays · NIP-66** queries kind-30166 monitor reports from those sources, combines distinct signature-valid monitor keys, preserves clearnet/Tor/I2P/Loki network labels, checks live WebSocket reachability, and tries to fetch NIP-11 details. Write additions are disabled for relays reporting write/auth/payment/proof-of-work restrictions that this client cannot satisfy. Only live candidates can be added from the directory view. **Discover my BUD-03 servers** reads your kind-10063 Blossom list from the same discovery sources.

Every suggestion is inserted into an editable field; nothing is saved or published until you submit the network configuration. Each NIP-65, BUD-03 and NIP-66 event is checked against its canonical NIP-01 ID and its BIP-340 Schnorr signature. The NIP-55/NIP-07 signer output is checked the same way, and publication/upload signing is bound to the public key returned by the connected signer. NIP-11 documents and monitor reports are still self-reported; a live WebSocket handshake does not prove that a relay will accept your writes or retain your events.

Add one or more HTTPS Blossom origins. Select the named-site ID (default vault) and public Nsite gateway hostname (default nsite.lol). Prefer multiple independently operated storage providers for important collections. A Blossom server hostname must be a plain HTTPS origin; path prefixes and embedded credentials are rejected. Run the read-only **Nsite readiness** check before publication.

The client checks BUD-13 support using `OPTIONS /<sha256>`. It uses BUD-13 `PUT /<sha256>` only when both `Allow` and `Access-Control-Allow-Methods` advertise `PUT`; otherwise it uses the BUD-02 `PUT /upload` endpoint. A valid BUD-02 blob descriptor is required. In both cases the client retrieves the object again from the server and checks its SHA-256 digest.

## Connect or create a Nostr identity

The Vault does **not** generate or store private keys. Create or import an identity inside a signer, then connect it:

- **Desktop / browser:** [Alby Nostr setup](https://guides.getalby.com/user-guide/browser-extension/features/nostr) explains how to generate or import keys in the extension and connect through NIP-07.
- **Android:** [Amber on F-Droid](https://f-droid.org/packages/com.greenart7c3.nostrsigner/) can create or import an identity on-device. Connect it from the Android browser using NIP-55.

After connecting, the Vault remembers only the public key and its npub. Amber opens a separate approval for each signing request. After approving, return to the Vault and press the same action again to resume the operation. Short-lived signed events needed to resume a multi-step operation are stored temporarily in this browser; no nsec is handled by the Vault.

A single Blossom upload authorization can be scoped to the exact content hashes and configured hostnames for a publication. Blossom servers must permit browser CORS for the application's origin.

## Publish an Nsite

1. Add catalogue entries. Keep works with unclear rights metadata-only.
2. Attach only files you are authorized to preserve and redistribute.
3. Replicate each attached file to Blossom. Keep the original file available in this browser until upload and read-back verification complete.
4. Configure relays and connect a NIP-07 or NIP-55 signer.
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
- Relay handshakes and NIP-11 metadata do not prove write permissions or durable retention. NIP-66 monitor reports are not ground truth, even when their event signatures are valid. Write-restricted or auth/payment/proof-of-work-gated candidates cannot currently be used as automatic write targets.
- Android NIP-55 signing requires the user to return to the Vault and resume the action after each Amber approval. Very large event payloads may exceed Android URI limits; use a NIP-07 signer or an appropriate remote signer if that occurs.
- NIP-46 remote signing and relay AUTH (NIP-42) are not implemented yet.
- Nsite publication needs independent live-gateway testing with the specific Blossom servers and relays an operator chooses. The readiness check does not prove that the configured gateway has indexed the published events.

## Development

```bash
npm test
npm run check
```

Pull requests should include regression tests for behavior changes. Keep network and signer operations behind explicit user actions, avoid collecting private keys, and preserve the metadata-only default when rights are unclear. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

The software is MIT-licensed. Catalogue contents and files supplied by users remain subject to their own rights and licenses; this software license does not grant rights to any work.
