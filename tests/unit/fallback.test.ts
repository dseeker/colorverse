import { describe, it, expect } from "vitest";
import { resolveSlot, formatDay, findSlot, styleDisplayName } from "../../src/shared/fallback.js";

const row = (key: string, status = "ok", file = `${key}.webp`) => ({ key, status, file });

const today = {
  date: "2027-01-07",
  base: "https://archive.example",
  manifest: {
    slots: [
      row("animals_pets/cat__classic"),
      row("animals_pets/cat__kawaii"),
      row("animals_pets/dog__classic"),
      row("animals_pets/dog__whimsical", "absent"),
      row("animals_pets/owl__classic", "absent"),
    ],
  },
};

const yesterday = {
  date: "2027-01-06",
  base: "https://archive.example",
  manifest: {
    slots: [row("animals_pets/owl__classic"), row("animals_pets/owl__whimsical")],
  },
};

const days = [today, yesterday];
const siblings = ["cat", "dog", "owl"];
const placeholders = { animals_pets: "https://site.example/placeholders/animals_pets.webp" };

describe("fallback ladder (plan section 9)", () => {
  it("L1: exact image for today, no tag", () => {
    const r = resolveSlot({
      days,
      groupKey: "animals_pets",
      subjectId: "cat",
      style: "kawaii",
      siblings,
      placeholders,
    });
    expect(r.level).toBe(1);
    expect(r.tag).toBeNull();
    expect(r.url).toBe("https://archive.example/2027-01-07/animals_pets/cat__kawaii.webp");
  });

  it("L2: same subject in another style today, classic first, tagged", () => {
    const r = resolveSlot({
      days,
      groupKey: "animals_pets",
      subjectId: "dog",
      style: "whimsical",
      siblings,
      placeholders,
    });
    expect(r.level).toBe(2);
    expect(r.tag).toBe("Shown in Classic");
    expect(r.url).toContain("dog__classic");
  });

  it("L2 tag names the style actually shown when classic is missing", () => {
    const manifest = {
      slots: [
        {
          key: "animals_pets/owl__kawaii",
          status: "ok",
          file: "animals_pets/owl__kawaii.webp",
          style: "kawaii",
        },
      ],
    };
    const r = resolveSlot({
      days: [{ date: "2027-01-07", base: "https://archive.example", manifest }],
      groupKey: "animals_pets",
      subjectId: "owl",
      style: "mosaic",
      siblings: [],
      placeholders: {},
    });
    expect(r.level).toBe(2);
    expect(r.tag).toBe(`Shown in ${styleDisplayName("kawaii")}`);
    expect(r.tag).not.toBe("Shown in Classic");
  });

  it("L2 for a classic request names the other style it shows", () => {
    const manifest = {
      slots: [
        {
          key: "animals_pets/owl__kawaii",
          status: "ok",
          file: "animals_pets/owl__kawaii.webp",
          style: "kawaii",
        },
      ],
    };
    const r = resolveSlot({
      days: [{ date: "2027-01-07", base: "https://archive.example", manifest }],
      groupKey: "animals_pets",
      subjectId: "owl",
      style: "",
      siblings: [],
      placeholders: {},
    });
    expect(r.level).toBe(2);
    expect(r.tag).toBe(`Shown in ${styleDisplayName("kawaii")}`);
  });

  it("styleDisplayName maps classic and style keys to names", () => {
    expect(styleDisplayName("")).toBe("Classic");
    expect(styleDisplayName("classic")).toBe("Classic");
    expect(styleDisplayName("kawaii")).not.toBe("kawaii");
  });

  it("L3: same subject and style from the nearest earlier day, tagged with the date", () => {
    const r = resolveSlot({
      days,
      groupKey: "animals_pets",
      subjectId: "owl",
      style: "whimsical",
      siblings,
      placeholders,
    });
    expect(r.level).toBe(3);
    expect(r.tag).toBe("From Jan 6's set");
    expect(r.day).toBe("2027-01-06");
  });

  it("L4: another subject from the same group today", () => {
    const r = resolveSlot({
      days,
      groupKey: "animals_pets",
      subjectId: "owl",
      style: "kawaii",
      siblings: ["owl", "cat"],
      placeholders,
    });
    expect(r.level).toBe(4);
    expect(r.tag).toBe("Similar page");
    expect(r.url).toContain("cat__classic");
  });

  it("L5: placeholder when nothing else exists", () => {
    const empty = [
      { date: "2027-01-07", base: "https://archive.example", manifest: { slots: [] } },
    ];
    const r = resolveSlot({
      days: empty,
      groupKey: "animals_pets",
      subjectId: "owl",
      style: "kawaii",
      siblings: [],
      placeholders,
    });
    expect(r.level).toBe(5);
    expect(r.url).toBe(placeholders.animals_pets);
    expect(r.tag).toBe("Sample page");
  });

  it("never returns an empty result for a known group when a placeholder exists", () => {
    const r = resolveSlot({
      days: [],
      groupKey: "animals_pets",
      subjectId: "x",
      style: "",
      siblings: [],
      placeholders,
    });
    expect(r.url).toBeTruthy();
  });
});

describe("helpers", () => {
  it("findSlot ignores absent rows and maps classic", () => {
    expect(findSlot(today.manifest, "animals_pets", "dog", "whimsical")).toBeNull();
    expect(findSlot(today.manifest, "animals_pets", "cat", "")).not.toBeNull();
  });

  it("formatDay turns a date into 'Mon D'", () => {
    expect(formatDay("2027-01-06")).toBe("Jan 6");
    expect(formatDay("2027-12-25")).toBe("Dec 25");
  });
});
