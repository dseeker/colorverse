#!/usr/bin/env node
/**
 * Archive helpers for the monthly Cloudflare Pages projects (plan v4 section 5).
 *
 *   node scripts/archive.js sync  --dir archive/2027-01 --base https://colorverse-archive-2027-01.pages.dev
 *   node scripts/archive.js index --dir archive/2027-01
 *   node scripts/archive.js current --dir archive/2027-01 [--previous archive/2026-12/current.json]
 *
 * sync   downloads every file listed in the live project's index.json that is
 *        not already on disk (cache miss path). Missing index = new month, no-op.
 * index  writes index.json (every file with size) and _headers (CORS for the
 *        manifest fetch and PDF export) so the next sync knows what exists.
 * current  writes current.json (the rolling index: newest ok image URL per
 *        group/subject/style pair across every day folder found, plus the newest
 *        text per subject). `--previous` carries an earlier month's current.json
 *        forward, so a pair not baked this month keeps its older URL.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { archiveBase } from "../src/shared/archive-view.js";

export const CURRENT_VERSION = 1;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// --- walkFiles start ---
export async function walkFiles(dir, prefix = "") {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(path.join(dir, prefix), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await walkFiles(dir, rel)));
    } else if (rel !== "index.json") {
      out.push(rel);
    }
  }
  return out.sort();
}
// --- walkFiles end ---

// --- writeIndex start ---
export async function writeIndex(dir) {
  const files = await walkFiles(dir);
  const rows = [];
  for (const rel of files) {
    const stat = await fs.stat(path.join(dir, rel));
    rows.push({ path: rel, bytes: stat.size });
  }
  await fs.writeFile(path.join(dir, "index.json"), JSON.stringify({ files: rows }, null, 2));
  await fs.writeFile(
    path.join(dir, "_headers"),
    "/*\n  Access-Control-Allow-Origin: *\n  Cache-Control: public, max-age=300\n" +
      "/*.webp\n  Cache-Control: public, max-age=31536000, immutable\n"
  );
  return { files: rows.length };
}
// --- writeIndex end ---

// --- syncFromLive start ---
export async function syncFromLive(dir, base, fetchImpl = fetch, concurrency = 16) {
  const res = await fetchImpl(`${base}/index.json`);
  if (res.status === 404) {
    return { downloaded: 0, newMonth: true };
  }
  if (!res.ok) {
    throw new Error(`index.json HTTP ${res.status}`);
  }
  const { files } = await res.json();
  const missing = [];
  for (const row of files) {
    try {
      await fs.access(path.join(dir, row.path));
    } catch {
      missing.push(row.path);
    }
  }
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, missing.length) }, async () => {
    while (next < missing.length) {
      const rel = missing[next];
      next += 1;
      const file = await fetchImpl(`${base}/${rel}`);
      if (!file.ok) {
        throw new Error(`download ${rel} HTTP ${file.status}`);
      }
      await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await fs.writeFile(path.join(dir, rel), Buffer.from(await file.arrayBuffer()));
    }
  });
  await Promise.all(runners);
  return { downloaded: missing.length, newMonth: false };
}
// --- syncFromLive end ---

// --- readJsonIfPresent start ---
export async function readJsonIfPresent(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
}
// --- readJsonIfPresent end ---

// Day folders under `dir`: dir/YYYY-MM-DD (a month folder) or dir/YYYY-MM/YYYY-MM-DD
// (the archive root), plus the days named in dir/index.json.
// --- findDayDirs start ---
export async function findDayDirs(dir) {
  const found = new Map();
  const consider = (date, folder) => {
    if (DAY_RE.test(date) && !found.has(date)) {
      found.set(date, folder);
    }
  };
  let entries = [];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries.filter(e => e.isDirectory())) {
    if (DAY_RE.test(entry.name)) {
      consider(entry.name, path.join(dir, entry.name));
    } else if (/^\d{4}-\d{2}$/.test(entry.name)) {
      const inner = await fs.readdir(path.join(dir, entry.name), { withFileTypes: true });
      for (const sub of inner.filter(e => e.isDirectory())) {
        consider(sub.name, path.join(dir, entry.name, sub.name));
      }
    }
  }
  const index = await readJsonIfPresent(path.join(dir, "index.json"));
  for (const row of index?.files ?? []) {
    const match = /^(\d{4}-\d{2}-\d{2})\/manifest\.json$/.exec(row.path ?? "");
    if (match) {
      consider(match[1], path.join(dir, match[1]));
    }
  }
  return [...found.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, folder]) => ({ date, folder }));
}
// --- findDayDirs end ---

// --- newestFirstText start ---
// Newer text replaces older, but fallback text never replaces model text.
function takesOver(next, old) {
  if (!old) {
    return true;
  }
  return !(next.source !== "model" && old.source === "model");
}
// --- newestFirstText end ---

/**
 * Merge days (oldest to newest, each { date, manifest, catalog }) over an earlier
 * current.json. Each ok slot sets its pair's URL when its day is not older than
 * the one already held; each catalog entry sets the subject's text the same way.
 */
// --- buildCurrent start ---
export function buildCurrent(days, previous = null) {
  const images = { ...(previous?.images ?? {}) };
  const text = {};
  for (const [group, subjects] of Object.entries(previous?.text ?? {})) {
    text[group] = { ...subjects };
  }
  let latestDate = previous?.latestDate ?? null;
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  for (const day of ordered) {
    // latestDate is the newest day that adds an image; an empty day never moves it.
    const addsImage = (day.manifest?.slots ?? []).some(row => row.status === "ok" && row.file);
    if (addsImage) {
      latestDate = !latestDate || day.date > latestDate ? day.date : latestDate;
    }
    for (const row of day.manifest?.slots ?? []) {
      if (row.status !== "ok" || !row.file) {
        continue;
      }
      const held = images[row.key];
      if (held && held.date > day.date) {
        continue;
      }
      images[row.key] = {
        group: row.group,
        subjectId: row.subjectId,
        style: row.style,
        date: day.date,
        url: `${archiveBase(day.date)}/${day.date}/${row.file}`,
      };
    }
    for (const [group, subjects] of Object.entries(day.catalog?.groups ?? {})) {
      for (const [id, entry] of Object.entries(subjects ?? {})) {
        const held = text[group]?.[id];
        if (held && held.date > day.date) {
          continue;
        }
        if (takesOver(entry, held)) {
          text[group] = text[group] ?? {};
          text[group][id] = {
            title: entry.title,
            description: entry.description,
            keywords: entry.keywords ?? [],
            source: entry.source ?? "fallback",
            date: day.date,
          };
        }
      }
    }
  }
  const sortKeys = obj =>
    Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
  return {
    version: CURRENT_VERSION,
    latestDate,
    imageCount: Object.keys(images).length,
    images: sortKeys(images),
    text: sortKeys(Object.fromEntries(Object.entries(text).map(([g, v]) => [g, sortKeys(v)]))),
  };
}
// --- buildCurrent end ---

// --- writeCurrent start ---
export async function writeCurrent(dir, { previous } = {}) {
  const days = [];
  for (const { date, folder } of await findDayDirs(dir)) {
    const manifest = await readJsonIfPresent(path.join(folder, "manifest.json"));
    if (!manifest) {
      continue;
    }
    days.push({
      date,
      manifest,
      catalog: await readJsonIfPresent(path.join(folder, "catalog.json")),
    });
  }
  const held = previous ?? (await readJsonIfPresent(path.join(dir, "current.json")));
  const current = buildCurrent(days, held);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "current.json"), JSON.stringify(current, null, 2));
  return { days: days.length, images: current.imageCount, latestDate: current.latestDate };
}
// --- writeCurrent end ---

// --- main start ---
export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  }
  if (!opts.dir) {
    throw new Error("--dir is required");
  }
  await fs.mkdir(opts.dir, { recursive: true });
  if (cmd === "sync") {
    const result = await syncFromLive(opts.dir, opts.base);
    console.log(JSON.stringify({ cmd, ...result }));
    return result;
  }
  if (cmd === "index") {
    const result = await writeIndex(opts.dir);
    console.log(JSON.stringify({ cmd, ...result }));
    return result;
  }
  if (cmd === "current") {
    const previous = opts.previous ? await readJsonIfPresent(opts.previous) : undefined;
    const result = await writeCurrent(opts.dir, { previous: previous ?? undefined });
    console.log(JSON.stringify({ cmd, ...result }));
    return result;
  }
  throw new Error(`unknown command ${cmd}`);
}
// --- main end ---

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
