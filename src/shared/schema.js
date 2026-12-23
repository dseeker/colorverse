/**
 * Shape checks for the archive's catalog.json and manifest.json (DATA-PLAN
 * decisions 4 and 8). One validator, used by the browser loader
 * (src/services/dailySet.js) and by scripts/bake-pull.js before it writes.
 * Both return { ok, errors }; errors are short readable strings.
 */
import { GROUPS, SEASONAL_GROUP } from "./bake-config.js";

export const SCHEMA_VERSION = 2;
export const CURRENT_VERSION = 1;

/**
 * Icon used for a category the model did not describe. A Font Awesome 5 solid class.
 */
export const DEFAULT_CATEGORY_ICON = "fas fa-palette";

export const CATEGORY_ICON_RE = /^fas fa-[a-z0-9-]+$/;

const ALL_GROUP_KEYS = [...GROUPS, SEASONAL_GROUP].map(g => g.key);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["ok", "absent", "pending"];
const SOURCES = ["model", "fallback"];

// --- isPlainObject start ---
function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
// --- isPlainObject end ---

// --- checkVersion start ---
function checkVersion(obj, errors, accepted = [SCHEMA_VERSION]) {
  if (!isPlainObject(obj)) {
    errors.push("not an object");
    return false;
  }
  if (!accepted.includes(obj.schemaVersion)) {
    errors.push(
      `schemaVersion ${JSON.stringify(obj.schemaVersion)} is not ${accepted.join(" or ")}`
    );
    return false;
  }
  return true;
}
// --- checkVersion end ---

// --- validateCatalogEntry start ---
function validateCatalogEntry(entry, where, errors) {
  if (!isPlainObject(entry)) {
    errors.push(`${where} is not an object`);
    return;
  }
  if (typeof entry.title !== "string" || entry.title.length < 2 || entry.title.length > 60) {
    errors.push(`${where}.title must be a string of 2 to 60 characters`);
  }
  if (typeof entry.description !== "string") {
    errors.push(`${where}.description must be a string`);
  }
  if (
    entry.keywords !== undefined &&
    (!Array.isArray(entry.keywords) || entry.keywords.some(word => typeof word !== "string"))
  ) {
    errors.push(`${where}.keywords must be an array of strings`);
  }
  if (entry.source !== undefined && !SOURCES.includes(entry.source)) {
    errors.push(`${where}.source must be "model" or "fallback"`);
  }
}
// --- validateCatalogEntry end ---

// --- validateCategory start ---
function validateCategory(entry, where, errors) {
  if (!isPlainObject(entry)) {
    errors.push(`${where} is not an object`);
    return;
  }
  for (const field of ["key", "title", "description"]) {
    if (typeof entry[field] !== "string" || entry[field].length === 0) {
      errors.push(`${where}.${field} must be a non-empty string`);
    }
  }
  if (typeof entry.group !== "string" || !ALL_GROUP_KEYS.includes(entry.group)) {
    errors.push(`${where}.group must be a known group key`);
  }
  if (
    !Array.isArray(entry.keywords) ||
    entry.keywords.length < 1 ||
    entry.keywords.length > 6 ||
    entry.keywords.some(word => typeof word !== "string")
  ) {
    errors.push(`${where}.keywords must be an array of 1 to 6 strings`);
  }
  if (typeof entry.icon !== "string" || !CATEGORY_ICON_RE.test(entry.icon)) {
    errors.push(`${where}.icon must look like "fas fa-name"`);
  }
  if (!Number.isInteger(entry.order)) {
    errors.push(`${where}.order must be an integer`);
  }
  if (typeof entry.featured !== "boolean") {
    errors.push(`${where}.featured must be a boolean`);
  }
  if (entry.source !== undefined && !SOURCES.includes(entry.source)) {
    errors.push(`${where}.source must be "model" or "fallback"`);
  }
}
// --- validateCategory end ---

// --- validateCatalog start ---
export function validateCatalog(obj) {
  const errors = [];
  if (!checkVersion(obj, errors)) {
    return { ok: false, errors };
  }
  if (!Array.isArray(obj.categories)) {
    errors.push("categories must be an array");
    return { ok: false, errors };
  }
  obj.categories.forEach((entry, index) => validateCategory(entry, `categories[${index}]`, errors));
  if (!isPlainObject(obj.groups)) {
    errors.push("groups must be an object");
    return { ok: false, errors };
  }
  for (const [group, subjects] of Object.entries(obj.groups)) {
    if (!isPlainObject(subjects)) {
      errors.push(`groups.${group} must be an object`);
      continue;
    }
    for (const [id, entry] of Object.entries(subjects)) {
      validateCatalogEntry(entry, `groups.${group}.${id}`, errors);
    }
  }
  return { ok: errors.length === 0, errors };
}
// --- validateCatalog end ---

// --- validateCurrent start ---
// The rolling index current.json: `version` 1, a latestDate, `images` an object. The
// rows of `images` are not checked one by one; the site model skips a row that is
// malformed. `text`, when present, must be an object.
export function validateCurrent(obj) {
  const errors = [];
  if (!isPlainObject(obj)) {
    return { ok: false, errors: ["not an object"] };
  }
  if (obj.version !== CURRENT_VERSION) {
    errors.push(`version ${JSON.stringify(obj.version)} is not ${CURRENT_VERSION}`);
  }
  if (typeof obj.latestDate !== "string" || !DATE_RE.test(obj.latestDate)) {
    errors.push("latestDate must match YYYY-MM-DD");
  }
  if (!isPlainObject(obj.images)) {
    errors.push("images must be an object");
  }
  if (obj.text !== undefined && !isPlainObject(obj.text)) {
    errors.push("text must be an object");
  }
  return { ok: errors.length === 0, errors };
}
// --- validateCurrent end ---

// --- validateManifest start ---
export function validateManifest(obj) {
  const errors = [];
  if (!checkVersion(obj, errors, [1, SCHEMA_VERSION])) {
    return { ok: false, errors };
  }
  if (typeof obj.date !== "string" || !DATE_RE.test(obj.date)) {
    errors.push("date must match YYYY-MM-DD");
  }
  if (!Array.isArray(obj.slots)) {
    errors.push("slots must be an array");
    return { ok: false, errors };
  }
  obj.slots.forEach((row, index) => {
    const where = `slots[${index}]`;
    if (!isPlainObject(row)) {
      errors.push(`${where} is not an object`);
      return;
    }
    for (const field of ["key", "group", "subjectId", "style"]) {
      if (typeof row[field] !== "string") {
        errors.push(`${where}.${field} must be a string`);
      }
    }
    if (!STATUSES.includes(row.status)) {
      errors.push(`${where}.status must be ok, absent or pending`);
    }
    if (row.file !== null && typeof row.file !== "string") {
      errors.push(`${where}.file must be a string or null`);
    }
  });
  return { ok: errors.length === 0, errors };
}
// --- validateManifest end ---
