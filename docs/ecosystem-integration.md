# Ecosystem integration

**Status:** first-party entry points and architecture references are being integrated across Orbstr, Dsearch and SIP-dashboard. This document describes the intended boundaries and current integration scope; it is not evidence that the companion apps ingest or replicate Vault data.

## Role in the ecosystem

Open Knowledge Vault (OKV) is the preservation and publication workspace. It is not a replacement for the SIP-01 search index, Orbstr service discovery, or the Nostr identity layer.

| Component | Responsibility | Data / protocol boundary |
| --- | --- | --- |
| SIP-01 | Web-observation indexing and federated search | Kind 39697 remains the web-observation schema |
| Orbstr | Discover agents, tools, models and services | Companion capability profile kind 39698; NIP-89 handler discovery remains distinct |
| Dsearch | Human-facing search application and ecosystem hub | Provides an entry point to OKV; future event-aware search must preserve source event and rights provenance |
| SIP-dashboard | Network telemetry, ecosystem map and operator reference | Current Vault panel is an informational entry point, not live Vault/Blossom telemetry |
| Open Knowledge Vault | Catalogue, rights evidence, verified binary replicas and static publication | NIP-5A named-site manifest kind 35128 and snapshot kind 5128; Blossom stores content-addressed objects |

## Data flow

1. A user discovers bibliographic metadata from supported public catalogues and imports records into the browser-local Vault.
2. The operator checks source, edition, license and rights evidence. Unknown or unclear rights stay metadata-only.
3. Only public-domain, openly licensed, owned or explicitly authorized files may enter the binary path, and the uploader must attest to redistribution rights for the exact file.
4. The Vault computes SHA-256 identities, uploads to configured Blossom providers using short-lived signer-authorized BUD-11 authorization, reads objects back and verifies their hashes.
5. The user approves NIP-5A publication through NIP-07 or NIP-55. The Vault publishes its named-site manifest and immutable snapshot to selected Nostr relays.
6. Orbstr, Dsearch and the SIP dashboard can link to the Vault and explain its role. Their integration must not silently copy the Vault catalogue, crawl protected file mirrors, or relabel Nsite events as SIP-01 observations or Orbstr capability announcements.

## Identity and signing

- The Vault never requests, imports, stores or transmits an `nsec`.
- NIP-07 browser signers and NIP-55 Android signers perform signing and approve sensitive operations.
- Companion apps must use their own connected signer only for their own supported actions; they should link to the Vault rather than reimplementing its key custody or Blossom upload authorization.
- A valid Nostr signature verifies event authorship and integrity, not a work's license, copyright status, storage durability or provider trustworthiness.

## Search and federation boundaries

- SIP-01 kind 39697 remains a web observation and must not be overloaded with file payloads, license claims, service invocations or private credentials.
- Orbstr kind 39698 remains a separate companion profile for capability discovery. A Vault website may be listed as a resource/service only using the project's reviewed schema and honest capabilities; no availability or retention claim is implied.
- NIP-5A kind 35128 / 5128 events publish the Nsite; Blossom contains the binary/site objects. Event transport and binary storage are independent layers.
- Any future Dsearch indexing of Vault resources must preserve original event IDs, signer, publication time, hash, external source and rights status. Do not equate catalogue discoverability with permission to redistribute.
- The SIP dashboard must label a status field as observed only after it implements and runs the corresponding relay, Nsite gateway or Blossom checks. This release's panel is not a live health monitor.

## Operational requirements

- Keep at least two independently operated Blossom replicas for important, rights-cleared content where practical.
- Verify uploads by reading back and hashing; periodically re-read objects and exercise restore procedures.
- Record relay publication acknowledgements, event IDs, timestamps, storage endpoints and hash results.
- Treat relay reachability as a point-in-time transport check, not proof of durable retention.
- Keep provider claims, live measurements and user attestations separate.
- Keep Anna's Archive references as historical/source references only. This integration does not scrape, bulk-download, mirror or distribute its copyrighted collections or unauthorized mirrors.

## Companion entry points

- Orbstr: `https://orbstr.vercel.app/vault`
- Dsearch: `https://dsearch.com/knowledge-vault`
- SIP-dashboard: Vault tab is hash-routed from the Dashboard's root URL; it is informational until live Vault telemetry is separately implemented.
- Vault application: `https://open-knowledge-vault-sip-01.vercel.app`
- Canonical repository: `https://github.com/SIP-01/Open-Knowledge-Vault`

## Future implementation gates

- [ ] Define and test a rights-aware, source-preserving Vault metadata/event discovery adapter before adding it to search results.
- [ ] Decide a versioned, interoperable Nsite/Vault discovery contract without changing SIP-01 kind 39697 semantics.
- [ ] Add independent read-only gateway/Blossom probes to the SIP dashboard and show timestamps, endpoint and evidence.
- [ ] Add cross-repository conformance fixtures for any shared Vault reference format.
- [ ] Add end-to-end relay and Blossom restore tests using only public-domain, openly licensed or explicitly authorized fixture files.
