/**
 * Archive image source for the gallery (prebake-plan-v4 frontend). Loads the
 * newest baked day from the monthly Cloudflare Pages archive and maps a site
 * item to a baked slot. There is no UI here: src/app.js keeps the category and
 * item layout and only asks this module for an image URL and a per-item style.
 * The rules are pure and tested in src/shared/archive-view.js; the fallback
 * ladder is in src/shared/fallback.js.
 *
 * Nothing here calls a paid API. If the archive does not answer, app.js keeps
 * the existing Worker /image path.
 */
import { resolveSlot, styleDisplayName } from "../shared/fallback.js";
import * as view from "../shared/archive-view.js";
import { CATEGORIES } from "../shared/categories.js";
import { validateCatalog, validateManifest } from "../shared/schema.js";

// In-memory caches for the page session: one manifest per day, one index per month.
const dayCache = new Map();
const indexCache = new Map();

// Site category key -> bake group key, derived from src/shared/categories.js.
// Categories with no group (memes, spicy_bold) are absent and pick a subject from every baked group.
export const CATEGORY_GROUPS = Object.fromEntries(
  CATEGORIES.filter(category => category.group).map(category => [category.key, category.group])
);

// --- utcToday start ---
export function utcToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}
// --- utcToday end ---

// --- fetchJson start ---
async function fetchJson(url) {
  // no-cache: revalidate with the server, so a copy cached before a new day was published is not reused.
  const res = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(5000) });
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
// manifest.json is fetched once per day and kept in memory. The catalog is optional.
// A manifest that fails validation (or has an unknown schemaVersion) makes the day
// unavailable (error with status 0, so the fallback runs); a catalog that fails
// validation is dropped and the manifest still loads.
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

// --- loadTodaySet start ---
// The newest baked day in the month's index (on or before today). Going through the
// index first avoids a 404 for a day that is not baked yet. Only when the index is
// unavailable is today's manifest tried directly.
export async function loadTodaySet(today = utcToday()) {
  let index = null;
  try {
    index = await loadIndex(today);
  } catch {
    index = null;
  }
  if (!index) {
    return loadDay(today);
  }
  // Newest first: a day whose manifest is invalid or has no baked pages is skipped,
  // so an old or empty day cannot hide the newest good one.
  const candidates = view
    .daysInIndex(index)
    .filter(date => date <= today)
    .slice(0, 5);
  for (const date of candidates) {
    try {
      const day = await loadDay(date);
      if (view.hasBakedPages(day.manifest)) {
        return day;
      }
    } catch {
      // try the next day
    }
  }
  throw new Error("no valid baked day in the archive");
}
// --- loadTodaySet end ---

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
// The newest baked day, or null when the archive is unreachable or has no baked page.
export async function loadArchiveDay(today = utcToday()) {
  try {
    const day = await loadTodaySet(today);
    return view.hasBakedPages(day.manifest) ? day : null;
  } catch (err) {
    console.warn(`[archive] unavailable, using the Worker image path: ${err.message}`);
    return null;
  }
}
// --- loadArchiveDay end ---

// --- slotForItem start ---
// Maps a site item to a baked subject. An item whose key is a subject id uses it;
// otherwise the subject is picked from the category's group by hashing the item key.
export function slotForItem(manifest, categoryKey, itemKey) {
  const ok = (manifest?.slots ?? []).filter(row => row.status === "ok");
  const groupKey = CATEGORY_GROUPS[categoryKey];
  const pool = groupKey ? ok.filter(row => row.group === groupKey) : ok;
  const ids = [
    ...new Set((pool.length > 0 ? pool : ok).map(row => `${row.group}/${row.subjectId}`)),
  ];
  if (ids.length === 0) {
    return null;
  }
  ids.sort();
  const exact = ids.find(id => id.endsWith(`/${itemKey}`));
  const picked = exact ?? ids[hashText(`${categoryKey}/${itemKey}`) % ids.length];
  const [group, subjectId] = [
    picked.slice(0, picked.indexOf("/")),
    picked.slice(picked.indexOf("/") + 1),
  ];
  return { groupKey: group, subjectId };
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
// url is null when the archive has nothing for it (L5 with no placeholder): the
// caller then keeps the Worker path with the returned style. A paid-only style
// is locked: no URL, nothing requested.
export function resolveItemImage({ days, categoryKey, itemKey, selection }) {
  const today = days[0];
  const slot = today ? slotForItem(today.manifest, categoryKey, itemKey) : null;
  const style =
    selection === view.MIXED
      ? pickMixedStyle(bakedStyles(today?.manifest, slot), today?.date ?? utcToday(), itemKey)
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
    siblings: view.siblingIds(slot.groupKey),
  });
  return { style, locked: false, url: result.url, level: result.level, tag: result.tag };
}
// --- resolveItemImage end ---

// --- hasArchiveGroup start ---
// True when the category has a bake group. Others (memes, spicy_bold) are hidden
// from the lists while the archive is live.
export function hasArchiveGroup(categoryKey) {
  return Object.hasOwn(CATEGORY_GROUPS, categoryKey);
}
// --- hasArchiveGroup end ---

// --- archiveCategoryItems start ---
// The items of a category page in archive mode: the subjects of the category's
// group that have at least one ok slot in this day's manifest, in subject-id
// order. The routing key of an item is its subjectId. [] for an unmapped category.
export function archiveCategoryItems(manifest, categoryKey, catalog = null) {
  const groupKey = Object.hasOwn(CATEGORY_GROUPS, categoryKey)
    ? CATEGORY_GROUPS[categoryKey]
    : null;
  if (!groupKey) {
    return [];
  }
  const ids = new Set(
    (manifest?.slots ?? [])
      .filter(row => row.status === "ok" && row.group === groupKey)
      .map(row => row.subjectId)
  );
  return [...ids].sort().map(subjectId => ({
    groupKey,
    subjectId,
    title: itemTitle(catalog, groupKey, subjectId),
    description: itemDescription(catalog, groupKey, subjectId),
    keywords: itemKeywords(catalog, groupKey, subjectId),
  }));
}
// --- archiveCategoryItems end ---

// --- itemTitle start ---
// The model's title when the bake produced one (source "model"); otherwise a
// readable name from the subject id. Older catalogs hold cut-off fallback titles,
// which have no source and are never shown.
export function itemTitle(catalog, groupKey, subjectId) {
  const entry = catalog?.groups?.[groupKey]?.[subjectId];
  if (entry?.source === "model" && typeof entry.title === "string" && entry.title.trim()) {
    return entry.title.trim();
  }
  return view.titleFromSubjectId(subjectId);
}
// --- itemTitle end ---

// --- itemDescription start ---
// The model's description when the bake produced one (source "model"), otherwise null.
export function itemDescription(catalog, groupKey, subjectId) {
  const entry = catalog?.groups?.[groupKey]?.[subjectId];
  if (
    entry?.source === "model" &&
    typeof entry.description === "string" &&
    entry.description.trim()
  ) {
    return entry.description.trim();
  }
  return null;
}
// --- itemDescription end ---

// --- itemKeywords start ---
// The model's keywords (source "model"), otherwise [].
export function itemKeywords(catalog, groupKey, subjectId) {
  const entry = catalog?.groups?.[groupKey]?.[subjectId];
  if (entry?.source === "model" && Array.isArray(entry.keywords)) {
    return entry.keywords.filter(word => typeof word === "string" && word.trim());
  }
  return [];
}
// --- itemKeywords end ---

// --- cardStyleOptions start ---
// Options of the per-card style select: the free styles baked for this subject
// that day, classic first, then the others alphabetically. Paid styles never appear.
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
// is one of the card's options. The image goes through resolveSlot, so the L2 tag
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
    return { style, selected: style, options, locked: true, url: null, level: null, tag: null };
  }
  const result = resolveSlot({
    days,
    groupKey,
    subjectId,
    style,
    siblings: view.siblingIds(groupKey),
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
    level: result.level,
    tag: result.tag,
  };
}
// --- resolveCardImage end ---
