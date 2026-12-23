/**
 * Pure helpers for the daily bake (prebake-plan-v4 sections 3, 7, 8).
 * No network, no filesystem: everything here is unit-tested.
 */
import { COLORING_STYLES } from "./prompts.js";
import {
  GROUPS,
  SEASONAL_GROUP,
  NEURONS_PER_IMAGE,
  TEXT_CAP_NEURONS,
  USABLE_NEURONS,
  TEXT_VOICES,
  TEXT_TITLE_PATTERNS,
  fnv1a,
  TEXT_CALL_NEURONS,
  textGroupForDay,
} from "./bake-config.js";
import { CATEGORY_ICON_RE, DEFAULT_CATEGORY_ICON } from "./schema.js";

const ALL_GROUPS = [...GROUPS, SEASONAL_GROUP];

/**
 * Neuron ledger for the day. Every call is charged before it is made; a call is
 * refused when it would cross the usable line (9,500 by default). A call that
 * fails with a quota or capacity error is refunded with `refund`.
 */
// --- createBudget start ---
export function createBudget({
  usable = USABLE_NEURONS,
  perImage = NEURONS_PER_IMAGE,
  initialSpent = 0,
} = {}) {
  let spent = initialSpent;
  return {
    usable,
    perImage,
    get spent() {
      return spent;
    },
    // --- canSpendImage start ---
    canSpendImage() {
      return spent + perImage <= usable;
    },
    // --- canSpendImage end ---
    // --- spend start ---
    spend(neurons) {
      spent += neurons;
      return spent;
    },
    // --- spend end ---
    // --- refund start ---
    refund(neurons) {
      spent = Math.max(0, spent - neurons);
      return spent;
    },
    // --- refund end ---
  };
}
// --- createBudget end ---

/**
 * Tier-ordered call sequence: all classics first, then first extras, and so on.
 * Within a tier the planner's sequence number keeps the order stable.
 */
// --- orderSlots start ---
export function orderSlots(slots) {
  return [...slots].sort((a, b) => a.tier - b.tier || a.seq - b.seq);
}
// --- orderSlots end ---

/**
 * Attempts allowed per tier: classic 3, first and second extra 2, third extra 1
 * (plan section 3).
 */
// --- maxAttemptsForTier start ---
export function maxAttemptsForTier(tier) {
  if (tier === 1) {
    return 3;
  }
  if (tier <= 3) {
    return 2;
  }
  return 1;
}
// --- maxAttemptsForTier end ---

/**
 * Subject lookup across the 12 groups and the seasonal group.
 */
// --- findSubject start ---
export function findSubject(groupKey, subjectId) {
  const group = ALL_GROUPS.find(g => g.key === groupKey);
  const subject = group?.subjects.find(s => s.id === subjectId);
  if (!subject) {
    throw new Error(`unknown subject ${groupKey}/${subjectId}`);
  }
  return subject;
}
// --- findSubject end ---

/**
 * Stable slot key used for file names and manifest rows. classic = "classic".
 */
// --- slotKey start ---
export function slotKey(slot) {
  return `${slot.group}/${slot.subjectId}__${slot.style === "" ? "classic" : slot.style}`;
}
// --- slotKey end ---

/**
 * Line-art rule carried by every baked image prompt.
 */
export const LINE_ART_RULE =
  "black and white line art, no color, no shading, no grayscale, pure outlines only";

/**
 * Shared finishing rules appended to every baked image prompt, whatever the
 * subject or style. "no captions, no text labels" (not a bare "no text") so the
 * kids subjects that ARE a letter or number still render it.
 */
export const IMAGE_PROMPT_SUFFIX =
  "complete closed outlines, every part fully drawn, white background, no border, no captions, no text labels, no watermark, no signature";

/**
 * Practical ceiling for one baked image prompt (characters). Every subject in
 * every eligible style must stay under it; a unit test enforces this.
 */
export const IMAGE_PROMPT_MAX_CHARS = 600;

/**
 * Subject-kind rules. A subject opts in with `kind: "<key>"` in bake-config.js;
 * ids containing "mandala" get the mandala rule without a `kind` field, so new
 * mandala subjects are covered automatically. An optional `detail` string on a
 * subject is appended after the kind rule for one-off guidance.
 */
export const SUBJECT_KIND_RULES = {
  figure: "whole figure with face, hair, arms and hands fully drawn",
  mandala: "radially symmetrical, concentric rings of repeating motifs around the center",
  "sand-garden": "raked sand, no water, no plants",
};

/**
 * Kind of a subject: explicit `kind` wins, otherwise inferred from the id.
 * Returns "" when no rule applies.
 */
// --- subjectKindFor start ---
export function subjectKindFor(subject) {
  if (subject.kind) {
    return subject.kind;
  }
  if (/mandala/.test(subject.id)) {
    return "mandala";
  }
  return "";
}
// --- subjectKindFor end ---

/**
 * Subject-specific guidance (kind rule, then `detail`), or "" when none.
 * Throws for an unknown explicit kind so a typo in bake-config fails tests.
 */
// --- subjectGuidanceFor start ---
export function subjectGuidanceFor(subject) {
  const kind = subjectKindFor(subject);
  const parts = [];
  if (kind) {
    const rule = SUBJECT_KIND_RULES[kind];
    if (!rule) {
      throw new Error(`unknown subject kind ${kind} for ${subject.id}`);
    }
    parts.push(rule);
  }
  if (subject.detail) {
    parts.push(subject.detail);
  }
  return parts.join(", ");
}
// --- subjectGuidanceFor end ---

/**
 * Image prompt for a slot. Built from the stable subject prompt, the subject
 * rules above and the style prompt only, never from LLM text, so the archive
 * is reproducible. Order: style, subject, subject guidance, line-art rule,
 * shared suffix.
 */
// --- imagePromptFor start ---
export function imagePromptFor(slot) {
  const subject = findSubject(slot.group, slot.subjectId);
  const stylePrompt = COLORING_STYLES[slot.style]?.prompt ?? "";
  const parts = [];
  if (stylePrompt) {
    parts.push(stylePrompt);
  }
  parts.push(`coloring page of ${subject.prompt}`);
  const guidance = subjectGuidanceFor(subject);
  if (guidance) {
    parts.push(guidance);
  }
  parts.push(LINE_ART_RULE);
  parts.push(IMAGE_PROMPT_SUFFIX);
  return parts.join(", ");
}
// --- imagePromptFor end ---

/**
 * Parse and validate one text batch from the model. Accepts a JSON object
 * {"categories": {"<group key>": {"title", "description", "keywords", "icon"}},
 * "items": {"<subjectId>": {"title", "description", "keywords"?}}}. Reasoning
 * blocks, code fences and any text around the outer braces are stripped first.
 * Results are per subject: valid items, the invalid ids with a reason, and a
 * validCount. `ok` means every expected subject is valid.
 */
// --- extractJsonText start ---
export function extractJsonText(raw) {
  let text = String(raw ?? "");
  text = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "");
  text = text.replace(/```(?:json)?/gi, "");
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first === -1 || last <= first) {
    return text.trim();
  }
  return text.slice(first, last + 1);
}
// --- extractJsonText end ---

// --- sanitizeKeywords start ---
export function sanitizeKeywords(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const out = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const word = entry.trim().toLowerCase();
    if (word.length === 0 || word.length > 30 || out.includes(word)) {
      continue;
    }
    out.push(word);
    if (out.length === 6) {
      break;
    }
  }
  return out;
}
// --- sanitizeKeywords end ---

// --- titleWords start ---
function titleWords(id) {
  return String(id ?? "")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1));
}
// --- titleWords end ---

/**
 * Category used when the model gave no valid text for a group. Built only from
 * the group key and its subject ids (generation data). Icon: DEFAULT_CATEGORY_ICON.
 */
// --- fallbackCategory start ---
export function fallbackCategory(group) {
  const names = group.subjects.slice(0, 3).map(s => titleWords(s.id).join(" "));
  return {
    title: titleWords(group.key).join(" "),
    description: `Coloring pages of ${names.join(", ")}.`,
    keywords: String(group.key)
      .split(/[-_\s]+/)
      .filter(Boolean),
    icon: DEFAULT_CATEGORY_ICON,
    source: "fallback",
  };
}
// --- fallbackCategory end ---

// --- parseCategory start ---
export function parseCategory(entry, avoidTitles = []) {
  if (!entry || typeof entry !== "object") {
    return null;
  }
  const { title, description, keywords, icon } = entry;
  if (typeof title !== "string" || typeof description !== "string" || typeof icon !== "string") {
    return null;
  }
  const t = title.trim();
  const d = description.trim();
  if (t.length < 2 || t.length > 40 || d.length < 10 || d.length > 200) {
    return null;
  }
  // A category title that repeats one of yesterday's is invalid (items are not checked).
  if (avoidTitles.some(avoid => String(avoid).trim().toLowerCase() === t.toLowerCase())) {
    return null;
  }
  if (!CATEGORY_ICON_RE.test(icon.trim())) {
    return null;
  }
  if (!Array.isArray(keywords) || keywords.some(word => typeof word !== "string")) {
    return null;
  }
  const words = keywords.map(word => word.trim().toLowerCase());
  if (words.length < 2 || words.length > 5 || words.some(w => w.length === 0 || w.length > 30)) {
    return null;
  }
  return { title: t, description: d, keywords: words, icon: icon.trim(), source: "model" };
}
// --- parseCategory end ---

// --- parseCatalogBatch start ---
export function parseCatalogBatch(raw, expectedSubjectIds, expectedGroupKeys = [], options = {}) {
  const fail = reason => ({
    ok: false,
    items: {},
    categories: {},
    invalidCategories: expectedGroupKeys.map(key => ({ key, reason })),
    errors: [reason],
    invalid: expectedSubjectIds.map(id => ({ id, reason })),
    validCount: 0,
  });
  let data;
  try {
    data = JSON.parse(extractJsonText(raw));
  } catch (err) {
    return fail(`not JSON: ${err.message}`);
  }
  const items = data?.items;
  if (!items || typeof items !== "object") {
    return fail("missing items object");
  }
  const out = {};
  const invalid = [];
  for (const id of expectedSubjectIds) {
    const entry = items[id];
    if (!entry) {
      invalid.push({ id, reason: "missing" });
      continue;
    }
    if (typeof entry.title !== "string" || typeof entry.description !== "string") {
      invalid.push({ id, reason: "title or description not a string" });
      continue;
    }
    const title = entry.title.trim();
    const description = entry.description.trim();
    if (
      title.length < 2 ||
      title.length > 60 ||
      description.length < 5 ||
      description.length > 200
    ) {
      invalid.push({ id, reason: "length out of range" });
      continue;
    }
    out[id] = { title, description, keywords: sanitizeKeywords(entry.keywords), source: "model" };
  }
  const categories = {};
  const invalidCategories = [];
  for (const key of expectedGroupKeys) {
    const parsed = parseCategory(data.categories?.[key], options.avoidTitles ?? []);
    if (parsed) {
      categories[key] = parsed;
    } else {
      invalidCategories.push({ key, reason: "invalid or missing category" });
    }
  }
  return {
    ok: invalid.length === 0,
    items: out,
    categories,
    invalidCategories,
    errors: invalid.map(({ id, reason }) => `${id}: ${reason}`),
    invalid,
    validCount: expectedSubjectIds.length - invalid.length,
  };
}
// --- parseCatalogBatch end ---

/**
 * Text batches. With a day: ONE batch holding the day's group (textGroupForDay),
 * so the bake makes one text call a day. Without a day: the legacy split of the
 * 13 groups into 4 batches (seasonal rides in the last one), used by local tools.
 */
// --- textBatches start ---
export function textBatches(day) {
  if (day) {
    return [[textGroupForDay(day)]];
  }
  const batches = [];
  for (let i = 0; i < GROUPS.length; i += 3) {
    batches.push(GROUPS.slice(i, i + 3));
  }
  batches[batches.length - 1] = [...batches[batches.length - 1], SEASONAL_GROUP];
  return batches;
}
// --- textBatches end ---

/**
 * Text cost ceiling check: a batch may run only if the day's text total stays
 * under the cap (72 neurons per call, two calls a day).
 */
// --- canSpendText start ---
export function canSpendText(textSpent, estimate = TEXT_CALL_NEURONS, cap = TEXT_CAP_NEURONS) {
  return textSpent + estimate <= cap;
}
// --- canSpendText end ---

// --- textSystemPrompt start ---
export function textSystemPrompt() {
  return (
    "You write catalog entries for a children's and adult coloring-page site. " +
    'Reply with ONLY one JSON object, no other text: {"categories": {"<group key>": {"title": "...", "description": "...", "keywords": ["...", "..."], "icon": "fas fa-..."}}, "items": {"<subjectId>": {"title": "...", "description": "...", "keywords": ["...", "..."]}}}. ' +
    "Include every group key and every subjectId you are given, exactly as written. " +
    'Category title: a short name for the category, 2 to 40 characters, for example "Animals and Pets" or "Fantasy and Unicorns". ' +
    "Category description: one sentence of 10 to 25 words. " +
    "Category keywords: 2 to 5 short lowercase words. " +
    'Category icon: a Font Awesome 5 solid class of the form "fas fa-<name>", for example "fas fa-paw". ' +
    "Title: creative, evocative and specific to the subject, 2 to 6 words. " +
    'Never use generic words such as "Coloring Page" or "Sample". ' +
    'Good titles: "Brave Little Roadster", "Big Rig at Sunset Dock", "Wind-Skimming Jetliner". ' +
    "Description: one friendly sentence of 8 to 25 words that describes the picture. " +
    "Keywords: 3 to 5 lowercase single words or short phrases. " +
    "Never mention colours, art styles or drawing techniques."
  );
}
// --- textSystemPrompt end ---

/**
 * Voice and title pattern for one text batch of one day. Deterministic: the same
 * day and batch index always give the same pair (no Math.random).
 */
// --- textVariantFor start ---
export function textVariantFor(day, batchIndex) {
  return {
    voice: TEXT_VOICES[fnv1a(`voice|${day}|${batchIndex}`) % TEXT_VOICES.length],
    pattern:
      TEXT_TITLE_PATTERNS[fnv1a(`pattern|${day}|${batchIndex}`) % TEXT_TITLE_PATTERNS.length],
  };
}
// --- textVariantFor end ---

/**
 * Titles and keywords already used today (earlier batches), lowercase, distinct.
 */
// --- usedWordsFromState start ---
export function usedWordsFromState(state, limit = 80) {
  const out = [];
  const add = value => {
    const word = String(value ?? "")
      .trim()
      .toLowerCase();
    if (word && !out.includes(word)) {
      out.push(word);
    }
  };
  for (const entry of Object.values(state?.categories ?? {})) {
    add(entry.title);
    (entry.keywords ?? []).forEach(add);
  }
  for (const group of Object.values(state?.catalog ?? {})) {
    for (const entry of Object.values(group)) {
      add(entry.title);
      (entry.keywords ?? []).forEach(add);
    }
  }
  return out.slice(0, limit);
}
// --- usedWordsFromState end ---

// --- textUserPrompt start ---
export function textUserPrompt(
  groups,
  { day, batchIndex = 0, usedWords = [], avoidTitles = [] } = {}
) {
  const lines = [];
  if (day) {
    const { voice, pattern } = textVariantFor(day, batchIndex);
    lines.push(`Write every title and description in a ${voice} voice.`);
    lines.push(`Item titles follow this pattern: ${pattern}.`);
  }
  if (usedWords.length > 0) {
    lines.push(
      `Already used today, do not repeat any of these titles or keywords: ${usedWords.join(", ")}.`
    );
  }
  lines.push("Titles and keywords must not repeat within your own reply either.");
  if (avoidTitles.length > 0) {
    lines.push(`Avoid these exact category titles: ${avoidTitles.join(", ")}.`);
  }
  for (const group of groups) {
    lines.push(`Group key "${group.key}", category: ${group.title}`);
    for (const subject of group.subjects) {
      lines.push(`- subjectId "${subject.id}": ${subject.prompt}`);
    }
  }
  lines.push("Every group key above must appear in categories.");
  lines.push("Every subjectId above must appear in items.");
  return lines.join("\n");
}
// --- textUserPrompt end ---
