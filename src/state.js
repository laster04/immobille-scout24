import crypto from 'node:crypto';

import { log } from '@crawlee/cheerio';
import { Actor } from 'apify';

import {
    cardPriceChanged,
    isRemoved,
    markRemoved,
    observeCard,
    observeListing,
    removedRow,
    rowFields,
    toRecord,
} from './history.js';

// Run-wide bookkeeping shared by every handler. `maxItems` caps the whole run (not each search),
// and overlapping start URLs return the same listing, so every expose id is claimed exactly once.
// Kept in the default key-value store, so it survives a platform migration.
const RUN_STATE_KEY = 'RUN_STATE';
// Named store - it outlives the run, which is what monitoring mode needs.
const MONITORING_STORE_NAME = 'immoscout24-monitoring';
// Built-in pay-per-event event the platform charges for every default-dataset item.
const DATASET_ITEM_EVENT = 'apify-default-dataset-item';
// The platform refuses key-value records over 9 MB
const MAX_RECORD_BYTES = 8.5e6;

export const nowSeconds = () => Math.floor(Date.now() / 1000);

let itemLimit = Infinity;
// read: ids the searches returned, kept only when changes of known listings are to be reported
let runState = { count: 0, pushed: 0, claimed: {}, read: {}, budget: null };
let monitoring = null;
let stopped = false;

/** sha1 of the search definition - a changed search gets its own list of seen listings. */
export const monitoringKey = (searchDefinition) =>
    `SEEN-${crypto.createHash('sha1').update(JSON.stringify(searchDefinition)).digest('hex').slice(0, 16)}`;

/** Items the user's max charge still pays for, per the SDK. Infinity when the run is not pay-per-event. */
const sdkChargeableItems = () => {
    try {
        return Actor.getChargingManager().calculateMaxEventChargeCountWithinLimit(DATASET_ITEM_EVENT);
    } catch {
        return Infinity;
    }
};

export const initRunState = async ({
    maxItems,
    monitoringMode,
    detectPriceChanges,
    detectRemovedListings,
    searchDefinition,
}) => {
    itemLimit = maxItems > 0 ? maxItems : Infinity;
    const defaultStore = await Actor.openKeyValueStore();
    runState = await defaultStore.getAutoSavedValue(RUN_STATE_KEY, { count: 0, pushed: 0, claimed: {}, read: {} });
    runState.read ??= {};
    // Taken once and saved, so a migrated run doesn't subtract its earlier items twice.
    // JSON has no Infinity - null means "no cap".
    if (runState.budget === undefined) {
        const items = sdkChargeableItems();
        runState.budget = Number.isFinite(items) ? items : null;
        // Without a max charge set the figure is in the millions - only worth logging when it bites
        if (runState.budget != null && runState.budget < 100000)
            log.info(`Your maximum charge for this run covers ${runState.budget} results.`);
    }

    if (monitoringMode) {
        const key = monitoringKey(searchDefinition);
        const store = await Actor.openKeyValueStore(MONITORING_STORE_NAME);
        const known = await store.getAutoSavedValue(key, {});
        monitoring = { store, key, known, detectPriceChanges, detectRemovedListings };
        const returned = [
            'new listings',
            detectPriceChanges && 'price changes',
            detectRemovedListings && 'removed listings',
        ].filter(Boolean);
        log.info(
            `Monitoring mode: ${Object.keys(known).length} listings known from previous runs. Returning only: ${returned.join(', ')}.`,
            { key },
        );
    } else if (detectPriceChanges || detectRemovedListings) {
        log.warning('detectPriceChanges and detectRemovedListings need monitoringMode - ignoring them.');
    }
};

export const isMonitoring = () => monitoring != null;

/** True when known listings matter too, so a search has to be read to its end. */
export const isDetectingChanges = () =>
    Boolean(monitoring && (monitoring.detectPriceChanges || monitoring.detectRemovedListings));

export const isDetectingPriceChanges = () => Boolean(monitoring?.detectPriceChanges);

export const hasItemLimit = () => itemLimit !== Infinity;

/**
 * How many more listings the user's maximum charge for this run still pays for, counting the ones
 * already claimed whose detail request is still queued. Two sources, the lower wins: the budget
 * taken at the start minus every claim (works even where the SDK does not track the platform's
 * dataset-item event), and the SDK's live figure minus the claims not pushed yet.
 */
const chargeableLeft = () => {
    const fromBudget = runState.budget == null ? Infinity : runState.budget - runState.count;
    return Math.min(fromBudget, sdkChargeableItems() - (runState.count - runState.pushed));
};

/**
 * Decides whether a listing should be scraped. 'ok' claims it and counts it toward `maxItems`;
 * 'duplicate', 'known' (monitoring), 'limit' and 'budget' (max charge) mean skip it.
 * Synchronous on purpose - concurrent handlers cannot both claim the same listing.
 * `seen` is what the search returned: `{ card, published }`. A known listing is claimed again when it
 * came back or its price moved, if that is to be reported; otherwise only its record is updated.
 * Without `seen` (pasted expose URLs) a listing is returned even if an earlier run already did.
 */
export const claimListing = (id, seen) => {
    const key = String(id);
    if (seen && isDetectingChanges()) runState.read[key] = 1;
    if (runState.claimed[key]) return 'duplicate';
    const stored = monitoring?.known[key];
    if (seen && stored !== undefined) {
        const wanted =
            (monitoring.detectRemovedListings && isRemoved(stored)) ||
            (monitoring.detectPriceChanges && cardPriceChanged(stored, seen.card));
        if (!wanted) {
            monitoring.known[key] = observeCard(stored, seen.card, {
                now: nowSeconds(),
                published: seen.published,
                keepInfo: monitoring.detectRemovedListings,
            });
            return 'known';
        }
    }
    if (runState.count >= itemLimit) return 'limit';
    if (chargeableLeft() <= 0) return 'budget';
    runState.claimed[key] = 1;
    runState.count++;
    return 'ok';
};

/** Gives a claim back when its detail request failed for good, so it no longer counts as pending. */
export const releaseListing = (id) => {
    const key = String(id);
    if (!runState.claimed[key]) return;
    delete runState.claimed[key];
    runState.count--;
};

/** True once nothing more can be returned: `maxItems` reached or the user's max charge used up. */
export const runIsFull = () => runState.count >= itemLimit || chargeableLeft() <= 0;

/**
 * Compares a detail page (as an output row) with what monitoring knows about the listing. Returns
 * the `record` to save once the row is delivered and the row's history `fields`, or null outside
 * monitoring mode.
 */
export const observe = (item, { card, published } = {}) => {
    if (!monitoring) return null;
    const now = nowSeconds();
    const seen = observeListing(monitoring.known[String(item.id)], item, {
        now,
        card,
        published,
        keepInfo: monitoring.detectRemovedListings,
    });
    return { changeType: seen.changeType, record: seen.record, fields: rowFields(seen, now) };
};

export const saveRecord = (id, record) => {
    if (monitoring) monitoring.known[String(id)] = record;
};

/** Notes that a known listing is still live, leaving its price as last returned. */
export const markLive = (id) => saveRecord(id, { ...toRecord(monitoring?.known[String(id)]), l: nowSeconds() });

/**
 * Notes that a known listing is gone. Returns its row, or null when there is nothing to report:
 * nobody asked, it was reported before, or it comes from a list saved before December 2026 - those
 * hold no price or date, so the row would be a bare id removed at an unknown time.
 */
export const noteRemoved = (id, url) => {
    const stored = monitoring?.known[String(id)];
    if (stored === undefined || isRemoved(stored)) return null;
    const record = markRemoved(stored, nowSeconds());
    if (!monitoring.detectRemovedListings || record.l === undefined) {
        saveRecord(id, record);
        return null;
    }
    return { row: removedRow(String(id), url, record), record };
};

/**
 * Known listings this run's searches did not return: removed, or repriced out of the search.
 * Longest unchecked first. Empty unless changes are to be reported.
 */
export const unreadKnownIds = () => {
    if (!isDetectingChanges()) return [];
    return Object.entries(monitoring.known)
        .filter(([id, stored]) => !runState.read[id] && !runState.claimed[id] && !isRemoved(stored))
        .sort(([, a], [, b]) => (toRecord(a).l ?? 0) - (toRecord(b).l ?? 0))
        .map(([id]) => id);
};

/**
 * Pushes (and so charges) one listing. Once the user's max charge for the run is reached the
 * crawler is stopped - the SDK drops further items but would keep paying for requests.
 * `record` is remembered only here: a listing that got lost on the way comes back in the next run.
 */
export const pushListing = async (crawler, item, record) => {
    await Actor.pushData(item);
    runState.pushed++;
    if (record && item.id != null) saveRecord(item.id, record);

    const budgetUsed = runState.budget != null && runState.pushed >= runState.budget;
    if ((budgetUsed || sdkChargeableItems() <= 0) && !stopped) {
        stopped = true;
        log.warning('Maximum charge for this run reached - stopping the crawl.');
        crawler.stop('Maximum charge for this run reached.');
    }
};

/** Shrinks a list that outgrew one record - failing to save it would return (and charge) it all again. */
const fitIntoRecord = () => {
    const { known } = monitoring;
    const tooBig = () => Buffer.byteLength(JSON.stringify(known, null, 2)) > MAX_RECORD_BYTES;
    if (!tooBig()) return;
    log.warning('The list of seen listings is close to the storage limit - dropping details of removed listings.');
    for (const [id, stored] of Object.entries(known)) if (isRemoved(stored)) known[id] = { r: stored.r };
    if (!tooBig()) return;
    log.warning('Still too big - dropping titles, addresses and price histories. Split the search to keep them.');
    for (const [id, stored] of Object.entries(known)) {
        const { i, h, ...rest } = toRecord(stored);
        known[id] = rest;
    }
};

export const saveMonitoring = async () => {
    if (!monitoring) return;
    fitIntoRecord();
    await monitoring.store.setValue(monitoring.key, monitoring.known);
    log.info(`Monitoring mode: ${Object.keys(monitoring.known).length} listings saved for the next run.`, {
        key: monitoring.key,
    });
};
