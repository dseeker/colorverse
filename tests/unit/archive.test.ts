import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeIndex, syncFromLive, walkFiles } from "../../scripts/archive.js";

async function tmp() {
  return fs.mkdtemp(path.join(os.tmpdir(), "archive-"));
}

describe("archive index (V11 layout)", () => {
  it("indexes every file, writes _headers, and skips index.json itself", async () => {
    const dir = await tmp();
    await fs.mkdir(path.join(dir, "2027-01-01/animals_pets"), { recursive: true });
    await fs.writeFile(path.join(dir, "2027-01-01/catalog.json"), "{}");
    await fs.writeFile(path.join(dir, "2027-01-01/animals_pets/cat__classic.webp"), "x");
    const result = await writeIndex(dir);
    expect(result.files).toBe(2);
    const index = JSON.parse(await fs.readFile(path.join(dir, "index.json"), "utf8"));
    expect(index.files.map((f: { path: string }) => f.path)).toEqual([
      "2027-01-01/animals_pets/cat__classic.webp",
      "2027-01-01/catalog.json",
    ]);
    const headers = await fs.readFile(path.join(dir, "_headers"), "utf8");
    expect(headers).toContain("Access-Control-Allow-Origin: *");
    expect(await walkFiles(dir)).not.toContain("index.json");
  });
});

describe("archive sync from the live project (cache-miss path)", () => {
  it("is a no-op for a brand-new month (404 index)", async () => {
    const dir = await tmp();
    const fetchImpl = async () => new Response("nope", { status: 404 });
    expect(await syncFromLive(dir, "https://x.pages.dev", fetchImpl)).toEqual({
      downloaded: 0,
      newMonth: true,
    });
  });

  it("downloads only the files missing on disk", async () => {
    const dir = await tmp();
    await fs.mkdir(path.join(dir, "2027-01-01"), { recursive: true });
    await fs.writeFile(path.join(dir, "2027-01-01/catalog.json"), "local");
    const requested: string[] = [];
    const fetchImpl = async (url: string) => {
      requested.push(url);
      if (url.endsWith("/index.json")) {
        return new Response(
          JSON.stringify({
            files: [
              { path: "2027-01-01/catalog.json", bytes: 1 },
              { path: "2027-01-01/manifest.json", bytes: 1 },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("remote", { status: 200 });
    };
    const result = await syncFromLive(dir, "https://x.pages.dev", fetchImpl);
    expect(result).toEqual({ downloaded: 1, newMonth: false });
    expect(requested).not.toContain("https://x.pages.dev/2027-01-01/catalog.json");
    expect(await fs.readFile(path.join(dir, "2027-01-01/manifest.json"), "utf8")).toBe("remote");
  });

  it("fails loudly when a download fails", async () => {
    const dir = await tmp();
    const fetchImpl = async (url: string) =>
      url.endsWith("/index.json")
        ? new Response(JSON.stringify({ files: [{ path: "a.webp", bytes: 1 }] }), { status: 200 })
        : new Response("no", { status: 500 });
    await expect(syncFromLive(dir, "https://x.pages.dev", fetchImpl)).rejects.toThrow(/HTTP 500/);
  });
});
