import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  writeIndex,
  syncFromLive,
  guardAgainstLive,
  walkFiles,
  buildCurrent,
  writeCurrent,
} from "../../scripts/archive.js";
import { archiveBase } from "../../src/shared/archive-view.js";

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
              { path: "2027-01-01/catalog.json", bytes: 5 },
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

  // --- dnsError start ---
  const dnsError = () =>
    Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  // --- dnsError end ---

  it("treats an unresolved host as a new month only when the project is not deployed", async () => {
    const dir = await tmp();
    const env = { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" };
    const api = (deployed: boolean) => async (url: string) => {
      if (!url.startsWith("https://api.cloudflare.com/")) {
        throw dnsError();
      }
      return deployed
        ? new Response(JSON.stringify({ result: { canonical_deployment: {} } }))
        : new Response("{}", { status: 404 });
    };
    const options = { delayMs: 0, env };
    expect(await syncFromLive(dir, "https://x.pages.dev", api(false), 1, options)).toEqual({
      downloaded: 0,
      newMonth: true,
    });
    await expect(syncFromLive(dir, "https://x.pages.dev", api(true), 1, options)).rejects.toThrow(
      /fetch failed/
    );
  });

  it("lets the API decide when a project with no deployment answers 5xx", async () => {
    const dir = await tmp();
    const env = { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" };
    const api = (answer: object) => async (url: string) =>
      url.startsWith("https://api.cloudflare.com/")
        ? new Response(JSON.stringify(answer))
        : new Response("no", { status: 522 });
    const run = (answer: object) =>
      syncFromLive(dir, "https://x.pages.dev", api(answer), 1, { delayMs: 0, env });
    expect(await run({ result: { canonical_deployment: null } })).toEqual({
      downloaded: 0,
      newMonth: true,
    });
    await expect(run({ result: { canonical_deployment: {} } })).rejects.toThrow(/HTTP 522/);
    await expect(run({ success: false })).rejects.toThrow(/unexpected answer/);
  });

  it("retries a failed download, and refuses a deploy that drops live files", async () => {
    const dir = await tmp();
    let failures = 2;
    const fetchImpl = async (url: string) => {
      if (url.endsWith("/index.json")) {
        return new Response(JSON.stringify({ files: [{ path: "a.webp", bytes: 1 }] }));
      }
      return failures-- > 0 ? new Response("no", { status: 503 }) : new Response("x");
    };
    await expect(
      guardAgainstLive(dir, "https://x.pages.dev", fetchImpl, { delayMs: 0 })
    ).rejects.toThrow(/refusing to deploy/);
    await syncFromLive(dir, "https://x.pages.dev", fetchImpl, 1, { delayMs: 0 });
    expect(await guardAgainstLive(dir, "https://x.pages.dev", fetchImpl)).toEqual({
      live: 1,
      local: 1,
    });
  });

  it("fails loudly when a download fails", async () => {
    const dir = await tmp();
    const fetchImpl = async (url: string) =>
      url.endsWith("/index.json")
        ? new Response(JSON.stringify({ files: [{ path: "a.webp", bytes: 1 }] }), { status: 200 })
        : new Response("no", { status: 500 });
    await expect(
      syncFromLive(dir, "https://x.pages.dev", fetchImpl, 1, { delayMs: 0 })
    ).rejects.toThrow(/HTTP 500/);
  });
});

// --- fakeDay start ---
function fakeDay(
  date: string,
  ok: string[],
  text: Record<string, any> = {},
  absent: string[] = []
) {
  const row = (key: string, status: string) => {
    const [group, rest] = key.split("/");
    const [subjectId, style] = rest.split("__");
    return {
      key,
      group,
      subjectId,
      style,
      status,
      file: status === "ok" ? `${key}.webp` : null,
    };
  };
  return {
    date,
    manifest: {
      schemaVersion: 2,
      date,
      slots: [...ok.map(k => row(k, "ok")), ...absent.map(k => row(k, "absent"))],
    },
    catalog: { schemaVersion: 2, date, categories: [], groups: text },
  };
}
// --- fakeDay end ---

const urlOf = (date: string, key: string) => `${archiveBase(date)}/${date}/${key}.webp`;

describe("current.json rolling index", () => {
  const days = [
    fakeDay("2026-12-10", ["animals_pets/cat__classic", "animals_pets/cat__doodle"], {
      animals_pets: { cat: { title: "Cat A", description: "First cat.", source: "model" } },
    }),
    fakeDay("2026-12-11", ["animals_pets/cat__classic", "dinosaurs/trex__classic"]),
    fakeDay(
      "2026-12-12",
      ["dinosaurs/trex__doodle"],
      { dinosaurs: { trex: { title: "Rex", description: "A dino.", source: "model" } } },
      ["animals_pets/cat__classic"]
    ),
  ];

  it("lets the newest ok image win and keeps older URLs for pairs not rebaked", () => {
    const current = buildCurrent(days);
    expect(current.images["animals_pets/cat__classic"].url).toBe(
      urlOf("2026-12-11", "animals_pets/cat__classic")
    );
    expect(current.images["animals_pets/cat__doodle"]).toMatchObject({
      date: "2026-12-10",
      url: urlOf("2026-12-10", "animals_pets/cat__doodle"),
    });
    expect(current.images["dinosaurs/trex__classic"].date).toBe("2026-12-11");
    expect(current.images["dinosaurs/trex__doodle"].date).toBe("2026-12-12");
    expect(current.imageCount).toBe(4);
    expect(current.latestDate).toBe("2026-12-12");
  });

  it("sets latestDate from the images held, ignoring any stale previous value", () => {
    const previous = { version: 1, latestDate: "2026-12-30", images: {}, text: {} };
    expect(buildCurrent(days, previous).latestDate).toBe("2026-12-12");
  });

  it("does not move latestDate for a published day that adds no image", () => {
    const withEmpty = [...days, fakeDay("2026-12-13", [])];
    expect(buildCurrent(withEmpty).latestDate).toBe("2026-12-12");
  });

  it("ignores absent rows, so a failed newer day never hides an older image", () => {
    const current = buildCurrent(days);
    expect(current.images["animals_pets/cat__classic"].date).toBe("2026-12-11");
  });

  it("does not depend on the order the days are given in", () => {
    expect(buildCurrent([...days].reverse())).toEqual(buildCurrent(days));
  });

  it("keeps the newest text per subject, and model text over newer fallback text", () => {
    const withFallback = [
      ...days,
      fakeDay("2026-12-13", [], {
        animals_pets: { cat: { title: "Cat", description: "x.", source: "fallback" } },
        dinosaurs: { trex: { title: "Rex 2", description: "Newer.", source: "model" } },
      }),
    ];
    const current = buildCurrent(withFallback);
    expect(current.text.animals_pets.cat).toMatchObject({ title: "Cat A", date: "2026-12-10" });
    expect(current.text.dinosaurs.trex).toMatchObject({ title: "Rex 2", date: "2026-12-13" });
  });

  it("keeps December's URL in January when January has no image for the pair", () => {
    const december = buildCurrent(days);
    const january = buildCurrent(
      [fakeDay("2027-01-02", ["animals_pets/cat__doodle", "space_tech/rocket__classic"])],
      december
    );
    expect(january.images["animals_pets/cat__classic"].url).toBe(
      urlOf("2026-12-11", "animals_pets/cat__classic")
    );
    expect(january.images["animals_pets/cat__doodle"].url).toBe(
      urlOf("2027-01-02", "animals_pets/cat__doodle")
    );
    expect(january.images["space_tech/rocket__classic"].date).toBe("2027-01-02");
    expect(january.images["dinosaurs/trex__doodle"].url).toBe(
      urlOf("2026-12-12", "dinosaurs/trex__doodle")
    );
    expect(january.text.dinosaurs.trex.title).toBe("Rex");
    expect(january.latestDate).toBe("2027-01-02");
  });

  it("writes current.json from the day folders and carries an earlier month forward", async () => {
    const root = await tmp();
    for (const day of days) {
      const dir = path.join(root, day.date);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(day.manifest));
      await fs.writeFile(path.join(dir, "catalog.json"), JSON.stringify(day.catalog));
    }
    const result = await writeCurrent(root);
    expect(result).toMatchObject({ days: 3, images: 4, latestDate: "2026-12-12" });
    const december = JSON.parse(await fs.readFile(path.join(root, "current.json"), "utf8"));
    expect(december.images["animals_pets/cat__classic"].date).toBe("2026-12-11");

    // A new month folder: only January's day on disk, December's current.json carried in.
    const jan = await tmp();
    const day = fakeDay("2027-01-02", ["animals_pets/cat__doodle"]);
    await fs.mkdir(path.join(jan, day.date), { recursive: true });
    await fs.writeFile(path.join(jan, day.date, "manifest.json"), JSON.stringify(day.manifest));
    await writeCurrent(jan, { previous: december });
    const merged = JSON.parse(await fs.readFile(path.join(jan, "current.json"), "utf8"));
    expect(merged.images["animals_pets/cat__classic"].url).toBe(
      urlOf("2026-12-11", "animals_pets/cat__classic")
    );
    expect(merged.images["animals_pets/cat__doodle"].date).toBe("2027-01-02");
  });

  it("finds days under month folders of an archive root and lists them in index.json too", async () => {
    const root = await tmp();
    const a = fakeDay("2026-12-12", ["animals_pets/cat__classic"]);
    const b = fakeDay("2027-01-02", ["animals_pets/cat__classic"]);
    for (const day of [a, b]) {
      const dir = path.join(root, day.date.slice(0, 7), day.date);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(day.manifest));
    }
    await writeCurrent(root);
    const current = JSON.parse(await fs.readFile(path.join(root, "current.json"), "utf8"));
    expect(current.images["animals_pets/cat__classic"].date).toBe("2027-01-02");
  });
});
