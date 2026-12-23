import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const DAY = "2027-01-07";
const BASE = "https://colorverse-archive-2027-01.pages.dev";

// --- row start ---
const row = (group: string, subjectId: string, style: string, status = "ok") => ({
  key: `${group}/${subjectId}__${style}`,
  group,
  subjectId,
  style,
  tier: 1,
  status,
  file: status === "ok" ? `${group}/${subjectId}__${style}.webp` : null,
});
// --- row end ---

const manifest = {
  schemaVersion: 1,
  date: DAY,
  slots: [
    row("animals_pets", "cat", "classic"),
    row("animals_pets", "cat", "kawaii"),
    row("animals_pets", "dog", "classic", "absent"),
    row("dinosaurs", "trex", "classic"),
  ],
  counts: { ok: 3, absent: 1 },
};

const catalog = {
  schemaVersion: 2,
  date: DAY,
  categories: [
    {
      key: "animals_pets",
      group: "animals_pets",
      title: "Animals Pets",
      description: "Coloring pages of Cat, Dog.",
      keywords: ["animals", "pets"],
      icon: "fas fa-palette",
      order: 0,
      featured: true,
      source: "fallback",
    },
  ],
  groups: { animals_pets: { cat: { title: "Sleepy Cat", description: "A cat." } } },
};

// --- jsonResponse start ---
function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}
// --- jsonResponse end ---

// --- stubArchive start ---
function stubArchive(routes: Record<string, unknown>) {
  const fetchMock = vi.fn(async (url: string) => {
    if (Object.prototype.hasOwnProperty.call(routes, url)) {
      const route = routes[url];
      if (route instanceof Error) {
        throw route;
      }
      return jsonResponse(route);
    }
    return jsonResponse({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
// --- stubArchive end ---

// --- flush start ---
// Lets the card resolutions (promises) and their DOM swaps settle.
async function flush() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}
// --- flush end ---

const prior = { ...manifest, date: "2027-01-06" };
const priorCatalog = { ...catalog, date: "2027-01-06" };

describe("archive loaders and item mapping (mocked archive)", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loadArchiveDay returns today's baked day", async () => {
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
      [`${BASE}/${DAY}/catalog.json`]: catalog,
    });
    const { loadArchiveDay } = await import("../../src/services/dailySet.js");
    const day = await loadArchiveDay(DAY);
    expect(day?.date).toBe(DAY);
    expect(day?.base).toBe(BASE);
  });

  it("falls back to the newest baked day in the index when today is not baked", async () => {
    stubArchive({
      [`${BASE}/2027-01-06/manifest.json`]: prior,
      [`${BASE}/2027-01-06/catalog.json`]: priorCatalog,
      [`${BASE}/index.json`]: { files: [{ path: "2027-01-06/manifest.json", bytes: 1 }] },
    });
    const { loadArchiveDay } = await import("../../src/services/dailySet.js");
    const day = await loadArchiveDay("2027-01-08");
    expect(day?.date).toBe("2027-01-06");
  });

  it("shows the previous month's newest day on the 1st of January", async () => {
    const december = "https://colorverse-archive-2026-12.pages.dev";
    stubArchive({
      [`${december}/2026-12-31/manifest.json`]: { ...manifest, date: "2026-12-31" },
      [`${december}/2026-12-31/catalog.json`]: { ...catalog, date: "2026-12-31" },
      [`${december}/index.json`]: { files: [{ path: "2026-12-31/manifest.json", bytes: 1 }] },
      [`${BASE}/index.json`]: new TypeError("getaddrinfo ENOTFOUND"),
      [`${BASE}/2027-01-01/manifest.json`]: new TypeError("getaddrinfo ENOTFOUND"),
    });
    const { loadArchiveDay } = await import("../../src/services/dailySet.js");
    const day = await loadArchiveDay("2027-01-01");
    expect(day?.date).toBe("2026-12-31");
    expect(day?.base).toBe(december);
  });

  it("goes straight to the newest baked day without asking for today when the index answers", async () => {
    const fetchMock = stubArchive({
      [`${BASE}/2027-01-06/manifest.json`]: prior,
      [`${BASE}/2027-01-06/catalog.json`]: priorCatalog,
      [`${BASE}/index.json`]: { files: [{ path: "2027-01-06/manifest.json", bytes: 1 }] },
    });
    const { loadArchiveDay } = await import("../../src/services/dailySet.js");
    const day = await loadArchiveDay("2027-01-08");
    expect(day?.date).toBe("2027-01-06");
    const urls = fetchMock.mock.calls.map(call => String(call[0]));
    expect(urls.some(url => url.includes("2027-01-08"))).toBe(false);
  });

  it("returns null when the archive is unreachable or has no baked page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stubArchive({ [`${BASE}/${DAY}/manifest.json`]: new TypeError("network down") });
    const { loadArchiveDay } = await import("../../src/services/dailySet.js");
    expect(await loadArchiveDay(DAY)).toBeNull();
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: {
        ...manifest,
        slots: [row("dinosaurs", "trex", "classic", "absent")],
      },
    });
    expect(await loadArchiveDay(DAY)).toBeNull();
    // a valid manifest with no catalog is not a valid day for the page
    stubArchive({ [`${BASE}/${DAY}/manifest.json`]: manifest });
    expect(await loadArchiveDay(DAY)).toBeNull();
    // nor is one whose catalog has the wrong schemaVersion
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
      [`${BASE}/${DAY}/catalog.json`]: { ...catalog, schemaVersion: 1 },
    });
    expect(await loadArchiveDay(DAY)).toBeNull();
    warn.mockRestore();
  });

  it("loadHistory reads earlier baked days", async () => {
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
      [`${BASE}/2027-01-06/manifest.json`]: prior,
      [`${BASE}/index.json`]: {
        files: [
          { path: `${DAY}/manifest.json`, bytes: 1 },
          { path: "2027-01-06/manifest.json", bytes: 1 },
        ],
      },
    });
    const { loadHistory } = await import("../../src/services/dailySet.js");
    const history = await loadHistory(DAY);
    expect(history.map((d: { date: string }) => d.date)).toEqual(["2027-01-06"]);
  });

  it("maps an item to its baked subject, or to nothing when it has no ok slot", async () => {
    const { slotForItem } = await import("../../src/services/dailySet.js");
    expect(slotForItem(manifest, "animals_pets", "cat")).toEqual({
      groupKey: "animals_pets",
      subjectId: "cat",
    });
    // absent slot, unknown subject and unknown group have no image
    expect(slotForItem(manifest, "animals_pets", "dog")).toBeNull();
    expect(slotForItem(manifest, "animals_pets", "nope")).toBeNull();
    expect(slotForItem(manifest, "nope", "cat")).toBeNull();
    expect(slotForItem({ slots: [] }, "animals_pets", "x")).toBeNull();
  });

  it("Mixed picks one stable style per item and day from the baked styles", async () => {
    const { bakedStyles, pickMixedStyle } = await import("../../src/services/dailySet.js");
    const styles = bakedStyles(manifest, { groupKey: "animals_pets", subjectId: "cat" });
    expect(styles).toEqual(["classic", "kawaii"].map(s => (s === "classic" ? "" : s)).sort());
    expect(pickMixedStyle(styles, DAY, "item-a")).toBe(pickMixedStyle(styles, DAY, "item-a"));
    const picks = new Set(
      Array.from({ length: 40 }, (_, i) => pickMixedStyle(styles, DAY, `item-${i}`))
    );
    expect(picks.size).toBe(2);
    expect(pickMixedStyle([], DAY, "x")).toBe("");
  });

  it("resolveItemImage uses the archive URL; a chosen style applies to every item", async () => {
    const { resolveItemImage } = await import("../../src/services/dailySet.js");
    const day = { date: DAY, base: BASE, manifest };
    const kawaii = resolveItemImage({
      days: [day],
      groupKey: "animals_pets",
      subjectId: "cat",
      selection: "kawaii",
    });
    expect(kawaii.url).toBe(`${BASE}/${DAY}/animals_pets/cat__kawaii.webp`);
    expect(kawaii.level).toBe(1);
    const mixed = resolveItemImage({
      days: [day],
      groupKey: "animals_pets",
      subjectId: "cat",
      selection: "mixed",
    });
    expect(mixed.url).toContain(`${BASE}/${DAY}/animals_pets/cat__`);
    expect(mixed.level).toBe(1);
  });

  it("walks the ladder: other style (L2), and a paid-only style is locked with no URL", async () => {
    const { resolveItemImage } = await import("../../src/services/dailySet.js");
    const day = { date: DAY, base: BASE, manifest };
    const l2 = resolveItemImage({
      days: [day],
      groupKey: "dinosaurs",
      subjectId: "trex",
      selection: "kawaii",
    });
    expect(l2.level).toBe(2);
    expect(l2.url).toBe(`${BASE}/${DAY}/dinosaurs/trex__classic.webp`);
    const locked = resolveItemImage({
      days: [day],
      groupKey: "animals_pets",
      subjectId: "cat",
      selection: "painted_preview",
    });
    expect(locked).toMatchObject({ locked: true, url: null });
  });

  it("returns no URL when the archive has nothing for the item", async () => {
    const { resolveItemImage } = await import("../../src/services/dailySet.js");
    const empty = { date: DAY, base: BASE, manifest: { slots: [] } };
    const result = resolveItemImage({
      days: [empty],
      groupKey: "animals_pets",
      subjectId: "cat",
      selection: "mixed",
    });
    expect(result.url).toBeNull();
    expect(result.style).toBe("");
  });
});

// --- archive card tests start ---
describe("per-card styles", () => {
  const cardManifest = {
    date: DAY,
    slots: [
      row("dinosaurs", "trex", "classic"),
      row("dinosaurs", "trex", "zentangle"),
      row("dinosaurs", "trex", "mosaic"),
      row("dinosaurs", "trex", "painted_preview"),
      row("dinosaurs", "dino-volcano", "classic"),
      row("dinosaurs", "dino-volcano", "fantasy"),
      row("dinosaurs", "baby-dino", "classic", "absent"),
      row("animals_pets", "dog", "classic"),
      row("vehicles_machines", "fire-truck", "classic"),
    ],
  };
  const day = { date: DAY, base: BASE, manifest: cardManifest };

  beforeEach(() => {
    vi.resetModules();
  });

  it("offers classic first, then the other baked free styles alphabetically", async () => {
    const { cardStyleOptions } = await import("../../src/services/dailySet.js");
    const options = cardStyleOptions(cardManifest, "dinosaurs", "trex");
    expect(options.map(option => option.value)).toEqual(["", "mosaic", "zentangle"]);
    expect(options[0].label).toBe("Classic");
    expect(options.map(option => option.value)).not.toContain("painted_preview");
    expect(cardStyleOptions(cardManifest, "dinosaurs", "dino-volcano").map(o => o.value)).toEqual([
      "",
      "fantasy",
    ]);
    expect(cardStyleOptions(cardManifest, "dinosaurs", "nothing")).toEqual([]);
  });

  it("starts a card in its mixed pick, or in the global style", async () => {
    const { resolveCardImage, bakedStyles, pickMixedStyle } =
      await import("../../src/services/dailySet.js");
    const args = { days: [day], groupKey: "dinosaurs", subjectId: "trex" };
    const mixed = resolveCardImage({ ...args, selection: "mixed" });
    const expected = pickMixedStyle(
      bakedStyles(cardManifest, { groupKey: "dinosaurs", subjectId: "trex" }),
      DAY,
      "trex"
    );
    expect(mixed.selected).toBe(expected);
    expect(mixed.url).toContain(`trex__${expected === "" ? "classic" : expected}.webp`);
    const global = resolveCardImage({ ...args, selection: "zentangle" });
    expect(global.selected).toBe("zentangle");
    expect(global.url).toContain("trex__zentangle.webp");
  });

  it("lets a per-card style override the global one", async () => {
    const { resolveCardImage } = await import("../../src/services/dailySet.js");
    const args = { days: [day], groupKey: "dinosaurs", subjectId: "trex" };
    const picked = resolveCardImage({ ...args, selection: "zentangle", override: "mosaic" });
    expect(picked.selected).toBe("mosaic");
    expect(picked.url).toContain("trex__mosaic.webp");
    const classic = resolveCardImage({ ...args, selection: "mixed", override: "" });
    expect(classic.selected).toBe("");
    expect(classic.url).toContain("trex__classic.webp");
    // a style the card does not have is ignored
    const ignored = resolveCardImage({ ...args, selection: "zentangle", override: "kawaii" });
    expect(ignored.selected).toBe("zentangle");
  });

  it("shows the style that is really shown when the global style is not baked", async () => {
    const { resolveCardImage } = await import("../../src/services/dailySet.js");
    const result = resolveCardImage({
      days: [day],
      groupKey: "dinosaurs",
      subjectId: "dino-volcano",
      selection: "zentangle",
    });
    expect(result.level).toBe(2);
    expect(result.tag).toBe("Shown in Classic");
    expect(result.selected).toBe("");
    expect(result.url).toContain("dino-volcano__classic.webp");
  });
});
// --- archive card tests end ---

describe("schema checks in loadDay, itemDescription and itemKeywords", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("treats a manifest without schemaVersion or with an unknown one as unavailable, warning once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { schemaVersion: _ignored, ...unversioned } = manifest;
    stubArchive({ [`${BASE}/${DAY}/manifest.json`]: unversioned });
    const { loadDay, loadArchiveDay } = await import("../../src/services/dailySet.js");
    await expect(loadDay(DAY)).rejects.toMatchObject({ status: 0 });
    await expect(loadDay(DAY)).rejects.toMatchObject({ status: 0 });
    const rejected = warn.mock.calls.filter(call => String(call[0]).includes("manifest rejected"));
    expect(rejected).toHaveLength(1);
    expect(await loadArchiveDay(DAY)).toBeNull();
    stubArchive({ [`${BASE}/${DAY}/manifest.json`]: { ...manifest, schemaVersion: 3 } });
    await expect(loadDay("2027-01-07")).rejects.toMatchObject({ status: 0 });
    warn.mockRestore();
  });

  it("drops an invalid catalog and still loads the day", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
      [`${BASE}/${DAY}/catalog.json`]: { ...catalog, schemaVersion: 7 },
    });
    const { loadDay } = await import("../../src/services/dailySet.js");
    const day = await loadDay(DAY);
    expect(day.catalog).toBeNull();
    expect(day.manifest.slots).toHaveLength(4);
    warn.mockRestore();
  });

  it("keeps a valid catalog", async () => {
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
      [`${BASE}/${DAY}/catalog.json`]: catalog,
    });
    const { loadDay } = await import("../../src/services/dailySet.js");
    expect((await loadDay(DAY)).catalog).toEqual(catalog);
  });

  it("itemDescription and itemKeywords use model values only", async () => {
    const { itemDescription, itemKeywords } = await import("../../src/services/dailySet.js");
    const cat = {
      groups: {
        animals_pets: {
          cat: {
            title: "Sleepy Cat",
            description: " A cat naps. ",
            keywords: ["cat", "nap", 3],
            source: "model",
          },
          dog: {
            title: "Dog",
            description: "Fallback text.",
            keywords: ["dog"],
            source: "fallback",
          },
        },
      },
    };
    expect(itemDescription(cat, "animals_pets", "cat")).toBe("A cat naps.");
    expect(itemKeywords(cat, "animals_pets", "cat")).toEqual(["cat", "nap"]);
    expect(itemDescription(cat, "animals_pets", "dog")).toBeNull();
    expect(itemKeywords(cat, "animals_pets", "dog")).toEqual([]);
    expect(itemDescription(null, "animals_pets", "cat")).toBeNull();
    expect(itemKeywords(undefined, "x", "y")).toEqual([]);
  });
});

// --- currentRow start ---
const currentRow = (group: string, subjectId: string, style: string, date: string) => ({
  group,
  subjectId,
  style,
  date,
  url: `https://colorverse-archive-${date.slice(0, 7)}.pages.dev/${date}/${group}/${subjectId}__${style}.webp`,
});
// --- currentRow end ---

// A subject (dog) baked only on an older day, cat in two styles (one older), trex today.
const current = {
  version: 1,
  latestDate: DAY,
  imageCount: 5,
  images: {
    "animals_pets/cat__classic": currentRow("animals_pets", "cat", "classic", DAY),
    "animals_pets/cat__doodle": currentRow("animals_pets", "cat", "doodle", "2026-12-30"),
    "animals_pets/dog__classic": currentRow("animals_pets", "dog", "classic", "2026-12-29"),
    "animals_pets/dog__kawaii": currentRow("animals_pets", "dog", "kawaii", "2026-12-29"),
    "dinosaurs/trex__classic": currentRow("dinosaurs", "trex", "classic", DAY),
  },
  text: {
    animals_pets: {
      dog: { title: "Happy Dog", description: "A happy dog.", keywords: ["dog"], source: "model" },
    },
  },
};

describe("rolling current.json", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // --- loadRolling start ---
  async function loadRolling(routes: Record<string, unknown> = {}) {
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
      [`${BASE}/${DAY}/catalog.json`]: catalog,
      ...routes,
    });
    const mod = await import("../../src/services/dailySet.js");
    const day = await mod.loadArchiveDay(DAY);
    return { mod, day };
  }
  // --- loadRolling end ---

  it("shows the image of a subject that was baked on an older day", async () => {
    const { mod, day } = await loadRolling({ [`${BASE}/current.json`]: current });
    expect(day?.current?.latestDate).toBe(DAY);
    const data = mod.buildSiteData(day);
    const dog = data.categories.animals_pets.items.dog;
    expect(dog.hasImage).toBe(true);
    expect(dog.url).toBe(current.images["animals_pets/dog__classic"].url);
    expect(dog.title).toBe("Happy Dog");
    // the day's manifest has no dog slot
    expect(
      manifest.slots.some(slotRow => slotRow.subjectId === "dog" && slotRow.status === "ok")
    ).toBe(false);
  });

  it("lists every style held for a subject, classic first, on the card and the item", async () => {
    const { mod, day } = await loadRolling({ [`${BASE}/current.json`]: current });
    const data = mod.buildSiteData(day);
    expect(data.categories.animals_pets.items.cat.styles).toEqual(["", "doodle"]);
    expect(data.categories.animals_pets.items.dog.styles).toEqual(["", "kawaii"]);
    const options = mod.cardStyleOptions(day.manifest, "animals_pets", "cat");
    expect(options.map(option => option.value)).toEqual(["", "doodle"]);
    // a held style older than the latest day resolves to its own url
    const card = mod.resolveCardImage({
      days: [day],
      groupKey: "animals_pets",
      subjectId: "cat",
      selection: "doodle",
    });
    expect(card.url).toBe(current.images["animals_pets/cat__doodle"].url);
    expect(card.tag).toBeNull();
    expect(card.isNew).toBe(false);
  });

  it("marks only images from latestDate as new and counts the day's styles per group", async () => {
    const { mod, day } = await loadRolling({ [`${BASE}/current.json`]: current });
    const shown = mod.resolveCardImage({
      days: [day],
      groupKey: "animals_pets",
      subjectId: "cat",
      selection: "",
    });
    expect(shown.isNew).toBe(true);
    expect(mod.todayStyleCount(day, "animals_pets")).toBe(1);
    expect(mod.todayStyleCount(day, "dinosaurs")).toBe(1);
    expect(mod.todayStyleCount(day, "vehicles_machines")).toBe(0);
  });

  it("falls back to the day's manifest when current.json is missing", async () => {
    const { mod, day } = await loadRolling();
    expect(day?.current).toBeUndefined();
    expect(day?.manifest).toEqual(manifest);
    expect(mod.todayStyleCount(day, "animals_pets")).toBe(0);
    const data = mod.buildSiteData(day);
    expect(data.categories.animals_pets.items.cat.styles).toEqual(["", "kawaii"]);
  });

  it("falls back to the day's manifest when current.json has a bad version or images", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = await loadRolling({ [`${BASE}/current.json`]: { ...current, version: 2 } });
    expect(bad.day?.manifest).toEqual(manifest);
    vi.resetModules();
    const array = await loadRolling({ [`${BASE}/current.json`]: { ...current, images: [] } });
    expect(array.day?.manifest).toEqual(manifest);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
