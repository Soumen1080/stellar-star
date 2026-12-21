# Destination Search & Editorial Aliases (#558)

Destination discovery indexes **published** places by name, editorial aliases (local names and alternate spellings), region, summary, highlights, and itinerary text.

## Shared Normalization Rule

Both indexing (`public.normalize_search_text` in Postgres and `normalizeSearchTerm` in `lib/catalog/search.ts`) and query parsing apply the same steps:

1. Unicode NFD decomposition and stripping of combining diacritical marks (accents, e.g. `Kyōto` -> `kyoto`, `Belém` -> `belem`).
2. Lowercasing.
3. Replacing punctuation/separators (hyphens, extra spaces) with single spaces.
4. Trimming leading/trailing whitespace.

The **original display spelling** is always preserved in search results and autocomplete suggestions.

## Ranking Tiers

Matches are deduplicated by `slug` so an alias finds the same card without duplicating it:

| Tier | Match Field | Score |
| :--- | :--- | ---: |
| 1 | Exact destination name | 1000 |
| 2 | Name prefix | 850 |
| 3 | Exact editorial alias | 800 |
| 4 | Alias prefix | 680 |
| 5 | Exact region | 600 |
| 6 | Region token/substring | 500 |
| 7 | Name token/substring | 450 |
| 8 | Alias token/substring | 400 |
| 9 | Summary / highlights | 200 |
| 10 | Itinerary-only mention | 100 |

Ties break alphabetically by display name.

## Stale-Request Cancellation

`hooks/useDestinationSearch.ts` pairs an `AbortController` with a monotonic request counter. Typing quickly aborts prior fetches and ignores any late-arriving response from an earlier query so the **final query text** always governs the visible results and count.

## Withdrawn Destinations

`public.destination_search_documents` and `indexCatalogReleases()` include only published destinations (`status = 'published'`, non-`null` release). Withdrawn or archived places disappear immediately from both `/api/destinations/search` and `/api/destinations/suggestions`.

## Clearing Search While Keeping Filters

`clearSearchTermKeepFilters()` resets only `q` and returns to page `1`, preserving active `region` and `pageSize` filters.
