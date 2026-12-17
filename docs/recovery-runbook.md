# Recovery runbook

1. Export the current catalogue JSON from the application.
2. Preserve the original source files separately. The JSON export contains metadata and hashes, not the file bytes.
3. For each file record, verify a local copy or download a replica and check its SHA-256 digest against the catalogue.
4. Keep verified replicas on at least two independently operated Blossom servers; do not assume two hostnames imply two operators.
5. Publish the catalogue snapshot as a new Nsite version after verifying the exported metadata.
6. Record the signed Nsite manifest event ID, aggregate hash, relay acknowledgements and storage endpoints in an external operations log.
7. On a scheduled cadence, re-read each replica and compare its hash. Repair missing copies from a verified source.
8. Test restoration on a clean browser/device using only the exported catalogue and public replica addresses.

A successful upload is not a promise of permanent retention. Review provider terms, deletion policies, storage limits and administrative jurisdiction.
