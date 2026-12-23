/**
 * Site data adapter (DATA-PLAN, owner rule 2026-12-11). The page renders from one
 * object that is built here from one loaded archive day: the day's catalog.json
 * (schemaVersion 2: `categories` array and `groups` object) and manifest.json
 * (which subjects have an image). When the archive's rolling current.json is
 * loaded, the day carries `current` and a manifest built from it by
 * rollingManifest(): the images are the newest of every (subject, style) pair,
 * and the items of a category are the subjects that hold at least one image.
 * Nothing in this file names a category.
 *
 * Shape of the result (the shape the page already renders from):
 *   {
 *     date: "2026-12-11",
 *     categories: {                       // keyed by category key, in `order`
 *       "<key>": {
 *         key, group, title, description, keywords, icon, featured, order,
 *         archive: true,
 *         items: {                        // keyed by subjectId
 *           "<subjectId>": {
 *             title, description, keywords,
 *             archive: { groupKey, subjectId },
 *             hasImage,                   // at least one ok slot in the manifest
 *             styles,                     // style keys held for the subject, classic ("") first
 *             url,                        // classic (else first) image, null without one
 *           },
 *         },
 *       },
 *     },
 *     dailyPick: { categoryKey, itemKey } | null,
 *   }
 *
 * Pure: no DOM, no fetch, no clock.
 */
import { slotUrl } from "./fallback.js";
import { titleFromSubjectId } from "./archive-view.js";

// --- textEntries start ---
// The text entries of one subject, best first: the rolling current.json `text`
// (the newest model text carried across days), then the day's catalog entry.
function textEntries(catalog, groupKey, subjectId, text) {
  return [text?.[groupKey]?.[subjectId], catalog?.groups?.[groupKey]?.[subjectId]];
}
// --- textEntries end ---

// --- itemTitle start ---
// The model's title when the bake produced one (source "model"); otherwise a
// readable name from the subject id. Older catalogs hold cut-off fallback titles,
// which have no source and are never shown. `text` is current.json's `text`.
export function itemTitle(catalog, groupKey, subjectId, text = null) {
  for (const entry of textEntries(catalog, groupKey, subjectId, text)) {
    if (entry?.source === "model" && typeof entry.title === "string" && entry.title.trim()) {
      return entry.title.trim();
    }
  }
  return titleFromSubjectId(subjectId);
}
// --- itemTitle end ---

// --- itemDescription start ---
// The model's description when the bake produced one (source "model"), otherwise null.
export function itemDescription(catalog, groupKey, subjectId, text = null) {
  for (const entry of textEntries(catalog, groupKey, subjectId, text)) {
    if (
      entry?.source === "model" &&
      typeof entry.description === "string" &&
      entry.description.trim()
    ) {
      return entry.description.trim();
    }
  }
  return null;
}
// --- itemDescription end ---

// --- itemKeywords start ---
// The model's keywords (source "model"), otherwise [].
export function itemKeywords(catalog, groupKey, subjectId, text = null) {
  for (const entry of textEntries(catalog, groupKey, subjectId, text)) {
    if (entry?.source === "model" && Array.isArray(entry.keywords)) {
      return entry.keywords.filter(word => typeof word === "string" && word.trim());
    }
  }
  return [];
}
// --- itemKeywords end ---

// --- rollingManifest start ---
// A manifest-shaped object from current.json: one ok row per (subject, style) pair
// with its own url and date, newest first (then by key), so everything that reads a
// manifest (findSlot, the style lists, the day's pick) works on the rolling images.
// Rows that are not objects with string fields are skipped.
export function rollingManifest(current) {
  const rows = [];
  for (const [key, image] of Object.entries(current?.images ?? {})) {
    if (
      image &&
      typeof image.group === "string" &&
      typeof image.subjectId === "string" &&
      typeof image.style === "string" &&
      typeof image.url === "string" &&
      typeof image.date === "string"
    ) {
      rows.push({
        key,
        group: image.group,
        subjectId: image.subjectId,
        style: image.style,
        status: "ok",
        file: null,
        url: image.url,
        thumbUrl: image.thumbUrl ?? null,
        date: image.date,
      });
    }
  }
  rows.sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
  return { schemaVersion: 2, date: current?.latestDate ?? null, slots: rows };
}
// --- rollingManifest end ---

// --- buildItem start ---
// One item of a category. The image url is the classic slot when baked, else the
// first ok slot of the subject; `styles` lists every style held for it; an item with no ok slot has hasImage false and no url.
function buildItem(day, groupKey, subjectId, okRows) {
  const rows = okRows.filter(row => row.group === groupKey && row.subjectId === subjectId);
  const row = rows.find(candidate => candidate.style === "classic") ?? rows[0] ?? null;
  const text = day.current?.text;
  const title = itemTitle(day.catalog, groupKey, subjectId, text);
  const styles = rows.map(candidate => (candidate.style === "classic" ? "" : candidate.style));
  return {
    title,
    description:
      itemDescription(day.catalog, groupKey, subjectId, text) ?? `${title} coloring page`,
    keywords: itemKeywords(day.catalog, groupKey, subjectId, text),
    archive: { groupKey, subjectId },
    hasImage: row !== null,
    styles: [...new Set(styles)].sort((a, b) =>
      a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)
    ),
    url: row ? slotUrl(day, row) : null,
  };
}
// --- buildItem end ---

// --- buildCategoryItems start ---
// Items of one group. From a rolling current.json: the subjects that hold at least
// one image. From a single day: every subject of the day's catalog for that group
// plus every subject that has a baked slot. Items with an image come first, each
// part in subject-id order, so a category thumbnail is the first item with a picture.
function buildCategoryItems(day, groupKey, okRows) {
  const baked = okRows.filter(row => row.group === groupKey).map(row => row.subjectId);
  const ids = new Set(
    day.current ? baked : [...Object.keys(day.catalog?.groups?.[groupKey] ?? {}), ...baked]
  );
  const items = [...ids]
    .sort()
    .map(subjectId => [subjectId, buildItem(day, groupKey, subjectId, okRows)]);
  return [
    ...items.filter(([, item]) => item.hasImage),
    ...items.filter(([, item]) => !item.hasImage),
  ];
}
// --- buildCategoryItems end ---

// --- buildSiteData start ---
// The site data of one archive day, or null when the day has no catalog with a
// category that has items. `day` is { date, base, manifest, catalog } as returned
// by the loader in src/services/dailySet.js. Categories are inserted in the order of
// their `order` field (ties keep the catalog's array order); a category with no
// item is left out.
export function buildSiteData(day) {
  const entries = day?.catalog?.categories;
  if (!Array.isArray(entries)) {
    return null;
  }
  const okRows = (day.manifest?.slots ?? []).filter(row => row.status === "ok");
  const ordered = entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.order - b.entry.order || a.index - b.index);
  const categories = {};
  for (const { entry } of ordered) {
    const items = buildCategoryItems(day, entry.group, okRows);
    if (items.length === 0) {
      continue;
    }
    categories[entry.key] = {
      key: entry.key,
      group: entry.group,
      title: entry.title,
      description: entry.description,
      keywords: [...entry.keywords],
      icon: entry.icon,
      featured: entry.featured === true,
      order: entry.order,
      archive: true,
      items: Object.fromEntries(items),
    };
  }
  if (Object.keys(categories).length === 0) {
    return null;
  }
  return { date: day.date, categories, dailyPick: pickOfTheDay(categories, okRows) };
}
// --- buildSiteData end ---

// --- pickOfTheDay start ---
// The first baked slot of the day that belongs to a listed category.
function pickOfTheDay(categories, okRows) {
  for (const row of okRows) {
    const category = Object.values(categories).find(entry => entry.group === row.group);
    if (category && category.items[row.subjectId]) {
      return { categoryKey: category.key, itemKey: row.subjectId };
    }
  }
  return null;
}
// --- pickOfTheDay end ---

// --- orderedCategoryKeys start ---
// Category keys in the order of the `order` field.
export function orderedCategoryKeys(siteData) {
  return Object.entries(siteData?.categories ?? {})
    .map(([key, category], index) => ({ key, order: category.order, index }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map(entry => entry.key);
}
// --- orderedCategoryKeys end ---

// --- featuredCategoryKeys start ---
// The categories whose `featured` flag is true, in `order`.
export function featuredCategoryKeys(siteData) {
  return orderedCategoryKeys(siteData).filter(key => siteData.categories[key].featured === true);
}
// --- featuredCategoryKeys end ---

// --- categoryIcon start ---
// The category's Font Awesome class from the day, or "" when there is none.
export function categoryIcon(siteData, categoryKey) {
  return siteData?.categories?.[categoryKey]?.icon ?? "";
}
// --- categoryIcon end ---

// --- searchTermsFromCategories start ---
// "Try searching for" terms, built from the day: the first keyword of each category
// in order, then item titles until `max` terms are reached. Lowercase, no duplicates.
export function searchTermsFromCategories(categories, max = 6) {
  const entries = Object.values(categories ?? {})
    .filter(category => category && typeof category === "object")
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const terms = [];
  const add = text => {
    const term = String(text ?? "")
      .trim()
      .toLowerCase();
    if (term && terms.length < max && !terms.includes(term)) {
      terms.push(term);
    }
  };
  for (const category of entries) {
    add(category.keywords?.[0] ?? category.title);
  }
  for (const category of entries) {
    for (const item of Object.values(category.items ?? {})) {
      add(item?.title);
    }
  }
  return terms;
}
// --- searchTermsFromCategories end ---
