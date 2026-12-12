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
  parseCategory,
  fallbackCategory,
  textVariantFor,
  textSystemPrompt,
  textUserPrompt,
  usedWordsFromState,
  textBatches,
  canSpendText,
  LINE_ART_RULE,
  IMAGE_PROMPT_SUFFIX,
  IMAGE_PROMPT_MAX_CHARS,
  SUBJECT_KIND_RULES,
  subjectKindFor,
  subjectGuidanceFor,
} from "../../src/shared/bake-core.js";
import {
  planDay,
  allStyleKeysFor,
  GROUPS,
  SEASONAL_GROUP,
  TEXT_VOICES,
  TEXT_TITLE_PATTERNS,
} from "../../src/shared/bake-config.js";

describe("createBudget (V10 guard)", () => {
  it("refuses an image that would cross the 9,500 line", () => {
    const budget = createBudget({ initialSpent: 9500 - 104 });
    expect(budget.canSpendImage()).toBe(true);
    budget.spend(104);
    expect(budget.canSpendImage()).toBe(false);
  });

  it("refunds a charge and never goes below zero", () => {
    const budget = createBudget({ initialSpent: 200 });
    expect(budget.refund(104)).toBe(96);
    expect(budget.refund(500)).toBe(0);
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
      `coloring page of a cat sitting with a curled tail, ${LINE_ART_RULE}, ${IMAGE_PROMPT_SUFFIX}`
    );
    const kawaii = imagePromptFor({ group: "animals_pets", subjectId: "cat", style: "kawaii" });
    expect(kawaii).toBe(
      `${COLORING_STYLES.kawaii.prompt}, coloring page of a cat sitting with a curled tail, ${LINE_ART_RULE}, ${IMAGE_PROMPT_SUFFIX}`
    );
  });

  it("image prompt never contains LLM text (only stable subject prompts)", () => {
    const prompt = imagePromptFor({ group: "dinosaurs", subjectId: "trex", style: "geometric" });
    expect(prompt).toContain("a T-rex standing tall");
  });
});

const ALL_GROUPS = [...GROUPS, SEASONAL_GROUP];
// --- everyEligiblePrompt start ---
function everyEligiblePrompt() {
  const out: { key: string; prompt: string }[] = [];
  for (const group of ALL_GROUPS) {
    for (const subject of group.subjects) {
      for (const style of ["", ...allStyleKeysFor(group)]) {
        const slot = { group: group.key, subjectId: subject.id, style };
        out.push({ key: slotKey(slot), prompt: imagePromptFor(slot) });
      }
    }
  }
  return out;
}
// --- everyEligiblePrompt end ---

describe("image prompt rules (shared suffix and subject kinds)", () => {
  const all = everyEligiblePrompt();

  it("the shared suffix asks for closed outlines, white background and no border, text or marks", () => {
    for (const phrase of [
      "complete closed outlines",
      "every part fully drawn",
      "white background",
      "no border",
      "no captions",
      "no text labels",
      "no watermark",
      "no signature",
    ]) {
      expect(IMAGE_PROMPT_SUFFIX).toContain(phrase);
    }
  });

  it("every subject in every eligible style ends with the line-art rule and the shared suffix", () => {
    expect(all.length).toBeGreaterThan(100);
    for (const { prompt } of all) {
      expect(prompt.endsWith(`${LINE_ART_RULE}, ${IMAGE_PROMPT_SUFFIX}`)).toBe(true);
    }
  });

  it("every planned slot prompt carries the shared suffix", () => {
    for (const slot of planDay("2027-01-01")) {
      expect(imagePromptFor(slot)).toContain(IMAGE_PROMPT_SUFFIX);
    }
  });

  it(`every prompt stays under ${IMAGE_PROMPT_MAX_CHARS} characters`, () => {
    expect(IMAGE_PROMPT_MAX_CHARS).toBe(600);
    const over = all.filter(p => p.prompt.length >= IMAGE_PROMPT_MAX_CHARS).map(p => p.key);
    expect(over).toEqual([]);
  });

  it("the mermaid gets the figure rule (face, hair and limbs fully drawn)", () => {
    const prompt = imagePromptFor({ group: "fantasy_unicorns", subjectId: "mermaid", style: "" });
    expect(prompt).toContain(SUBJECT_KIND_RULES.figure);
    expect(prompt).toMatch(/face/);
    expect(prompt).toMatch(/hair/);
    expect(prompt).toMatch(/arms and hands fully drawn/);
  });

  it("the sun mandala gets concentric rings and symmetry", () => {
    const prompt = imagePromptFor({
      group: "mandalas_patterns",
      subjectId: "sun-mandala",
      style: "geometric",
    });
    expect(prompt).toContain(SUBJECT_KIND_RULES.mandala);
    expect(prompt).toMatch(/concentric rings/);
    expect(prompt).toMatch(/symmetrical/);
  });

  it("every mandala id gets the mandala rule without a kind field", () => {
    for (const group of ALL_GROUPS) {
      for (const subject of group.subjects.filter(s => s.id.includes("mandala"))) {
        expect(subjectKindFor(subject)).toBe("mandala");
      }
    }
    expect(subjectKindFor({ id: "moon-mandala", prompt: "x" })).toBe("mandala");
  });

  it("the zen garden gets raked sand, no water, no plants", () => {
    const prompt = imagePromptFor({
      group: "mandalas_patterns",
      subjectId: "zen-garden",
      style: "",
    });
    expect(prompt).toContain("raked sand, no water, no plants");
  });

  it("subjects with no kind get no extra guidance", () => {
    expect(subjectGuidanceFor({ id: "cat", prompt: "a cat" })).toBe("");
  });

  it("appends an optional detail after the kind rule", () => {
    expect(subjectGuidanceFor({ id: "x", prompt: "x", kind: "figure", detail: "waving" })).toBe(
      `${SUBJECT_KIND_RULES.figure}, waving`
    );
    expect(subjectGuidanceFor({ id: "x", prompt: "x", detail: "waving" })).toBe("waving");
  });

  it("every kind used in bake-config is a known rule", () => {
    for (const group of ALL_GROUPS) {
      for (const subject of group.subjects) {
        expect(() => subjectGuidanceFor(subject)).not.toThrow();
      }
    }
    expect(() => subjectGuidanceFor({ id: "x", prompt: "x", kind: "nope" })).toThrow(
      /unknown subject kind/
    );
  });

  it("no subject prompt names a colour (line art only)", () => {
    for (const group of ALL_GROUPS) {
      for (const subject of group.subjects) {
        expect(subject.prompt).not.toMatch(/\b(red|blue|green|yellow|orange|purple|pink)\b/i);
      }
    }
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
    expect(long.ok).toBe(false);
    expect(long.validCount).toBe(1);
    expect(long.invalid).toEqual([{ id: "cat", reason: "length out of range" }]);
  });

  it("returns per-subject results and marks valid items as model", () => {
    const result = parseCatalogBatch(
      JSON.stringify({ items: { cat: { title: "Curious Cat", description: "A cat sits." } } }),
      ids
    );
    expect(result.ok).toBe(false);
    expect(result.validCount).toBe(1);
    expect(result.items.cat.source).toBe("model");
    expect(result.items.dog).toBeUndefined();
    expect(result.invalid).toEqual([{ id: "dog", reason: "missing" }]);
  });

  it("strips think blocks, fences and surrounding text", () => {
    const json = JSON.stringify({
      items: {
        cat: { title: "Cat", description: "A cat {here}." },
        dog: { title: "Dog", description: "A dog." },
      },
    });
    const raw = `<think>I will {plan} this</think>\nSure! Here it is:\n\`\`\`json\n${json}\n\`\`\`\nHope that helps.`;
    const result = parseCatalogBatch(raw, ids);
    expect(result.ok).toBe(true);
    expect(result.validCount).toBe(2);
  });

  it("treats keywords as optional and sanitises them", () => {
    const result = parseCatalogBatch(
      JSON.stringify({
        items: {
          cat: {
            title: "Cat",
            description: "A cat.",
            keywords: [" Whiskers ", 5, "", "x".repeat(31), "tail", "a", "b", "c", "d", "e"],
          },
          dog: { title: "Dog", description: "A dog.", keywords: "nope" },
        },
      }),
      ids
    );
    expect(result.ok).toBe(true);
    expect(result.items.cat.keywords).toEqual(["whiskers", "tail", "a", "b", "c", "d"]);
    expect(result.items.dog.keywords).toEqual([]);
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

  it("refuses a text call that would cross the cap: two calls of 72 a day", () => {
    expect(canSpendText(0)).toBe(true);
    expect(canSpendText(72)).toBe(true);
    expect(canSpendText(73)).toBe(false);
    expect(canSpendText(144)).toBe(false);
  });

  it("gives one batch holding the day's group when a day is passed", () => {
    expect(textBatches("2026-01-01")).toEqual([[GROUPS[0]]]);
    expect(textBatches("2026-01-14")).toEqual([[SEASONAL_GROUP]]);
  });
});

describe("category parsing (owner rule: categories come from the model text)", () => {
  const ids = ["cat", "dog"];
  const items = {
    cat: { title: "Curious Cat", description: "A cat sitting with a curled tail." },
    dog: { title: "Happy Dog", description: "A dog with floppy ears wagging." },
  };
  const goodCategory = {
    title: "Animals and Pets",
    description: "Friendly animals and loyal pets, ready for bright colours.",
    keywords: ["Animals", " pets "],
    icon: "fas fa-paw",
  };
  const parse = (category: unknown, options = {}) =>
    parseCatalogBatch(
      JSON.stringify({ categories: { animals_pets: category }, items }),
      ids,
      ["animals_pets"],
      options
    );

  it("accepts a valid category and trims keywords", () => {
    const result = parse(goodCategory);
    expect(result.ok).toBe(true);
    expect(result.categories.animals_pets).toEqual({
      title: "Animals and Pets",
      description: goodCategory.description,
      keywords: ["animals", "pets"],
      icon: "fas fa-paw",
      source: "model",
    });
    expect(result.invalidCategories).toEqual([]);
  });

  it("marks a category with a bad icon invalid without rejecting the batch", () => {
    const result = parse({ ...goodCategory, icon: "fa-paw" });
    expect(result.ok).toBe(true);
    expect(result.validCount).toBe(2);
    expect(result.categories.animals_pets).toBeUndefined();
    expect(result.invalidCategories).toHaveLength(1);
    expect(parseCategory({ ...goodCategory, icon: "fas fa-Paw" })).toBeNull();
  });

  it("marks missing, short or too many keywords and bad lengths invalid", () => {
    const { keywords: _k, ...noKeywords } = goodCategory;
    expect(parse(noKeywords).categories.animals_pets).toBeUndefined();
    expect(parseCategory({ ...goodCategory, keywords: ["one"] })).toBeNull();
    expect(parseCategory({ ...goodCategory, keywords: ["a", "b", "c", "d", "e", "f"] })).toBeNull();
    expect(parseCategory({ ...goodCategory, keywords: ["a", "  "] })).toBeNull();
    expect(parseCategory({ ...goodCategory, title: "x" })).toBeNull();
    expect(parseCategory({ ...goodCategory, title: "x".repeat(41) })).toBeNull();
    expect(parseCategory({ ...goodCategory, description: "Too short" })).toBeNull();
    expect(parseCategory(null)).toBeNull();
  });

  it("treats a missing categories object as invalid categories, items still count", () => {
    const result = parseCatalogBatch(JSON.stringify({ items }), ids, ["animals_pets"]);
    expect(result.ok).toBe(true);
    expect(result.categories).toEqual({});
    expect(result.invalidCategories).toHaveLength(1);
  });

  it("treats a title in the avoid list as invalid for categories only", () => {
    const avoid = { avoidTitles: ["animals and pets", "Curious Cat"] };
    const result = parse(goodCategory, avoid);
    expect(result.categories.animals_pets).toBeUndefined();
    expect(result.items.cat.title).toBe("Curious Cat");
    expect(result.ok).toBe(true);
    expect(
      parse({ ...goodCategory, title: "Pets and Friends" }, avoid).categories.animals_pets
    ).toBeDefined();
  });
});

describe("fallbackCategory", () => {
  it("humanizes the key, lists three subjects and uses the default icon", () => {
    const group = GROUPS.find(g => g.key === "animals_pets")!;
    const fb = fallbackCategory(group);
    expect(fb.title).toBe("Animals Pets");
    expect(fb.keywords).toEqual(["animals", "pets"]);
    expect(fb.icon).toBe("fas fa-palette");
    expect(fb.source).toBe("fallback");
    const names = group.subjects.slice(0, 3).map(s =>
      s.id
        .split(/[-_]+/)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
    );
    expect(fb.description).toBe(`Coloring pages of ${names.join(", ")}.`);
  });
});

describe("daily text variability", () => {
  const batch = textBatches()[0];

  it("gives the same prompt for the same day", () => {
    const opts = { day: "2026-12-09", batchIndex: 0, usedWords: ["fox"], avoidTitles: ["Pets"] };
    expect(textUserPrompt(batch, opts)).toBe(textUserPrompt(batch, { ...opts }));
    expect(textVariantFor("2026-12-09", 2)).toEqual(textVariantFor("2026-12-09", 2));
  });

  it("varies voice or pattern across days", () => {
    const seen = new Set<string>();
    for (let d = 1; d <= 30; d += 1) {
      const v = textVariantFor(`2026-12-${String(d).padStart(2, "0")}`, 0);
      expect(TEXT_VOICES).toContain(v.voice);
      expect(TEXT_TITLE_PATTERNS).toContain(v.pattern);
      seen.add(`${v.voice}|${v.pattern}`);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it("puts voice, pattern, used words and avoid titles in the prompt", () => {
    const day = "2026-12-09";
    const { voice, pattern } = textVariantFor(day, 1);
    const prompt = textUserPrompt(batch, {
      day,
      batchIndex: 1,
      usedWords: ["sleepy fox", "paws"],
      avoidTitles: ["Animals and Pets"],
    });
    expect(prompt).toContain(`${voice} voice`);
    expect(prompt).toContain(pattern);
    expect(prompt).toContain("sleepy fox, paws");
    expect(prompt).toContain("Avoid these exact category titles: Animals and Pets.");
    expect(textUserPrompt(batch, { day })).not.toContain("Avoid these exact");
    expect(textUserPrompt(batch, { day })).not.toContain("Already used today");
  });

  it("collects used titles and keywords from the state", () => {
    const words = usedWordsFromState({
      categories: { a: { title: "Big Zoo", keywords: ["zoo", "Animals"] } },
      catalog: { a: { x: { title: "Red Fox", keywords: ["fox", "zoo"] } } },
    });
    expect(words).toEqual(["big zoo", "zoo", "animals", "red fox", "fox"]);
  });

  it("asks for categories in the system prompt", () => {
    const text = textSystemPrompt();
    expect(text).toContain('"categories"');
    expect(text).toContain("2 to 40 characters");
    expect(text).toContain("fas fa-");
    expect(textUserPrompt(batch)).toContain(`Group key "${batch[0].key}"`);
  });
});
