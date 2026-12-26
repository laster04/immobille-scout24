import { ageFields } from './normalize.js';

/**
 * What monitoring mode remembers about one listing between runs, and what a row says about it.
 * Pure functions - storage is in state.js.
 *
 * Record (short keys, a list can hold tens of thousands of them; times in seconds):
 *   p price · u price unit, only if per m² · c price on the search result card (warm rent for rentals)
 *   h price history [[time | null, price], ...], only once there was a change
 *   d published · e 1 if `d` is approximate · f first seen · l last seen live · r removed
 *   i facts for a removed-listing row, see INFO_FIELDS
 * Lists saved before December 2026 hold a plain `1` per listing.
 */
const MAX_HISTORY = 40;
const PER_SQM = 'sqmMonth';
// The title goes last: it is the only one that can contain the separator
const INFO_FIELDS = ['operation', 'propertyCategory', 'countryCode', 'zipCode', 'city', 'size', 'rooms', 'title'];
const NUMERIC_INFO = ['size', 'rooms'];

export const toRecord = (stored) => (stored && typeof stored === 'object' ? stored : {});

export const isRemoved = (stored) => toRecord(stored).r !== undefined;

const packInfo = (card, item = {}) =>
    INFO_FIELDS.map((field) => String(item[field] ?? card[field] ?? '').slice(0, 80)).join('|');

const unpackInfo = (packed) => {
    if (!packed) return {};
    const values = packed.split('|');
    const last = INFO_FIELDS.length - 1;
    return Object.fromEntries(
        INFO_FIELDS.map((field, i) => [field, i === last ? values.slice(last).join('|') : values[i]])
            .filter(([, value]) => value)
            .map(([field, value]) => [field, NUMERIC_INFO.includes(field) ? Number(value) : value]),
    );
};

const publishedOf = (record) => (record.d === undefined ? null : { time: record.d, approximate: record.e === 1 });

/** An exact date noted while the listing was new beats the "2 months ago" it turns into later. */
const withPublished = (record, published) => {
    if (!published || (record.d !== undefined && (record.e !== 1 || published.approximate))) return record;
    const { e, ...rest } = record;
    return { ...rest, d: published.time, ...(published.approximate && { e: 1 }) };
};

/** True when the search result card shows another price than when the listing was last returned. */
export const cardPriceChanged = (stored, card) => {
    const { c } = toRecord(stored);
    return c !== undefined && card.listPrice !== undefined && card.listPrice !== c;
};

/**
 * Updates the record of a known listing from its search result card alone. The card price is kept as
 * it was: a change nobody asked for is then still found once price changes are switched on.
 */
export const observeCard = (stored, card, { now, published, keepInfo }) => {
    const { r, ...before } = toRecord(stored);
    const record = withPublished({ ...before, l: now }, published);
    record.c ??= card.listPrice;
    // Lists from before December 2026 have no prices. Only for sales is the card price the real one.
    if (card.operation === 'sale') record.p ??= card.listPrice;
    if (keepInfo) record.i ??= packInfo(card);
    return record;
};

/**
 * Compares a listing's detail page (as an output row) with its record. Returns the updated `record`
 * plus `changeType`: 'new', 'price_changed', 'relisted' (was removed) or 'unchanged'.
 */
export const observeListing = (stored, item, { now, card = {}, published, keepInfo }) => {
    const { r: removedAt, ...before } = toRecord(stored);
    const isNew = stored === undefined;
    const relisted = removedAt !== undefined;
    const { price } = item;
    const unit = item.priceUnit === PER_SQM ? PER_SQM : undefined;

    // A listing that comes back is published anew, so its old date no longer counts
    const { d, e, ...undated } = before;
    const record = withPublished({ ...(relisted && published ? undated : before), l: now }, published);
    if (isNew) record.f = now;
    if (card.listPrice !== undefined) record.c = card.listPrice;
    if (keepInfo) record.i = packInfo(card, item);

    // €25 per m² turning into €1,190 per month is no price change
    const priceChanged = price !== undefined && before.p !== undefined && price !== before.p && unit === before.u;
    if (price !== undefined) {
        record.p = price;
        if (unit) record.u = unit;
        else delete record.u;
        if (priceChanged) {
            record.h = [...(before.h ?? [[before.f ?? null, before.p]]), [now, price]].slice(-MAX_HISTORY);
        } else if (before.p === undefined && item.originalPrice !== undefined) {
            // Start with the reduction ImmoScout24 itself shows, so the history is useful from day one
            record.h = [
                [null, item.originalPrice],
                [now, price],
            ];
        } else if (unit !== before.u) {
            delete record.h;
        }
    }

    let changeType = 'unchanged';
    if (isNew) changeType = 'new';
    else if (relisted) changeType = 'relisted';
    else if (priceChanged) changeType = 'price_changed';

    return { record, changeType, previousPrice: priceChanged ? before.p : undefined };
};

export const markRemoved = (stored, now) => ({ ...toRecord(stored), r: now });

const iso = (time) => (time == null ? null : new Date(time * 1000).toISOString());

const historyOf = ({ h, f, p }) =>
    (h ?? (p === undefined ? [] : [[f, p]])).map(([time, price]) => ({ date: iso(time), price }));

export const priceChangeFields = (from, to) => ({
    priceChange: Math.round((to - from) * 100) / 100,
    priceChangePercent: from > 0 ? Math.round(((to - from) / from) * 1000) / 10 : undefined,
});

/** The monitoring fields of a returned listing. */
export const rowFields = ({ record, changeType, previousPrice }, now) => ({
    changeType,
    ...(previousPrice !== undefined && { previousPrice, ...priceChangeFields(previousPrice, record.p) }),
    ...ageFields(publishedOf(record), now),
    firstSeenAt: iso(record.f),
    lastSeenAt: iso(record.l),
    priceHistory: historyOf(record),
});

/** Row for a listing that is gone, from what earlier runs remembered. */
export const removedRow = (id, url, record) => {
    const info = unpackInfo(record.i);
    return {
        url,
        id,
        ...info,
        price: record.p,
        priceUnit: record.u ?? (info.operation === 'rent' ? 'month' : 'total'),
        currency: 'EUR',
        changeType: 'removed',
        removedAt: iso(record.r),
        ...ageFields(publishedOf(record), record.r),
        firstSeenAt: iso(record.f),
        lastSeenAt: iso(record.l),
        priceHistory: historyOf(record),
    };
};
