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
  date: DAY,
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
