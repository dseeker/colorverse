#!/usr/bin/env node
/**
 * Pulls one day's staged bake from the image-proxy Worker (GET /bake/status and
 * GET /bake/file) and writes the archive day folder: grayscale WebP images at
 * the generated size (no resize), manifest.json and catalog.json. Staged JPEGs
 * expire after 3 days, so
 * the pull has to run before then.
 *
 * Usage: node scripts/bake-pull.js --date YYYY-MM-DD --out archive/YYYY-MM/YYYY-MM-DD
 *        (defaults: yesterday UTC, and the archive path for that date)
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  planRollingDay,
  CONFIG_VERSION,
  THUMB_SIZE,
  GROUPS,
  SEASONAL_GROUP,
} from "../src/shared/bake-config.js";
import { orderSlots, slotKey, fallbackCategory } from "../src/shared/bake-core.js";
import { archiveBase } from "../src/shared/archive-view.js";
import { writeCurrent, fetchLiveJson, readJsonIfPresent } from "./archive.js";
import { SCHEMA_VERSION, validateCatalog, validateManifest } from "../src/shared/schema.js";

export const DEFAULT_BASE = "https://colorverse-image-proxy.daniel-bca.workers.dev";
const PULL_CONCURRENCY = 8;

// --- yesterdayUtc start ---
export function yesterdayUtc(now = new Date()) {
  return new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
// --- yesterdayUtc end ---

// --- toWebp start ---
export async function toWebp(jpegBytes) {
  return sharp(jpegBytes).grayscale().webp({ quality: 82 }).toBuffer();
}
// --- toWebp end ---

// --- toThumb start ---
export async function toThumb(jpegBytes) {
  return sharp(jpegBytes)
    .resize(THUMB_SIZE, THUMB_SIZE, { fit: "cover" })
    .grayscale()
    .webp({ quality: 78 })
    .toBuffer();
}
// --- toThumb end ---

// --- countStatuses start ---
export function countStatuses(rows) {
  const ok = rows.filter(row => row.status === "ok").length;
  return { ok, absent: rows.length - ok };
}
// --- countStatuses end ---

// --- buildManifest start ---
export function buildManifest(state, day) {
  const planned = orderSlots(planRollingDay(day)).map(slot => {
    const key = slotKey(slot);
    const row = state.slots?.[key];
    const ok = row?.status === "ok";
    return {
      key,
      group: slot.group,
      subjectId: slot.subjectId,
      style: slot.style === "" ? "classic" : slot.style,
      tier: slot.tier,
      status: ok ? "ok" : "absent",
      file: ok ? `${key}.webp` : null,
      thumb: ok ? `${key}.thumb.webp` : null,
      attempts: row?.attempts ?? 0,
      reason: ok ? null : (row?.reason ?? "unsettled"),
    };
  });
  // Images baked under an earlier plan are still held in the state: keep them as
  // ok rows so a re-pull of the day does not drop them.
  const plannedKeys = new Set(planned.map(row => row.key));
  const carried = Object.entries(state.slots ?? {})
    .filter(([key, row]) => row?.status === "ok" && !plannedKeys.has(key))
    .map(([key]) => {
      const [group, rest] = [key.slice(0, key.indexOf("/")), key.slice(key.indexOf("/") + 1)];
      const [subjectId, style] = rest.split("__");
      return {
        key,
        group,
        subjectId,
        style: style ?? "classic",
        tier: 0,
        status: "ok",
        file: `${key}.webp`,
        thumb: `${key}.thumb.webp`,
        attempts: state.slots[key]?.attempts ?? 0,
        reason: null,
      };
    });
  const slots = [...planned, ...carried];
  return {
    schemaVersion: SCHEMA_VERSION,
    date: day,
    configVersion: CONFIG_VERSION,
    complete: Boolean(state.complete),
    counts: countStatuses(slots),
    slots,
  };
}
// --- buildManifest end ---

// --- buildCatalog start ---
// description and keywords of every entry are passed through unchanged. Categories
// come from the state in group order (GROUPS, then seasonal); a group with no entry
// (an older day) gets the fallback category.
export function buildCatalog(state, day) {
  const categories = [...GROUPS, SEASONAL_GROUP].map((group, index) => {
    const entry = state.categories?.[group.key] ?? fallbackCategory(group);
    return {
      key: group.key,
      group: group.key,
      title: entry.title,
      description: entry.description,
      keywords: entry.keywords,
      icon: entry.icon,
      order: index,
      featured: index < 6,
      source: entry.source ?? "fallback",
    };
  });
  return { schemaVersion: SCHEMA_VERSION, date: day, categories, groups: state.catalog ?? {} };
}
// --- buildCatalog end ---

// --- assertValid start ---
export function assertValid(name, check) {
  if (!check.ok) {
    throw new Error(`${name} is invalid, nothing written: ${check.errors.slice(0, 5).join("; ")}`);
  }
}
// --- assertValid end ---

// --- fetchOrThrow start ---
export async function fetchOrThrow(fetchImpl, url) {
  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new Error(`${url} -> HTTP ${res.status}`);
  }
  return res;
}
// --- fetchOrThrow end ---

// --- pullImage start ---
export async function pullImage(fetchImpl, base, day, row, outDir) {
  const url = `${base}/bake/file?day=${day}&key=${encodeURIComponent(row.key)}`;
  const res = await fetchImpl(url);
  if (!res.ok) {
    row.status = "absent";
    row.file = null;
    row.thumb = null;
    row.reason = "missing-stage";
    return;
  }
  const jpeg = Buffer.from(await res.arrayBuffer());
  const target = path.join(outDir, row.file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, await toWebp(jpeg));
  await fs.writeFile(path.join(outDir, row.thumb), await toThumb(jpeg));
}
// --- pullImage end ---

// --- pullDay start ---
export async function pullDay({
  base = DEFAULT_BASE,
  day,
  outDir,
  fetchImpl = fetch,
  previousCurrent,
  writeCurrentIndex = true,
}) {
  const state = await (await fetchOrThrow(fetchImpl, `${base}/bake/status?day=${day}`)).json();
  const manifest = buildManifest(state, day);
  const catalog = buildCatalog(state, day);
  // Validate before any file is written, images included.
  assertValid("manifest.json", validateManifest(manifest));
  assertValid("catalog.json", validateCatalog(catalog));
  const ready = manifest.slots.filter(row => row.status === "ok");
  for (let i = 0; i < ready.length; i += PULL_CONCURRENCY) {
    await Promise.all(
      ready.slice(i, i + PULL_CONCURRENCY).map(row => pullImage(fetchImpl, base, day, row, outDir))
    );
  }
  manifest.counts = countStatuses(manifest.slots);
  // Rows can change status while images are pulled (missing-stage); check again before writing.
  assertValid("manifest.json", validateManifest(manifest));
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  await fs.writeFile(path.join(outDir, "catalog.json"), JSON.stringify(catalog, null, 2));
  // Rolling index at the month folder (the archive root of the monthly project).
  if (writeCurrentIndex) {
    await writeCurrent(path.dirname(outDir), { previous: previousCurrent });
  }
  return { date: day, outDir, complete: manifest.complete, counts: manifest.counts };
}
// --- pullDay end ---

// --- parseArgs start ---
export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    args[argv[i].replace(/^--/, "")] = argv[i + 1];
  }
  return args;
}
// --- parseArgs end ---

// --- mergeCurrent start ---
// `newer` over `older`, pair by pair; an entry of `older` wins only when its date is later.
export function mergeCurrent(older, newer) {
  const pick = (a = {}, b = {}) => {
    const out = { ...a };
    for (const [key, entry] of Object.entries(b)) {
      if (!out[key] || !(out[key].date > entry.date)) {
        out[key] = entry;
      }
    }
    return out;
  };
  const text = { ...(older?.text ?? {}) };
  for (const [group, subjects] of Object.entries(newer?.text ?? {})) {
    text[group] = pick(text[group], subjects);
  }
  return { ...newer, images: pick(older?.images, newer?.images), text };
}
// --- mergeCurrent end ---

// The previous month's live current.json merged under this month's, on every run, so a
// carry-over that was missed is repaired later. Returns undefined when there is nothing
// to carry (no previous month). A failed fetch throws, unless this month's file already
// holds earlier months' images.
// --- loadPreviousCurrent start ---
export async function loadPreviousCurrent(monthDir, day, fetchImpl = fetch, options = {}) {
  const local = await readJsonIfPresent(path.join(monthDir, "current.json"));
  const monthStart = `${day.slice(0, 7)}-01`;
  const previousMonthDay = new Date(Date.parse(`${monthStart}T00:00:00Z`) - 86400000)
    .toISOString()
    .slice(0, 10);
  let previous;
  try {
    previous = await fetchLiveJson(
      archiveBase(previousMonthDay),
      "current.json",
      fetchImpl,
      options
    );
  } catch (err) {
    if (Object.values(local?.images ?? {}).some(image => image.date < monthStart)) {
      console.error(`previous current.json not fetched, keeping the carried one: ${err.message}`);
      return undefined;
    }
    throw err;
  }
  if (!previous) {
    return undefined;
  }
  return local ? mergeCurrent(previous, local) : previous;
}
// --- loadPreviousCurrent end ---

// --- main start ---
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const day = args.date ?? yesterdayUtc();
  const outDir = args.out ?? path.join("archive", day.slice(0, 7), day);
  const previousCurrent = await loadPreviousCurrent(path.dirname(outDir), day);
  const summary = await pullDay({ base: args.base ?? DEFAULT_BASE, day, outDir, previousCurrent });
  process.stdout.write(`${JSON.stringify(summary)}\n`);
  return summary;
}
// --- main end ---

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => {
    console.error(err.message);
    process.exit(1);
  });
}
