import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { bakeDay, createClient, jobsFromResponse, jobResults } from "../../scripts/bake-relay.js";
import { planRollingDay } from "../../src/shared/bake-config.js";
import { orderSlots, slotKey } from "../../src/shared/bake-core.js";

const DAY = "2026-12-08";
const KEYS = orderSlots(planRollingDay(DAY)).map(slotKey);

let tmp: string;
let outDir: string;
let stateFile: string;
let png: Buffer;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bake-relay-"));
  outDir = path.join(tmp, "2026-12", DAY);
  stateFile = path.join(tmp, "state.json");
  png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#fff" } })
    .png()
    .toBuffer();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(tmp, { recursive: true, force: true });
});

// --- reply start ---
function reply(status: number, body: any, headers: Record<string, string> = {}) {
  return {
    ok: status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
    arrayBuffer: async () => new Uint8Array(body).buffer,
  };
}
// --- reply end ---

// A fake Relay: each POST makes one multi job; `outcome` decides how it ends.
// --- fakeRelay start ---
function fakeRelay(outcome: (n: number, refs: string[]) => any) {
  const posts: any[] = [];
  const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
    if (url.includes("/bake/status")) {
      return reply(404, {});
    }
    if (init.method === "POST") {
      posts.push(JSON.parse(init.body));
      return reply(202, { id: `mj_${posts.length - 1}` });
    }
    if (url.includes("/v1/media/jobs/")) {
      const n = Number(url.split("mj_")[1]);
      return reply(
        200,
        outcome(
          n,
          posts[n].images.map((i: any) => i.ref)
        )
      );
    }
    return reply(200, png);
  });
  return { fetchImpl, posts };
}
// --- fakeRelay end ---

// --- done start ---
function done(refs: string[], failed: string[] = []) {
  return {
    status: "succeeded",
    items: refs.map(ref =>
      failed.includes(ref)
        ? { ref, status: "failed" }
        : { ref, status: "succeeded", artifact_id: `art_${ref}` }
    ),
  };
}
// --- done end ---

// --- run start ---
function run(fetchImpl: any, extra: any = {}) {
  return bakeDay({
    day: DAY,
    outDir,
    stateFile,
    apiKey: "test-key",
    fetchImpl,
    sleep: async () => {},
    limit: 2,
    writeCurrentIndex: false,
    ...extra,
  });
}
// --- run end ---

// --- readManifest start ---
async function readManifest() {
  return JSON.parse(await fs.readFile(path.join(outDir, "manifest.json"), "utf8"));
}
// --- readManifest end ---

describe("bakeDay", () => {
  it("writes images, manifest, catalog and current.json", async () => {
    const { fetchImpl, posts } = fakeRelay((_n, refs) => done(refs));
    const summary = await run(fetchImpl, { writeCurrentIndex: true });
    expect(summary).toMatchObject({ complete: false, counts: { ok: 2, absent: 78 } });
    expect(posts).toHaveLength(1);
    await fs.access(path.join(outDir, `${KEYS[0]}.webp`));
    await fs.access(path.join(outDir, `${KEYS[1]}.thumb.webp`));
    await fs.access(path.join(outDir, "catalog.json"));
    const current = JSON.parse(
      await fs.readFile(path.join(tmp, "2026-12", "current.json"), "utf8")
    );
    expect(current.imageCount).toBe(2);
  });

  it("resubmits a failed item once and records it when it fails again", async () => {
    const { fetchImpl, posts } = fakeRelay((n, refs) =>
      n === 0 ? done(refs, ["s1"]) : done(refs, refs)
    );
    const summary = await run(fetchImpl);
    expect(posts).toHaveLength(2);
    expect(posts[1].images).toHaveLength(1);
    expect(posts[1].images[0].seed).not.toBe(posts[0].images[1].seed);
    expect(summary.counts.ok).toBe(1);
    expect((await readManifest()).slots[1]).toMatchObject({
      status: "absent",
      attempts: 2,
      reason: "render-failed",
    });
  });

  it("keeps pending jobs after a timeout and resumes without resubmitting", async () => {
    let ready = false;
    const { fetchImpl, posts } = fakeRelay((n, refs) =>
      n === 0 || ready ? done(refs) : { status: "running" }
    );
    let clock = 0;
    const timing = { now: () => clock, sleep: async () => void (clock += 1000), timeoutMs: 3000 };
    await run(fetchImpl, { ...timing, chunk: 1 });
    expect((await readManifest()).slots[1]).toMatchObject({ reason: "timeout" });
    ready = true;
    const summary = await run(fetchImpl, { chunk: 1 });
    expect(posts).toHaveLength(2);
    expect(summary.counts.ok).toBe(2);
  });

  it("skips images already on disk", async () => {
    const { fetchImpl, posts } = fakeRelay((_n, refs) => done(refs));
    await run(fetchImpl);
    await run(fetchImpl, { limit: 3 });
    expect(posts[1].images).toHaveLength(1);
    expect((await readManifest()).counts.ok).toBe(3);
  });

  it("writes nothing when the daily cap refuses the batch", async () => {
    const fetchImpl = vi.fn(async () => reply(429, { error: { code: "daily_cap_exceeded" } }));
    await expect(run(fetchImpl)).rejects.toThrow("no image was rendered");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("fails loudly on a bad key and without a key", async () => {
    const fetchImpl = vi.fn(async () => reply(401, { error: { code: "invalid_api_key" } }));
    await expect(run(fetchImpl)).rejects.toThrow("HTTP 401");
    await expect(run(fetchImpl, { apiKey: undefined })).rejects.toThrow("RELAY_API_KEY");
  });
});

describe("createClient", () => {
  it("waits Retry-After on 429 and then succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        reply(429, { error: { code: "rate_limited" } }, { "retry-after": "7" })
      )
      .mockResolvedValueOnce(reply(200, { fine: true }));
    const sleep = vi.fn(async () => {});
    const client = createClient({ apiKey: "k", fetchImpl, sleep });
    await expect(client.request("/x", { method: "POST", body: {} })).resolves.toEqual({
      fine: true,
    });
    expect(sleep).toHaveBeenCalledWith(7000);
  });

  it("does not repeat a POST after a network error", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("reset"));
    const client = createClient({ apiKey: "k", fetchImpl, sleep: async () => {} });
    await expect(client.request("/x", { method: "POST", body: {} })).rejects.toThrow("reset");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("job mapping", () => {
  it("maps one-job-per-image answers by order", () => {
    const jobs = jobsFromResponse({ jobs: [{ id: "a" }, { id: "b" }] }, ["k0", "k1"]);
    expect(jobs).toEqual([
      { id: "a", refs: { s0: "k0" } },
      { id: "b", refs: { s1: "k1" } },
    ]);
    const job = { status: "succeeded", artifacts: [{ id: "art_1" }] };
    expect(jobResults(job, jobs[1].refs)).toEqual([{ key: "k1", artifactId: "art_1" }]);
  });
});
