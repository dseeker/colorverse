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
      [`${BASE}/index.json`]: { files: [{ path: "2027-01-06/manifest.json", bytes: 1 }] },
    });
    const { loadArchiveDay } = await import("../../src/services/dailySet.js");
    const day = await loadArchiveDay("2027-01-08");
    expect(day?.date).toBe("2027-01-06");
  });

  it("goes straight to the newest baked day without asking for today when the index answers", async () => {
    const fetchMock = stubArchive({
      [`${BASE}/2027-01-06/manifest.json`]: prior,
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

  it("maps an item to a subject of its category group, deterministically", async () => {
    const { slotForItem } = await import("../../src/services/dailySet.js");
    const a = slotForItem(manifest, "animals", "animals_item_1");
    const b = slotForItem(manifest, "animals", "animals_item_1");
    expect(a).toEqual(b);
    expect(a?.groupKey).toBe("animals_pets");
    expect(slotForItem(manifest, "dinosaurs", "x")).toEqual({
      groupKey: "dinosaurs",
      subjectId: "trex",
    });
    expect(slotForItem(manifest, "animals", "cat")).toEqual({
      groupKey: "animals_pets",
      subjectId: "cat",
    });
    expect(slotForItem({ slots: [] }, "animals", "x")).toBeNull();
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
      categoryKey: "animals",
      itemKey: "cat",
      selection: "kawaii",
    });
    expect(kawaii.url).toBe(`${BASE}/${DAY}/animals_pets/cat__kawaii.webp`);
    expect(kawaii.level).toBe(1);
    const mixed = resolveItemImage({
      days: [day],
      categoryKey: "animals",
      itemKey: "cat",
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
      categoryKey: "dinosaurs",
      itemKey: "trex",
      selection: "kawaii",
    });
    expect(l2.level).toBe(2);
    expect(l2.url).toBe(`${BASE}/${DAY}/dinosaurs/trex__classic.webp`);
    const locked = resolveItemImage({
      days: [day],
      categoryKey: "animals",
      itemKey: "cat",
      selection: "painted_preview",
    });
    expect(locked).toMatchObject({ locked: true, url: null });
  });

  it("returns no URL when the archive has nothing for the item", async () => {
    const { resolveItemImage } = await import("../../src/services/dailySet.js");
    const empty = { date: DAY, base: BASE, manifest: { slots: [] } };
    const result = resolveItemImage({
      days: [empty],
      categoryKey: "animals",
      itemKey: "cat",
      selection: "mixed",
    });
    expect(result.url).toBeNull();
    expect(result.style).toBe("");
  });
});

// --- archive card tests start ---
describe("archive category items and per-card styles", () => {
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

  it("lists only the baked subjects of the mapped group, in subject-id order", async () => {
    const { archiveCategoryItems } = await import("../../src/services/dailySet.js");
    const items = archiveCategoryItems(cardManifest, "dinosaurs");
    expect(items.map(item => item.subjectId)).toEqual(["dino-volcano", "trex"]);
    expect(items.map(item => item.title)).toEqual(["Dino Volcano", "Trex"]);
    expect(items.every(item => item.groupKey === "dinosaurs")).toBe(true);
    // two site categories share one group
    expect(archiveCategoryItems(cardManifest, "animals").map(i => i.subjectId)).toEqual(["dog"]);
    expect(archiveCategoryItems(cardManifest, "birds").map(i => i.subjectId)).toEqual(["dog"]);
  });

  it("hides categories without a group", async () => {
    const { archiveCategoryItems, hasArchiveGroup } =
      await import("../../src/services/dailySet.js");
    expect(archiveCategoryItems(cardManifest, "memes")).toEqual([]);
    expect(archiveCategoryItems(cardManifest, "spicy_bold")).toEqual([]);
    expect(hasArchiveGroup("memes")).toBe(false);
    expect(hasArchiveGroup("spicy_bold")).toBe(false);
    expect(hasArchiveGroup("dinosaurs")).toBe(true);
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
    const { itemDescription, itemKeywords, archiveCategoryItems } =
      await import("../../src/services/dailySet.js");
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
    const items = archiveCategoryItems(manifest, "animals", cat);
    const catItem = items.find((item: { subjectId: string }) => item.subjectId === "cat");
    expect(catItem).toMatchObject({ description: "A cat naps.", keywords: ["cat", "nap"] });
  });
});
