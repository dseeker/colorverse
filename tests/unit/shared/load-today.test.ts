import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

const BASE = "https://colorverse-archive-2026-12.pages.dev";
const validManifest = (date: string) => ({
  schemaVersion: 1,
  date,
  complete: false,
  counts: { ok: 1, absent: 0 },
  slots: [
    {
      key: "animals_pets/dog__classic",
      group: "animals_pets",
      subjectId: "dog",
      style: "classic",
      status: "ok",
      file: "animals_pets/dog__classic.webp",
    },
  ],
});

const validCatalog = (date: string) => ({
  schemaVersion: 2,
  date,
  categories: [
    {
      key: "animals_pets",
      group: "animals_pets",
      title: "Animals and Pets",
      description: "Friendly animals to color.",
      keywords: ["animals", "pets"],
      icon: "fas fa-paw",
      order: 0,
      featured: true,
    },
  ],
  groups: { animals_pets: { dog: { title: "Happy Dog", description: "A dog." } } },
});

describe("loadTodaySet skips an invalid newest day", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the newest valid day when the newest manifest has no schemaVersion", async () => {
    const files = {
      [`${BASE}/index.json`]: {
        files: [{ path: "2026-12-10/manifest.json" }, { path: "2026-12-09/manifest.json" }],
      },
      [`${BASE}/2026-12-10/manifest.json`]: {
        date: "2026-12-10",
        slots: [{ key: "x", status: "ok" }],
      },
      [`${BASE}/2026-12-10/catalog.json`]: { groups: {} },
      [`${BASE}/2026-12-09/manifest.json`]: validManifest("2026-12-09"),
      [`${BASE}/2026-12-09/catalog.json`]: validCatalog("2026-12-09"),
    } as Record<string, unknown>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const body = files[url];
        if (body === undefined) {
          return new Response("not found", { status: 404 });
        }
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );
    const { loadTodaySet } = await import("../../../src/services/dailySet.js");
    const day = await loadTodaySet("2026-12-11");
    expect(day.date).toBe("2026-12-09");
  });
  const stub = (files: Record<string, unknown>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const body = files[url];
        if (body === undefined) {
          return new Response("not found", { status: 404 });
        }
        return new Response(JSON.stringify(body), { status: 200 });
      })
    );

  it("skips a newest day whose catalog is missing or is not schemaVersion 2", async () => {
    stub({
      [`${BASE}/index.json`]: {
        files: [
          { path: "2026-12-10/manifest.json" },
          { path: "2026-12-09/manifest.json" },
          { path: "2026-12-08/manifest.json" },
        ],
      },
      [`${BASE}/2026-12-10/manifest.json`]: validManifest("2026-12-10"),
      [`${BASE}/2026-12-09/manifest.json`]: validManifest("2026-12-09"),
      [`${BASE}/2026-12-09/catalog.json`]: { ...validCatalog("2026-12-09"), schemaVersion: 1 },
      [`${BASE}/2026-12-08/manifest.json`]: { ...validManifest("2026-12-08"), schemaVersion: 2 },
      [`${BASE}/2026-12-08/catalog.json`]: validCatalog("2026-12-08"),
    });
    const { loadTodaySet } = await import("../../../src/services/dailySet.js");
    const day = await loadTodaySet("2026-12-11");
    expect(day.date).toBe("2026-12-08");
    expect(day.catalog.schemaVersion).toBe(2);
  });

  it("throws when no day in the index is valid", async () => {
    stub({
      [`${BASE}/index.json`]: { files: [{ path: "2026-12-10/manifest.json" }] },
      [`${BASE}/2026-12-10/manifest.json`]: validManifest("2026-12-10"),
    });
    const { loadTodaySet } = await import("../../../src/services/dailySet.js");
    await expect(loadTodaySet("2026-12-11")).rejects.toThrow(/no valid/);
  });
});
