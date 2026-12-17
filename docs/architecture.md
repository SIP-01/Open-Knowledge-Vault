# Architecture

```text
Browser UI (Vercel or Nsite)
  ├─ localStorage: catalogue metadata and network settings
  ├─ IndexedDB: locally attached file bytes
  ├─ WebCrypto: SHA-256 fingerprints and Nsite aggregate hash
  ├─ NIP-07 / NIP-55 signer: scoped, short-lived BUD-11 authorization + NIP-5A events
  ├─ Blossom: BUD-13 content-addressed PUT when advertised, BUD-02 /upload fallback
  └─ Nostr relays: signed Nsite manifest (kind 35128) + snapshot (kind 5128)

Nsite publication
  ├─ asset path tags → SHA-256 blob hashes
  ├─ x tag → aggregate hash of sorted path/hash pairs
  ├─ server tags → Blossom servers serving the site assets
  └─ kind 5128 snapshot → copied path tags + aggregate hash + a-coordinate reference

Catalogue record
  ├─ bibliographic metadata + rights/provenance fields
  └─ file SHA-256 + replica origins (only after verified upload and read-back)
```

## Separation of concerns

- NIP-5A describes static-site manifests and immutable snapshots; it is not the book catalogue's binary storage layer.
- Blossom stores binary objects by content hash. The archive app does not ask Vercel to store book payloads.
- Upload authorization is delegated to a NIP-07 browser signer or NIP-55 Android signer. Each short-lived kind-24242 authorization is scoped to the exact upload hashes and configured hostnames. The app never requests an `nsec` and verifies the returned BIP-340 signature against the connected public key.
- Blossom path upload (BUD-13) is optional. The client checks `OPTIONS` and requires both `Allow` and `Access-Control-Allow-Methods` to advertise `PUT`. Otherwise it falls back to BUD-02 `PUT /upload` and validates the returned descriptor.
- Every uploaded object is fetched back and its SHA-256 digest is compared with the original before a replica is recorded.
- SIP-01 kind 39697 is not repurposed as a file or book event. It remains a web-observation protocol.
- The catalogue JSON is a public snapshot. Do not put private metadata, personal data or credentials in it.

## Local and published state

The editable catalogue is stored per browser in localStorage. Attached file bytes are stored per browser in IndexedDB. A published catalogue and Nsite manifest are public, static snapshots; editing the local catalogue does not update the public site until a new publication is made. This release has no central multi-user database or automatic cross-device catalogue synchronization.

## Recovery model

A replica is counted only after an upload succeeds and a read-back digest matches the original hash. This proves content integrity at the time of the check, not retention over time. Operators should schedule independent audits, preserve original files separately, and test restoration from each storage provider.
