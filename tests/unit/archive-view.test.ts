import { describe, it, expect } from "vitest";
import * as view from "../../src/shared/archive-view.js";

// --- row start ---
const row = (group: string, subjectId: string, style: string, status = "ok") => ({
  key: `${group}/${subjectId}__${style}`,
  group,
  subjectId,
  style,
  tier: style === "classic" ? 1 : 2,
  status,
  file: status === "ok" ? `${group}/${subjectId}__${style}.webp` : null,
});
// --- row end ---

const manifest = {
  date: "2027-01-07",
  slots: [
    row("animals_pets", "cat", "classic"),
    row("animals_pets", "cat", "kawaii"),
    row("animals_pets", "dog", "classic", "absent"),
    row("animals_pets", "dog", "whimsical", "absent"),
    row("dinosaurs", "trex", "classic"),
    row("dinosaurs", "trex", "fantasy"),
  ],
};

describe("archive URL building", () => {
  it("derives the month project from the day", () => {
    expect(view.archiveBase("2027-01-07")).toBe("https://colorverse-archive-2027-01.pages.dev");
    expect(view.archiveBase("2027-12-31")).toBe("https://colorverse-archive-2027-12.pages.dev");
  });

  it("builds index, manifest and catalog URLs under the day folder", () => {
    expect(view.archiveIndexUrl("2027-01-07")).toBe(
      "https://colorverse-archive-2027-01.pages.dev/index.json"
    );
    expect(view.manifestUrl("2027-01-07")).toBe(
      "https://colorverse-archive-2027-01.pages.dev/2027-01-07/manifest.json"
    );
    expect(view.catalogUrl("2027-01-07")).toBe(
      "https://colorverse-archive-2027-01.pages.dev/2027-01-07/catalog.json"
    );
  });

  it("rejects dates that are not real YYYY-MM-DD days", () => {
    expect(view.isDateString("2027-02-30")).toBe(false);
    expect(view.isDateString("2027-1-07")).toBe(false);
    expect(view.isDateString(null)).toBe(false);
    expect(() => view.archiveBase("07-01-2027")).toThrow();
  });
});

describe("index helpers (nearest baked day)", () => {
  const index = {
    files: [
      { path: "2027-01-05/manifest.json", bytes: 10 },
      { path: "2027-01-05/animals_pets/cat__classic.webp", bytes: 10 },
      { path: "2027-01-07/manifest.json", bytes: 10 },
      { path: "2027-01-06/manifest.json", bytes: 10 },
      { path: "2027-01-06/catalog.json", bytes: 10 },
      { path: "2027-01-09/manifest.json", bytes: 10 },
    ],
  };

  it("lists baked days newest first, from manifests only", () => {
    expect(view.daysInIndex(index)).toEqual([
      "2027-01-09",
      "2027-01-07",
      "2027-01-06",
      "2027-01-05",
    ]);
  });

  it("picks the newest baked day on or before today", () => {
    expect(view.pickDayFromIndex(index, "2027-01-08")).toBe("2027-01-07");
    expect(view.pickDayFromIndex(index, "2027-01-07")).toBe("2027-01-07");
    expect(view.pickDayFromIndex(index, "2027-01-01")).toBeNull();
  });

  it("history for the L3 rung is earlier days only, newest first, capped", () => {
    expect(view.historyDates(index, "2027-01-07")).toEqual(["2027-01-06", "2027-01-05"]);
    expect(view.historyDates(index, "2027-01-07", 1)).toEqual(["2027-01-06"]);
    expect(view.historyDates({ files: [] }, "2027-01-07")).toEqual([]);
  });
});

describe("Mixed-default resolution", () => {
  it("defaults to Mixed when nothing or junk is stored", () => {
    expect(view.resolveSelection(null)).toBe(view.MIXED);
    expect(view.resolveSelection(undefined)).toBe(view.MIXED);
    expect(view.resolveSelection("not-a-style")).toBe(view.MIXED);
    expect(view.resolveSelection("constructor")).toBe(view.MIXED);
  });

  it("keeps a valid stored style, including classic", () => {
    expect(view.resolveSelection("kawaii")).toBe("kawaii");
    expect(view.resolveSelection("")).toBe("");
    expect(view.resolveSelection(view.MIXED)).toBe(view.MIXED);
  });

  it("treats an alias as unknown and falls back to Mixed", () => {
    expect(view.isSelectableStyle("children_friendly")).toBe(false);
    expect(view.resolveSelection("children_friendly")).toBe(view.MIXED);
  });

  it("lists Mixed first and skips aliases in the selector", () => {
    const options = view.styleOptions();
    expect(options[0]).toMatchObject({ value: view.MIXED });
    expect(options.some(o => o.value === "children_friendly")).toBe(false);
    expect(options.find(o => o.value === "painted_preview")).toMatchObject({ paid: true });
    expect(options.find(o => o.value === "bold-simple")).toMatchObject({ paid: false });
  });

  it("the Mixed set is every ok slot, each in its own style, classic as empty key", () => {
    const cards = view.mixedCards(manifest);
    expect(cards).toEqual([
      { groupKey: "animals_pets", subjectId: "cat", style: "" },
      { groupKey: "animals_pets", subjectId: "cat", style: "kawaii" },
      { groupKey: "dinosaurs", subjectId: "trex", style: "" },
      { groupKey: "dinosaurs", subjectId: "trex", style: "fantasy" },
    ]);
  });

  it("cardsFor picks the Mixed set by default and one card per subject for a style", () => {
    expect(view.cardsFor(manifest, view.MIXED)).toHaveLength(4);
    const single = view.cardsFor(manifest, "kawaii");
    expect(single.map(c => `${c.groupKey}/${c.subjectId}`)).toEqual([
      "animals_pets/cat",
      "animals_pets/dog",
      "dinosaurs/trex",
    ]);
    expect(single.every(c => c.style === "kawaii")).toBe(true);
  });
});

describe("dice picks only ok slots", () => {
  it("never returns an absent slot, whatever the random value", () => {
    for (const r of [0, 0.25, 0.5, 0.999999, 1]) {
      const pick = view.pickDiceSlot(manifest, () => r);
      expect(pick?.status).toBe("ok");
    }
  });

  it("can reach every ok slot", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const pick = view.pickDiceSlot(manifest, () => i / 100);
      seen.add(pick.key);
    }
    expect([...seen].sort()).toEqual(
      manifest.slots
        .filter(s => s.status === "ok")
        .map(s => s.key)
        .sort()
    );
  });

  it("returns null when the day has no baked slots", () => {
    expect(view.pickDiceSlot({ slots: [row("a", "b", "classic", "absent")] })).toBeNull();
    expect(view.pickDiceSlot(null)).toBeNull();
  });

  it("guards a bad random value and still picks an ok slot", () => {
    expect(view.pickDiceSlot(manifest, () => Number.NaN)?.status).toBe("ok");
    expect(view.pickDiceSlot(manifest, () => 2)?.status).toBe("ok");
  });
});

describe("locked-card logic", () => {
  it("paid-only styles are always locked, regardless of position", () => {
    expect(view.cardAccess({ style: "painted_preview", position: 0 })).toEqual({
      locked: true,
      reason: "paid-only",
    });
  });

  it("free styles are open inside the free limit and locked past it", () => {
    expect(view.cardAccess({ style: "kawaii", position: 0 })).toEqual({
      locked: false,
      reason: null,
    });
    expect(view.cardAccess({ style: "kawaii", position: view.FREE_CARD_LIMIT - 1 }).locked).toBe(
      false
    );
    expect(view.cardAccess({ style: "kawaii", position: view.FREE_CARD_LIMIT })).toEqual({
      locked: true,
      reason: "free-limit",
    });
  });

  it("renders the free set plus a few teasers, and counts the rest", () => {
    const plan = view.teaserPlan({ total: 349 });
    expect(plan.shown).toBe(view.FREE_CARD_LIMIT + view.LOCKED_TEASER_COUNT);
    expect(plan.hidden).toBe(349 - plan.shown);
    expect(view.teaserPlan({ total: 3 })).toEqual({ shown: 3, hidden: 0 });
  });

  it("a paid-only selection shows only teaser cards", () => {
    expect(view.teaserPlan({ total: 108, paidOnly: true })).toEqual({
      shown: view.LOCKED_TEASER_COUNT,
      hidden: 108 - view.LOCKED_TEASER_COUNT,
    });
  });
});

describe("labels and titles", () => {
  it("uses the catalog title, else a readable form of the subject id", () => {
    const catalog = {
      groups: { animals_pets: { cat: { title: " Sleepy Cat ", description: "x" } } },
    };
    expect(view.subjectTitle(catalog, "animals_pets", "cat")).toBe("Sleepy Cat");
    expect(view.subjectTitle(catalog, "animals_pets", "owl")).toBe("Owl");
    expect(view.subjectTitle(null, "dinosaurs", "baby-dino")).toBe("Baby dino");
  });

  it("finds group titles and sibling ids, seasonal included", () => {
    expect(view.groupTitle("animals_pets")).toBe("Animals & Pets");
    expect(view.groupTitle("seasonal")).toBe("Seasonal");
    expect(view.siblingIds("seasonal")).toHaveLength(4);
    expect(view.siblingIds("nope")).toEqual([]);
  });

  it("names the lock reason", () => {
    expect(view.lockMessage("paid-only")).toBe("Paid style");
    expect(view.lockMessage("free-limit")).toBe("Free daily limit reached");
  });
});

describe("hasBakedPages", () => {
  it("is false for an empty or malformed manifest, so the old gallery stays", () => {
    expect(view.hasBakedPages({ slots: [] })).toBe(false);
    expect(view.hasBakedPages({ slots: [{ status: "absent" }] })).toBe(false);
    expect(view.hasBakedPages({})).toBe(false);
    expect(view.hasBakedPages(null)).toBe(false);
  });

  it("is true once one slot is ok", () => {
    expect(view.hasBakedPages({ slots: [{ status: "absent" }, { status: "ok" }] })).toBe(true);
  });
});

// --- titleFromSubjectId tests start ---
describe("titleFromSubjectId", () => {
  it("makes a title from the subject id", () => {
    expect(view.titleFromSubjectId("dino-volcano")).toBe("Dino Volcano");
    expect(view.titleFromSubjectId("fire-truck")).toBe("Fire Truck");
    expect(view.titleFromSubjectId("dog")).toBe("Dog");
    expect(view.titleFromSubjectId("numbers-123")).toBe("Numbers 123");
    expect(view.titleFromSubjectId("letter_a")).toBe("Letter A");
  });

  it("copes with empty input", () => {
    expect(view.titleFromSubjectId("")).toBe("");
    expect(view.titleFromSubjectId(undefined)).toBe("");
  });
});
// --- titleFromSubjectId tests end ---
