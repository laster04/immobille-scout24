# Changelog

## [Unreleased]

### New features

- **Monitoring mode** (`monitoringMode`). Returns only listings that earlier runs of the same search did not return, so scheduled runs bill only for new listings. It sorts newest first and stops at the first page with nothing new, so a check where nothing changed costs one request.
- **Price changes and removed listings in monitoring** (`detectPriceChanges`, `detectRemovedListings`). Known listings come back when their price goes up or down, or when they are taken down. Every removal is checked on the listing itself.
- **Listing history**: monitored results carry `changeType`, `previousPrice`, `priceChange`, `priceChangePercent`, `priceHistory`, `firstSeenAt` and `lastSeenAt`; removed ones also `removedAt`.
- **Days on market** (`daysOnMarket`, `publishedAt`) on every listing from a search. `daysOnMarketApproximate` marks ages ImmoScout24 gives only in months or years.
- **Price cuts without monitoring**: `originalPrice`, `priceReduction` and `priceReductionPercent` when ImmoScout24 shows a listing as reduced.
- **Same data for Germany and Austria**: `countryCode`, `propertyCategory`, `currency`, `priceUnit`, `priceOnRequest`, `availableFromDate` and `availableNow`.
- `marketValue` output field: the court's market value of a foreclosure auction. Auctions also use it as their `price`.

### Fixes

- Prices with cents were 100 times too high for offices, shops and other types without a price field of their own: €9.50 per m² came out as `950`.
- `pricePerSqm` of commercial rents quoted per m² is that price, not the price divided by the size again.
- Listings without a street had an address starting with `undefined`; "price on request" listings had a purchase price of `0`.
- Missing values are left out instead of `no_information`, and the Austrian placeholder house number `xxx` is dropped.
- A listing taken down during the run, or a pasted URL of an old one, is skipped with a clear message instead of retried eight times.
- Foreclosure auction searches (`compulsoryauction`) returned nothing: every search sent an empty price filter, which ImmoScout24 rejects for auctions.
- Searches stopped after 50 pages (1,000 listings) when `endPage` was left empty. They now run to the last page.
- Two pasted URLs for the same place and property type but with different filters ran only the first one.
- A run stops as soon as your maximum charge is reached, instead of loading pages whose results can't be returned.
- A run that Apify moves to another server mid-way keeps its item count and doesn't return listings twice.

## 2026-09-04

### New features

- Paste any immobilienscout24.de search, map-area or listing URL; every filter in it is applied.
- Search by location, or by radius around coordinates, with price, rooms, living space, construction year, features, pets and sorting filters.
- 65+ output fields with numbers and booleans, all shown as columns in the Apify UI, CSV and Excel.
- `maxItems` caps the whole run instead of each URL.
