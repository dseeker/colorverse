#!/usr/bin/env node
/**
 * Alternative image provider for the daily bake: renders one day's planned slots
 * with Relay (https://llm.endemicmedia.com, POST /v1/batch/images) and writes the
 * same archive day folder as scripts/bake-pull.js. Off by default: the daily
 * workflow uses it only when the provider is "relay". No Cloudflare AI call is made
 * here; catalog text is read from the Worker's public /bake/status when it answers.
 *
 * Usage: RELAY_API_KEY=... node scripts/bake-relay.js --date YYYY-MM-DD --out archive/YYYY-MM/YYYY-MM-DD
 *   [--model colab-flux2klein4b-multi] [--limit N] [--chunk 20] [--timeout-min 60]
 *   [--state .relay/YYYY-MM-DD.json] [--index false]
 *
 * Resume: run again with the same --out and --state. Slots already on disk are
 * skipped and jobs still recorded in the state file are polled, not resubmitted.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  yesterdayUtc,
  toWebp,
  toThumb,
  countStatuses,
  buildManifest,
  buildCatalog,
  assertValid,
  parseArgs,
  loadPreviousCurrent,
  DEFAULT_BASE,
} from "./bake-pull.js";
import { writeCurrent, readJsonIfPresent } from "./archive.js";
import { planRollingDay, fnv1a, GENERATE_SIZE } from "../src/shared/bake-config.js";
import { orderSlots, slotKey, imagePromptFor } from "../src/shared/bake-core.js";
import { validateCatalog, validateManifest } from "../src/shared/schema.js";

export const RELAY_BASE = "https://llm.endemicmedia.com";
export const DEFAULT_MODEL = "colab-flux2klein4b-multi";
const DEFAULT_CHUNK = 20;
const DEFAULT_TIMEOUT_MIN = 60;
const POLL_MS = 15000;
const MAX_ATTEMPTS = 2;
const HTTP_TRIES = 5;
const MAX_WAIT_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 2 * 60 * 1000;
const PENDING_STATES = ["queued", "running"];

// --- defaultSleep start ---
function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
// --- defaultSleep end ---

/**
 * One authorised request. 429 rate_limited waits Retry-After. A GET is also
 * retried on 5xx and network errors. A POST is retried only on 429 and 503,
 * because after any other failure the job may exist already. A daily or image cap
 * is not retried.
 */
// --- createClient start ---
export function createClient({
  apiKey,
  base = RELAY_BASE,
  fetchImpl = fetch,
  sleep = defaultSleep,
}) {
  // --- request start ---
  async function request(route, { method = "GET", body, binary = false } = {}) {
    const headers = { Authorization: `Bearer ${apiKey}` };
    if (body) {
      headers["Content-Type"] = "application/json";
    }
    for (let attempt = 1; ; attempt += 1) {
      const backoff = 2000 * 2 ** (attempt - 1);
      let res;
      try {
        res = await fetchImpl(`${base}${route}`, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (res.ok) {
          return binary ? Buffer.from(await res.arrayBuffer()) : await res.json();
        }
      } catch (err) {
        if (method !== "GET" || attempt >= HTTP_TRIES) {
          throw err;
        }
        await sleep(backoff);
        continue;
      }
      const code = (await res.json().catch(() => null))?.error?.code ?? "";
      const capped = code === "daily_cap_exceeded" || code === "image_cap_exceeded";
      const retryable =
        (res.status === 429 && !capped) ||
        res.status === 503 ||
        (method === "GET" && res.status >= 500);
      const retryAfter = Number(res.headers?.get("retry-after")) * 1000;
      const wait = retryAfter > 0 ? retryAfter : backoff;
      if (!retryable || attempt >= HTTP_TRIES || wait > MAX_WAIT_MS) {
        const error = new Error(`${method} ${route} -> HTTP ${res.status} ${code}`.trim());
        error.status = res.status;
        error.code = code;
        throw error;
      }
      await sleep(wait);
    }
  }
  // --- request end ---
  return { request };
}
// --- createClient end ---

// --- batchBody start ---
export function batchBody(slots, { model, day, attempts = {} }) {
  return {
    model,
    size: { width: GENERATE_SIZE, height: GENERATE_SIZE },
    images: slots.map((slot, i) => ({
      ref: `s${i}`,
      prompt: imagePromptFor(slot),
      seed: fnv1a(`${day}|${slotKey(slot)}|${attempts[slotKey(slot)] ?? 0}`) % 2147483647,
    })),
  };
}
// --- batchBody end ---

/**
 * Job records ({ id, refs: { ref: slotKey } }) from a 202 answer: one job for a
 * -multi model, else one job per image (matched by item ref, or by order).
 */
// --- jobsFromResponse start ---
export function jobsFromResponse(response, keys) {
  const all = Object.fromEntries(keys.map((key, i) => [`s${i}`, key]));
  if (!Array.isArray(response?.jobs)) {
    if (!response?.id) {
      throw new Error("batch answer holds no job id");
    }
    return [{ id: response.id, refs: all }];
  }
  return response.jobs.map((job, i) => {
    const refs = (job.items ?? []).map(item => item.ref).filter(ref => all[ref]);
    const own = refs.length > 0 ? refs : [job.ref && all[job.ref] ? job.ref : `s${i}`];
    return { id: job.id, refs: Object.fromEntries(own.map(ref => [ref, all[ref]])) };
  });
}
// --- jobsFromResponse end ---

// Artifact id (or null) per ref of a finished job. Items can succeed in a failed job.
// --- jobResults start ---
export function jobResults(job, refs) {
  return Object.keys(refs).map(ref => {
    const item = job.items?.find(entry => entry.ref === ref);
    let id = null;
    if (item) {
      const named = job.artifacts?.find(a => a.name === item.artifact_name);
      id = item.status === "failed" ? null : (item.artifact_id ?? named?.id ?? null);
    } else if (job.status === "succeeded" && Object.keys(refs).length === 1) {
      id = job.artifacts?.[0]?.id ?? null;
    }
    return { key: refs[ref], artifactId: id };
  });
}
// --- jobResults end ---

// Writes the image and its thumbnail under the slot key, as bake-pull does.
// --- writeImage start ---
export async function writeImage(outDir, key, bytes) {
  const webp = await toWebp(bytes);
  const thumb = await toThumb(bytes);
  await fs.mkdir(path.dirname(path.join(outDir, `${key}.webp`)), { recursive: true });
  await fs.writeFile(path.join(outDir, `${key}.thumb.webp`), thumb);
  await fs.writeFile(path.join(outDir, `${key}.webp`), webp);
}
// --- writeImage end ---

// ok rows of an earlier run (or of a Worker pull) whose files are still on disk.
// --- existingRows start ---
export async function existingRows(outDir) {
  const manifest = await readJsonIfPresent(path.join(outDir, "manifest.json"));
  const rows = {};
  for (const row of manifest?.slots ?? []) {
    if (row.status !== "ok") {
      continue;
    }
    try {
      await fs.access(path.join(outDir, row.file));
      await fs.access(path.join(outDir, row.thumb));
      rows[row.key] = { status: "ok", attempts: row.attempts };
    } catch {
      // A missing file is rendered again.
    }
  }
  return rows;
}
// --- existingRows end ---

// Catalog text: the Worker's staged state, else what an earlier run wrote.
// --- loadCatalogText start ---
export async function loadCatalogText({ workerBase, day, outDir, fetchImpl = fetch }) {
  const local = await readJsonIfPresent(path.join(outDir, "catalog.json"));
  const held = {
    catalog: local?.groups ?? {},
    categories: Object.fromEntries((local?.categories ?? []).map(c => [c.key, c])),
  };
  try {
    const res = await fetchImpl(`${workerBase}/bake/status?day=${day}`);
    if (!res.ok) {
      return held;
    }
    const state = await res.json();
    return {
      catalog: { ...held.catalog, ...(state.catalog ?? {}) },
      categories: { ...held.categories, ...(state.categories ?? {}) },
    };
  } catch {
    return held;
  }
}
// --- loadCatalogText end ---

// --- saveState start ---
async function saveState(file, state) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(state, null, 2));
}
// --- saveState end ---

/**
 * Render the day's missing slots, then write images, manifest.json, catalog.json
 * and current.json.
 */
// --- bakeDay start ---
export async function bakeDay({
  day,
  outDir,
  apiKey,
  model = DEFAULT_MODEL,
  base = RELAY_BASE,
  workerBase = DEFAULT_BASE,
  stateFile = path.join(".relay", `${day}.json`),
  limit,
  chunk = DEFAULT_CHUNK,
  timeoutMs = DEFAULT_TIMEOUT_MIN * 60 * 1000,
  pollMs = POLL_MS,
  fetchImpl = fetch,
  sleep = defaultSleep,
  now = Date.now,
  previousCurrent,
  writeCurrentIndex = true,
}) {
  if (!apiKey) {
    throw new Error("RELAY_API_KEY is not set");
  }
  const client = createClient({ apiKey, base, fetchImpl, sleep });
  const deadline = now() + timeoutMs;
  const saved = await readJsonIfPresent(stateFile);
  const state = saved?.date === day ? saved : { date: day, jobs: [], attempts: {} };
  const rows = await existingRows(outDir);
  const slots = orderSlots(planRollingDay(day));
  const targets = slots.slice(0, limit ?? slots.length);
  const tries = {};
  const reasons = {};
  let stopSubmit = false;

  // --- missing start ---
  const missing = () => {
    const pending = new Set(state.jobs.flatMap(job => Object.values(job.refs)));
    return targets.filter(slot => {
      const key = slotKey(slot);
      return !rows[key] && !pending.has(key) && (tries[key] ?? 0) < MAX_ATTEMPTS;
    });
  };
  // --- missing end ---

  // --- submit start ---
  const submit = async () => {
    const todo = missing();
    for (let i = 0; i < todo.length && !stopSubmit && now() < deadline; i += chunk) {
      const part = todo.slice(i, i + chunk);
      const keys = part.map(slotKey);
      let response;
      try {
        response = await client.request("/v1/batch/images", {
          method: "POST",
          body: batchBody(part, { model, day, attempts: state.attempts }),
        });
      } catch (err) {
        // A bad request or key cannot succeed later: fail loudly.
        if (err.status >= 400 && err.status < 429) {
          throw err;
        }
        console.error(`submit failed: ${err.message}`);
        keys.forEach(key => (reasons[key] = err.code || "submit-failed"));
        stopSubmit = true;
        return;
      }
      for (const key of keys) {
        tries[key] = (tries[key] ?? 0) + 1;
        state.attempts[key] = (state.attempts[key] ?? 0) + 1;
      }
      state.jobs.push(...jobsFromResponse(response, keys));
      await saveState(stateFile, state);
    }
  };
  // --- submit end ---

  // --- collect start ---
  const collect = async record => {
    let job;
    try {
      job = await client.request(`/v1/media/jobs/${record.id}`);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        throw err;
      }
      console.error(`poll ${record.id}: ${err.message}`);
      // A job Relay no longer knows is dropped so its slots are sent again.
      return err.status === 404;
    }
    if (PENDING_STATES.includes(job.status)) {
      return false;
    }
    for (const { key, artifactId } of jobResults(job, record.refs)) {
      if (!artifactId) {
        reasons[key] = job.error?.code || "render-failed";
        continue;
      }
      try {
        const bytes = await client.request(`/v1/media/artifacts/${artifactId}`, { binary: true });
        await writeImage(outDir, key, bytes);
        rows[key] = { status: "ok", attempts: state.attempts[key] ?? 1 };
      } catch (err) {
        console.error(`image ${key}: ${err.message}`);
        reasons[key] = "download-failed";
      }
    }
    return true;
  };
  // --- collect end ---

  await submit();
  while (state.jobs.length > 0) {
    let finished = false;
    for (const record of [...state.jobs]) {
      if (await collect(record)) {
        state.jobs = state.jobs.filter(job => job.id !== record.id);
        await saveState(stateFile, state);
        finished = true;
      }
    }
    if (finished) {
      await submit();
    }
    if (state.jobs.length === 0) {
      break;
    }
    if (now() >= deadline) {
      console.error(`timed out with ${state.jobs.length} job(s) pending; run again to resume`);
      break;
    }
    await sleep(pollMs);
  }

  const pending = new Set(state.jobs.flatMap(job => Object.values(job.refs)));
  for (const slot of slots) {
    const key = slotKey(slot);
    if (!rows[key]) {
      const reason = pending.has(key) ? "timeout" : (reasons[key] ?? "unsettled");
      rows[key] = { status: "absent", attempts: state.attempts[key] ?? 0, reason };
    }
  }
  if (!Object.values(rows).some(row => row.status === "ok")) {
    throw new Error("no image was rendered, nothing written");
  }
  const text = await loadCatalogText({ workerBase, day, outDir, fetchImpl });
  const complete = slots.every(slot => rows[slotKey(slot)].status === "ok");
  const dayState = { ...text, slots: rows, complete };
  const manifest = buildManifest(dayState, day);
  const catalog = buildCatalog(dayState, day);
  manifest.counts = countStatuses(manifest.slots);
  assertValid("manifest.json", validateManifest(manifest));
  assertValid("catalog.json", validateCatalog(catalog));
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  await fs.writeFile(path.join(outDir, "catalog.json"), JSON.stringify(catalog, null, 2));
  if (writeCurrentIndex) {
    await writeCurrent(path.dirname(outDir), { previous: previousCurrent });
  }
  return { date: day, outDir, complete, counts: manifest.counts, provider: "relay", model };
}
// --- bakeDay end ---

// --- main start ---
export async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const day = args.date ?? yesterdayUtc();
  const outDir = args.out ?? path.join("archive", day.slice(0, 7), day);
  const writeCurrentIndex = args.index !== "false";
  const previousCurrent = writeCurrentIndex
    ? await loadPreviousCurrent(path.dirname(outDir), day)
    : undefined;
  const summary = await bakeDay({
    day,
    outDir,
    apiKey: env.RELAY_API_KEY,
    model: args.model || env.RELAY_MODEL || DEFAULT_MODEL,
    stateFile: args.state,
    limit: args.limit ? Number(args.limit) : undefined,
    chunk: args.chunk ? Number(args.chunk) : undefined,
    timeoutMs: args["timeout-min"] ? Number(args["timeout-min"]) * 60 * 1000 : undefined,
    previousCurrent,
    writeCurrentIndex,
  });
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
