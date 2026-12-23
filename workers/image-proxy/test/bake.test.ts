import { describe, it, expect, afterEach } from "vitest";
import worker from "../src/index.js";
import {
  BAKE_FAILURE_BREAK,
  BAKE_TICK_IMAGE_CALLS,
  isQuotaError,
  isRefundableError,
  BAKE_TEXT_MODEL,
  BAKE_TEXT_CALL_ESTIMATE,
  fallbackText,
  redactStatus,
  statusPayload,
  BAKE_STAGE_TTL_SECONDS,
  freshState,
  jpegSize,
  loadState,
  maxImages,
  runBakeTick,
  stagedKey,
  stateKey,
} from "../src/bake.js";
import { CF_AI_MODEL } from "../../shared/constants.js";
import { textBatches, orderSlots, slotKey } from "../../../src/shared/bake-core.js";
import { isSettled } from "../src/bake.js";
import {
  planRollingDay,
  IMAGE_CALLS,
  NEURONS_PER_IMAGE,
  USABLE_NEURONS,
} from "../../../src/shared/bake-config.js";

const BASE = "https://image-proxy.example.com";
const DAY = "2026-12-09";
const NOW = new Date(`${DAY}T10:00:00Z`);

/* ---- helpers ---- */

// --- fakeJpeg start ---
function fakeJpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
  ]);
  return bytes;
}
// --- fakeJpeg end ---

// --- makeKV start ---
function makeKV() {
  const values = new Map<string, any>();
  const puts: Array<{ key: string; opts?: any }> = [];
  return {
    values,
    puts,
    async get(key: string) {
      return values.has(key) ? values.get(key) : null;
    },
    async put(key: string, value: any, opts?: any) {
      values.set(key, value);
      puts.push({ key, opts });
    },
  };
}
// --- makeKV end ---

// --- allTextItems start ---
function allTextItems(): Record<string, { title: string; description: string }> {
  const subjects = textBatches()
    .flat()
    .flatMap((group: any) => group.subjects);
  return Object.fromEntries(
    subjects.map((s: any) => [
      s.id,
      { title: `Title ${s.id}`, description: `A coloring page of ${s.id}.` },
    ])
  );
}
// --- allTextItems end ---

// --- makeAI start ---
function makeAI(
  options: { text?: string | string[]; imageError?: string; textError?: string } = {}
) {
  const calls: Array<{ model: string; input: any }> = [];
  return {
    calls,
    async run(model: string, input: any) {
      calls.push({ model, input });
      if (model === BAKE_TEXT_MODEL) {
        if (options.textError) {
          throw new Error(options.textError);
        }
        const textCalls = calls.filter(c => c.model === BAKE_TEXT_MODEL).length;
        const response = Array.isArray(options.text)
          ? options.text[Math.min(textCalls, options.text.length) - 1]
          : (options.text ?? JSON.stringify({ items: allTextItems() }));
        return { response };
      }
      if (options.imageError) {
        throw new Error(options.imageError);
      }
      return { image: btoa(String.fromCharCode(...fakeJpeg(512, 512))) };
    },
  };
}
// --- makeAI end ---

// --- makeEnv start ---
function makeEnv(
  ai: ReturnType<typeof makeAI>,
  kv: ReturnType<typeof makeKV>,
  extra: Record<string, string> = {}
) {
  return { AI: ai, IMAGE_CACHE: kv, ALLOWED_ORIGINS: "*", ...extra };
}
// --- makeEnv end ---

// --- seedState start ---
async function seedState(kv: ReturnType<typeof makeKV>, patch: Record<string, unknown> = {}) {
  const state: any = freshState(DAY);
  state.textDone = textBatches(DAY).map((_: unknown, i: number) => i);
  Object.assign(state, patch);
  await kv.put(stateKey(DAY), JSON.stringify(state));
  return state;
}
// --- seedState end ---

// --- fetchWorker start ---
function fetchWorker(path: string, env: any) {
  return worker.fetch(new Request(`${BASE}${path}`), env, { waitUntil: () => {} } as any);
}
// --- fetchWorker end ---

describe("text step", () => {
  it("stores the catalog for batch 0 and advances textDone", async () => {
    const kv = makeKV();
    const ai = makeAI();
    const result: any = await runBakeTick(makeEnv(ai, kv), NOW);
    expect(result.step).toBe("text");
    expect(ai.calls).toHaveLength(1);
    expect(ai.calls[0].model).toBe(BAKE_TEXT_MODEL);
    const state = await loadState(kv, DAY);
    expect(state.textDone).toEqual([0]);
    expect(state.textSpent).toBe(BAKE_TEXT_CALL_ESTIMATE);
    expect(state.catalog[textBatches(DAY)[0][0].key]).toBeDefined();
  });

  it("falls back after two invalid replies", async () => {
    const kv = makeKV();
    const env = makeEnv(makeAI({ text: "not json" }), kv);
    const first: any = await runBakeTick(env, NOW);
    expect(first.outcome).toBe("retry");
    expect((await loadState(kv, DAY)).textDone).toEqual([]);
    const second: any = await runBakeTick(env, NOW);
    expect(second.outcome).toBe("fallback-invalid");
    const state = await loadState(kv, DAY);
    expect(state.textDone).toEqual([0]);
    expect(state.catalog[textBatches(DAY)[0][0].key]).toBeDefined();
  });
});

// --- itemsExcept start ---
function itemsExcept(missing: string[]) {
  const items: Record<string, any> = {};
  const batch0 = textBatches(DAY)[0].flatMap((g: any) => g.subjects.map((s: any) => s.id));
  for (const id of batch0) {
    if (!missing.includes(id)) {
      items[id] = {
        title: `Title ${id}`,
        description: `A coloring page of ${id}.`,
        keywords: ["one", "two", "three"],
      };
    }
  }
  return JSON.stringify({ items });
}
// --- itemsExcept end ---

describe("text step acceptance and fallback", () => {
  it("accepts a batch with 1 of 8 subjects missing and fills only that one", async () => {
    const kv = makeKV();
    const group = textBatches(DAY)[0][0];
    const missing = group.subjects[0].id;
    const ai = makeAI({ text: itemsExcept([missing]) });
    const result: any = await runBakeTick(makeEnv(ai, kv), NOW);
    expect(result.outcome).toBe("partial");
    const state: any = await loadState(kv, DAY);
    expect(state.textDone).toEqual([0]);
    expect(ai.calls).toHaveLength(1);
    expect(state.catalog[group.key][missing].source).toBe("fallback");
    for (const s of group.subjects.slice(1)) {
      expect(state.catalog[group.key][s.id].source).toBe("model");
    }
    expect(state.textErrors).toHaveLength(1);
  });

  it("retries below 75% valid, then accepts the valid items", async () => {
    const kv = makeKV();
    const ids = textBatches(DAY)[0].flatMap((g: any) => g.subjects.map((s: any) => s.id));
    const missing = ids.slice(0, Math.ceil(ids.length * 0.4));
    const ai = makeAI({ text: itemsExcept(missing) });
    const env = makeEnv(ai, kv);
    const first: any = await runBakeTick(env, NOW);
    expect(first.outcome).toBe("retry");
    expect((await loadState(kv, DAY)).textDone).toEqual([]);
    const second: any = await runBakeTick(env, NOW);
    expect(second.outcome).toBe("partial");
    const state: any = await loadState(kv, DAY);
    expect(state.textDone).toEqual([0]);
    expect(state.textErrors).toHaveLength(2);
    const catalog = state.catalog[textBatches(DAY)[0][0].key];
    const firstSubject = textBatches(DAY)[0][0].subjects.find((s: any) => missing.includes(s.id));
    expect(catalog[firstSubject.id].source).toBe("fallback");
    const sources = Object.values(state.catalog).flatMap((g: any) =>
      Object.values(g).map((e: any) => e.source)
    );
    expect(sources).toContain("model");
  });

  it("records textErrors (max 8, 160 chars) and truncates them in public status", async () => {
    const kv = makeKV();
    const env = makeEnv(makeAI({ text: "x".repeat(500) }), kv);
    await runBakeTick(env, NOW);
    const state: any = await loadState(kv, DAY);
    expect(state.textErrors).toHaveLength(1);
    expect(state.textErrors[0]).toMatch(/^batch 0: /);
    state.textErrors = Array.from({ length: 12 }, () => "e".repeat(400));
    const redacted: any = redactStatus(statusPayload(state));
    expect(redacted.textErrors.every((e: string) => e.length <= 160)).toBe(true);
  });

  it("builds readable fallbacks that are never cut mid-phrase", () => {
    expect(fallbackText({ id: "trex", prompt: "a T-rex standing tall" })).toMatchObject({
      title: "T-Rex",
      keywords: ["trex"],
      source: "fallback",
    });
    expect(fallbackText({ id: "dino-volcano", prompt: "x" }).title).toBe("Dino Volcano");
    expect(fallbackText({ id: "fire-truck", prompt: "x" }).title).toBe("Fire Truck");
    const all = textBatches()
      .flat()
      .flatMap((g: any) => g.subjects);
    for (const s of all) {
      const fb = fallbackText(s);
      expect(fb.title).not.toMatch(/\b(with|on|a|of)$/);
      expect(fb.description.length).toBeLessThanOrEqual(200);
      expect(fb.description).toMatch(/\.$/);
      expect(fb.description).not.toMatch(/\b(with|on|a|of)\.$/i);
    }
    const long = fallbackText({ id: "x", prompt: "word ".repeat(60) + "with" });
    expect(long.description.length).toBeLessThanOrEqual(200);
    expect(long.description).not.toMatch(/\b(with|on|a|of)\.$/i);
  });
});

describe("image step", () => {
  it("stages JPEGs with the 3-day TTL and records their size", async () => {
    const kv = makeKV();
    const ai = makeAI();
    await seedState(kv);
    const env = makeEnv(ai, kv, { BAKE_MAX_IMAGES: "2" });
    await runBakeTick(env, NOW);
    await runBakeTick(env, NOW);
    const imageCalls = ai.calls.filter(c => c.model === CF_AI_MODEL);
    expect(imageCalls).toHaveLength(2);
    const [first, second] = orderSlots(planRollingDay(DAY));
    const state = await loadState(kv, DAY);
    expect(state.slots[slotKey(first)]).toMatchObject({ status: "ok", width: 512, height: 512 });
    expect(state.slots[slotKey(second)]).toMatchObject({ status: "ok", width: 512, height: 512 });
    const staged = kv.puts.filter(p => p.key.startsWith(`bake/${DAY}/`));
    expect(staged).toHaveLength(2);
    expect(staged[0].opts).toEqual({ expirationTtl: BAKE_STAGE_TTL_SECONDS });
    expect(BAKE_STAGE_TTL_SECONDS).toBe(259200);
    expect(kv.values.get(stagedKey(DAY, slotKey(first)))).toBeInstanceOf(Uint8Array);
  });

  it("stops before the daily budget is exceeded", async () => {
    const kv = makeKV();
    const ai = makeAI();
    await seedState(kv, { spent: USABLE_NEURONS - 10 });
    await runBakeTick(makeEnv(ai, kv), NOW);
    expect(ai.calls.filter(c => c.model === CF_AI_MODEL)).toHaveLength(0);
    const [first] = orderSlots(planRollingDay(DAY));
    const state = await loadState(kv, DAY);
    expect(state.slots[slotKey(first)]).toEqual({
      status: "absent",
      attempts: 0,
      reason: "budget",
    });
  });

  it("marks a slot absent with reason quota when the quota is exhausted", async () => {
    const kv = makeKV();
    await seedState(kv);
    await runBakeTick(
      makeEnv(makeAI({ imageError: "daily quota exceeded" }), kv, { BAKE_MAX_IMAGES: "1" }),
      NOW
    );
    const [first] = orderSlots(planRollingDay(DAY));
    const state = await loadState(kv, DAY);
    expect(state.slots[slotKey(first)]).toMatchObject({ status: "absent", reason: "quota" });
  });

  it("keeps a generic failure pending until its attempts run out", async () => {
    const kv = makeKV();
    await seedState(kv);
    await runBakeTick(
      makeEnv(makeAI({ imageError: "upstream 500" }), kv, { BAKE_MAX_IMAGES: "1" }),
      NOW
    );
    const [first] = orderSlots(planRollingDay(DAY));
    const state = await loadState(kv, DAY);
    expect(state.slots[slotKey(first)]).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "upstream 500",
    });
  });
});

describe("settled days", () => {
  it("writes nothing once every planned slot is settled", async () => {
    const kv = makeKV();
    const settled: any = freshState(DAY);
    settled.textDone = textBatches(DAY).map((_: unknown, i: number) => i);
    for (const slot of orderSlots(planRollingDay(DAY))) {
      settled.slots[slotKey(slot)] = { status: "ok", attempts: 1 };
    }
    await kv.put(stateKey(DAY), JSON.stringify(settled));
    kv.puts.length = 0;
    const ai = makeAI();
    const result: any = await runBakeTick(makeEnv(ai, kv), NOW);
    expect(result.step).toBe("done");
    expect(kv.puts).toHaveLength(0);
    expect(ai.calls).toHaveLength(0);
  });
});

describe("maxImages", () => {
  it("reads BAKE_MAX_IMAGES and caps it at the planned count", () => {
    expect(maxImages({ BAKE_MAX_IMAGES: "5" })).toBe(5);
    expect(maxImages({})).toBe(IMAGE_CALLS);
    expect(maxImages({ BAKE_MAX_IMAGES: "0" })).toBe(IMAGE_CALLS);
    expect(maxImages({ BAKE_MAX_IMAGES: "9999" })).toBe(IMAGE_CALLS);
  });
});

describe("jpegSize", () => {
  it("reads width and height from the SOF marker", () => {
    expect(jpegSize(fakeJpeg(512, 512))).toEqual({ width: 512, height: 512 });
    expect(jpegSize(fakeJpeg(640, 480))).toEqual({ width: 640, height: 480 });
  });

  it("returns nulls when there is no SOF marker", () => {
    expect(jpegSize(new Uint8Array([1, 2, 3]))).toEqual({ width: null, height: null });
  });
});

describe("routes", () => {
  it("serves status for a valid day", async () => {
    const kv = makeKV();
    await seedState(kv);
    const res = await fetchWorker(`/bake/status?day=${DAY}`, makeEnv(makeAI(), kv));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.day).toBe(DAY);
    expect(body.plannedImages).toBe(IMAGE_CALLS);
    expect(body.complete).toBe(false);
  });

  it("rejects a malformed day", async () => {
    const res = await fetchWorker("/bake/status?day=yesterday", makeEnv(makeAI(), makeKV()));
    expect(res.status).toBe(400);
  });

  it("returns 404 for a file that is not staged", async () => {
    const res = await fetchWorker(`/bake/file?day=${DAY}&key=missing`, makeEnv(makeAI(), makeKV()));
    expect(res.status).toBe(404);
  });

  it("serves a staged JPEG", async () => {
    const kv = makeKV();
    await kv.put(stagedKey(DAY, "owl/a__classic"), fakeJpeg(512, 512));
    const res = await fetchWorker(
      `/bake/file?day=${DAY}&key=owl/a__classic`,
      makeEnv(makeAI(), kv)
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
  });
});

describe("text rerun", () => {
  it("refuses without the admin token", async () => {
    const kv = makeKV();
    await seedState(kv);
    const res = await worker.fetch(
      new Request(`${BASE}/bake/rerun-text?day=${DAY}`, { method: "POST" }),
      makeEnv(makeAI(), kv, { CRON_ADMIN_TOKEN: "t" }),
      { waitUntil: () => {} } as any
    );
    expect(res.status).toBe(401);
    expect((await loadState(kv, DAY)).textDone).toEqual([0]);
  });

  it("clears the text pass for the day with the admin token", async () => {
    const kv = makeKV();
    await seedState(kv, { textSpent: 344 });
    const res = await worker.fetch(
      new Request(`${BASE}/bake/rerun-text?day=${DAY}`, {
        method: "POST",
        headers: { Authorization: "Bearer t" },
      }),
      makeEnv(makeAI(), kv, { CRON_ADMIN_TOKEN: "t" }),
      { waitUntil: () => {} } as any
    );
    expect(res.status).toBe(200);
    const state = await loadState(kv, DAY);
    expect(state.textDone).toEqual([]);
    expect(state.textSpent).toBe(0);
  });
});

describe("circuit breaker", () => {
  it("probes with a single call per tick after a run of failures", async () => {
    const kv = makeKV();
    await seedState(kv, { consecutiveFailures: BAKE_FAILURE_BREAK });
    const ai = makeAI();
    await runBakeTick(makeEnv(ai, kv), NOW);
    expect(ai.calls.filter(c => c.model === CF_AI_MODEL)).toHaveLength(1);
  });

  it("returns to full ticks once a probe succeeds", async () => {
    const kv = makeKV();
    await seedState(kv, { consecutiveFailures: BAKE_FAILURE_BREAK });
    await runBakeTick(makeEnv(makeAI(), kv), NOW);
    const state = await loadState(kv, DAY);
    expect(state.consecutiveFailures).toBe(0);
  });

  it("counts failures in a row and logs each one", async () => {
    const kv = makeKV();
    await seedState(kv);
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args.join(" "));
    try {
      const env = makeEnv(makeAI({ imageError: "upstream 500" }), kv);
      for (let i = 0; i < 3; i += 1) {
        await runBakeTick(env, NOW);
      }
    } finally {
      console.error = original;
    }
    const state = await loadState(kv, DAY);
    expect(state.consecutiveFailures).toBe(3);
    expect(errors.length).toBe(3);
  });
});

describe("cap and status", () => {
  it("settles leftover slots as absent once the full allowance is used", async () => {
    const kv = makeKV();
    await seedState(kv, { calls: IMAGE_CALLS });
    await runBakeTick(makeEnv(makeAI(), kv), NOW);
    const [first] = orderSlots(planRollingDay(DAY));
    const state = await loadState(kv, DAY);
    expect(state.slots[slotKey(first)]).toEqual({ status: "absent", attempts: 0, reason: "cap" });
    expect(isSettled(state)).toBe(true);
  });

  it("leaves slots pending under a smoke-test cap below the allowance", async () => {
    const kv = makeKV();
    await seedState(kv, { calls: 5 });
    await runBakeTick(makeEnv(makeAI(), kv, { BAKE_MAX_IMAGES: "5" }), NOW);
    const [first] = orderSlots(planRollingDay(DAY));
    const state = await loadState(kv, DAY);
    expect(state.slots[slotKey(first)]).toBeUndefined();
    expect(isSettled(state)).toBe(false);
  });

  it("redacts lastError from the public status and keeps it for the admin token", async () => {
    const kv = makeKV();
    const [first] = orderSlots(planRollingDay(DAY));
    await seedState(kv, {
      slots: { [slotKey(first)]: { status: "pending", attempts: 1, lastError: "upstream 500" } },
    });
    const publicBody: any = await (
      await fetchWorker(`/bake/status?day=${DAY}`, makeEnv(makeAI(), kv, { CRON_ADMIN_TOKEN: "t" }))
    ).json();
    expect(publicBody.slots[slotKey(first)]).toEqual({
      status: "pending",
      attempts: 1,
      lastError: "upstream 500",
    });
    const adminRes = await worker.fetch(
      new Request(`${BASE}/bake/status?day=${DAY}`, { headers: { Authorization: "Bearer t" } }),
      makeEnv(makeAI(), kv, { CRON_ADMIN_TOKEN: "t" }),
      { waitUntil: () => {} } as any
    );
    const adminBody: any = await adminRes.json();
    expect(adminBody.slots[slotKey(first)].lastError).toBe("upstream 500");
  });
});

describe("visitor image route", () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    delete (globalThis as any).caches;
  });

  // --- stubEdgeCache start ---
  function stubEdgeCache() {
    (globalThis as any).caches = { default: { match: async () => undefined, put: async () => {} } };
  }
  // --- stubEdgeCache end ---

  it("never writes visitor misses to KV", async () => {
    stubEdgeCache();
    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      })) as any;
    const kv = makeKV();
    const res = await fetchWorker(
      "/image?prompt=owl",
      makeEnv(makeAI(), kv, { POLLINATIONS_API_KEY: "k" })
    );
    expect(res.status).toBe(200);
    expect(kv.puts).toHaveLength(0);
  });

  it("makes no Pollinations call and returns an error image when the kill switch is off", async () => {
    stubEdgeCache();
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(new Uint8Array([1]), { status: 200 });
    }) as any;
    const res = await fetchWorker(
      "/image?prompt=owl",
      makeEnv(makeAI(), makeKV(), { POLLINATIONS_API_KEY: "k", ONDEMAND_POLLINATIONS: "false" })
    );
    expect(res.status).toBe(503);
    expect(calls).toBe(0);
  });
});

describe("scheduled", () => {
  it("runs one bake tick per cron event", async () => {
    const kv = makeKV();
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) };
    await worker.scheduled(
      { scheduledTime: NOW.getTime() } as any,
      makeEnv(makeAI(), kv),
      ctx as any
    );
    await Promise.all(waits);
    const state = await loadState(kv, DAY);
    expect(state.textDone).toEqual([0]);
  });
});

// --- categoryReply start ---
function categoryReply(keys: string[], overrides: Record<string, any> = {}) {
  const categories: Record<string, any> = {};
  for (const key of keys) {
    categories[key] = {
      title: `Cat ${key}`.slice(0, 40),
      description: "A friendly set of pictures ready for bright colours.",
      keywords: ["one", "two"],
      icon: "fas fa-paw",
      ...overrides[key],
    };
  }
  return JSON.stringify({ categories, items: allTextItems() });
}
// --- categoryReply end ---

describe("text step categories", () => {
  it("stores a valid model category for the group of the day", async () => {
    const kv = makeKV();
    const [g0] = textBatches(DAY)[0];
    const ai = makeAI({ text: categoryReply([g0.key]) });
    await runBakeTick(makeEnv(ai, kv), NOW);
    const state: any = await loadState(kv, DAY);
    expect(Object.keys(state.categories)).toEqual([g0.key]);
    expect(state.categories[g0.key]).toMatchObject({ source: "model", icon: "fas fa-paw" });
    expect(statusPayload(state).categories).toEqual(state.categories);
    expect(redactStatus(statusPayload(state)).categories).toEqual(state.categories);
    expect(freshState(DAY).categories).toEqual({});
  });

  it("falls back for an invalid model category", async () => {
    const kv = makeKV();
    const [g0] = textBatches(DAY)[0];
    const ai = makeAI({ text: categoryReply([g0.key], { [g0.key]: { icon: "paw" } }) });
    await runBakeTick(makeEnv(ai, kv), NOW);
    const state: any = await loadState(kv, DAY);
    expect(state.categories[g0.key]).toMatchObject({
      source: "fallback",
      icon: "fas fa-palette",
    });
  });

  it("uses fallback categories when the reply has none", async () => {
    const kv = makeKV();
    await runBakeTick(makeEnv(makeAI(), kv), NOW);
    const state: any = await loadState(kv, DAY);
    for (const group of textBatches(DAY)[0]) {
      expect(state.categories[group.key].source).toBe("fallback");
    }
  });

  it("sends the voice, the used words and yesterday's titles in the prompt", async () => {
    const kv = makeKV();
    const prev = new Date(NOW.getTime() - 86400000).toISOString().slice(0, 10);
    await kv.put(
      stateKey(prev),
      JSON.stringify({
        categories: { a: { title: "Yesterday Title", source: "model" } },
      })
    );
    const ai = makeAI();
    await runBakeTick(makeEnv(ai, kv), NOW);
    const user = ai.calls[0].input.messages[1].content;
    expect(user).toContain("voice");
    expect(user).toContain("Avoid these exact category titles: Yesterday Title.");
    expect(ai.calls[0].input.messages[0].content).toContain('"categories"');
  });

  it("treats a category title from yesterday as invalid", async () => {
    const kv = makeKV();
    const prev = new Date(NOW.getTime() - 86400000).toISOString().slice(0, 10);
    const g0 = textBatches(DAY)[0][0];
    await kv.put(
      stateKey(prev),
      JSON.stringify({
        categories: { a: { title: `Cat ${g0.key}`.slice(0, 40), source: "model" } },
      })
    );
    const ai = makeAI({ text: categoryReply(textBatches(DAY)[0].map((g: any) => g.key)) });
    await runBakeTick(makeEnv(ai, kv), NOW);
    const state: any = await loadState(kv, DAY);
    expect(state.categories[g0.key].source).toBe("fallback");
  });
});

const ALLOWANCE_ERROR = "4006: you have used up your daily free allocation of 10,000 neurons";

describe("allowance errors (4006) and refunds", () => {
  it("bakes one image per tick, 80 a day, 72 per text call", () => {
    expect(BAKE_TICK_IMAGE_CALLS).toBe(1);
    expect(IMAGE_CALLS).toBe(80);
    expect(NEURONS_PER_IMAGE).toBe(104);
    expect(BAKE_TEXT_CALL_ESTIMATE).toBe(72);
    expect(maxImages({})).toBe(80);
    expect(maxImages({ BAKE_MAX_IMAGES: "500" })).toBe(80);
  });

  it("recognises the allowance error as quota and as refundable", () => {
    expect(isQuotaError(ALLOWANCE_ERROR)).toBe(true);
    expect(isRefundableError(ALLOWANCE_ERROR)).toBe(true);
    expect(isRefundableError("3030: internal server error")).toBe(true);
    expect(isRefundableError("upstream 500")).toBe(false);
    expect(isQuotaError("3030: internal server error")).toBe(false);
  });

  it("refunds the charge on 4006 and stops the day with no retries", async () => {
    const kv = makeKV();
    const ai = makeAI({ imageError: ALLOWANCE_ERROR });
    await seedState(kv, { spent: BAKE_TEXT_CALL_ESTIMATE });
    const env = makeEnv(ai, kv);
    await runBakeTick(env, NOW);
    const state: any = await loadState(kv, DAY);
    expect(ai.calls.filter(c => c.model === CF_AI_MODEL)).toHaveLength(1);
    expect(state.spent).toBe(BAKE_TEXT_CALL_ESTIMATE);
    const planned = orderSlots(planRollingDay(DAY));
    expect(state.slots[slotKey(planned[0])]).toMatchObject({ status: "absent", reason: "quota" });
    expect(Object.keys(state.slots)).toHaveLength(planned.length);
    expect(state.stopReason).toBe("quota");
    expect(isSettled(state)).toBe(true);
    // later ticks make no call at all
    await runBakeTick(env, NOW);
    expect(ai.calls.filter(c => c.model === CF_AI_MODEL)).toHaveLength(1);
  });

  it("refunds the charge on 3030 and keeps the slot for a retry", async () => {
    const kv = makeKV();
    await seedState(kv, { spent: 500 });
    await runBakeTick(makeEnv(makeAI({ imageError: "3030: internal error" }), kv), NOW);
    const state: any = await loadState(kv, DAY);
    expect(state.spent).toBe(500);
    const [first] = orderSlots(planRollingDay(DAY));
    expect(state.slots[slotKey(first)]).toMatchObject({ status: "pending", attempts: 1 });
  });

  it("keeps the charge for an ordinary failure", async () => {
    const kv = makeKV();
    await seedState(kv, { spent: 500 });
    await runBakeTick(makeEnv(makeAI({ imageError: "upstream 500" }), kv), NOW);
    expect((await loadState(kv, DAY)).spent).toBe(500 + NEURONS_PER_IMAGE);
  });

  it("refunds a text call that hits the allowance and does not retry it", async () => {
    const kv = makeKV();
    const ai = makeAI({ textError: ALLOWANCE_ERROR });
    const env = makeEnv(ai, kv);
    const result: any = await runBakeTick(env, NOW);
    expect(result.step).toBe("text");
    const state: any = await loadState(kv, DAY);
    expect(state.textSpent).toBe(0);
    expect(state.spent).toBe(0);
    expect(state.textDone).toEqual([0]);
    expect(ai.calls).toHaveLength(1);
  });
});

describe("one text batch a day, carried forward", () => {
  it("makes exactly one text call for the group of the day", async () => {
    const kv = makeKV();
    const ai = makeAI();
    const env = makeEnv(ai, kv, { BAKE_MAX_IMAGES: "3" });
    for (let i = 0; i < 4; i += 1) {
      await runBakeTick(env, NOW);
    }
    expect(ai.calls.filter(c => c.model === BAKE_TEXT_MODEL)).toHaveLength(1);
    const state: any = await loadState(kv, DAY);
    const group = textBatches(DAY)[0][0];
    expect(Object.keys(state.catalog)).toEqual([group.key]);
    expect(ai.calls[0].input.messages[1].content).toContain(`Group key "${group.key}"`);
  });

  it("makes at most two text calls when the first reply is bad", async () => {
    const kv = makeKV();
    const ai = makeAI({ text: "not json" });
    const env = makeEnv(ai, kv);
    for (let i = 0; i < 5; i += 1) {
      await runBakeTick(env, NOW);
    }
    expect(ai.calls.filter(c => c.model === BAKE_TEXT_MODEL)).toHaveLength(2);
    expect((await loadState(kv, DAY)).textSpent).toBe(2 * BAKE_TEXT_CALL_ESTIMATE);
  });

  it("keeps an earlier day's model text when the batch fails", async () => {
    const kv = makeKV();
    const group = textBatches(DAY)[0][0];
    const earlier = "2026-11-25";
    const old: any = freshState(earlier);
    old.catalog[group.key] = Object.fromEntries(
      group.subjects.map((s: any) => [
        s.id,
        { title: `Old ${s.id}`, description: "An earlier model description.", source: "model" },
      ])
    );
    old.categories[group.key] = {
      title: "Old Category",
      description: "An earlier category description.",
      keywords: ["old", "set"],
      icon: "fas fa-paw",
      source: "model",
    };
    await kv.put(stateKey(earlier), JSON.stringify(old));
    const env = makeEnv(makeAI({ text: "not json" }), kv);
    await runBakeTick(env, NOW);
    await runBakeTick(env, NOW);
    const state: any = await loadState(kv, DAY);
    expect(state.textDone).toEqual([0]);
    for (const s of group.subjects) {
      expect(state.catalog[group.key][s.id]).toMatchObject({
        title: `Old ${s.id}`,
        source: "model",
      });
    }
    expect(state.categories[group.key].title).toBe("Old Category");
  });

  it("uses the fallback text when there is no earlier text to carry", async () => {
    const kv = makeKV();
    const env = makeEnv(makeAI({ text: "not json" }), kv);
    await runBakeTick(env, NOW);
    await runBakeTick(env, NOW);
    const state: any = await loadState(kv, DAY);
    const group = textBatches(DAY)[0][0];
    expect(state.catalog[group.key][group.subjects[0].id].source).toBe("fallback");
  });

  it("keeps the previous text for only the subjects the model missed", async () => {
    const kv = makeKV();
    const group = textBatches(DAY)[0][0];
    const missing = group.subjects[0].id;
    const old: any = freshState("2026-12-08");
    old.catalog[group.key] = {
      [missing]: { title: "Old Missed", description: "An earlier description.", source: "model" },
    };
    await kv.put(stateKey("2026-12-08"), JSON.stringify(old));
    await runBakeTick(makeEnv(makeAI({ text: itemsExcept([missing]) }), kv), NOW);
    const state: any = await loadState(kv, DAY);
    expect(state.catalog[group.key][missing].title).toBe("Old Missed");
    expect(state.catalog[group.key][group.subjects[1].id].title).toContain("Title ");
  });
});
