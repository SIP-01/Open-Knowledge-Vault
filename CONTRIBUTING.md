# Contributing

Thanks for helping preserve openly accessible knowledge responsibly.

## Before opening a pull request

- Run `npm test` and `npm run check`.
- Add regression tests for new behavior and bug fixes.
- Keep rights checks fail-closed. Unknown rights must remain metadata-only.
- Treat imported catalogue JSON, URLs, relay responses and server descriptors as untrusted input.
- Never request, store or log a Nostr private key.
- Keep storage and relay integrations interoperable with independent providers.
- Do not add scrapers or ingestion paths for shadow libraries, paywalls or DRM-protected content.

## Design principles

1. Local-first, portable data.
2. Public metadata separated from binary payload storage.
3. Content-addressed integrity checks before a copy is counted.
4. No single hosting provider is required by the protocol.
5. Public discovery does not imply authorization to redistribute the underlying work.

## Changes requiring special care

Changes to NIP-5A manifest construction, aggregate hashes, BUD-11 authorization, Blossom upload behavior and import validation should include focused tests. Do not claim production readiness from mocked tests alone; record which independent relays, gateways and storage servers were tested in the pull request.
