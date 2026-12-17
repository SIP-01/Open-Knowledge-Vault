# Data sources, metadata and rights

The discovery panel searches public bibliographic/catalogue APIs. It does not harvest files, abstracts or bulk collections from shadow libraries. A record appearing in a public metadata API is not evidence that the underlying work may be copied or redistributed.

## Active discovery adapters

### Nostr publication relays

- The Vault can query configured read/discovery relays for NostrXiv kind `30023` records marked `t=nostrxiv` and Paper Relay / Nostr's Archive kind `35359` records marked `t=nostr-archive`.
- The adapter is read-only and bounded to eight configured relays, at most 100 events per relay and an eight-second timeout by default. It queries recent events only; it is not a full-text search engine, a bulk crawler or a historical pagination service.
- Each candidate event is checked using OKV's NIP-01 event-ID and BIP-340 signature verifier. Unsupported, unmarked or invalid events are ignored. Addressable versions are deduplicated by kind, pubkey and `d` identifier.
- The adapter imports only recognized descriptive fields such as title, publisher-supplied authors, DOI, date, venue and subjects. It preserves the original event ID, event kind, pubkey, creation time and addressable coordinate.
- Event content, abstracts, full-text bodies, download URLs, mirror tags, BUD-10 references, file hashes, Blossom hints and binary bytes are not copied.
- Nostr signatures authenticate the signing key and event integrity; they do not prove author identity, publication authority, copyright ownership or file redistribution rights.
- Every imported item remains `license=unknown` and `distributionAllowed=false`. A Nostr publication is a discovery source, not a rights clearance.
- NostrXiv's kind-30023 marker is documented in its public source. Paper Relay's public project description identifies kind 35359 and the `nostr-archive` marker; its full event-format document was unavailable during this implementation. The kind-35359 tag mapping therefore remains conservative pending confirmation against the upstream `NIP.md`.
- Failed or incomplete relays do not suppress verified results from other relays; the UI reports partial relay coverage. If all relays fail, the adapter surfaces an error.

See [Nostr publication discovery](nostr-publication-discovery.md) for the query contract, provenance fields and next compatibility checks.


### OpenAlex

- API: `https://api.openalex.org/works`
- The adapter selects bibliographic fields and imports title, authors, publication year, DOI, source location and OpenAlex work ID.
- OpenAlex metadata is identified as CC0 in the imported record.
- Open-access status and a landing-page URL are stored as discovery hints only. The client does not download the full text or automatically grant redistribution rights.
- The API currently requires a free API key for cursor paging beyond the first page. The current browser adapter works without a key for initial queries; an authenticated higher-volume harvesting workflow remains future work.

### Crossref

- API: `https://api.crossref.org/works`
- The adapter imports DOI, title, author, publication date, publisher record URL and related bibliographic fields.
- Abstracts are deliberately excluded because some publisher- or author-supplied abstracts may be copyrighted.
- Pagination uses Crossref's cursor mechanism, not large offsets. Cursor paging is required for deep result sets.
- The source's public metadata terms do not make linked article PDFs or full-text files freely redistributable.

### Project Gutenberg (via Gutendex)

- API: `https://gutendex.com/books/`
- The adapter imports catalogue metadata, author names, Gutenberg ID, subjects, shelves and available source-format URLs.
- It does not download the ebook bytes.
- Gutendex's `copyright=false` indicator means Project Gutenberg reports no copyright in the United States. It does not establish public-domain status in every country.
- Imported Gutenberg books remain `unknown` rights and metadata-only until an operator verifies the exact edition, translation, file and applicable jurisdiction.

### Internet Archive

- Search API: https://archive.org/advancedsearch.php
- The browser adapter queries text records by title/creator and selects only identifier, title, creator, year, date, mediatype and collection fields.
- It emits one item-page URL, https://archive.org/details/<identifier>, as the source record. It does not import file URLs, download links, OCR text, metadata descriptions or content bytes.
- Every imported record has license=unknown and distributionAllowed=false. Rights/access indicators on an item page must be reviewed independently for the exact object and jurisdiction.
- Pagination is page-number bounded and results are limited to the texts media type. Search terms are sent as quoted title/creator phrases.

## Additional sources for future adapters

### Europeana

Europeana states that its metadata is released under CC0, while linked digital objects are governed by the individual rights statement in the item record. A future adapter should preserve the exact `edm:rights` value for every linked object and must not infer the object's license from the CC0 status of the metadata.

### Project Gutenberg offline catalogue

Project Gutenberg publishes machine-readable XML/RDF catalogue data for offline database ingestion and recommends using that feed instead of crawling its website. A future operator-side importer can use the daily catalogue snapshot, normalize records, and retain the original catalogue identifiers and source links.

## Anna's Archive external references

The UI retains the last-listed domains annas-archive.gl, annas-archive.pk and annas-archive.gd as external history/status links, not as verified live catalogue mirrors. A direct check on 17 December 2026 returned HTTP 200 from all three, but each response contained the same farewell notice, not search results. The notice states that the operators lost access to their servers and cannot continue operations and says future official communications should be authenticated with the project's PGP key.

The application does not crawl these domains, ingest their database/torrent lists, fetch their linked files, or trust newly advertised replacement domains. Use the official FAQ (https://annasarchive.io/faq) and the farewell notice (https://annas-archive.gl/) as source references; an independent status site such as Open SLUM 2 (https://open-slum.pages.dev/) is informational and unaffiliated.

## Rights invariants

1. Metadata import always creates a record with `license=unknown` and `distributionAllowed=false`, unless a future trusted rights adapter explicitly implements a narrower source-specific rights mapping.
2. OpenAlex CC0 metadata licensing applies to its metadata, not necessarily to the underlying paper.
3. An open-access URL is a pointer for the reader, not permission for this service to mirror the linked bytes.
4. A Project Gutenberg US copyright flag is jurisdiction-limited; never promote it automatically to a global public-domain declaration.
5. The file-attachment workflow requires a rights basis and an explicit attestation for the exact file.
6. Source and rights-evidence URLs are provenance. They are not independently verified by the application.

## Scale strategy

The live search adapters are intended for interactive discovery and careful import. For large-scale catalogue population, use approved bulk metadata snapshots and operator-side batch jobs, then publish reviewed metadata in versioned catalogue snapshots. The current browser application does not crawl entire providers, run jobs in the background, or keep a synchronized shared database.

## References

- OpenAlex API: https://help.openalex.org/api/
- OpenAlex authentication and cursor limits: https://help.openalex.org/api/authentication/
- Crossref REST API: https://www.crossref.org/documentation/retrieve-metadata/rest-api/
- Crossref cursor pagination: https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/
- Gutendex API: https://gutendex.com/
- Project Gutenberg offline catalogues: https://www.gutenberg.org/ebooks/offline_catalogs.html
- Europeana terms of use: https://www.europeana.eu/en/rights/terms-of-use
- NIP-5A: https://github.com/nostr-protocol/nips/blob/master/5A.md
