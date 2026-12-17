# Architecture

```text
Browser UI (Vercel or Nsite)
  ├─ localStorage: catalogue metadata and network settings
  ├─ IndexedDB: locally attached file bytes
  ├─ WebCrypto: SHA-256 fingerprints and Nsite aggregate hash
  ├─ NIP-07 signer: short-lived BUD-11 auth + NIP-5A manifest
  ├─ Blossom BUD-13: content-addressed binary replication
  └─ Nostr relays: signed NIP-5A kind-35128 site manifest

Nsite manifest
  ├─ path tags → hash of index.html, CSS, JS, catalog.json, etc.
  ├─ x tag → aggregate hash of path tags
  └─ server tags → Blossom servers serving the site assets

Catalogue record
  ├─ bibliographic metadata + rights/provenance fields
  └─ file SHA-256 + replica origins (only after verified upload)
```

## Separation of concerns

- NIP-5A is used for static-site manifests and snapshots.
- Blossom stores binary objects by content hash; the archive app does not ask Vercel to store book payloads.
- Nostr event signing is delegated to a NIP-07 extension.
- SIP-01 kind 39697 is not repurposed as a file or book event. It remains a web-observation protocol.
- The catalogue JSON is a public snapshot. Do not put private metadata, personal data or credentials in it.

## Recovery model

A replica is counted only after an upload succeeds and a read-back digest matches the original hash. The current implementation does not prove retention over time. Operators should schedule independent audits and test actual restoration from each storage provider.
