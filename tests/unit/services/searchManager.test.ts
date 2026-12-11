import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Mock DOM APIs before importing
vi.stubGlobal("document", {
  getElementById: vi.fn(() => null),
  addEventListener: vi.fn(),
});

describe("SearchManager hash routing", () => {
  beforeEach(() => {
    searchManager.searchInput = { value: "" };
    searchManager.lastQuery = "";
    vi.stubGlobal("window", {
      location: { hash: "" },
      history: { pushState: vi.fn(), replaceState: vi.fn() },
      dispatchEvent: vi.fn(),
      showToast: vi.fn(),
    });
    vi.spyOn(searchManager, "displayResults");
    vi.spyOn(searchManager, "showNoResults");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["#search", "#search?q=cat", "#category/animals", ""])(
    "preserves destination %s on a null-state popstate",
    hash => {
      window.location.hash = hash;
      searchManager.searchInput.value = "old query";
      searchManager.handlePopState({ state: null });

      expect(window.location.hash).toBe(hash);
      expect(searchManager.searchInput.value).toBe(hash.endsWith("q=cat") ? "cat" : "");
      expect(window.history.pushState).not.toHaveBeenCalled();
      expect(window.history.replaceState).not.toHaveBeenCalled();
      expect(searchManager.displayResults).not.toHaveBeenCalled();
      expect(searchManager.showNoResults).not.toHaveBeenCalled();
    }
  );

  it("uses the URL instead of stale search history state", () => {
    window.location.hash = "#search?q=Window+Cat%26Dog";
    searchManager.handlePopState({ state: { search: "stale" } });
    expect(window.location.hash).toBe("#search?q=Window+Cat%26Dog");
    expect(searchManager.searchInput.value).toBe("Window Cat&Dog");
    expect(searchManager.lastQuery).toBe("window cat&dog");
  });

  it("reads malformed percent encoding without throwing", () => {
    window.location.hash = "#search?q=cat%";
    expect(() => searchManager.checkUrlForSearch()).not.toThrow();
    expect(searchManager.searchInput.value).toBe("cat%");
  });

  it("routes header searches without replacing the router's form", () => {
    searchManager.performSearch("  Window Cat  ");
    expect(window.location.hash).toBe("#search?q=window%20cat");
    expect(window.history.pushState).not.toHaveBeenCalled();
    expect(searchManager.displayResults).not.toHaveBeenCalled();
    expect(searchManager.showNoResults).not.toHaveBeenCalled();
  });

  it("notifies the router on repeated header searches without adding history", () => {
    window.location.hash = "#search?q=cat";
    searchManager.performSearch("cat");
    expect(window.location.hash).toBe("#search?q=cat");
    expect(window.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "hashchange" })
    );
    expect(window.history.pushState).not.toHaveBeenCalled();
  });

  it("keeps explicit clearing limited to search routes", () => {
    window.location.hash = "#category/search";
    searchManager.clearSearch();
    expect(window.location.hash).toBe("#category/search");
    window.location.hash = "#search?q=cat";
    searchManager.clearSearch();
    expect(window.location.hash).toBe("");
  });
});
vi.stubGlobal("window", {
  ...globalThis.window,
  SearchManager: null,
  addEventListener: vi.fn(),
  location: { hash: "" },
  history: { pushState: vi.fn() },
  showToast: vi.fn(),
});

import searchManager, { escapeHtml } from "../../../src/services/searchManager.js";

const testCategories = {
  animals: {
    title: "Animal Kingdom",
    name: "Animal Kingdom",
    items: {
      cat: {
        title: "Cute Cat",
        name: "Cute Cat",
        key: "cat",
        description: "A fluffy cat",
        tags: ["pet", "feline"],
      },
      dog: {
        title: "Happy Dog",
        name: "Happy Dog",
        key: "dog",
        description: "A playful dog",
        tags: ["pet", "canine"],
      },
      eagle: {
        title: "Majestic Eagle",
        name: "Majestic Eagle",
        key: "eagle",
        description: "A soaring eagle",
        tags: ["bird", "wildlife"],
      },
    },
  },
  fantasy: {
    title: "Fantasy World",
    name: "Fantasy World",
    items: {
      dragon: {
        title: "Fire Dragon",
        name: "Fire Dragon",
        key: "dragon",
        description: "A fierce dragon",
        tags: ["mythical"],
      },
      unicorn: {
        title: "Rainbow Unicorn",
        name: "Rainbow Unicorn",
        key: "unicorn",
        description: "A magical unicorn",
        tags: ["mythical", "horse"],
      },
    },
  },
};

describe("SearchManager", () => {
  beforeEach(() => {
    searchManager.searchIndex = [];
    searchManager.lastQuery = "";
  });

  it("should build search index from categories", () => {
    searchManager.buildSearchIndex(testCategories);

    expect(searchManager.searchIndex).toHaveLength(5);
    expect(searchManager.searchIndex[0]).toHaveProperty("searchTerms");
    expect(searchManager.searchIndex[0]).toHaveProperty("category");
  });

  it("builds the suggested terms from the indexed day, not from a fixed list", () => {
    searchManager.buildSearchIndex({});
    expect(searchManager.suggestedTerms()).toEqual([]);
    searchManager.buildSearchIndex({
      first: {
        title: "First",
        order: 0,
        keywords: ["Alpha", "x"],
        items: { one: { title: "Item One" } },
      },
      second: { title: "Second Title", order: 1, keywords: [], items: {} },
    });
    expect(searchManager.suggestedTerms()).toEqual(["alpha", "second title", "item one"]);
    expect(searchManager.suggestedTerms(1)).toEqual(["alpha"]);
  });

  it("should find items matching a single search term", () => {
    searchManager.buildSearchIndex(testCategories);

    const results = searchManager.search("cat");
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].item.key).toBe("cat");
  });

  it("should find items matching category name", () => {
    searchManager.buildSearchIndex(testCategories);

    const results = searchManager.search("fantasy");
    expect(results.length).toBe(2);
    results.forEach(r => expect(r.category).toBe("fantasy"));
  });

  it("should find items matching tags", () => {
    searchManager.buildSearchIndex(testCategories);

    const results = searchManager.search("pet");
    expect(results.length).toBe(2);
    const keys = results.map(r => r.item.key);
    expect(keys).toContain("cat");
    expect(keys).toContain("dog");
  });

  it("should return empty results for non-matching query", () => {
    searchManager.buildSearchIndex(testCategories);

    const results = searchManager.search("xyznonexistent");
    expect(results).toHaveLength(0);
  });

  it("should handle multi-word search with AND logic", () => {
    searchManager.buildSearchIndex(testCategories);

    // "happy dog" should match only the dog item
    const results = searchManager.search("happy dog");
    expect(results.length).toBe(1);
    expect(results[0].item.key).toBe("dog");
  });

  it("should rank exact name matches higher", () => {
    searchManager.buildSearchIndex(testCategories);

    const results = searchManager.search("eagle");
    expect(results.length).toBeGreaterThanOrEqual(1);
    // The eagle item should be ranked first due to name match
    expect(results[0].item.key).toBe("eagle");
  });

  it("should handle empty categories gracefully", () => {
    const emptyCats = {
      empty: { title: "Empty", items: [] },
    };

    searchManager.buildSearchIndex(emptyCats);
    expect(searchManager.searchIndex).toHaveLength(0);
  });

  it("should handle special characters in search", () => {
    searchManager.buildSearchIndex(testCategories);

    // Should not throw on special regex chars
    const results = searchManager.search("cat (fluffy)");
    expect(results).toBeDefined();
  });

  it("should highlight matching terms in text", () => {
    const result = searchManager.highlightMatch("Cute Cat", "cat");
    expect(result).toContain("<mark");
    expect(result).toContain("Cat");
  });

  it("should escape HTML special characters", () => {
    expect(escapeHtml("<script>")).toBe("&lt;script&gt;");
    expect(escapeHtml('test"quote')).toBe("test&quot;quote");
    expect(escapeHtml("test'apos")).toBe("test&#39;apos");
    expect(escapeHtml("a&b")).toBe("a&amp;b");
    expect(escapeHtml("<img src=x onerror=alert(1)>")).toBe("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("should highlight matching terms in already-escaped text", () => {
    // After escaping, <script> becomes &lt;script&gt;
    const escapedText = "&lt;script&gt;alert(1)&lt;/script&gt;";
    const result = searchManager.highlightMatch(escapedText, "script");
    // The word "script" should be wrapped in <mark>
    expect(result).toContain("&lt;");
    expect(result).toContain("script");
    expect(result).toContain("&gt;");
  });

  it("should escape HTML in displayResults to prevent XSS", () => {
    const maliciousCategories = {
      xss: {
        title: "XSS Test",
        name: "XSS Test",
        items: {
          test: {
            title: "<script>alert('xss')</script>",
            name: "<script>alert('xss')</script>",
            key: "test",
            description: "<img src=x onerror=alert(1)>",
            tags: [],
          },
        },
      },
    };

    searchManager.buildSearchIndex(maliciousCategories);
    const results = searchManager.search("xss");
    expect(results.length).toBeGreaterThan(0);

    // Capture innerHTML by replacing the property on the mock element
    const mockElement = { _html: "" };
    Object.defineProperty(mockElement, "innerHTML", {
      set(val: string) {
        mockElement._html = val;
      },
      get() {
        return mockElement._html;
      },
      configurable: true,
    });
    const mockDoc = { getElementById: vi.fn(() => mockElement) };
    vi.stubGlobal("document", mockDoc);
    vi.stubGlobal("window", {
      ...globalThis.window,
      SearchManager: searchManager,
      getImageUrl: vi.fn(),
      getDeterministicSeed: vi.fn(),
      stringToHash: vi.fn((s: string) => Math.floor(Math.random() * 100000)),
      imageObserver: null,
    });

    searchManager.displayResults(results, "xss");

    // Script tags should be escaped, not rendered as live HTML
    expect(mockElement._html).not.toContain("<script>");
    expect(mockElement._html).toContain("&lt;script&gt;");
    // Malicious img tag should be escaped (the legitimate placeholder img is fine)
    expect(mockElement._html).not.toContain("<img src=x");
    expect(mockElement._html).toContain("&lt;img");
  });

  it("should escape HTML in showNoResults to prevent XSS", () => {
    const maliciousQuery = "<script>alert('xss')</script>";

    const mockElement = { _html: "" };
    Object.defineProperty(mockElement, "innerHTML", {
      set(val: string) {
        mockElement._html = val;
      },
      get() {
        return mockElement._html;
      },
      configurable: true,
    });
    const mockDoc = { getElementById: vi.fn(() => mockElement) };
    vi.stubGlobal("document", mockDoc);

    searchManager.showNoResults(maliciousQuery);

    expect(mockElement._html).not.toContain("<script>");
    expect(mockElement._html).toContain("&lt;script&gt;");
  });
});

// --- whole-word ranking test start ---
describe("SearchManager whole-word ranking", () => {
  it("ranks whole-word matches above substring matches", () => {
    searchManager.buildSearchIndex({
      places: {
        title: "Places",
        items: {
          a: { title: "Cathedral Spires" },
          b: { title: "Catacomb Stairs" },
          c: { title: "Window Cat" },
          d: { title: "Cat Nap" },
        },
      },
    });
    const titles = searchManager.search("cat").map(r => r.item.title);
    expect(titles.slice(0, 2).sort()).toEqual(["Cat Nap", "Window Cat"]);
    expect(titles).toHaveLength(4);
  });
});
// --- whole-word ranking test end ---
