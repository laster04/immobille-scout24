/**
 * Turns the API's texts into values that mean the same for German and Austrian listings.
 * Pure functions - the output row is put together in routes.js.
 */
const DAY = 86400;

// API realEstateType -> the actor's own `propertyType` input values; types not listed are the same in both
const PROPERTY_CATEGORIES = {
    apartmentbuy: 'apartment',
    apartmentrent: 'apartment',
    housebuy: 'house',
    houserent: 'house',
    livingbuysite: 'plot',
    livingrentsite: 'plot',
    housetype: 'solid-house',
    garagebuy: 'garage',
    garagerent: 'garage',
};
const COUNTRY_CODES = { deutschland: 'DE', österreich: 'AT' };

export const toCategory = (realEstateType) => {
    const type = realEstateType?.toLowerCase();
    return PROPERTY_CATEGORIES[type] ?? type;
};

export const toCountryCode = (country) => COUNTRY_CODES[country?.toLowerCase()];

/** Drops placeholders, so a missing value is missing in both countries ('xxx' is an Austrian house number). */
export const given = (value) => (/^(no_information|x{2,}|)$/i.test(value) ? undefined : value);

/** One address format: Austrian lines come as "1120, Wien", German ones as "10247 Friedrichshain, Berlin". */
export const formatAddress = (...lines) =>
    lines
        .filter(Boolean)
        .map((line) => line.replace(/ x{2,}$/i, '').replace(/^(\d{4,5}), /, '$1 '))
        .join(' ') || undefined;

/**
 * "€1,060,000" / "ca. €880" / "€9.50 /m²" / "674.000 €" -> number. A separator followed by one or
 * two final digits is the decimal one, every other separator groups thousands.
 */
export const parsePrice = (text) => {
    const digits = String(text ?? '')
        .match(/\d[\d.,]*/)?.[0]
        .replace(/[.,]+$/, '');
    if (!digits) return undefined;
    const [, whole, decimals] = digits.match(/^(.*?)(?:[.,](\d{1,2}))?$/);
    const parsed = Number(`${whole.replace(/[.,]/g, '')}.${decimals ?? 0}`);
    return Number.isFinite(parsed) ? parsed : undefined;
};

/** What a price is for: 'total', 'month' or 'sqmMonth' (commercial rents are often per m²). */
export const priceUnitOf = (label, operation) => {
    if (operation !== 'rent') return 'total';
    // 'Rent/m²' - but not 'Basic rent €15.38/m²', where the price per m² is only a note
    return /^rent\s*\/\s*m²/i.test(label ?? '') ? 'sqmMonth' : 'month';
};

const UNIT_SECONDS = {
    second: 1,
    minute: 60,
    hour: 3600,
    day: DAY,
    week: 7 * DAY,
    month: 30.44 * DAY,
    year: 365.25 * DAY,
};

/**
 * "6 hours ago" / "a month ago" -> `{ time, approximate }`, time in seconds. ImmoScout24 gives no
 * date, only this text. It is good to the day for about 25 days, then only to the month or year.
 */
export const parseAge = (text, now) => {
    const match = String(text ?? '').match(/^(an?|\d+)(?: few)? (second|minute|hour|day|week|month|year)s? ago$/i);
    if (!match) return null;
    const count = /^an?$/i.test(match[1]) ? 1 : Number(match[1]);
    const unit = match[2].toLowerCase();
    return {
        time: Math.round(now - count * UNIT_SECONDS[unit]),
        approximate: ['week', 'month', 'year'].includes(unit),
    };
};

/** Move-in texts are free text; only a full date or an "immediately" is turned into a value. */
export const parseAvailability = (text) => {
    const value = String(text ?? '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { availableFromDate: value };
    const [, day, month, year] = value.match(/^\D*(\d{1,2})\.(\d{1,2})\.(\d{4})\D*$/) ?? [];
    if (year && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        return { availableFromDate: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` };
    }
    return /\b(ab )?sofort\b|\bimmediately\b/i.test(value) ? { availableNow: true } : {};
};

const isoDate = (time) => new Date(time * 1000).toISOString().slice(0, 10);

/** Age fields of a row. `until` is when the listing was removed, or now. */
export const ageFields = (published, until) =>
    published
        ? {
              publishedAt: isoDate(published.time),
              daysOnMarket: Math.max(0, Math.floor((until - published.time) / DAY)),
              daysOnMarketApproximate: published.approximate,
          }
        : {};

/** What a search result card says about a listing, in the names of the output fields. */
export const readCard = (item) => {
    const texts = (item.attributes ?? []).map(({ value }) => value ?? '');
    const [, zipCode, city] = item.address?.line?.match(/(?:^|, )(\d{4,5}) ([^,]+)/) ?? [];
    const type = item.realEstateType?.toLowerCase() ?? '';
    let operation;
    if (/buy|auction|investment/.test(type)) operation = 'sale';
    else if (/rent/.test(type)) operation = 'rent';
    return {
        // The warm rent for rentals, so it is only ever compared with an earlier card
        listPrice: parsePrice(texts.find((text) => text.includes('€'))),
        title: item.title,
        operation,
        propertyCategory: toCategory(type),
        // German postal codes have five digits, Austrian ones four
        countryCode: zipCode && (zipCode.length === 5 ? 'DE' : 'AT'),
        zipCode,
        city,
        size: parsePrice(texts.find((text) => /\d\s*m²$/.test(text) && !text.includes('€'))),
        rooms: parsePrice(texts.find((text) => /\d\s*rms?$/.test(text))),
    };
};
