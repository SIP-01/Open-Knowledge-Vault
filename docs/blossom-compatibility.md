# Blossom upload compatibility

The client uses BUD-11 authorization for both upload paths and verifies every upload with a subsequent retrieval.

## BUD-13 path-based upload

Before using `PUT /<sha256>`, the client requests `OPTIONS /<sha256>`. It considers BUD-13 advertised only when the response is successful and both `Allow` and `Access-Control-Allow-Methods` contain `PUT`. If these conditions are not met, the client does not assume support.

The request includes the signed BUD-11 event in `Authorization: Nostr <base64url-event>`, the original content type and the SHA-256 in `X-SHA-256`. The bytes are sent unchanged to the content-addressed path.

## BUD-02 compatibility fallback

When BUD-13 is not advertised, the client sends the same bytes to `PUT /upload`. The server must return `200` or `201` with a JSON blob descriptor whose `sha256` matches the local digest and whose public URL is HTTPS and contains that hash.

## BUD-11 token scope

The upload event is kind `24242`, uses human-readable content (`Upload Blob`), an `expiration` tag and `t=upload`. It includes one `x` tag per authorized content hash and one `server` tag per authorized hostname. Tokens are time-limited and scoped to the intended upload set; they are not stored.

## Read-back verification

A successful HTTP upload is not enough. The client performs `GET /<sha256>`, hashes the returned bytes and counts a replica only when the digest exactly matches. HTTP `X-Reason` values are displayed as diagnostics only; they are never parsed as control flow.

## Operator checklist

- Use HTTPS and configure CORS for the application origin.
- Support BUD-01 blob retrieval.
- Support BUD-11 authorization if uploads are protected.
- Support BUD-13 or BUD-02 upload semantics.
- Confirm storage quotas and retention policy.
- Avoid counting two hostnames operated by the same storage backend as independent redundancy.
- Run periodic read-back and restore tests.
