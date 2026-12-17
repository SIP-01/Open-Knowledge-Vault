# Open Knowledge Vault roadmap

This roadmap separates a usable single-operator preservation workspace from later network-scale features. No phase should weaken rights checks, provenance or content-integrity verification.

## Release 0.2 — Rights-aware preservation workspace

- Searchable bibliographic catalogue with rights-status filters and metadata-only records.
- Browser-local catalogue and file storage, SHA-256 fingerprints, and validated JSON import/export.
- Explicit redistribution attestation before binary attachment or replication.
- Scoped BUD-11 upload authorization, BUD-13 capability discovery, and BUD-02 fallback.
- Read-back verification before a replica is recorded.
- NIP-07 signing and NIP-5A kind-35128 named-site manifest plus kind-5128 immutable snapshot.
- Static Vercel/Nsite deployment and offline shell cache.

## Release 0.3 — Operator-grade preservation

- Scheduled replica audits and stale/missing replica reporting.
- Restore workflow that downloads a replica and verifies it before local import.
- Stronger provenance fields: edition, language, publisher, publication date, source and rights-evidence history.
- Import/export validation reports and duplicate detection by content hash and bibliographic identifiers.
- Clear storage quotas, provider retention warnings and operator health checks.

## Release 0.4 — Collection interoperability

- WARC/WACZ archive package import/export.
- NIP-94 file metadata interoperability where appropriate; metadata events must not be confused with payload storage.
- Torrent metadata export for independently distributed authorized files.
- Signed collection manifests and collection-level integrity reports.

## Release 0.5 — SIP-01 and Orbstr integration

- Publish public catalogue and resource landing pages for SIP-01 observation/indexing.
- Preserve the SIP-01 kind-39697 web-observation contract; do not encode binary payloads, private prompts, credentials or payment state in it.
- Expose read-only discovery endpoints for Orbstr and other clients.
- Keep execution, authorization and payment outside public discovery records.

## Non-goals

- No unauthorized mirroring of copyrighted libraries or shadow-library collections.
- No DRM circumvention, paywall bypass or automated license inference.
- No claim that a successful upload guarantees permanent availability.
- No central account requirement for public catalogue discovery.
