# Ecosystem integration

**Status:** OKV Catalog Export v1 is defined as draft spec 0.1.0 in [the interoperability specification](interoperability-spec.md), with a committed JSON Schema and metadata-only fixture. The OKV application now has a read-only Nostr publication discovery adapter on the `feat/nostr-publication-discovery` branch. The separate companion-app entry-point PRs remain unmerged; Dsearch-side catalogue ingestion and SIP Dashboard replica monitoring are still outstanding.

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

1. A user discovers bibliographic metadata from supported public catalogues or marked Nostr publication events (NIP-23 kind 30023 / Paper Relay kind 35359) and imports descriptive metadata into the browser-local Vault. Nostr event identity, signer and coordinate are preserved as provenance.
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

## Companion entry points and deployment state

The companion routes below are present on their feature branches but are **not production entry points until the respective PR is merged and deployed**:

- Orbstr: proposed route `/vault` — [PR #23](https://github.com/SIP-01/Orbstr/pull/23).
- Dsearch: proposed route `/knowledge-vault` — [PR #12](https://github.com/SIP-01/Dsearch/pull/12). The branch router places this route before the NIP-19 catch-all, and the branch includes a route smoke test.
- SIP-dashboard: proposed informational Vault tab — [PR #5](https://github.com/SIP-01/SIP-dashboard/pull/5).
- Vault application: [current application URL](https://open-knowledge-vault-sip-01.vercel.app).
- Canonical repository: [SIP-01/Open-Knowledge-Vault](https://github.com/SIP-01/Open-Knowledge-Vault).

## Implementation status and remaining gates

- [x] Define OKV Catalog Export v1 as a draft contract, with a JSON Schema and metadata-only fixture.
- [x] Add focused Node 20/22 regression tests for the OKV schema contract and metadata-only fixture; final CI passed. Shared fixture reuse across companion repositories remains open.
- [ ] Implement a read-only Dsearch Nsite/catalogue discovery adapter that preserves source, signer, hash and rights provenance. The new OKV Nostr publication search does not implement this separate Dsearch adapter.
- [ ] Add independent read-only Nsite gateway and Blossom checks to the SIP dashboard, showing target, last-checked time, method and evidence.
- [ ] Add a reviewed Orbstr capability profile for Vault service discovery; keep privileged actions disabled by default.
- [ ] Add end-to-end relay and Blossom restore tests using only public-domain, openly licensed or explicitly authorized fixture files.
