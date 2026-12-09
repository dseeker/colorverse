import { describe, it, expect } from "vitest";
import { COLORING_STYLES } from "../../src/shared/prompts.js";
import {
  createBudget,
  orderSlots,
  maxAttemptsForTier,
  findSubject,
  slotKey,
  imagePromptFor,
  parseCatalogBatch,
  textBatches,
  canSpendText,
} from "../../scripts/lib/bake-core.js";
import { planDay, GROUPS, SEASONAL_GROUP } from "../../src/shared/bake-config.js";

describe("createBudget (V10 guard)", () => {
  it("refuses an image that would cross the 9,500 line", () => {
    const budget = createBudget({ initialSpent: 9500 - 26.05 });
    expect(budget.canSpendImage()).toBe(true);
    budget.spend(26.05);
    expect(budget.canSpendImage()).toBe(false);
  });

  it("starts from a spent value (resume) and never goes negative", () => {
    const budget = createBudget({ initialSpent: 400 });
    expect(budget.spent).toBe(400);
    expect(budget.spend(10)).toBe(410);
  });
});

describe("orderSlots and maxAttemptsForTier (section 3)", () => {
  const planned = planDay("2027-01-01");
  const ordered = orderSlots(planned);

  it("puts every classic before any extra", () => {
    const firstExtra = ordered.findIndex(s => s.tier > 1);
    const lastClassic = ordered.map(s => s.tier).lastIndexOf(1);
    expect(lastClassic).toBeLessThan(firstExtra);
  });

  it("keeps the plan's sequence order within a tier", () => {
    const tier2 = ordered.filter(s => s.tier === 2).map(s => s.seq);
    expect([...tier2].sort((a, b) => a - b)).toEqual(tier2);
  });

  it("gives 3 attempts to classics, 2 to tiers 2 and 3, 1 to tier 4", () => {
    expect([1, 2, 3, 4].map(maxAttemptsForTier)).toEqual([3, 2, 2, 1]);
  });
});

describe("subjects and prompts", () => {
  it("finds a subject by group and id", () => {
    expect(findSubject("animals_pets", "cat").prompt).toContain("cat");
  });

  it("throws for an unknown subject", () => {
    expect(() => findSubject("animals_pets", "nope")).toThrow(/unknown subject/);
  });

  it("slotKey names classic explicitly", () => {
    expect(slotKey({ group: "animals_pets", subjectId: "cat", style: "" })).toBe(
      "animals_pets/cat__classic"
    );
    expect(slotKey({ group: "animals_pets", subjectId: "cat", style: "kawaii" })).toBe(
      "animals_pets/cat__kawaii"
    );
  });

  it("image prompt is style-free for classic and carries only the style prompt otherwise", () => {
    const classic = imagePromptFor({ group: "animals_pets", subjectId: "cat", style: "" });
    expect(classic).toBe(
      "coloring page of a cat sitting with a curled tail, black and white line art, no color, no shading, no grayscale, pure outlines only"
    );
    const kawaii = imagePromptFor({ group: "animals_pets", subjectId: "cat", style: "kawaii" });
    expect(kawaii).toBe(
      `${COLORING_STYLES.kawaii.prompt}, coloring page of a cat sitting with a curled tail, black and white line art, no color, no shading, no grayscale, pure outlines only`
    );
  });

  it("image prompt never contains LLM text (only stable subject prompts)", () => {
    const prompt = imagePromptFor({ group: "dinosaurs", subjectId: "trex", style: "geometric" });
    expect(prompt).toContain("a T-rex standing tall");
  });
});

describe("parseCatalogBatch (V7 validation)", () => {
  const ids = ["cat", "dog"];

  it("accepts a well-formed batch", () => {
    const raw = JSON.stringify({
      items: {
        cat: { title: "Curious Cat", description: "A cat sitting with a curled tail." },
        dog: { title: "Happy Dog", description: "A dog with floppy ears wagging." },
      },
    });
    const result = parseCatalogBatch(raw, ids);
    expect(result.ok).toBe(true);
    expect(result.items.cat.title).toBe("Curious Cat");
  });

  it("accepts a JSON object inside a code fence", () => {
    const raw =
      "```json\n" +
      JSON.stringify({
        items: {
          cat: { title: "Cat", description: "A cat." },
          dog: { title: "Dog", description: "A dog." },
        },
      }) +
      "\n```";
    expect(parseCatalogBatch(raw, ids).ok).toBe(true);
  });

  it("rejects non-JSON, missing subjects and bad lengths", () => {
    expect(parseCatalogBatch("hello", ids).ok).toBe(false);
    const missing = parseCatalogBatch(
      JSON.stringify({ items: { cat: { title: "Cat", description: "A cat." } } }),
      ids
    );
    expect(missing.ok).toBe(false);
    expect(missing.errors.join(" ")).toContain("dog");
    const long = parseCatalogBatch(
      JSON.stringify({
        items: {
          cat: { title: "x".repeat(90), description: "A cat." },
          dog: { title: "Dog", description: "A dog." },
        },
      }),
      ids
    );
    expect(long.errors.join(" ")).toContain("cat");
  });
});

describe("text batches and text cap (section 7)", () => {
  it("covers all 13 groups in 4 batches, seasonal last", () => {
    const batches = textBatches();
    expect(batches).toHaveLength(4);
    const keys = batches.flat().map(g => g.key);
    expect(new Set(keys).size).toBe(13);
    expect(batches[3].at(-1)).toBe(SEASONAL_GROUP);
    expect(GROUPS).toHaveLength(12);
  });

  it("refuses a text call that would cross the 400 cap", () => {
    expect(canSpendText(0)).toBe(true);
    expect(canSpendText(314)).toBe(true);
    expect(canSpendText(315)).toBe(false);
  });
});
