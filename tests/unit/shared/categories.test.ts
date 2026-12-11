import { describe, it, expect } from "vitest";
import { CATEGORIES, contentCategories, categoryByKey } from "../../../src/shared/categories.js";
import { GROUPS, SEASONAL_GROUP } from "../../../src/shared/bake-config.js";
import { CATEGORY_GROUPS } from "../../../src/services/dailySet.js";

describe("src/shared/categories.js", () => {
  it("has 25 content categories plus the seasonal pseudo-category, with unique keys and order", () => {
    expect(contentCategories()).toHaveLength(25);
    expect(CATEGORIES).toHaveLength(26);
    expect(new Set(CATEGORIES.map(c => c.key)).size).toBe(26);
    const orders = CATEGORIES.map(c => c.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(new Set(orders).size).toBe(orders.length);
  });

  it("gives every category a title, description and keywords", () => {
    for (const category of CATEGORIES) {
      expect(category.title.length).toBeGreaterThan(1);
      expect(category.description.length).toBeGreaterThan(1);
      expect(category.keywords.length).toBeGreaterThan(0);
      expect(category.group === null || typeof category.group === "string").toBe(true);
    }
    expect(categoryByKey("animals")?.title).toBe("Animal Kingdom");
    expect(categoryByKey("nope")).toBeNull();
  });

  it("maps every archive group to at least one category, and every mapped group exists", () => {
    const groupKeys = [...GROUPS, SEASONAL_GROUP].map(group => group.key);
    const mapped = new Set(CATEGORIES.map(c => c.group).filter(Boolean));
    for (const key of groupKeys) {
      expect(mapped.has(key), `group ${key} has no category`).toBe(true);
    }
    for (const group of mapped) {
      expect(groupKeys).toContain(group);
    }
  });

  it("derives dailySet CATEGORY_GROUPS from the list (memes and spicy_bold unmapped)", () => {
    expect(CATEGORY_GROUPS.animals).toBe("animals_pets");
    expect(CATEGORY_GROUPS.seasonal).toBe("seasonal");
    expect(CATEGORY_GROUPS.memes).toBeUndefined();
    expect(CATEGORY_GROUPS.spicy_bold).toBeUndefined();
    expect(Object.keys(CATEGORY_GROUPS)).toHaveLength(24);
  });
});
