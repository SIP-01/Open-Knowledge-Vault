# Security policy

## Scope

Open Knowledge Vault is a browser-first static application. Catalogue metadata and original file bytes are stored in the user's browser until explicitly exported or uploaded. Nostr event signing is delegated to a NIP-07 extension; the app never asks for an `nsec`.

## Reporting

Do not publish security-sensitive reports as public issues. Until a dedicated security contact is configured, contact the repository maintainers privately through GitHub's security advisory feature.

## Security boundaries

- Imported catalogue JSON is untrusted and must be normalized before it is used.
- Public catalogue exports and Nsite snapshots must not contain credentials, private notes or personal data.
- Only HTTPS Blossom origins are accepted; relay URLs must use WebSocket schemes.
- Upload authorization is short-lived and scoped to explicit hashes and configured server hostnames.
- A blob is not counted as replicated until read-back SHA-256 verification succeeds.
- Rights attestations are user declarations, not legal determinations.
- An imported replica claim is not proof of current availability; publication re-checks the referenced bytes.

## Operational guidance

- Use Blossom servers you operate or independently trust.
- Prefer multiple independent operators for important objects.
- Review retention, deletion, storage quota and jurisdiction policies.
- Keep independent catalogue exports and original file backups.
- Test restores from a clean browser and a verified public replica.
