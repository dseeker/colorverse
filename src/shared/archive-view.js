/**
 * Pure helpers for the daily set view (prebake-plan-v4, frontend steps 9-11).
 * No DOM, no fetch, no clock: everything here is unit-tested. The browser glue
 * lives in src/services/dailySet.js.
 *
 * Archive layout (scripts/archive.js, bake.yml):
 *   <base>/index.json                      every file of the month
 *   <base>/<YYYY-MM-DD>/manifest.json      one day's slots
 *   <base>/<YYYY-MM-DD>/catalog.json       one day's titles
 *   <base>/<YYYY-MM-DD>/<group>/<subject>__<style>.webp
 * where <base> = https://colorverse-archive-<YYYY-MM>.pages.dev
 */
import { COLORING_STYLES } from "./prompts.js";
import { GROUPS, SEASONAL_GROUP } from "./bake-config.js";

export const ARCHIVE_PROJECT = "colorverse-archive";
export const ARCHIVE_DOMAIN = "pages.dev";
// Selection value for the day's mixed set (every baked slot, each in its own style).
export const MIXED = "mixed";
// Free-tier limit: cards past this position show as locked (prototype value).
export const FREE_CARD_LIMIT = 24;
// Locked teaser cards rendered after the free set, the rest are only counted.
export const LOCKED_TEASER_COUNT = 6;
// How many earlier days the L3 rung of the ladder may look back through.
export const HISTORY_DAYS = 7;
// Styles that are never free. Bake never produces them, so they are always locked.
export const PAID_ONLY_STYLES = ["painted_preview"];

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MANIFEST_PATH = /^(\d{4}-\d{2}-\d{2})\/manifest\.json$/;

// --- isDateString start ---
export function isDateString(value) {
  const match = typeof value === "string" ? DATE_PATTERN.exec(value) : null;
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}
// --- isDateString end ---

// --- monthOf start ---
export function monthOf(date) {
  if (!isDateString(date)) {
    throw new Error(`not a YYYY-MM-DD date: ${date}`);
  }
  return date.slice(0, 7);
}
// --- monthOf end ---

// --- archiveBase start ---
export function archiveBase(date) {
  return `https://${ARCHIVE_PROJECT}-${monthOf(date)}.${ARCHIVE_DOMAIN}`;
}
// --- archiveBase end ---

// --- archiveIndexUrl start ---
export function archiveIndexUrl(date) {
  return `${archiveBase(date)}/index.json`;
}
// --- archiveIndexUrl end ---

// --- manifestUrl start ---
export function manifestUrl(date) {
  return `${archiveBase(date)}/${date}/manifest.json`;
}
// --- manifestUrl end ---

// --- catalogUrl start ---
export function catalogUrl(date) {
  return `${archiveBase(date)}/${date}/catalog.json`;
}
// --- catalogUrl end ---

// --- currentUrl start ---
// The rolling index of the month: the newest image of every (subject, style) pair.
export function currentUrl(date) {
  return `${archiveBase(date)}/current.json`;
}
// --- currentUrl end ---

// --- daysInIndex start ---
// --- hasBakedPages start ---
// A manifest counts only when at least one slot is ok; an empty set is not "the archive".
export function hasBakedPages(manifest) {
  return Array.isArray(manifest?.slots) && manifest.slots.some(row => row.status === "ok");
}
// --- hasBakedPages end ---

export function daysInIndex(index) {
  const dates = new Set();
  for (const row of index?.files ?? []) {
    const match = MANIFEST_PATH.exec(row?.path ?? "");
    if (match && isDateString(match[1])) {
      dates.add(match[1]);
    }
  }
  return [...dates].sort().reverse();
}
// --- daysInIndex end ---

// --- pickDayFromIndex start ---
// Newest baked day on or before `today`, or null when the month has none yet.
export function pickDayFromIndex(index, today) {
  return daysInIndex(index).find(date => date <= today) ?? null;
}
// --- pickDayFromIndex end ---

// --- historyDates start ---
// Earlier baked days, newest first, for the L3 rung of the fallback ladder.
export function historyDates(index, date, max = HISTORY_DAYS) {
  return daysInIndex(index)
    .filter(day => day < date)
    .slice(0, max);
}
// --- historyDates end ---

// --- isPaidOnlyStyle start ---
export function isPaidOnlyStyle(key) {
  return PAID_ONLY_STYLES.includes(key);
}
// --- isPaidOnlyStyle end ---

// --- isSelectableStyle start ---
// A real style key from prompts.js that is not an alias. "" is classic.
export function isSelectableStyle(key) {
  if (typeof key !== "string" || !Object.hasOwn(COLORING_STYLES, key)) {
    return false;
  }
  return !COLORING_STYLES[key].alias;
}
// --- isSelectableStyle end ---

// --- styleLabel start ---
export function styleLabel(key) {
  return COLORING_STYLES[key]?.name ?? "Classic Style";
}
// --- styleLabel end ---

// --- styleKeyFromRow start ---
// Manifest rows spell classic as "classic"; the style keys use "".
export function styleKeyFromRow(row) {
  return row.style === "classic" ? "" : row.style;
}
// --- styleKeyFromRow end ---

// --- resolveSelection start ---
// Mixed is the default: no stored value, an unknown value, or an alias all fall back to it.
export function resolveSelection(stored) {
  if (stored === MIXED) {
    return MIXED;
  }
  if (isSelectableStyle(stored)) {
    return stored;
  }
  return MIXED;
}
// --- resolveSelection end ---

// --- styleOptions start ---
export function styleOptions() {
  const options = [{ value: MIXED, label: "Mixed (the day's set)", paid: false }];
  for (const [key, style] of Object.entries(COLORING_STYLES)) {
    if (style.alias) {
      continue;
    }
    options.push({ value: key, label: style.name, paid: isPaidOnlyStyle(key) });
  }
  return options;
}
// --- styleOptions end ---

// --- cardFromRow start ---
export function cardFromRow(row) {
  return { groupKey: row.group, subjectId: row.subjectId, style: styleKeyFromRow(row) };
}
// --- cardFromRow end ---

// --- mixedCards start ---
// The Mixed set: every baked slot of the day, each in the style it was baked in.
export function mixedCards(manifest) {
  return (manifest?.slots ?? []).filter(row => row.status === "ok").map(cardFromRow);
}
// --- mixedCards end ---

// --- subjectCards start ---
// One card per subject of the day, all in one style (the global selector).
export function subjectCards(manifest, style) {
  const seen = new Set();
  const cards = [];
  for (const row of manifest?.slots ?? []) {
    const id = `${row.group}/${row.subjectId}`;
    if (!seen.has(id)) {
      seen.add(id);
      cards.push({ groupKey: row.group, subjectId: row.subjectId, style });
    }
  }
  return cards;
}
// --- subjectCards end ---

// --- cardsFor start ---
export function cardsFor(manifest, selection) {
  return selection === MIXED ? mixedCards(manifest) : subjectCards(manifest, selection);
}
// --- cardsFor end ---

// --- cardAccess start ---
// Locked-card rule: paid-only styles are always locked; past the free limit,
// cards are locked by position. Locked cards never request an image.
export function cardAccess({ style, position, freeLimit = FREE_CARD_LIMIT }) {
  if (isPaidOnlyStyle(style)) {
    return { locked: true, reason: "paid-only" };
  }
  if (position >= freeLimit) {
    return { locked: true, reason: "free-limit" };
  }
  return { locked: false, reason: null };
}
// --- cardAccess end ---

// --- teaserPlan start ---
// How many cards to render. A paid-only selection shows only the teasers.
export function teaserPlan({
  total,
  paidOnly = false,
  freeLimit = FREE_CARD_LIMIT,
  teaserCount = LOCKED_TEASER_COUNT,
}) {
  const cap = paidOnly ? teaserCount : freeLimit + teaserCount;
  const shown = Math.min(total, cap);
  return { shown, hidden: total - shown };
}
// --- teaserPlan end ---

// --- pickDiceSlot start ---
// Random baked slot from the manifest. Only status "ok" rows can be picked.
export function pickDiceSlot(manifest, random = Math.random) {
  const ok = (manifest?.slots ?? []).filter(row => row.status === "ok");
  if (ok.length === 0) {
    return null;
  }
  const raw = Math.floor(random() * ok.length);
  const index = Number.isInteger(raw) && raw >= 0 ? Math.min(raw, ok.length - 1) : 0;
  return ok[index];
}
// --- pickDiceSlot end ---

// --- humanize start ---
export function humanize(id) {
  const text = String(id ?? "")
    .replace(/[-_]+/g, " ")
    .trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
// --- humanize end ---

// --- titleFromSubjectId start ---
// "dino-volcano" -> "Dino Volcano". The card and page title in archive mode; the
// catalog titles are never used (many are cut-off fallbacks).
export function titleFromSubjectId(subjectId) {
  return String(subjectId ?? "")
    .split(/[-_\s]+/)
    .filter(word => word !== "")
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
// --- titleFromSubjectId end ---

// --- findGroup start ---
export function findGroup(groupKey) {
  return [...GROUPS, SEASONAL_GROUP].find(group => group.key === groupKey) ?? null;
}
// --- findGroup end ---

// --- groupTitle start ---
export function groupTitle(groupKey) {
  return findGroup(groupKey)?.title ?? humanize(groupKey);
}
// --- groupTitle end ---

// --- siblingIds start ---
// Subject ids of a group, for the L4 rung ("Similar page").
export function siblingIds(groupKey) {
  return findGroup(groupKey)?.subjects.map(subject => subject.id) ?? [];
}
// --- siblingIds end ---

// --- subjectTitle start ---
// Title from the day's catalog.json, or a readable form of the subject id.
export function subjectTitle(catalog, groupKey, subjectId) {
  const entry = catalog?.groups?.[groupKey]?.[subjectId];
  if (entry && typeof entry.title === "string" && entry.title.trim() !== "") {
    return entry.title.trim();
  }
  return humanize(subjectId);
}
// --- subjectTitle end ---

// --- lockMessage start ---
export function lockMessage(reason) {
  return reason === "paid-only" ? "Paid style" : "Free daily limit reached";
}
// --- lockMessage end ---
