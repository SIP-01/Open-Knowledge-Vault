# Nostr publication discovery

**Status:** Implemented on the `feat/nostr-publication-discovery` branch; review and merge required before production use.

## Purpose

Add a read-only discovery adapter for two Nostr publication formats without changing OKV's catalogue, storage, rights or publication model.

- NostrXiv: addressable NIP-23 kind `30023`, marked with `["t","nostrxiv"]`.
- Nostr's Archive / Paper Relay: addressable kind `35359`, marked with `["t","nostr-archive"]`.

The Paper Relay project description confirms the kind and namespace marker. Its full event-format document could not be independently retrieved during implementation. Therefore the kind-35359 parser deliberately extracts only a conservative set of descriptive tags and treats missing or unfamiliar fields as absent. Confirm the upstream `NIP.md` before widening that parser or claiming full protocol conformance.

## Query and normalization

The adapter queries only the user's configured **read/discovery relays**. Each relay receives a bounded Nostr REQ filter:

- kinds: `30023` and `35359`;
- `#t`: `nostrxiv` and `nostr-archive`;
- maximum 100 events per relay;
- maximum eight distinct relays per search;
- eight-second query timeout by default;
- per-event limits of 16 KiB for content, 128 tags and 32 KiB of combined tag text, checked before signature verification.

Events are validated against the canonical NIP-01 event ID and BIP-340 signature using OKV's existing verifier. Invalid, unmarked or unsupported events are ignored. Search terms are matched locally against imported title, authors, DOI/identifier, venue and subjects. This is a recent-results search, not full-text search, historical pagination or a bulk crawler.

Addressable versions are grouped by their `kind:pubkey:d` coordinate. The newest `created_at` event is retained; equal timestamps use the lower event ID as the deterministic tie-breaker.

## Imported fields and explicit exclusions

The adapter imports only descriptive metadata that it can recognize:

- title;
- publisher-supplied author tags;
- DOI from recognized DOI / external-identifier tags;
- publication date/year;
- venue (preserved as a structured catalogue field);
- subject tags;
- original event ID, event kind, pubkey, creation time and addressable coordinate.

It does **not** copy event content, abstracts, full-text bodies, `url` or `mirror` tags, BUD-10 references, file hashes, Blossom server hints, or binary bytes into the OKV catalogue. The source event and coordinate are retained as provenance.

The event signature proves that the event was signed by the corresponding Nostr key and that its event content has not been altered. It does not independently prove the named authors, DOI, rights status, publication authority or permission to redistribute.

Every imported record starts with `license=unknown` and `distributionAllowed=false`. A Nostr publication is a discovery source, not a rights clearance. The existing per-file rights gate remains mandatory before any binary attachment or replication.

## Failure behavior

Relay requests run independently and concurrently. The adapter returns verified results from successful relays when another relay fails, times out or returns an incomplete response. The UI reports partial relay coverage. If all configured relays fail, the search reports an error rather than showing an empty result set.

No relay suggested by an event or by a server-list event is added to the user's configured relays automatically. No write relay is used for discovery unless the operator has deliberately included it in the read/discovery list.

## Deliberate non-goals

This adapter does not:

- create, publish, delete or modify Nostr events;
- upload, download, mirror or fetch publication files;
- discover Blossom servers or trust BUD-03 hints;
- treat NIP-23 and kind-35359 records as SIP-01 kind-39697 web observations;
- add a new custom Nostr kind or change the OKV Catalog Export v1 contract;
- claim complete Paper Relay protocol compatibility before its full upstream schema is reviewed.

## Next engineering steps

1. Confirm Paper Relay's exact event tags against its canonical `NIP.md` and add a real signed fixture from the upstream project.
2. Add integration fixtures for real NIP-23 publications, duplicate addressable versions, malformed tags, relay timeout and relay partial-result cases.
3. Add a bounded Dsearch adapter that indexes verified public catalogue metadata while preserving the original event ID, coordinate, signer and rights status.
4. Add independent storage-health checks only as a separate read-only service. Never infer durable retention from a relay ACK or a single successful download.

## Reference projects

- [Paper Relay / Nostr's Archive source](https://gitworkshop.dev/stl1988@nip-05.com/relay.ngit.dev/paper-relay)
- [nostrXiv source](https://github.com/convergence-lab/nostrXiv) — MIT licensed; used as an implementation reference, not copied into OKV.
- [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md) — event identity and signatures.
- [NIP-23](https://github.com/nostr-protocol/nips/blob/master/23.md) — long-form content.
- [NIP-22](https://github.com/nostr-protocol/nips/blob/master/22.md) — comments.
