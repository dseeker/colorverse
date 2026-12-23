#!/usr/bin/env node
/**
 * Archive helpers for the monthly Cloudflare Pages projects (plan v4 section 5).
 *
 *   node scripts/archive.js sync  --dir archive/2027-01 --base https://colorverse-archive-2027-01.pages.dev
 *   node scripts/archive.js index --dir archive/2027-01
 *   node scripts/archive.js current --dir archive/2027-01 [--previous archive/2026-12/current.json]
 *
 * sync   downloads every file listed in the live project's index.json that is
 *        not already on disk, or differs in size (cache miss path). A project
 *        confirmed not to exist yet = new month, no-op. Any other error fails.
 * guard  fails when a file of the live index is missing on disk (run before deploy).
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

// _headers is written by writeIndex and is not served by Pages: it is never indexed or synced.
const UNLISTED = new Set(["index.json", "_headers"]);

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
    } else if (!UNLISTED.has(rel)) {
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

// --- fetchRetry start ---
// Retries thrown errors and non-ok answers with backoff. `read` consumes the body inside
// the attempt, so a cut-off transfer is retried too. A 404 is returned as it is.
export async function fetchRetry(
  fetchImpl,
  url,
  { read = res => res, tries = 4, delayMs = 1000 } = {}
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetchImpl(url);
      if (res.status === 404) {
        return { status: 404, body: null };
      }
      if (!res.ok) {
        throw new Error(`${url} HTTP ${res.status}`);
      }
      return { status: res.status, body: await read(res) };
    } catch (err) {
      if (attempt >= tries) {
        throw err;
      }
      await new Promise(resolve => setTimeout(resolve, delayMs * 2 ** (attempt - 1)));
    }
  }
}
// --- fetchRetry end ---

// --- projectIsDeployed start ---
// Asks the Cloudflare API whether the Pages project behind `base` has a production
// deployment. null when there are no credentials to ask with.
export async function projectIsDeployed(base, fetchImpl = fetch, env = process.env, delayMs) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
  if (!account || !token) {
    return null;
  }
  const project = new URL(base).hostname.split(".")[0];
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/pages/projects/${project}`;
  const authed = target => fetchImpl(target, { headers: { Authorization: `Bearer ${token}` } });
  const { status, body } = await fetchRetry(authed, url, { read: res => res.json(), delayMs });
  if (status === 404) {
    return false;
  }
  if (!body?.result) {
    throw new Error(`${url}: unexpected answer`);
  }
  return Boolean(body.result.canonical_deployment);
}
// --- projectIsDeployed end ---

// --- fetchLiveJson start ---
// A JSON file of a live month project. null only when the project is confirmed not to
// exist yet. With Cloudflare credentials the API decides: no deployment = new month,
// whatever the pages.dev host answered (DNS failure, 404, 5xx). Without credentials
// only a 404 or a host that does not resolve counts. Every other failure throws.
export async function fetchLiveJson(
  base,
  file,
  fetchImpl = fetch,
  { delayMs, env = process.env } = {}
) {
  let failure = null;
  let absent = false;
  try {
    const { status, body } = await fetchRetry(fetchImpl, `${base}/${file}`, {
      read: res => res.json(),
      delayMs,
    });
    if (status !== 404) {
      return body;
    }
    failure = new Error(`${base}/${file} HTTP 404`);
    absent = true;
  } catch (err) {
    failure = err;
    absent = err.cause?.code === "ENOTFOUND";
  }
  const deployed = await projectIsDeployed(base, fetchImpl, env, delayMs);
  if (deployed === false || (deployed === null && absent)) {
    return null;
  }
  throw failure;
}
// --- fetchLiveJson end ---

// --- syncFromLive start ---
export async function syncFromLive(dir, base, fetchImpl = fetch, concurrency = 16, options = {}) {
  const index = await fetchLiveJson(base, "index.json", fetchImpl, options);
  if (!index) {
    return { downloaded: 0, newMonth: true };
  }
  const missing = [];
  for (const row of index.files) {
    if (UNLISTED.has(row.path)) {
      continue;
    }
    try {
      const stat = await fs.stat(path.join(dir, row.path));
      if (stat.size !== row.bytes) {
        missing.push(row.path);
      }
    } catch {
      missing.push(row.path);
    }
  }
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, missing.length) }, async () => {
    while (next < missing.length) {
      const rel = missing[next];
      next += 1;
      const { status, body } = await fetchRetry(fetchImpl, `${base}/${rel}`, {
        read: async res => Buffer.from(await res.arrayBuffer()),
        delayMs: options.delayMs,
      });
      if (status === 404) {
        throw new Error(`download ${rel} HTTP 404`);
      }
      await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await fs.writeFile(path.join(dir, rel), body);
    }
  });
  await Promise.all(runners);
  return { downloaded: missing.length, newMonth: false };
}
// --- syncFromLive end ---

// --- guardAgainstLive start ---
// Refuses a deploy that would drop a file the live project serves.
export async function guardAgainstLive(dir, base, fetchImpl = fetch, options = {}) {
  const index = await fetchLiveJson(base, "index.json", fetchImpl, options);
  const local = new Set(await walkFiles(dir));
  const live = (index?.files ?? []).map(row => row.path).filter(rel => !UNLISTED.has(rel));
  const lost = live.filter(rel => !local.has(rel));
  if (lost.length > 0) {
    throw new Error(
      `refusing to deploy: ${lost.length} of ${live.length} live files are missing, e.g. ${lost[0]}`
    );
  }
  return { live: live.length, local: local.size };
}
// --- guardAgainstLive end ---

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
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  for (const day of ordered) {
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
        thumbUrl: row.thumb ? `${archiveBase(day.date)}/${day.date}/${row.thumb}` : null,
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
  // The newest day that holds an image, from the images themselves.
  const latestDate = Object.values(images).reduce(
    (latest, image) => (!latest || image.date > latest ? image.date : latest),
    null
  );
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
  if (cmd === "guard") {
    const result = await guardAgainstLive(opts.dir, opts.base);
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
