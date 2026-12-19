/**
 * Fallback ladder for a missing slot (prebake-plan-v4 section 9). Pure: the
 * caller passes the day manifests it has already loaded, newest first.
 *
 *   L1  exact image for this day, subject and style
 *   L2  same subject, another style that exists today (classic first)
 *   L3  same subject and style from the nearest earlier day
 *   L4  another subject from the same group today (classic first)
 *   L5  the group placeholder shipped with the site
 *
 * A locked style (not in the free set) never walks the ladder: it is shown as
 * the lock card by the caller.
 */
import { COLORING_STYLES } from "./prompts.js";

/**
 * One manifest slot lookup. Returns the slot row or null.
 */
// --- findSlot start ---
export function findSlot(manifest, groupKey, subjectId, style) {
  if (!manifest || !Array.isArray(manifest.slots)) {
    return null;
  }
  const key = `${groupKey}/${subjectId}__${style === "" ? "classic" : style}`;
  const row = manifest.slots.find(s => s.key === key);
  return row && row.status === "ok" ? row : null;
}
// --- findSlot end ---

/**
 * Build the public URL of a baked image from its day base URL and file path.
 */
// --- slotUrl start ---
export function slotUrl(day, row) {
  // A rolling row (from current.json) carries its own absolute url.
  return typeof row.url === "string" ? row.url : `${day.base}/${day.date}/${row.file}`;
}
// --- slotUrl end ---

// --- thumbUrlOf start ---
// The listing thumbnail of a row: its own thumbUrl (current.json) or its thumb file in the
// day folder. Null for a day baked before thumbnails; the caller then uses the full url.
export function thumbUrlOf(day, row) {
  if (typeof row.thumbUrl === "string") {
    return row.thumbUrl;
  }
  return typeof row.thumb === "string" ? `${day.base}/${day.date}/${row.thumb}` : null;
}
// --- thumbUrlOf end ---

/**
 * Resolve the image to show. `days` is newest first; each has
 * { date, base, manifest } where manifest is the parsed manifest.json.
 * `placeholders` maps group key to a URL. `siblings` maps group key to an
 * ordered list of subject ids present in today's catalog.
 */
// --- resolveSlot start ---
export function resolveSlot({
  days,
  groupKey,
  subjectId,
  style,
  siblings = [],
  placeholders = {},
}) {
  const today = days[0];
  const exact = today && findSlot(today.manifest, groupKey, subjectId, style);
  if (exact) {
    return {
      level: 1,
      url: slotUrl(today, exact),
      thumbUrl: thumbUrlOf(today, exact),
      tag: null,
      day: today.date,
      date: exact.date ?? null,
    };
  }

  const otherStyle = today && otherStyleFor(today.manifest, groupKey, subjectId, style);
  if (otherStyle) {
    return {
      level: 2,
      url: slotUrl(today, otherStyle),
      thumbUrl: thumbUrlOf(today, otherStyle),
      tag: `Shown in ${styleDisplayName(otherStyle.style ?? otherStyle.key.split("__").pop())}`,
      day: today.date,
      date: otherStyle.date ?? null,
      style: otherStyle.style,
    };
  }

  for (const day of days.slice(1)) {
    const row = findSlot(day.manifest, groupKey, subjectId, style);
    if (row) {
      return {
        level: 3,
        url: slotUrl(day, row),
        thumbUrl: thumbUrlOf(day, row),
        tag: `From ${formatDay(day.date)}'s set`,
        day: day.date,
      };
    }
  }

  for (const other of siblings) {
    if (other === subjectId) {
      continue;
    }
    const row = today && findSlot(today.manifest, groupKey, other, "");
    if (row) {
      return {
        level: 4,
        url: slotUrl(today, row),
        thumbUrl: thumbUrlOf(today, row),
        tag: "Similar page",
        day: today.date,
        subjectId: other,
      };
    }
  }

  return {
    level: 5,
    url: placeholders[groupKey] ?? null,
    thumbUrl: placeholders[groupKey] ?? null,
    tag: "Sample page",
    day: null,
  };
}
// --- resolveSlot end ---

/**
 * Display name for a style key, used in the L2 tag. "" and "classic" are Classic.
 */
// --- styleDisplayName start ---
export function styleDisplayName(style) {
  if (style === "" || style === "classic") {
    return "Classic";
  }
  return COLORING_STYLES[style]?.name ?? style;
}
// --- styleDisplayName end ---

/**
 * Another style for the same subject on the same day, classic first.
 */
// --- otherStyleFor start ---
export function otherStyleFor(manifest, groupKey, subjectId, requested) {
  const prefix = `${groupKey}/${subjectId}__`;
  const rows = (manifest?.slots ?? []).filter(s => s.key.startsWith(prefix) && s.status === "ok");
  const classic = rows.find(s => s.key === `${prefix}classic`);
  if (classic && requested !== "") {
    return classic;
  }
  return rows.find(s => s.key !== `${prefix}${requested === "" ? "classic" : requested}`) ?? null;
}
// --- otherStyleFor end ---

/**
 * "2027-01-07" -> "Jan 7", for the fallback tag.
 */
// --- formatDay start ---
export function formatDay(date) {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const [, m, d] = date.split("-").map(Number);
  return `${months[m - 1]} ${d}`;
}
// --- formatDay end ---
