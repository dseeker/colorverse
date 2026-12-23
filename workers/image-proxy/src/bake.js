/**
 * Scheduled daily bake for the image-proxy Worker (prebake-plan-v4, Worker route).
 *
 * Runs on a five-minute cron. Each tick does a small, resumable batch: one text batch
 * (gemma-4 through the AI binding, one group of the day) until the catalog is done, then up to
 * BAKE_TICK_IMAGE_CALLS (one) image call (flux-2-klein-4b). Images are staged in
 * IMAGE_CACHE with a 3-day TTL; the GitHub Action pulls them through the public
 * /bake/* routes and publishes the monthly archive.
 *
 * Budget: the day's ledger (text + images) lives in the state record and is
 * checked before every call. BAKE_MAX_IMAGES caps image calls per day (used for
 * smoke tests); it defaults to the planned 80 (rolling catalogue, planRollingDay).
 */
import {
  CONFIG_VERSION,
  GENERATE_SIZE,
  IMAGE_CALLS,
  NEURONS_PER_IMAGE,
  TEXT_CALL_NEURONS,
  USABLE_NEURONS,
  planRollingDay,
} from "../../../src/shared/bake-config.js";
import {
  createBudget,
  orderSlots,
  maxAttemptsForTier,
  slotKey,
  imagePromptFor,
  parseCatalogBatch,
  fallbackCategory,
  textBatches,
  canSpendText,
  textSystemPrompt,
  textUserPrompt,
  usedWordsFromState,
} from "../../../src/shared/bake-core.js";
import { CF_AI_MODEL } from "../../shared/constants.js";
import { relayText } from "./relay-text.js";

export const BAKE_TEXT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const BAKE_STAGE_TTL_SECONDS = 3 * 24 * 60 * 60;
export const BAKE_TICK_IMAGE_CALLS = 1;
// Failed calls in a row before the bake is considered stuck (reported in status;
// the bake already makes one call per tick).
export const BAKE_FAILURE_BREAK = 8;
const QUOTA_RE = /quota|429|exceed|allocation|\b4006\b/i;
// Errors where Cloudflare did not bill the call: 4006 (daily allowance) and 3030.
const REFUND_RE = /\b4006\b|\b3030\b|allocation/i;
export const BAKE_TEXT_CALL_ESTIMATE = TEXT_CALL_NEURONS; // 72
export const BAKE_TEXT_ACCEPT_RATIO = 0.75;
export const BAKE_TEXT_ERROR_LIMIT = 8;
const TEXT_BATCH_ATTEMPTS = 2;

// --- utcDay start ---
export function utcDay(date) {
  return date.toISOString().slice(0, 10);
}
// --- utcDay end ---

// --- stateKey start ---
export function stateKey(day) {
  return `bake:${day}:state`;
}
// --- stateKey end ---

// --- stagedKey start ---
export function stagedKey(day, key) {
  return `bake/${day}/${key}`;
}
// --- stagedKey end ---

// --- freshState start ---
export function freshState(day) {
  return {
    day,
    configVersion: CONFIG_VERSION,
    textDone: [],
    textAttempts: {},
    textErrors: [],
    textSpent: 0,
    spent: 0,
    calls: 0,
    catalog: {},
    categories: {},
    slots: {},
    updatedAt: null,
  };
}
// --- freshState end ---

// --- loadState start ---
export async function loadState(kv, day) {
  const raw = await kv.get(stateKey(day));
  return raw ? JSON.parse(raw) : freshState(day);
}
// --- loadState end ---

// --- saveState start ---
export async function saveState(kv, state, now) {
  state.updatedAt = now.toISOString();
  await kv.put(stateKey(state.day), JSON.stringify(state));
}
// --- saveState end ---

// --- maxImages start ---
export function maxImages(env) {
  const configured = Number(env.BAKE_MAX_IMAGES);
  return Number.isFinite(configured) && configured > 0
    ? Math.min(configured, IMAGE_CALLS)
    : IMAGE_CALLS;
}
// --- maxImages end ---

// --- plannedSlots start ---
// Memoised: planRollingDay sorts and hashes, and every tick needs the list several times.
const plannedCache = new Map();
export function plannedSlots(day) {
  if (!plannedCache.has(day)) {
    if (plannedCache.size >= 4) {
      plannedCache.clear();
    }
    plannedCache.set(day, orderSlots(planRollingDay(day)));
  }
  return plannedCache.get(day);
}
// --- plannedSlots end ---

// --- isSettled start ---
export function isSettled(state) {
  return plannedSlots(state.day).every(slot => {
    const row = state.slots[slotKey(slot)];
    return row && (row.status === "ok" || row.status === "absent");
  });
}
// --- isSettled end ---

const FALLBACK_TITLES = { trex: "T-Rex", "jack-o-lantern": "Jack-o'-Lantern" };
const TRAILING_WORDS = new Set(["with", "on", "a", "an", "of", "the", "in", "and", "at", "to"]);

// --- fallbackTitle start ---
export function fallbackTitle(id) {
  if (FALLBACK_TITLES[id]) {
    return FALLBACK_TITLES[id];
  }
  return id
    .split("-")
    .filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
// --- fallbackTitle end ---

// --- fallbackDescription start ---
export function fallbackDescription(prompt, max = 200) {
  const full = `A coloring page of ${prompt}.`;
  if (full.length <= max) {
    return full;
  }
  const words = full.slice(0, max - 1).split(" ");
  words.pop();
  while (words.length > 1 && TRAILING_WORDS.has(words.at(-1).toLowerCase())) {
    words.pop();
  }
  return `${words.join(" ").replace(/[,;:.\s]+$/, "")}.`;
}
// --- fallbackDescription end ---

// --- fallbackText start ---
export function fallbackText(subject) {
  return {
    title: fallbackTitle(subject.id),
    description: fallbackDescription(subject.prompt),
    keywords: subject.id.split("-").filter(Boolean),
    source: "fallback",
  };
}
// --- fallbackText end ---

// --- buildMultipart start ---
export function buildMultipart(fields) {
  const boundary = `----cvBoundary${Math.random().toString(16).slice(2)}`;
  let text = "";
  for (const [name, value] of Object.entries(fields)) {
    text += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  }
  text += `--${boundary}--\r\n`;
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}
// --- buildMultipart end ---

// --- base64ToBytes start ---
export function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
// --- base64ToBytes end ---

// --- jpegSize start ---
export function jpegSize(bytes) {
  for (let i = 2; i + 9 < bytes.length; i += 1) {
    const marker = bytes[i + 1];
    if (
      bytes[i] === 0xff &&
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      return {
        height: (bytes[i + 5] << 8) | bytes[i + 6],
        width: (bytes[i + 7] << 8) | bytes[i + 8],
      };
    }
  }
  return { width: null, height: null };
}
// --- jpegSize end ---

// --- generateImage start ---
export async function generateImage(env, prompt) {
  const { body, contentType } = buildMultipart({
    prompt,
    width: String(GENERATE_SIZE),
    height: String(GENERATE_SIZE),
  });
  const response = await env.AI.run(CF_AI_MODEL, { multipart: { body, contentType } });
  if (!response?.image) {
    throw new Error("no image in AI response");
  }
  const bytes = base64ToBytes(response.image);
  return { bytes, ...jpegSize(bytes) };
}
// --- generateImage end ---

// --- callText start ---
export async function callText(env, batch, promptOptions = {}, accept = undefined) {
  const messages = [
    { role: "system", content: textSystemPrompt() },
    { role: "user", content: textUserPrompt(batch, promptOptions) },
  ];
  const relayed = await relayText(env, messages, accept);
  if (relayed) {
    return relayed;
  }
  // Thinking is on by default and can use up max_tokens before any JSON is written.
  const result = await env.AI.run(BAKE_TEXT_MODEL, {
    messages,
    max_tokens: 4000,
    chat_template_kwargs: { enable_thinking: false },
  });
  const raw = result?.response ?? result?.choices?.[0]?.message?.content ?? "";
  return { raw, provider: "workers-ai" };
}
// --- callText end ---

// --- isQuotaError start ---
export function isQuotaError(message) {
  return QUOTA_RE.test(String(message ?? ""));
}
// --- isQuotaError end ---

// --- isRefundableError start ---
export function isRefundableError(message) {
  return REFUND_RE.test(String(message ?? ""));
}
// --- isRefundableError end ---

// Previous model text carried forward: { catalog: {group: {id: entry}}, categories: {group: entry} }.
// --- fillGroupsFromFallback start ---
export function fillGroupsFromFallback(state, batch, previous = {}) {
  applyTextBatch(state, batch, {}, {}, previous);
}
// --- fillGroupsFromFallback end ---

// --- recordTextError start ---
export function recordTextError(state, batchIndex, message) {
  const errors = Array.isArray(state.textErrors) ? state.textErrors : [];
  errors.push(`batch ${batchIndex}: ${String(message)}`.slice(0, 160));
  state.textErrors = errors.slice(-BAKE_TEXT_ERROR_LIMIT);
}
// --- recordTextError end ---

// --- applyTextBatch start ---
// A subject with no valid text from the model keeps the previous day's model text
// (`previous`), and only then the fallback. Same for the category.
export function applyTextBatch(state, batch, items, categories = {}, previous = {}) {
  state.categories = state.categories ?? {};
  for (const group of batch) {
    const oldItems = previous.catalog?.[group.key] ?? {};
    state.categories[group.key] =
      categories[group.key] ?? previous.categories?.[group.key] ?? fallbackCategory(group);
    state.catalog[group.key] = Object.fromEntries(
      group.subjects.map(s => [s.id, items[s.id] ?? oldItems[s.id] ?? fallbackText(s)])
    );
  }
}
// --- applyTextBatch end ---

// Yesterday's category titles from the previous day's saved state (a KV read, no
// network call). Empty when there is none.
// --- previousDayTitles start ---
export async function previousDayTitles(env, day) {
  try {
    const prev = new Date(new Date(`${day}T00:00:00Z`).getTime() - 86400000)
      .toISOString()
      .slice(0, 10);
    const raw = await env.IMAGE_CACHE.get(stateKey(prev));
    const categories = raw ? (JSON.parse(raw).categories ?? {}) : {};
    return Object.values(categories)
      .filter(entry => entry?.source === "model")
      .map(entry => entry.title)
      .filter(title => typeof title === "string");
  } catch {
    return [];
  }
}
// --- previousDayTitles end ---

// Newest earlier model text for the batch's groups, from the saved states of up to
// 14 earlier days (the group of the day was last baked a cycle ago). A KV read per
// day, only when a batch failed. Entries that were fallback text are not carried.
// --- previousCatalog start ---
export async function previousCatalog(env, day, batch, lookbackDays = 14) {
  const out = { catalog: {}, categories: {} };
  const wanted = new Set(batch.map(g => g.key));
  for (let back = 1; back <= lookbackDays && wanted.size > 0; back += 1) {
    try {
      const prev = new Date(new Date(`${day}T00:00:00Z`).getTime() - back * 86400000)
        .toISOString()
        .slice(0, 10);
      const raw = await env.IMAGE_CACHE.get(stateKey(prev));
      const old = raw ? JSON.parse(raw) : null;
      for (const group of batch) {
        const items = old?.catalog?.[group.key];
        if (!items || !wanted.has(group.key)) {
          continue;
        }
        const modelItems = Object.fromEntries(
          Object.entries(items).filter(([, entry]) => entry?.source === "model")
        );
        if (Object.keys(modelItems).length === 0) {
          continue;
        }
        out.catalog[group.key] = modelItems;
        if (old.categories?.[group.key]?.source === "model") {
          out.categories[group.key] = old.categories[group.key];
        }
        wanted.delete(group.key);
      }
    } catch {
      // unreadable day: keep looking
    }
  }
  return out;
}
// --- previousCatalog end ---

// --- runTextStep start ---
export async function runTextStep(env, state) {
  const batchIndex = state.textDone.length;
  const batch = textBatches(state.day)[batchIndex];
  const expected = batch.flatMap(g => g.subjects.map(s => s.id));
  if (!canSpendText(state.textSpent, BAKE_TEXT_CALL_ESTIMATE)) {
    fillGroupsFromFallback(state, batch, await previousCatalog(env, state.day, batch));
    state.textDone.push(batchIndex);
    return { batchIndex, outcome: "fallback-budget" };
  }
  state.textSpent += BAKE_TEXT_CALL_ESTIMATE;
  state.spent += BAKE_TEXT_CALL_ESTIMATE;
  const avoidTitles = await previousDayTitles(env, state.day);
  let parsed;
  let quota = false;
  try {
    const groupKeys = batch.map(g => g.key);
    const parse = raw => parseCatalogBatch(raw, expected, groupKeys, { avoidTitles });
    const reply = await callText(
      env,
      batch,
      { day: state.day, batchIndex, usedWords: usedWordsFromState(state), avoidTitles },
      raw => parse(raw).validCount >= expected.length * BAKE_TEXT_ACCEPT_RATIO
    );
    state.textProvider = reply.provider;
    // A Relay reply used no neurons: take the charge back.
    if (reply.provider !== "workers-ai") {
      state.textSpent = Math.max(0, state.textSpent - BAKE_TEXT_CALL_ESTIMATE);
      state.spent = Math.max(0, state.spent - BAKE_TEXT_CALL_ESTIMATE);
    }
    parsed = parse(reply.raw);
  } catch (err) {
    // 4006 / 3030: the call was not billed, so take the charge back.
    if (isRefundableError(err.message)) {
      state.textSpent = Math.max(0, state.textSpent - BAKE_TEXT_CALL_ESTIMATE);
      state.spent = Math.max(0, state.spent - BAKE_TEXT_CALL_ESTIMATE);
    }
    quota = isQuotaError(err.message);
    parsed = {
      ok: false,
      items: {},
      categories: {},
      errors: [err.message],
      invalid: [],
      validCount: 0,
    };
  }
  const attempts = (state.textAttempts[batchIndex] ?? 0) + 1;
  state.textAttempts[batchIndex] = attempts;
  if (!parsed.ok) {
    recordTextError(state, batchIndex, parsed.errors.join("; "));
  }
  const accepted = parsed.validCount >= expected.length * BAKE_TEXT_ACCEPT_RATIO;
  // A quota error is final for the day: no second text call.
  if (accepted || quota || attempts >= TEXT_BATCH_ATTEMPTS) {
    const needsCarry =
      parsed.validCount < expected.length || batch.some(g => !parsed.categories?.[g.key]);
    const previous = needsCarry ? await previousCatalog(env, state.day, batch) : {};
    applyTextBatch(state, batch, parsed.items, parsed.categories, previous);
    state.textDone.push(batchIndex);
    let outcome = "ok";
    if (parsed.validCount === 0) {
      outcome = "fallback-invalid";
    } else if (!parsed.ok) {
      outcome = "partial";
    }
    return { batchIndex, outcome, validCount: parsed.validCount, errors: parsed.errors };
  }
  return { batchIndex, outcome: "retry", errors: parsed.errors };
}
// --- runTextStep end ---

// --- attemptSlot start ---
export async function attemptSlot(env, state, day, slot) {
  const key = slotKey(slot);
  const current = state.slots[key] ?? { status: "pending", attempts: 0 };
  current.attempts += 1;
  try {
    const image = await generateImage(env, imagePromptFor(slot));
    await env.IMAGE_CACHE.put(stagedKey(day, key), image.bytes, {
      expirationTtl: BAKE_STAGE_TTL_SECONDS,
    });
    current.status = "ok";
    current.width = image.width;
    current.height = image.height;
    state.consecutiveFailures = 0;
  } catch (err) {
    state.consecutiveFailures = (state.consecutiveFailures ?? 0) + 1;
    console.error(`[bake] ${day} ${key} failed: ${err.message}`);
    current.lastError = String(err.message).slice(0, 200);
    if (isRefundableError(err.message)) {
      // The charge was added before the call; this one was not billed.
      state.spent = Math.max(0, state.spent - NEURONS_PER_IMAGE);
    }
    if (isQuotaError(err.message)) {
      current.status = "absent";
      current.reason = "quota";
    } else if (current.attempts >= maxAttemptsForTier(slot.tier)) {
      current.status = "absent";
      current.reason = "failed";
    }
  }
  state.slots[key] = current;
  return current;
}
// --- attemptSlot end ---

// --- runImageStep start ---
export async function runImageStep(env, state, day) {
  const cap = maxImages(env);
  const budget = createBudget({ initialSpent: state.spent, usable: USABLE_NEURONS });
  const pending = plannedSlots(day).filter(slot => {
    const current = state.slots[slotKey(slot)];
    return !current || current.status === "pending";
  });
  const tickLimit = BAKE_TICK_IMAGE_CALLS;
  const jobs = [];
  for (const slot of pending) {
    if (jobs.length >= tickLimit || state.calls >= cap) {
      break;
    }
    if (!budget.canSpendImage()) {
      state.slots[slotKey(slot)] = { status: "absent", attempts: 0, reason: "budget" };
      continue;
    }
    budget.spend(NEURONS_PER_IMAGE);
    state.calls += 1;
    state.spent = budget.spent;
    jobs.push(slot);
  }
  const rows = await Promise.all(jobs.map(slot => attemptSlot(env, state, day, slot)));
  // The daily allowance is gone: stop the day, no retries and no more calls.
  const stopped = rows.some(row => row.reason === "quota");
  if (stopped) {
    state.stopReason = "quota";
  }
  // Full daily allowance used up (retries included): slots still waiting can
  // never run, so settle them. A smoke-test cap below the allowance does not.
  if (stopped || state.calls >= IMAGE_CALLS) {
    const reason = stopped ? "quota" : "cap";
    for (const slot of pending) {
      const key = slotKey(slot);
      const current = state.slots[key];
      if (!current || current.status === "pending") {
        state.slots[key] = { status: "absent", attempts: current?.attempts ?? 0, reason };
      }
    }
  }
  return { attempted: jobs.length, spent: state.spent };
}
// --- runImageStep end ---

// --- runBakeTick start ---
export async function runBakeTick(env, now = new Date()) {
  if (!env.AI || !env.IMAGE_CACHE) {
    return { skipped: "missing AI or IMAGE_CACHE binding" };
  }
  const day = utcDay(now);
  const state = await loadState(env.IMAGE_CACHE, day);
  let summary;
  if (state.textDone.length < textBatches(day).length) {
    summary = { step: "text", ...(await runTextStep(env, state)) };
  } else if (!isSettled(state)) {
    summary = { step: "images", ...(await runImageStep(env, state, day)) };
  } else {
    // Settled days write nothing: KV allows 1,000 writes per day.
    return { day, step: "done", calls: state.calls, spent: state.spent };
  }
  await saveState(env.IMAGE_CACHE, state, now);
  return { day, ...summary, calls: state.calls, spent: state.spent };
}
// --- runBakeTick end ---

// --- statusPayload start ---
export function statusPayload(state) {
  const planned = plannedSlots(state.day);
  const complete = planned.every(slot => {
    const row = state.slots[slotKey(slot)];
    return row && (row.status === "ok" || row.status === "absent");
  });
  return { ...state, categories: state.categories ?? {}, complete, plannedImages: planned.length };
}
// --- statusPayload end ---

// --- serveStagedImage start ---
export async function serveStagedImage(env, day, key, cors) {
  const bytes = await env.IMAGE_CACHE.get(stagedKey(day, key), "arrayBuffer");
  if (!bytes) {
    return new Response("not staged", { status: 404, headers: cors });
  }
  return new Response(bytes, {
    status: 200,
    headers: { ...cors, "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400" },
  });
}
// --- serveStagedImage end ---

// --- isAdminRequest start ---
export function isAdminRequest(request, env) {
  return (
    typeof env.CRON_ADMIN_TOKEN === "string" &&
    env.CRON_ADMIN_TOKEN !== "" &&
    request.headers.get("Authorization") === `Bearer ${env.CRON_ADMIN_TOKEN}`
  );
}
// --- isAdminRequest end ---

// --- redactStatus start ---
// Public status keeps lastError truncated to 160 characters, for diagnosing
// failed image calls. Only the admin view has the full text.
export function redactStatus(payload) {
  const slots = Object.fromEntries(
    Object.entries(payload.slots).map(([key, row]) => {
      const rest = { ...row };
      if (rest.lastError) {
        rest.lastError = rest.lastError.slice(0, 160);
      }
      return [key, rest];
    })
  );
  const textErrors = (payload.textErrors ?? []).map(e => String(e).slice(0, 160));
  return { ...payload, slots, textErrors, categories: payload.categories ?? {} };
}
// --- redactStatus end ---

// --- rerunTextRoute start ---
// Admin only: clear the day's text pass so the next cron tick runs all four batches
// again. The text ledger is reset with it; the image ledger is left as it is.
export async function rerunTextRoute(request, url, env, cors) {
  const json = (body, status) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  if (!isAdminRequest(request, env)) {
    return json({ error: "unauthorized" }, 401);
  }
  const day = url.searchParams.get("day") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return json({ error: "bad day" }, 400);
  }
  const state = await loadState(env.IMAGE_CACHE, day);
  state.textDone = [];
  state.textAttempts = {};
  state.textErrors = [];
  state.catalog = {};
  state.categories = {};
  state.textSpent = 0;
  await saveState(env.IMAGE_CACHE, state, new Date());
  return json(
    { day, reset: "text", note: "the next cron tick (within 5 minutes) runs the text pass" },
    200
  );
}
// --- rerunTextRoute end ---

// --- serveBakeRoute start ---
export async function serveBakeRoute(request, url, env, cors) {
  const day = url.searchParams.get("day") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return new Response(JSON.stringify({ error: "bad day" }), {
      status: 400,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  if (url.pathname === "/bake/status") {
    const state = await loadState(env.IMAGE_CACHE, day);
    const payload = statusPayload(state);
    const body = isAdminRequest(request, env) ? payload : redactStatus(payload);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  if (url.pathname === "/bake/file") {
    const key = url.searchParams.get("key") ?? "";
    return serveStagedImage(env, day, key, cors);
  }
  return new Response("not found", { status: 404, headers: cors });
}
// --- serveBakeRoute end ---
