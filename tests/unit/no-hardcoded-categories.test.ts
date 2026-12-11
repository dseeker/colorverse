import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

const root = resolve(__dirname, "../..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const servicesDir = resolve(root, "src/services");
const serviceFiles = readdirSync(servicesDir)
  .filter(name => name.endsWith(".js"))
  .map(name => `src/services/${name}`);
const browserFiles = ["src/app.js", "index.html", ...serviceFiles];

// Category keys of the old site catalog and of the bake: none may be written in browser code.
const CATEGORY_KEYS = [
  "memes",
  "spicy_bold",
  "birds",
  "ocean",
  "adult_zen",
  "tribal_ethnic",
  "steampunk",
  "gaming_tech",
  "children_characters",
  "vintage_retro",
  "music_dance",
  "animals_pets",
  "fantasy_unicorns",
  "mandalas_patterns",
  "nature_flowers",
  "vehicles_machines",
  "space_tech",
  "food_treats",
  "places_architecture",
  "sports_music",
  "kids_preschool",
  "holidays_seasons",
];
// Plain words that were also category keys: forbidden only as a quoted key or a route.
const WORD_KEYS = [
  "animals",
  "fantasy",
  "mandalas",
  "vehicles",
  "nature",
  "food",
  "space",
  "abstract",
  "flowers",
  "dinosaurs",
  "mythical",
  "insects",
  "architecture",
  "sports",
  "seasonal",
  "patterns",
  "science",
  "music",
  "holidays",
];

describe("browser code names no category", () => {
  for (const file of browserFiles) {
    it(`${file} has no category key`, () => {
      const source = read(file);
      for (const key of CATEGORY_KEYS) {
        expect(source, `${file} mentions "${key}"`).not.toMatch(new RegExp(`\\b${key}\\b`));
      }
      const word = WORD_KEYS.join("|");
      expect(source, `${file} has a quoted category word`).not.toMatch(
        new RegExp(`["'\`](${word})["'\`]`)
      );
      expect(source, `${file} links a category route`).not.toMatch(
        new RegExp(`#category/(${word})\\b`)
      );
    });
  }

  it("app.js and index.html no longer load the category module or any removed data path", () => {
    for (const file of ["src/app.js", "index.html"]) {
      const source = read(file);
      expect(source).not.toMatch(/CV_CATEGORIES|shared\/categories\.js/);
      expect(source).not.toMatch(/generateSiteData|fetchWorkerCatalog|site-data\.json/);
      expect(source).not.toMatch(/CATEGORY_ICONS|FRONT_PAGE_SAMPLE_ITEMS|getSampleSiteData/);
    }
    expect(read("src/app.js")).not.toMatch(/WORKER_IMAGE_MODE|IMAGE_PROXY_URL|\/image\?|\/data\b/);
    expect(read("index.html")).toMatch(/window\.CV_STYLES/);
  });
});

describe("empty state", () => {
  const source = read("src/app.js");
  const section = (name: string) => {
    const start = source.indexOf(`// --- ${name} start ---`);
    const end = source.indexOf(`// --- ${name} end ---`, start);
    expect(start, `${name} is wrapped`).toBeGreaterThanOrEqual(0);
    return source.slice(start, end);
  };

  it("is one short message, not a hardcoded list", () => {
    const sandbox: Record<string, unknown> = {};
    vm.createContext(sandbox);
    vm.runInContext(
      `${section("renderEmptyState")}\nthis.renderEmptyState = renderEmptyState;`,
      sandbox
    );
    const html = (sandbox.renderEmptyState as () => string)();
    expect(html).toContain("data-empty-state");
    expect(html).toContain("Please check back soon.");
    expect(html).not.toMatch(/#category\/|#item\//);
  });

  it("is shown by every route that needs the day's data", () => {
    const sandbox: Record<string, unknown> = {};
    vm.createContext(sandbox);
    vm.runInContext(`${section("isDataRoute")}\nthis.isDataRoute = isDataRoute;`, sandbox);
    const isDataRoute = sandbox.isDataRoute as (hash: string) => boolean;
    for (const hash of [
      "#",
      "#/",
      "#all-categories",
      "#daily-pick",
      "#category/x",
      "#item/classic/x/y",
      "#search?q=cat",
    ]) {
      expect(isDataRoute(hash), hash).toBe(true);
    }
    for (const hash of ["#about", "#privacy", "#favorites", "#donate"]) {
      expect(isDataRoute(hash), hash).toBe(false);
    }
    expect(source).toMatch(/if \(!siteData && isDataRoute\(hash\)\)/);
  });
});
