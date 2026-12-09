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
} from "./bake-config.js";

const ALL_GROUPS = [...GROUPS, SEASONAL_GROUP];

/**
 * Neuron ledger for the day. Every call is charged before it is made; a call is
 * refused when it would cross the usable line (9,500 by default).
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
  "complete closed outlines, every part fully drawn, plain white background, no border, no frame, no captions, no text labels, no watermark, no signature";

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
  figure: "whole figure fully drawn, complete face, hair, arms, hands and body outlines",
  mandala: "symmetrical circular mandala, concentric rings of repeating motifs around the center",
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
 * {"items": {"<subjectId>": {"title", "description"}}} optionally wrapped in a
 * code fence. Every expected subject must be present with short strings.
 */
// --- parseCatalogBatch start ---
export function parseCatalogBatch(raw, expectedSubjectIds) {
  const errors = [];
  let text = String(raw ?? "").trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) {
    text = fence[1].trim();
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return { ok: false, items: {}, errors: [`not JSON: ${err.message}`] };
  }
  const items = data?.items;
  if (!items || typeof items !== "object") {
    return { ok: false, items: {}, errors: ["missing items object"] };
  }
  const out = {};
  for (const id of expectedSubjectIds) {
    const entry = items[id];
    if (!entry || typeof entry.title !== "string" || typeof entry.description !== "string") {
      errors.push(`missing or invalid ${id}`);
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
      errors.push(`length out of range for ${id}`);
      continue;
    }
    out[id] = { title, description };
  }
  return { ok: errors.length === 0, items: out, errors };
}
// --- parseCatalogBatch end ---

/**
 * Split the 13 groups into 4 text batches of up to 3 groups (seasonal rides in
 * the last batch), matching section 7.
 */
// --- textBatches start ---
export function textBatches() {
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
 * under the cap (section 7: 86 neurons per call, 400 total).
 */
// --- canSpendText start ---
export function canSpendText(textSpent, estimate = 86, cap = TEXT_CAP_NEURONS) {
  return textSpent + estimate <= cap;
}
// --- canSpendText end ---

// --- textSystemPrompt start ---
export function textSystemPrompt() {
  return (
    "You write short catalog entries for a children's and adult coloring-page site. " +
    'Reply with ONLY a JSON object: {"items": {"<subjectId>": {"title": "...", "description": "..."}}}. ' +
    "Titles are 2 to 6 words. Descriptions are one friendly sentence of 5 to 25 words. " +
    "Never mention art styles, colours or drawing techniques."
  );
}
// --- textSystemPrompt end ---

// --- textUserPrompt start ---
export function textUserPrompt(groups) {
  const lines = [];
  for (const group of groups) {
    lines.push(`Category: ${group.title}`);
    for (const subject of group.subjects) {
      lines.push(`- subjectId "${subject.id}": ${subject.prompt}`);
    }
  }
  return lines.join("\n");
}
// --- textUserPrompt end ---
