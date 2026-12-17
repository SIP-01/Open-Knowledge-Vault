# Data sources, metadata and rights

The discovery panel searches public bibliographic/catalogue APIs. It does not harvest files, abstracts or bulk collections from shadow libraries. A record appearing in a public metadata API is not evidence that the underlying work may be copied or redistributed.

## Active discovery adapters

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

## Additional sources for future adapters

### Europeana

Europeana states that its metadata is released under CC0, while linked digital objects are governed by the individual rights statement in the item record. A future adapter should preserve the exact `edm:rights` value for every linked object and must not infer the object's license from the CC0 status of the metadata.

### Project Gutenberg offline catalogue

Project Gutenberg publishes machine-readable XML/RDF catalogue data for offline database ingestion and recommends using that feed instead of crawling its website. A future operator-side importer can use the daily catalogue snapshot, normalize records, and retain the original catalogue identifiers and source links.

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
