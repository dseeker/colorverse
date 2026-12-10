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
import { resolveSlot } from "../shared/fallback.js";
import * as view from "../shared/archive-view.js";

// In-memory caches for the page session: one manifest per day, one index per month.
const dayCache = new Map();
const indexCache = new Map();

// Site category key -> bake group key. Categories with no entry (memes,
// spicy_bold) pick a subject from every baked group.
export const CATEGORY_GROUPS = {
  animals: "animals_pets",
  birds: "animals_pets",
  ocean: "animals_pets",
  fantasy: "fantasy_unicorns",
  mythical: "fantasy_unicorns",
  dinosaurs: "dinosaurs",
  mandalas: "mandalas_patterns",
  abstract: "mandalas_patterns",
  adult_zen: "mandalas_patterns",
  tribal_ethnic: "mandalas_patterns",
  nature: "nature_flowers",
  flowers: "nature_flowers",
  vehicles: "vehicles_machines",
  steampunk: "vehicles_machines",
  space: "space_tech",
  gaming_tech: "space_tech",
  food: "food_treats",
  architecture: "places_architecture",
  vintage_retro: "places_architecture",
  sports: "sports_music",
  music_dance: "sports_music",
  children_characters: "kids_preschool",
  holidays: "holidays_seasons",
  seasonal: "seasonal",
};

// --- utcToday start ---
export function utcToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}
// --- utcToday end ---

// --- fetchJson start ---
async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) {
    const err = new Error(`${url} HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}
// --- fetchJson end ---

// --- loadDay start ---
// manifest.json is fetched once per day and kept in memory. The catalog is optional.
export function loadDay(date) {
  if (!dayCache.has(date)) {
    const promise = Promise.all([
      fetchJson(view.manifestUrl(date)),
      fetchJson(view.catalogUrl(date)).catch(() => null),
    ]).then(([manifest, catalog]) => ({
      date,
      base: view.archiveBase(date),
      manifest,
      catalog,
    }));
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
// Today's manifest, or the newest baked day in the month's index when today is not baked yet.
export async function loadTodaySet(today = utcToday()) {
  try {
    return await loadDay(today);
  } catch (err) {
    if (err.status !== 404) {
      throw err;
    }
  }
  const index = await loadIndex(today);
  const date = view.pickDayFromIndex(index, today);
  if (!date) {
    throw new Error("no baked day in the archive yet");
  }
  return loadDay(date);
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
