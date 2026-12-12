import { describe, it, expect } from "vitest";
import {
  buildSiteData,
  orderedCategoryKeys,
  featuredCategoryKeys,
  categoryIcon,
  searchTermsFromCategories,
  itemTitle,
  itemDescription,
  rollingManifest,
} from "../../../src/shared/site-model.js";
import { validateCatalog, validateManifest } from "../../../src/shared/schema.js";

const DATE = "2027-02-03";
const BASE = "https://colorverse-archive-2027-02.pages.dev";

// --- slot start ---
const slot = (group: string, subjectId: string, style = "classic", status = "ok") => ({
  key: `${group}/${subjectId}__${style}`,
  group,
  subjectId,
  style,
  tier: 1,
  status,
  file: status === "ok" ? `${group}/${subjectId}__${style}.webp` : null,
});
// --- slot end ---

// --- category start ---
const category = (key: string, group: string, order: number, featured: boolean, extra = {}) => ({
  key,
  group,
  title: `Title of ${key}`,
  description: `About ${key}.`,
  keywords: [`${key}-word`, "color"],
  icon: "fas fa-star",
  order,
  featured,
  source: "model",
  ...extra,
});
// --- category end ---

// Catalog order is not display order: the `order` field decides.
const catalog = {
  schemaVersion: 2,
  date: DATE,
  categories: [
    category("beta", "animals_pets", 2, false),
    category("alpha", "dinosaurs", 0, true),
    category("gamma", "seasonal", 1, true),
    category("empty", "vehicles_machines", 3, true),
  ],
  groups: {
    animals_pets: {
      dog: { title: "Happy Dog", description: "A dog.", keywords: ["dog", "pet"], source: "model" },
      cat: { title: "Cat", description: "A cat.", source: "fallback" },
      owl: { title: "Night Owl", description: "An owl.", source: "model" },
    },
    dinosaurs: {
      trex: { title: "Tiny T-Rex", description: "A rex.", keywords: ["rex"], source: "model" },
    },
  },
};

const manifest = {
  schemaVersion: 2,
  date: DATE,
  slots: [
    slot("animals_pets", "dog", "kawaii"),
    slot("animals_pets", "dog", "classic"),
    slot("animals_pets", "owl", "classic", "absent"),
    slot("dinosaurs", "trex"),
    slot("seasonal", "winter-snowflake"),
  ],
};

const day = { date: DATE, base: BASE, manifest, catalog };

describe("fixtures are valid archive files", () => {
  it("passes the schema checks", () => {
    expect(validateCatalog(catalog).ok).toBe(true);
    expect(validateManifest(manifest).ok).toBe(true);
  });
});

describe("buildSiteData", () => {
  it("keys categories by category key in the order of the order field", () => {
    const data = buildSiteData(day);
    expect(Object.keys(data.categories)).toEqual(["alpha", "gamma", "beta"]);
    expect(orderedCategoryKeys(data)).toEqual(["alpha", "gamma", "beta"]);
  });

  it("copies title, description, keywords, icon, featured and order from the catalog", () => {
    const data = buildSiteData(day);
    expect(data.categories.alpha).toMatchObject({
      key: "alpha",
      group: "dinosaurs",
      title: "Title of alpha",
      description: "About alpha.",
      keywords: ["alpha-word", "color"],
      icon: "fas fa-star",
      featured: true,
      order: 0,
      archive: true,
    });
    expect(categoryIcon(data, "beta")).toBe("fas fa-star");
    expect(categoryIcon(data, "missing")).toBe("");
  });

  it("features exactly the categories flagged featured, in order", () => {
    const data = buildSiteData(day);
    expect(featuredCategoryKeys(data)).toEqual(["alpha", "gamma"]);
  });

  it("takes items from the day: model text when present, readable names otherwise", () => {
    const data = buildSiteData(day);
    const animals = data.categories.beta.items;
    expect(Object.keys(animals)).toEqual(["dog", "cat", "owl"]);
    expect(animals.dog).toMatchObject({
      title: "Happy Dog",
      description: "A dog.",
      keywords: ["dog", "pet"],
      archive: { groupKey: "animals_pets", subjectId: "dog" },
    });
    // fallback-source entries are not trusted: the name comes from the subject id
    expect(animals.cat.title).toBe("Cat");
    expect(animals.cat.description).toBe("Cat coloring page");
    expect(animals.cat.keywords).toEqual([]);
    // a subject that only the manifest knows is still an item
    expect(Object.keys(data.categories.gamma.items)).toEqual(["winter-snowflake"]);
    expect(data.categories.gamma.items["winter-snowflake"].title).toBe("Winter Snowflake");
  });

  it("gives an item with an image a url, and an item with no image no url", () => {
    const data = buildSiteData(day);
    const dog = data.categories.beta.items.dog;
    expect(dog.hasImage).toBe(true);
    expect(dog.url).toBe(`${BASE}/${DATE}/animals_pets/dog__classic.webp`);
    // owl has only an absent slot, cat has none
    for (const key of ["owl", "cat"]) {
      const item = data.categories.beta.items[key];
      expect(item.hasImage).toBe(false);
      expect(item.url).toBeNull();
    }
  });

  it("lists items with an image before items without one", () => {
    const data = buildSiteData(day);
    expect(Object.keys(data.categories.beta.items)).toEqual(["dog", "cat", "owl"]);
    expect(Object.values(data.categories.beta.items).map(item => item.hasImage)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("leaves out a category with no item", () => {
    const data = buildSiteData(day);
    expect(data.categories.empty).toBeUndefined();
    expect(featuredCategoryKeys(data)).not.toContain("empty");
  });

  it("picks the first baked item of a listed category as the day's pick", () => {
    expect(buildSiteData(day).dailyPick).toEqual({ categoryKey: "beta", itemKey: "dog" });
  });

  it("returns null when there is no catalog, no categories, or no item at all", () => {
    expect(buildSiteData(null)).toBeNull();
    expect(buildSiteData({ ...day, catalog: null })).toBeNull();
    expect(buildSiteData({ ...day, catalog: { ...catalog, categories: [] } })).toBeNull();
    expect(
      buildSiteData({
        ...day,
        manifest: { slots: [] },
        catalog: { groups: {}, categories: catalog.categories },
      })
    ).toBeNull();
  });

  it("itemTitle never shows an untrusted catalog title", () => {
    expect(itemTitle(catalog, "animals_pets", "cat")).toBe("Cat");
    expect(itemTitle(catalog, "animals_pets", "dog")).toBe("Happy Dog");
  });
});

describe("searchTermsFromCategories", () => {
  it("uses the first keyword of each category in order, then item titles", () => {
    const data = buildSiteData(day);
    expect(searchTermsFromCategories(data.categories, 3)).toEqual([
      "alpha-word",
      "gamma-word",
      "beta-word",
    ]);
    const more = searchTermsFromCategories(data.categories, 5);
    expect(more.slice(0, 3)).toEqual(["alpha-word", "gamma-word", "beta-word"]);
    expect(more).toHaveLength(5);
    expect(new Set(more).size).toBe(5);
  });

  it("is empty without categories", () => {
    expect(searchTermsFromCategories({}, 6)).toEqual([]);
    expect(searchTermsFromCategories(undefined)).toEqual([]);
  });
});

describe("rolling current.json", () => {
  const OLD = "2027-02-01";
  const row = (group: string, subjectId: string, style: string, date: string) => ({
    group,
    subjectId,
    style,
    date,
    url: `${BASE}/${date}/${group}/${subjectId}__${style}.webp`,
  });
  const current = {
    version: 1,
    latestDate: DATE,
    imageCount: 4,
    images: {
      "animals_pets/dog__classic": row("animals_pets", "dog", "classic", OLD),
      "animals_pets/dog__doodle": row("animals_pets", "dog", "doodle", OLD),
      "animals_pets/dog__kawaii": row("animals_pets", "dog", "kawaii", DATE),
      "dinosaurs/trex__classic": row("dinosaurs", "trex", "classic", DATE),
    },
    text: {
      animals_pets: {
        dog: { title: "Rolling Dog", description: "Newest dog text.", source: "model", date: DATE },
        cat: { title: "Rolling Cat", description: "Cat text.", source: "fallback", date: DATE },
      },
    },
  };
  const rolling = { ...day, manifest: rollingManifest(current), current };

  it("builds one ok row per held pair, newest first", () => {
    const slots = rollingManifest(current).slots;
    expect(slots).toHaveLength(4);
    expect(slots.every(slotRow => slotRow.status === "ok")).toBe(true);
    expect(slots[0].date).toBe(DATE);
  });

  it("lists as items only the subjects that hold an image, with every held style", () => {
    const data = buildSiteData(rolling);
    // cat and owl are in the catalog but hold no image; seasonal has none at all
    expect(Object.keys(data.categories.beta.items)).toEqual(["dog"]);
    expect(data.categories.beta.items.dog.styles).toEqual(["", "doodle", "kawaii"]);
    expect(data.categories.beta.items.dog.url).toBe(
      `${BASE}/${OLD}/animals_pets/dog__classic.webp`
    );
    expect(data.categories.gamma).toBeUndefined();
    expect(Object.keys(data.categories)).toEqual(["alpha", "beta"]);
  });

  it("takes model text from current.json, else the catalog rules", () => {
    const data = buildSiteData(rolling);
    expect(data.categories.beta.items.dog.title).toBe("Rolling Dog");
    expect(data.categories.beta.items.dog.description).toBe("Newest dog text.");
    // trex has no current text: the day's catalog entry applies
    expect(data.categories.alpha.items.trex.title).toBe("Tiny T-Rex");
    // fallback text is never shown
    expect(itemTitle(catalog, "animals_pets", "cat", current.text)).toBe("Cat");
    expect(itemDescription(catalog, "animals_pets", "cat", current.text)).toBeNull();
  });

  it("skips malformed image rows", () => {
    const slots = rollingManifest({ images: { a: { group: "x" }, b: null } }).slots;
    expect(slots).toEqual([]);
  });
});
