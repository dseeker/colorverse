/**
 * The only data source of the page (DATA-PLAN, owner rule 2026-12-11). Loads the
 * newest valid baked day from the monthly Cloudflare Pages archive: its
 * catalog.json (categories, titles, descriptions, keywords, icons) and its
 * manifest.json (images). When the month's rolling current.json is valid, the
 * images come from it instead (the newest image of every subject and style across
 * all days); otherwise the day's manifest is used. There is no UI here: src/app.js builds its site data
 * with buildSiteData() from the loaded day and asks this module for an image URL
 * and a per-item style. The rules are pure and tested in src/shared/archive-view.js
 * and src/shared/site-model.js; the fallback ladder is in src/shared/fallback.js.
 *
 * Nothing here calls a paid API. If the archive has no valid day, the page shows
 * its empty state.
 */
import { resolveSlot, styleDisplayName } from "../shared/fallback.js";
import * as view from "../shared/archive-view.js";
import { buildSiteData, rollingManifest } from "../shared/site-model.js";
import { validateCatalog, validateCurrent, validateManifest } from "../shared/schema.js";

export {
  buildSiteData,
  itemTitle,
  itemDescription,
  itemKeywords,
  orderedCategoryKeys,
  featuredCategoryKeys,
  categoryIcon,
  searchTermsFromCategories,
} from "../shared/site-model.js";

// In-memory caches for the page session: one manifest per day, one index per month.
const dayCache = new Map();
const indexCache = new Map();
const currentCache = new Map();

// --- utcToday start ---
export function utcToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}
// --- utcToday end ---

// --- fetchJson start ---
async function fetchJson(url, retry = true) {
  // no-cache: revalidate with the server, so a copy cached before a new day was published is not reused.
  let res;
  try {
    res = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(5000) });
  } catch (err) {
    if (retry) {
      return fetchJson(url, false);
    }
    throw err;
  }
  if (res.status >= 500 && retry) {
    return fetchJson(url, false);
  }
  if (!res.ok) {
    const err = new Error(`${url} HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}
// --- fetchJson end ---

// --- warnOnce start ---
const warned = new Set();
function warnOnce(message) {
  if (!warned.has(message)) {
    warned.add(message);
    console.warn(message);
  }
}
// --- warnOnce end ---

// --- loadDay start ---
// manifest.json and catalog.json are fetched once per day and kept in memory. A
// manifest that fails validation (or has an unknown schemaVersion) makes the day
// unavailable (error with status 0); a catalog that is missing or fails validation
// is null, so the day can still serve images (the L3 history rung) but is not a
// valid day for the page (see isUsableDay).
export function loadDay(date) {
  if (!dayCache.has(date)) {
    const promise = Promise.all([
      fetchJson(view.manifestUrl(date)),
      fetchJson(view.catalogUrl(date)).catch(() => null),
    ]).then(([manifest, rawCatalog]) => {
      const manifestCheck = validateManifest(manifest);
      if (!manifestCheck.ok) {
        warnOnce(`[archive] ${date} manifest rejected: ${manifestCheck.errors[0]}`);
        const err = new Error(`${date} manifest invalid: ${manifestCheck.errors[0]}`);
        err.status = 0;
        throw err;
      }
      let catalog = rawCatalog;
      if (catalog !== null) {
        const catalogCheck = validateCatalog(catalog);
        if (!catalogCheck.ok) {
          warnOnce(`[archive] ${date} catalog rejected: ${catalogCheck.errors[0]}`);
          catalog = null;
        }
      }
      return { date, base: view.archiveBase(date), manifest, catalog };
    });
    promise.catch(() => dayCache.delete(date));
    dayCache.set(date, promise);
  }
  return dayCache.get(date);
}
// --- loadDay end ---

// --- loadIndex start ---
export function loadIndex(date) {
  const month = view.monthOf(date);
  if (!indexCache.has(month)) {
    const promise = fetchJson(view.archiveIndexUrl(date));
    promise.catch(() => indexCache.delete(month));
    indexCache.set(month, promise);
  }
  return indexCache.get(month);
}
// --- loadIndex end ---

// --- loadCurrent start ---
// current.json of the month of `date`, or null when it is missing or invalid (the page
// then uses the day's manifest). One fetch per month and page session.
export function loadCurrent(date) {
  const month = view.monthOf(date);
  if (!currentCache.has(month)) {
    const promise = fetchJson(view.currentUrl(date))
      .then(raw => {
        const check = validateCurrent(raw);
        if (!check.ok) {
          warnOnce(`[archive] ${month} current.json rejected: ${check.errors[0]}`);
          return null;
        }
        return raw;
      })
      .catch(() => null);
    currentCache.set(month, promise);
  }
  return currentCache.get(month);
}
// --- loadCurrent end ---

// --- withCurrent start ---
// The day with its images taken from current.json: the manifest is rebuilt from the
// rolling rows, and `current` (latestDate, text) rides along. Returns the day itself
// when there is no current.json.
export function withCurrent(day, current) {
  if (!day || !current) {
    return day;
  }
  return { ...day, manifest: rollingManifest(current), current };
}
// --- withCurrent end ---

// --- isUsableDay start ---
// A valid day for the page: a baked image, a catalog that passed validateCatalog
// (schemaVersion 2) and at least one category with items.
export function isUsableDay(day) {
  return Boolean(day && day.catalog && view.hasBakedPages(day.manifest) && buildSiteData(day));
}
// --- isUsableDay end ---

// --- loadTodaySet start ---
// The newest valid day in the month's index (on or before today). Going through the
// index first avoids a 404 for a day that is not baked yet. Only when the index is
// unavailable is today's day tried directly.
export async function loadTodaySet(today = utcToday()) {
  try {
    return await loadMonthSet(today);
  } catch (err) {
    // A new month has nothing until its first publish: show the previous month's newest day.
    const previous = new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00Z`) - 86400000)
      .toISOString()
      .slice(0, 10);
    try {
      return await loadMonthSet(previous);
    } catch {
      throw err;
    }
  }
}
// --- loadTodaySet end ---

// --- loadMonthSet start ---
// The newest valid day of the month of `today`.
async function loadMonthSet(today) {
  let index = null;
  try {
    index = await loadIndex(today);
  } catch {
    index = null;
  }
  if (!index) {
    const day = await loadDay(today);
    if (!isUsableDay(day)) {
      throw new Error(`${today} is not a valid day`);
    }
    return day;
  }
  // Newest first: a day whose manifest or catalog is invalid, or that has no baked
  // pages, is skipped, so an old or empty day cannot hide the newest good one.
  const candidates = view
    .daysInIndex(index)
    .filter(date => date <= today)
    .slice(0, 5);
  for (const date of candidates) {
    try {
      const day = await loadDay(date);
      if (isUsableDay(day)) {
        return day;
      }
    } catch {
      // try the next day
    }
  }
  throw new Error("no valid baked day in the archive");
}
// --- loadMonthSet end ---

// --- loadHistory start ---
// Earlier days for the L3 rung. Only fetched when today's slot is missing.
export async function loadHistory(date) {
  let index;
  try {
    index = await loadIndex(date);
  } catch {
    return [];
  }
  const settled = await Promise.allSettled(view.historyDates(index, date).map(day => loadDay(day)));
  return settled.filter(result => result.status === "fulfilled").map(result => result.value);
}
// --- loadHistory end ---

// --- hashText start ---
// djb2, the same family app.js uses for its seeds. Stable across sessions.
export function hashText(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}
// --- hashText end ---

// --- loadArchiveDay start ---
// The newest valid day, or null when the archive is unreachable or has none. Its
// images come from the month's current.json when that is valid and holds images.
export async function loadArchiveDay(today = utcToday()) {
  try {
    const day = await loadTodaySet(today);
    const rolling = withCurrent(day, await loadCurrent(day.date));
    // A current.json with no usable image cannot build a site: use the day's manifest.
    return rolling !== day && !buildSiteData(rolling) ? day : rolling;
  } catch (err) {
    console.warn(`[archive] no valid day: ${err.message}`);
    return null;
  }
}
// --- loadArchiveDay end ---

// --- slotForItem start ---
// The baked subject of an item: its group and subject id when the manifest has at
// least one ok slot for it, otherwise null (the item has no image today).
export function slotForItem(manifest, groupKey, subjectId) {
  const baked = (manifest?.slots ?? []).some(
    row => row.status === "ok" && row.group === groupKey && row.subjectId === subjectId
  );
  return baked ? { groupKey, subjectId } : null;
}
// --- slotForItem end ---

// --- bakedStyles start ---
// Free styles baked for this subject today ("" is classic). When the subject has
// none, every free style baked that day. Sorted so the pick is deterministic.
export function bakedStyles(manifest, slot) {
  const ok = (manifest?.slots ?? []).filter(row => row.status === "ok");
  const own = ok.filter(
    row => slot && row.group === slot.groupKey && row.subjectId === slot.subjectId
  );
  const rows = own.length > 0 ? own : ok;
  const styles = new Set(rows.map(view.styleKeyFromRow).filter(key => !view.isPaidOnlyStyle(key)));
  return [...styles].sort();
}
// --- bakedStyles end ---

// --- pickMixedStyle start ---
// Mixed: one style per item, from hash(day + item key). Same item and day, same style.
export function pickMixedStyle(styles, date, itemKey) {
  if (!styles || styles.length === 0) {
    return "";
  }
  return styles[hashText(`${date}|${itemKey}`) % styles.length];
}
// --- pickMixedStyle end ---

// --- resolveItemImage start ---
// Style and archive URL for one item. `selection` is view.MIXED or a style key.
// url is null when the day has no image for the item: the caller then shows its
// empty placeholder. A paid-only style is locked: no URL, nothing requested.
export function resolveItemImage({ days, groupKey, subjectId, selection }) {
  const today = days[0];
  const slot = today && groupKey ? slotForItem(today.manifest, groupKey, subjectId) : null;
  const style =
    selection === view.MIXED
      ? pickMixedStyle(bakedStyles(today?.manifest, slot), today?.date ?? utcToday(), subjectId)
      : selection;
  if (view.isPaidOnlyStyle(style)) {
    return { style, locked: true, url: null, level: null, tag: null };
  }
  if (!slot) {
    return { style, locked: false, url: null, level: null, tag: null };
  }
  const result = resolveSlot({
    days,
    groupKey: slot.groupKey,
    subjectId: slot.subjectId,
    style,
    siblings: [], // no L4: an item with no image shows the empty placeholder, not another subject
  });
  return {
    style,
    locked: false,
    url: result.url,
    thumbUrl: result.thumbUrl,
    level: result.level,
    tag: result.tag,
  };
}
// --- resolveItemImage end ---

// --- cardStyleOptions start ---
// Options of the per-card style select: the free styles held for this subject
// (baked that day, or in current.json), classic first, then the others alphabetically. Paid styles never appear.
export function cardStyleOptions(manifest, groupKey, subjectId) {
  const own = (manifest?.slots ?? []).some(
    row => row.status === "ok" && row.group === groupKey && row.subjectId === subjectId
  );
  if (!own) {
    return [];
  }
  const styles = bakedStyles(manifest, { groupKey, subjectId });
  const ordered = [
    ...styles.filter(style => style === ""),
    ...styles.filter(style => style !== ""),
  ];
  return ordered.map(value => ({ value, label: styleDisplayName(value) }));
}
// --- cardStyleOptions end ---

// --- resolveCardImage start ---
// Style and image of one archive card. `selection` is the global selector (view.MIXED
// or a style key); `override` is the style picked on this card, which wins while it
// is one of the card's options (the styles held for the subject). The image goes through resolveSlot, so the L2 tag
// and the other fallbacks still work. `selected` is the style of the image shown.
export function resolveCardImage({ days, groupKey, subjectId, selection, override }) {
  const today = days[0];
  const options = cardStyleOptions(today?.manifest, groupKey, subjectId);
  const values = options.map(option => option.value);
  let style;
  if (typeof override === "string" && values.includes(override)) {
    style = override;
  } else if (selection === view.MIXED) {
    style = pickMixedStyle(values, today?.date ?? utcToday(), subjectId);
  } else {
    style = selection;
  }
  if (view.isPaidOnlyStyle(style)) {
    return {
      style,
      selected: style,
      options,
      locked: true,
      url: null,
      level: null,
      tag: null,
      isNew: false,
    };
  }
  const result = resolveSlot({
    days,
    groupKey,
    subjectId,
    style,
    siblings: [], // no L4: an item with no image shows the empty placeholder, not another subject
  });
  let shown = style;
  if (result.level === 2) {
    shown = result.style === "classic" ? "" : result.style;
  } else if (result.level === 4) {
    shown = "";
  }
  return {
    style,
    selected: values.includes(shown) ? shown : style,
    options,
    locked: false,
    url: result.url,
    thumbUrl: result.thumbUrl,
    level: result.level,
    tag: result.tag,
    date: result.date ?? null,
    isNew: isNewToday(today, result.date),
  };
}
// --- resolveCardImage end ---

// --- isNewToday start ---
// "New today": the image was baked on the latest day of current.json. Never true
// without current.json.
export function isNewToday(day, imageDate) {
  const latest = day?.current?.latestDate;
  return Boolean(latest && imageDate && imageDate === latest);
}
// --- isNewToday end ---

// --- todayStyleCount start ---
// How many images of a group were baked on the latest day (rows of current.json
// `images` whose date is latestDate). 0 without current.json.
export function todayStyleCount(day, groupKey) {
  const latest = day?.current?.latestDate;
  if (!latest) {
    return 0;
  }
  return Object.values(day.current.images ?? {}).filter(
    image => image?.group === groupKey && image.date === latest
  ).length;
}
// --- todayStyleCount end ---
