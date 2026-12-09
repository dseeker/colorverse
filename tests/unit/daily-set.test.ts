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

const SECTION = `
  <section id="daily-set" hidden>
    <p id="daily-set-meta"></p>
    <select id="daily-style"></select>
    <button id="daily-dice" type="button">Roll</button>
    <div id="daily-dice-result"></div>
    <p id="daily-set-note"></p>
    <div id="daily-grid"></div>
  </section>`;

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

describe("initDailySet (browser glue, mocked archive)", () => {
  beforeEach(() => {
    document.body.innerHTML = SECTION;
    localStorage.clear();
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the day's Mixed set from the archive and resolves each card", async () => {
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
      [`${BASE}/${DAY}/catalog.json`]: catalog,
    });
    const { initDailySet } = await import("../../src/services/dailySet.js");

    await initDailySet(document, DAY);
    await flush();

    const section = document.getElementById("daily-set") as HTMLElement;
    expect(section.hidden).toBe(false);
    expect(
      document.getElementById("daily-style")?.querySelector('option[value="mixed"]')
    ).not.toBeNull();
    expect((document.getElementById("daily-style") as HTMLSelectElement).value).toBe("mixed");

    const cards = document.querySelectorAll("#daily-grid article");
    expect(cards).toHaveLength(3);
    const firstImg = cards[0].querySelector("img") as HTMLImageElement;
    expect(firstImg.getAttribute("src")).toBe(`${BASE}/${DAY}/animals_pets/cat__classic.webp`);
    expect(cards[0].querySelector("h3")?.textContent).toBe("Sleepy Cat");
    expect(document.getElementById("daily-set-meta")?.textContent).toContain("3 pages");
  });

  it("the dice shows a baked slot only", async () => {
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
    });
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const { initDailySet } = await import("../../src/services/dailySet.js");
    await initDailySet(document, DAY);
    await flush();

    (document.getElementById("daily-dice") as HTMLButtonElement).click();
    const result = document.querySelector("#daily-dice-result article");
    expect(result).not.toBeNull();
    expect(result?.getAttribute("data-style")).toBe("classic");
    expect(result?.querySelector("img")?.getAttribute("src")).toContain(
      "dinosaurs/trex__classic.webp"
    );
    vi.restoreAllMocks();
  });

  it("a paid-only style shows locked cards and requests no image", async () => {
    const fetchMock = stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: manifest,
      [`${BASE}/${DAY}/catalog.json`]: catalog,
    });
    const { initDailySet } = await import("../../src/services/dailySet.js");
    await initDailySet(document, DAY);
    await flush();

    const select = document.getElementById("daily-style") as HTMLSelectElement;
    select.value = "painted_preview";
    select.dispatchEvent(new Event("change"));
    await flush();

    const cards = document.querySelectorAll("#daily-grid article");
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card.getAttribute("data-locked")).toBe("paid-only");
      expect(card.querySelector("img")).toBeNull();
    }
    const imageCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith(".webp"));
    expect(imageCalls).toHaveLength(0);
  });

  it("walks the ladder for a missing style: similar page, then sample page", async () => {
    // trex has no ok slot at all here, so it reaches L5. dog has only absent
    // rows, so it reaches L4 through cat. No index.json, so the L3 history is empty.
    const sparse = {
      ...manifest,
      slots: [
        row("animals_pets", "cat", "classic"),
        row("animals_pets", "cat", "kawaii"),
        row("animals_pets", "dog", "classic", "absent"),
        row("dinosaurs", "trex", "classic", "absent"),
      ],
    };
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: sparse,
      [`${BASE}/${DAY}/catalog.json`]: catalog,
    });
    const { initDailySet } = await import("../../src/services/dailySet.js");
    await initDailySet(document, DAY);
    await flush();

    const select = document.getElementById("daily-style") as HTMLSelectElement;
    select.value = "kawaii";
    select.dispatchEvent(new Event("change"));
    await flush();

    const cards = [...document.querySelectorAll("#daily-grid article")];
    expect(cards).toHaveLength(3);
    expect(cards[0].querySelector("img")?.getAttribute("src")).toBe(
      `${BASE}/${DAY}/animals_pets/cat__kawaii.webp`
    );
    expect(cards[1].textContent).toContain("Similar page");
    expect(cards[2].textContent).toContain("Sample page");
  });

  it("falls back to the newest baked day in the index when today is not baked", async () => {
    const earlier = { ...manifest, date: "2027-01-06" };
    stubArchive({
      [`${BASE}/2027-01-06/manifest.json`]: earlier,
      [`${BASE}/index.json`]: {
        files: [{ path: "2027-01-06/manifest.json", bytes: 1 }],
      },
    });
    const { initDailySet } = await import("../../src/services/dailySet.js");
    await initDailySet(document, "2027-01-08");
    await flush();

    expect((document.getElementById("daily-set") as HTMLElement).hidden).toBe(false);
    expect(document.getElementById("daily-set-meta")?.textContent).toContain("2027-01-06");
  });

  it("stays hidden when the archive is unreachable", async () => {
    stubArchive({
      [`${BASE}/${DAY}/manifest.json`]: new TypeError("network down"),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { initDailySet } = await import("../../src/services/dailySet.js");

    const result = await initDailySet(document, DAY);

    expect(result).toBeNull();
    expect((document.getElementById("daily-set") as HTMLElement).hidden).toBe(true);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
