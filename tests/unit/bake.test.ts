import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  bakeLive,
  callImage,
  callText,
  cfUrl,
  parseArgs,
  planOnly,
  textUserPrompt,
} from "../../scripts/bake.js";
import { GROUPS, SEASONAL_GROUP } from "../../src/shared/bake-config.js";

let PNG: Buffer;

beforeAll(async () => {
  PNG = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ffffff" } })
    .png()
    .toBuffer();
});

// Mock Cloudflare: text answers with valid JSON for every subjectId in the prompt,
// images return a tiny PNG. Every call is counted.
function mockCloudflare({ imageStatus = 200 } = {}) {
  const calls = { text: 0, image: 0 };
  const fetchImpl = async (url: string, init: { body: string }) => {
    if (url.includes("/ai/run/@cf/google/")) {
      calls.text += 1;
      const body = JSON.parse(init.body);
      const ids = [...body.messages[1].content.matchAll(/subjectId "([^"]+)"/g)].map(m => m[1]);
      const items = Object.fromEntries(
        ids.map(id => [id, { title: `Title ${id}`, description: `A friendly picture of ${id}.` }])
      );
      return new Response(JSON.stringify({ result: { response: JSON.stringify({ items }) } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    calls.image += 1;
    if (imageStatus !== 200) {
      return new Response("quota", { status: imageStatus });
    }
    return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
  };
  return { fetchImpl, calls };
}

async function tmpOut(name: string) {
  return fs.mkdtemp(path.join(os.tmpdir(), `bake-${name}-`));
}

describe("bake CLI helpers", () => {
  it("parseArgs defaults and validates the date", () => {
    expect(parseArgs(["--date", "2027-01-13"]).out).toBe(path.join("out", "2027-01-13"));
    expect(parseArgs(["--date", "2027-01-13", "--limit", "5"]).limit).toBe(5);
    expect(() => parseArgs(["--date", "tomorrow"])).toThrow(/bad --date/);
    expect(() => parseArgs(["--wat"])).toThrow(/unknown argument/);
  });

  it("cfUrl builds the Workers AI run URL", () => {
    expect(cfUrl("acc", "@cf/x/y")).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acc/ai/run/@cf/x/y"
    );
  });

  it("text prompt lists subject ids and their stable prompts only", () => {
    const text = textUserPrompt([GROUPS[0]]);
    expect(text).toContain('subjectId "cat": a cat sitting with a curled tail');
    expect(text).not.toMatch(/kawaii|geometric|minimalist/);
  });

  it("planOnly returns the 80 rows of the rolling plan, classic first", () => {
    const { slots, budget } = planOnly({ date: "2027-01-13" } as never);
    expect(slots).toHaveLength(80);
    expect(slots[0].tier).toBe(1);
    expect(budget.fitsLine).toBe(true);
  });
});

describe("Cloudflare calls (mocked)", () => {
  it("callImage decodes a JSON base64 image", async () => {
    const b64 = PNG.toString("base64");
    const fetchImpl = async () =>
      new Response(JSON.stringify({ result: { image: b64 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const buf = await callImage({ accountId: "a", token: "t", prompt: "p", fetchImpl });
    expect(buf.equals(PNG)).toBe(true);
  });

  it("callImage returns raw bytes for a binary response", async () => {
    const fetchImpl = async () =>
      new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
    const buf = await callImage({ accountId: "a", token: "t", prompt: "p", fetchImpl });
    expect(buf.equals(PNG)).toBe(true);
  });

  it("callImage surfaces the HTTP status for the quota rule", async () => {
    const fetchImpl = async () => new Response("no", { status: 429 });
    await expect(
      callImage({ accountId: "a", token: "t", prompt: "p", fetchImpl })
    ).rejects.toMatchObject({ status: 429 });
  });

  it("callText reads result.response", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ result: { response: "{}" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    expect(await callText({ accountId: "a", token: "t", groups: [GROUPS[0]], fetchImpl })).toBe(
      "{}"
    );
  });
});

describe("bakeLive (mocked Cloudflare, real files)", () => {
  it("writes catalog and manifest, bakes the first 5 slots, then resumes without new calls", async () => {
    const out = await tmpOut("live");
    const { fetchImpl, calls } = mockCloudflare();
    const env = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok" };

    const first = await bakeLive(
      { date: "2027-01-13", out, limit: 5, textOnly: false },
      env,
      fetchImpl
    );
    expect(first.okCount).toBe(5);
    expect(calls.text).toBe(1);
    expect(calls.image).toBe(5);

    const catalog = JSON.parse(await fs.readFile(path.join(out, "catalog.json"), "utf8"));
    expect(Object.keys(catalog.groups)).toHaveLength(13);
    expect(catalog.groups[SEASONAL_GROUP.key].items["spring-daisies"].title).toBe(
      "Title spring-daisies"
    );

    const manifest = JSON.parse(await fs.readFile(path.join(out, "manifest.json"), "utf8"));
    expect(manifest.slots).toHaveLength(5);
    expect(manifest.slots.every((s: { status: string }) => s.status === "ok")).toBe(true);
    const webp = await fs.readFile(
      path.join(out, manifest.slots[0].group, `${manifest.slots[0].subjectId}__classic.webp`)
    );
    const meta = await sharp(webp).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(512);

    const again = await bakeLive(
      { date: "2027-01-13", out, limit: 5, textOnly: false },
      env,
      fetchImpl
    );
    expect(again.okCount).toBe(5);
    expect(calls.image).toBe(5);
  });

  it("stops retrying on a 429 quota error and marks the slot absent", async () => {
    const out = await tmpOut("quota");
    const { fetchImpl, calls } = mockCloudflare({ imageStatus: 429 });
    const env = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok" };
    const result = await bakeLive(
      { date: "2027-01-13", out, limit: 2, textOnly: false },
      env,
      fetchImpl
    );
    expect(result.okCount).toBe(0);
    expect(calls.image).toBe(2);
    const manifest = JSON.parse(await fs.readFile(path.join(out, "manifest.json"), "utf8"));
    expect(manifest.slots.every((s: { reason: string }) => s.reason === "quota")).toBe(true);
  });

  it("text-only mode writes the catalog and makes no image calls", async () => {
    const out = await tmpOut("text");
    const { fetchImpl, calls } = mockCloudflare();
    const env = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok" };
    const result = await bakeLive(
      { date: "2027-01-13", out, limit: 5, textOnly: true },
      env,
      fetchImpl
    );
    expect(result.mode).toBe("text-only");
    expect(calls.image).toBe(0);
    await expect(fs.access(path.join(out, "catalog.json"))).resolves.toBeUndefined();
  });

  it("keeps the seasonal group in the catalog", async () => {
    const out = await tmpOut("seasonal");
    const { fetchImpl } = mockCloudflare();
    await bakeLive(
      { date: "2027-01-13", out, textOnly: true },
      { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" },
      fetchImpl
    );
    const catalog = JSON.parse(await fs.readFile(path.join(out, "catalog.json"), "utf8"));
    expect(Object.keys(catalog.groups[SEASONAL_GROUP.key].items)).toHaveLength(4);
  });
});
