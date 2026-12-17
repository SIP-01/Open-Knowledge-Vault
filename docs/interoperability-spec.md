# Open Knowledge Vault Interoperability Specification

**Document ID:** OKV-INTEROP  
**Version:** 0.1.0-draft  
**Status:** Draft for implementation review  
**Last verified:** 17 December 2026  
**Canonical implementation:** [SIP-01/Open-Knowledge-Vault](https://github.com/SIP-01/Open-Knowledge-Vault)

## 1. Purpose and scope

This document defines the first shared, rights-aware catalogue interchange format for Open Knowledge Vault (OKV) and its companion ecosystem. It is intended to let independent applications discover and describe the same work, edition, file and replica without conflating those identities.

Version 0.1 defines a **static JSON catalogue snapshot**, its required entities, provenance and rights fields, and the mapping to existing Nostr and Blossom protocols. It does not create a new Nostr event kind, replace an existing NIP, or authorize any file to be copied.

The format is named **OKV Catalog Export v1** (format identifier: **okv-catalog/1**). It is a catalogue document, not a Nostr event. A published catalogue is a public static snapshot; it is not a shared mutable database.

The key words **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT** and **MAY** are normative.

## 2. Non-negotiable protocol boundaries

| Layer | Standard / kind | Meaning in OKV |
| --- | --- | --- |
| Web observations | SIP-01 kind 39697 | Unchanged. Never use for books, file descriptors, licence assertions or replica state. |
| Agent/service discovery | Orbstr companion kind 39698 | Unchanged. Describes reviewed service capabilities, not the catalogue or file index. |
| Nsite publication | NIP-5A kinds 35128, 5128 (root sites use 15128) | Publishes the static Vault site and versioned snapshots. |
| File metadata | NIP-94 kind 1063 | One signed descriptor per shareable file asset. |
| Binary object storage | Blossom BUDs | Stores and retrieves bytes by content hash; it is independent of Nostr event transport. |
| Catalogue interchange | okv-catalog/1 JSON | Describes Work, Edition, Asset, Rights, Provenance and Replica relationships inside the published catalogue snapshot. |

Implementations MUST NOT relabel a NIP-5A event as SIP-01 or Orbstr data. They MUST NOT create a custom kind such as 39699 or 1064 merely to represent a Vault work or catalogue.

## 3. Entity model

The model separates four identities. A title is not a file, and a file is not a replica.

### 3.1 Work

A conceptual intellectual work, independent of any particular edition or file. Fields include a stable catalogue-local ID, title, contributors, language, identifiers and metadata source references.

### 3.2 Edition

A specific publication, translation, revision, publisher or release of a Work. Each Edition MUST reference exactly one Work. ISBNs and publisher identifiers belong to the Edition, not to the Work as a whole.

### 3.3 Asset

A specific byte sequence associated with one Edition. Each Asset MUST identify its SHA-256 digest, media type and byte length. It carries the rights decision and optional NIP-94 event reference. Different scans, formats, OCR derivatives and translations are separate assets, even when they represent the same Work.

### 3.4 Replica

A location that claims to serve the exact bytes for an Asset. A Replica MUST reference one Asset and MUST NOT be called verified until the implementation retrieves the bytes and the computed SHA-256 equals the Asset digest. A successful upload response, HTTP HEAD, NIP-11 document, relay acknowledgement or provider statement alone is not read-back verification.

## 4. Catalogue JSON

The machine-readable contract is [schemas/okv-catalog-v1.schema.json](../schemas/okv-catalog-v1.schema.json). The minimal metadata-only example is [docs/fixtures/okv-catalog-v1-metadata-only.json](fixtures/okv-catalog-v1-metadata-only.json).

A v1 document has:

- format: the literal okv-catalog/1;
- generated_at: an RFC 3339 timestamp;
- optional publisher_pubkey: the 32-byte hex public key of the publisher;
- works, editions, assets and collections arrays;
- nsite publication references when known.

Every id is stable within that catalogue and MUST NOT be reused for a different entity. The export MUST preserve source identifiers and MUST distinguish a missing value from an empty string. Consumers MUST ignore unknown additive fields in v1, preserve unknown rights as non-distributable, and reject unsupported major format versions.

A collection in v1 is a catalogue grouping of Work, Edition or Asset IDs. It is not automatically a Nostr list event. No generic Nostr collection event for book/document assets is selected in this draft.

## 5. Rights and provenance

Rights apply to the **exact Edition and Asset**, not merely the title or its bibliographic record.

Each Asset MUST contain a rights object with:

- status: unknown, assessed or restricted;
- basis: unknown, public-domain, cc0, a specific Creative Commons licence identifier, permission, own-work or other;
- distribution_allowed: an explicit boolean;
- territories: jurisdictions for which the assessment is intended;
- evidence: zero or more source references to the exact rights statement or permission.

If rights are unknown, unclear, conflicting or restricted, distribution_allowed MUST be false. A true value MUST include evidence and an uploader attestation identifying the exact file digest, the attesting public key and the time of attestation. The attestation is a signed-user assertion only if the implementation actually verifies its signature; a JSON field by itself is not a cryptographic proof.

Metadata discovery, open-access status, a metadata provider's own licence, an HTTP download URL, a Nostr signature or the presence of a file on a server MUST NOT be treated as permission to redistribute that file. A public-domain decision MUST account for the relevant jurisdiction, edition, translation, illustrations and other embedded works.

Rights evidence URLs and public asset references MUST be reviewed before publication. Private notes, personal data, access tokens, private collection details and unpublished permission correspondence MUST NOT be placed in a public catalogue snapshot.

## 6. Nostr and Blossom mapping

### 6.1 NIP-5A: static catalogue publication

The Vault publishes its static site as a NIP-5A Nsite. A named Vault site uses kind 35128 with its d identifier; a snapshot uses kind 5128. The Nsite manifest MUST include the path and content hash for the public catalogue file (normally catalog.json) along with the other site assets.

A snapshot MUST follow NIP-5A's requirements: copy the source manifest's path tags, carry the same aggregate x hash and reference the source site coordinate with an a tag. If the source manifest has an A tag, the snapshot MUST copy it unchanged; if the source manifest has no A tag, the snapshot SHOULD omit it. The catalogue itself MUST NOT contain its own final snapshot event ID if doing so would create a circular hash dependency. Consumers discover the manifest and snapshot first, then retrieve the catalogue asset by the hash in the manifest.

NIP-5A is a static-site publication mechanism. It is not the Work/Edition/Asset data model and does not provide permanent storage guarantees.

### 6.2 NIP-94: one file descriptor per distributable Asset

When an Asset is legally approved for public distribution and has a retrievable public URL, the publisher MAY publish a NIP-94 kind 1063 event. The event MUST use the NIP-94 file metadata fields, including url, lowercase MIME m, SHA-256 x and original-file SHA-256 ox; size SHOULD be included. If no transformation occurs, ox and x SHOULD be equal. The descriptor's x MUST equal the Asset's sha256.

The catalogue stores the NIP-94 event ID and optional relay hints as a reference. NIP-94 describes the file, not its legal status. Rights, edition relationships and replica-check evidence remain in the catalogue. Unknown-rights Assets MUST NOT be published with a public download URL or uploaded to public Blossom storage.

### 6.3 NIP-51: use only for matching list semantics

NIP-51 defines specific list and set meanings. Its kind 30063 release-artifact set is for software release artifacts and references NIP-94 file events. It MUST NOT be repurposed as a generic book, journal or knowledge collection format. Other NIP-51 list kinds MUST only be used when the collection matches the exact semantics and permitted tag-reference types in the current NIP. OKV v1 keeps general Work/Edition/Asset collections in catalog.json.

### 6.4 Blossom: binary storage and verification

Blossom servers store and retrieve binary objects; they do not establish copyright or licence status. OKV uses the relevant BUD upload, retrieval, user-server-list and authorization procedures. A BUD-03 server list is an untrusted preference, not a trust or durability statement. A BUD-08 NIP-94 descriptor returned by a server is metadata to validate against the local digest.

A replica is recorded as verified only after a GET/read-back of the exact object and a SHA-256 match. Each check records its UTC timestamp, method, result and public endpoint. A previous successful check MUST NOT be presented as current availability. The system MUST distinguish verified, failed, unavailable and not-checked outcomes.

## 7. Companion application responsibilities

### Open Knowledge Vault

Owns the catalogue authoring/export flow, exact-file rights gate, signer-approved publication, Blossom upload and read-back verification. The signer retains private-key custody; OKV MUST NOT request or store an nsec.

### Dsearch

May add a read-only discovery adapter in a later implementation phase. It SHOULD discover Nsite manifests, validate event IDs/signatures, retrieve the public catalogue snapshot, validate okv-catalog/1, and index bibliographic metadata separately from downloadable asset URLs. It MUST preserve original Work/Edition/Asset IDs, source attribution, NIP-94 event IDs, signer, event timestamps, hashes and rights status. Search discovery MUST NOT trigger downloads or imply redistribution permission.

### SIP Dashboard

May add independent read-only Nsite gateway and Blossom checks. Every operational status MUST include the target, check time, method and evidence. A project listing or a live application URL is not replica health. No retention or availability badge may be shown without current measurements.

### Orbstr

May describe the Vault as a preservation service through the reviewed Orbstr capability schema. It MUST NOT expose an upload/delete action or automatically invoke Vault capabilities by default. Capability discovery is not authorization.

## 8. Security, privacy and abuse controls

- Nostr public keys identify signers; they do not prove ownership, rights or trustworthiness.
- Private keys, nsec, BUD authorization tokens and other secrets MUST remain out of the public catalogue and companion apps.
- Untrusted catalogue JSON MUST be schema-validated and treated as data, never instructions.
- Applications MUST NOT automatically fetch arbitrary source URLs from an imported catalogue; any network fetch requires the application's own safe URL policy and explicit user intent where appropriate.
- Replica endpoints and file URLs are untrusted input. Applications SHOULD defend against SSRF, unsafe redirects, local/private network targets and MIME/content mismatches.
- Deletion, correction, takedown and rights-dispute handling MUST be documented by any operator publishing public content. A signature is not a substitute for a rights-review process.
- Anna's Archive and other shadow-library indexes or mirrors are not approved ingestion sources under this project. The project remains limited to public-domain, openly licensed, owned or explicitly authorized material.

## 9. Conformance requirements

A conforming v1 reader MUST:

1. reject unsupported major format versions;
2. preserve the separation between Work, Edition, Asset and Replica;
3. keep unknown or conflicting rights non-distributable;
4. verify that every NIP-94 x value matches the referenced Asset digest;
5. treat Nsite manifest/snapshot events as publication metadata, not asset rights evidence;
6. count a replica as verified only after retrieving and hashing its bytes;
7. preserve source links, identifiers, timestamps and signer/event provenance;
8. ignore unknown additive fields without interpreting them as authorization.

A conforming v1 writer MUST produce JSON that validates against the committed schema and MUST NOT publish a publicly retrievable Asset when distribution_allowed is false.

The metadata-only fixture is a negative safety case: it MUST remain discoverable as bibliographic metadata but MUST NOT produce a public file descriptor, upload or verified replica.

## 10. Versioning and implementation status

This document is 0.1.0-draft. It is an OKV project contract, not an accepted NIP and not yet a claim that Dsearch, Orbstr or SIP Dashboard implement the format.

- **v0.1:** data model, JSON Schema, metadata-only fixture, NIP/Blossom mapping.
- **Next:** add fixture-driven schema/conformance tests in OKV; then implement a read-only Dsearch adapter.
- **Later:** add independently measured dashboard health checks and a reviewed Orbstr capability profile.

Breaking changes require a new major format version. New optional fields may be added within v1 only when older readers can safely ignore them. Do not assign a new Nostr event kind as part of a v1 minor update.

## References

- [NIP-5A — Static Websites (nsites)](https://github.com/nostr-protocol/nips/blob/master/5A.md)
- [NIP-94 — File Metadata](https://nips.nostr.com/94)
- [NIP-51 — Lists](https://nips.nostr.com/51)
- [Blossom BUD-08 — NIP-94 file metadata tags](https://github.com/hzrd149/blossom/blob/master/buds/08.md)
- [SIP-01 repository](https://github.com/NostrDanish/SIP-01)
