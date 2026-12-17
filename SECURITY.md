# Security policy

## Scope

Open Knowledge Vault is a browser-first static application. It does not collect, store or transmit Nostr private keys. Signing is delegated to a NIP-07 browser extension. Catalogue metadata and local file blobs are stored in the user's browser until the user explicitly exports or uploads them.

## Reporting

Please do not publish security-sensitive reports as public issues. Until a dedicated security contact is configured, contact the repository maintainers privately through the Git hosting provider's security advisory feature.

## Operational guidance

- Use HTTPS-only Blossom origins.
- Configure only Blossom servers you operate or independently trust.
- Use NIP-07 signing; never paste an `nsec` or private key into this application.
- Treat a rights attestation as a user assertion, not a legal determination.
- Review all imported JSON before publishing it to public relays.
- Keep at least two independent verified replicas for important authorized objects.
