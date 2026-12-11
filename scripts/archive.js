#!/usr/bin/env node
/**
 * Archive helpers for the monthly Cloudflare Pages projects (plan v4 section 5).
 *
 *   node scripts/archive.js sync  --dir archive/2027-01 --base https://colorverse-archive-2027-01.pages.dev
 *   node scripts/archive.js index --dir archive/2027-01
 *
 * sync   downloads every file listed in the live project's index.json that is
 *        not already on disk (cache miss path). Missing index = new month, no-op.
 * index  writes index.json (every file with size) and _headers (CORS for the
 *        manifest fetch and PDF export) so the next sync knows what exists.
 */
import fs from "node:fs/promises";
import path from "node:path";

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
  throw new Error(`unknown command ${cmd}`);
}
// --- main end ---

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
