import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  buildManifest,
  buildCatalog,
  pullDay,
  yesterdayUtc,
  parseArgs,
} from "../../scripts/bake-pull.js";
import {
  planRollingDay,
  IMAGE_CALLS,
  GROUPS,
  SEASONAL_GROUP,
} from "../../src/shared/bake-config.js";
import { orderSlots, slotKey } from "../../src/shared/bake-core.js";

const DAY = "2026-12-08";
const BASE = "https://worker.example.com";

let tmp: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bake-pull-"));
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

// --- jpegFixture start ---
async function jpegFixture() {
  return sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#ffffff" } })
    .jpeg()
    .toBuffer();
}
// --- jpegFixture end ---

// --- stateWithOk start ---
function stateWithOk(okCount: number) {
  const slots = orderSlots(planRollingDay(DAY));
  const state: any = {
    day: DAY,
    complete: false,
    catalog: {
      a: { x: { title: "Title", description: "D", keywords: ["k1", "k2"], source: "model" } },
    },
    slots: {},
  };
  slots.slice(0, okCount).forEach(slot => {
    state.slots[slotKey(slot)] = { status: "ok", attempts: 1, width: 1024, height: 1024 };
  });
  return state;
}
// --- stateWithOk end ---

describe("buildManifest", () => {
  it("lists every planned slot in order, with ok rows carrying a file", () => {
    const state = stateWithOk(1);
    const manifest = buildManifest(state, DAY);
    const planned = orderSlots(planRollingDay(DAY));
    expect(manifest.slots).toHaveLength(planned.length);
    expect(manifest.slots).toHaveLength(IMAGE_CALLS);
    expect(manifest.slots[0]).toMatchObject({ status: "ok", file: `${slotKey(planned[0])}.webp` });
    expect(manifest.slots[1]).toMatchObject({ status: "absent", file: null, reason: "unsettled" });
    expect(manifest.counts).toEqual({ ok: 1, absent: planned.length - 1 });
  });

  it("keeps the Worker's absent reason when one is recorded", () => {
    const state: any = stateWithOk(0);
    const [first] = orderSlots(planRollingDay(DAY));
    state.slots[slotKey(first)] = { status: "absent", attempts: 0, reason: "budget" };
    const manifest = buildManifest(state, DAY);
    expect(manifest.slots[0]).toMatchObject({ status: "absent", reason: "budget" });
  });
});

describe("pullDay", () => {
  it("writes 1024 px grayscale WebP files, manifest.json and catalog.json", async () => {
    const jpeg = await jpegFixture();
    const state = stateWithOk(2);
    const outDir = path.join(tmp, "archive", DAY);
    const fetchImpl = async (url: string) => {
      if (url.includes("/bake/status")) return { ok: true, status: 200, json: async () => state };
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength),
      };
    };
    const summary = await pullDay({ base: BASE, day: DAY, outDir, fetchImpl: fetchImpl as any });
    expect(summary.counts).toEqual({ ok: 2, absent: IMAGE_CALLS - 2 });

    const [first, second] = orderSlots(planRollingDay(DAY));
    for (const slot of [first, second]) {
      const meta = await sharp(path.join(outDir, `${slotKey(slot)}.webp`)).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.width).toBe(1024);
      expect(meta.height).toBe(1024);
      const stats = await sharp(path.join(outDir, `${slotKey(slot)}.webp`)).stats();
      expect(stats.channels.slice(0, 3).map(c => Math.round(c.mean))).toEqual([
        Math.round(stats.channels[0].mean),
        Math.round(stats.channels[0].mean),
        Math.round(stats.channels[0].mean),
      ]);
      const thumb = await sharp(path.join(outDir, `${slotKey(slot)}.thumb.webp`)).metadata();
      expect(thumb.format).toBe("webp");
      expect(thumb.width).toBe(512);
      expect(thumb.height).toBe(512);
    }

    const manifest = JSON.parse(await fs.readFile(path.join(outDir, "manifest.json"), "utf8"));
    expect(manifest.date).toBe(DAY);
    expect(manifest.counts.ok).toBe(2);
    const catalog = JSON.parse(await fs.readFile(path.join(outDir, "catalog.json"), "utf8"));
    expect(catalog.groups).toEqual(state.catalog);
    expect(manifest.schemaVersion).toBe(2);
    expect(catalog.schemaVersion).toBe(2);
    expect(catalog.categories).toHaveLength(13);
    // description and keywords reach catalog.json unchanged
    expect(catalog.groups.a.x).toEqual({
      title: "Title",
      description: "D",
      keywords: ["k1", "k2"],
      source: "model",
    });
  });

  it("writes current.json beside the day folder with the day's ok images", async () => {
    const jpeg = await jpegFixture();
    const state = stateWithOk(2);
    const outDir = path.join(tmp, "2026-12", DAY);
    const fetchImpl = async (url: string) => {
      if (url.includes("/bake/status")) return { ok: true, status: 200, json: async () => state };
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength),
      };
    };
    await pullDay({ base: BASE, day: DAY, outDir, fetchImpl: fetchImpl as any });
    const current = JSON.parse(
      await fs.readFile(path.join(tmp, "2026-12", "current.json"), "utf8")
    );
    expect(current.imageCount).toBe(2);
    expect(current.latestDate).toBe(DAY);
    const manifest = JSON.parse(await fs.readFile(path.join(outDir, "manifest.json"), "utf8"));
    expect(manifest.schemaVersion).toBe(2);
  });

  it("throws and writes nothing when the catalog is invalid", async () => {
    const state = stateWithOk(1);
    state.catalog = { a: { x: { title: "T", description: "D" } } };
    const outDir = path.join(tmp, "bad", DAY);
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => state });
    await expect(
      pullDay({ base: BASE, day: DAY, outDir, fetchImpl: fetchImpl as any })
    ).rejects.toThrow(/catalog.json is invalid/);
    await expect(fs.access(outDir)).rejects.toThrow();
  });

  it("marks a row missing-stage when the Worker no longer has the file", async () => {
    const jpeg = await jpegFixture();
    const state = stateWithOk(2);
    const [, second] = orderSlots(planRollingDay(DAY));
    const fetchImpl = async (url: string) => {
      if (url.includes("/bake/status")) return { ok: true, status: 200, json: async () => state };
      if (url.includes(encodeURIComponent(slotKey(second)))) return { ok: false, status: 404 };
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength),
      };
    };
    const outDir = path.join(tmp, DAY);
    const summary = await pullDay({ base: BASE, day: DAY, outDir, fetchImpl: fetchImpl as any });
    expect(summary.counts.ok).toBe(1);
    const manifest = JSON.parse(await fs.readFile(path.join(outDir, "manifest.json"), "utf8"));
    expect(manifest.slots[1]).toMatchObject({
      status: "absent",
      reason: "missing-stage",
      file: null,
    });
  });
});

describe("buildCatalog", () => {
  it("wraps the groups with schemaVersion 2 and the date", () => {
    const catalog = buildCatalog(stateWithOk(0), DAY);
    expect(catalog).toMatchObject({ schemaVersion: 2, date: DAY });
    expect(buildCatalog({}, DAY).groups).toEqual({});
  });

  it("writes categories in group order, featured on the first six", () => {
    const state: any = stateWithOk(0);
    state.categories = {
      [GROUPS[1].key]: {
        title: "Fantasy and Unicorns",
        description: "Magical creatures and enchanted places to colour.",
        keywords: ["fantasy", "unicorn"],
        icon: "fas fa-hat-wizard",
        source: "model",
      },
    };
    const { categories } = buildCatalog(state, DAY);
    const keys = [...GROUPS, SEASONAL_GROUP].map(g => g.key);
    expect(categories.map((c: any) => c.key)).toEqual(keys);
    expect(categories.map((c: any) => c.order)).toEqual(keys.map((_, i) => i));
    expect(categories.map((c: any) => c.featured)).toEqual(keys.map((_, i) => i < 6));
    expect(categories[1]).toEqual({
      key: GROUPS[1].key,
      group: GROUPS[1].key,
      title: "Fantasy and Unicorns",
      description: "Magical creatures and enchanted places to colour.",
      keywords: ["fantasy", "unicorn"],
      icon: "fas fa-hat-wizard",
      order: 1,
      featured: true,
      source: "model",
    });
    // no state entry (older day): fallback
    expect(categories[0]).toMatchObject({ source: "fallback", icon: "fas fa-palette" });
    expect(categories[0].title).toBe("Animals Pets");
  });
});

describe("helpers", () => {
  it("yesterdayUtc returns the previous UTC date", () => {
    expect(yesterdayUtc(new Date("2026-12-09T00:23:00Z"))).toBe("2026-12-08");
  });

  it("parseArgs reads --key value pairs", () => {
    expect(parseArgs(["--date", DAY, "--out", "archive/x"])).toEqual({
      date: DAY,
      out: "archive/x",
    });
  });
});
