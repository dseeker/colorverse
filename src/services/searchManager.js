/**
 * Search Manager for ColorVerse
 * Allows parents to quickly find coloring pages by category, name, or theme
 */

import { searchTermsFromCategories } from "../shared/site-model.js";

const PLACEHOLDER_IMAGE =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * Escape HTML special characters to prevent XSS when interpolating
 * user/AI-generated content into HTML template strings.
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) {
    return "";
  }
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

class SearchManager {
  constructor() {
    this.searchIndex = [];
    this.categories = {};
    this.searchInput = null;
    this.searchBtn = null;
    this.lastQuery = "";
  }

  /**
   * Initialize search with categories data
   */
  initialize(categories) {
    this.buildSearchIndex(categories);
    this.setupEventListeners();
  }

  // --- buildSearchIndex start ---
  /**
   * Build search index from categories
   */
  buildSearchIndex(categories) {
    this.searchIndex = [];
    this.categories = categories || {};

    try {
      Object.entries(categories).forEach(([categoryKey, category]) => {
        if (!category || !category.items) {
          console.warn(`[SearchManager] Category ${categoryKey} has no items`);
          return;
        }

        // Handle both array and object formats for items
        let items;
        if (Array.isArray(category.items)) {
          items = category.items;
        } else if (typeof category.items === "object") {
          items = Object.entries(category.items).map(([key, item]) => ({
            ...item,
            key,
            title: item.title || item.name || key,
          }));
        } else {
          console.warn(`[SearchManager] Category ${categoryKey} has invalid items format`);
          return;
        }

        items.forEach(item => {
          if (!item) {
            return;
          }

          this.searchIndex.push({
            id: `${categoryKey}-${item.key || Math.random()}`,
            category: categoryKey,
            categoryName: category.title || category.name || categoryKey,
            item: item,
            searchTerms: [
              (item.title || item.name || "").toLowerCase(),
              categoryKey.toLowerCase(),
              (category.title || category.name || "").toLowerCase(),
              ...(item.tags || []),
              ...(item.keywords || []),
            ].join(" "),
          });
        });
      });

      console.log(`[SearchManager] Indexed ${this.searchIndex.length} coloring pages`);
    } catch (error) {
      console.error("[SearchManager] Error building search index:", error);
    }
  }
  // --- buildSearchIndex end ---

  // --- suggestedTerms start ---
  /**
   * "Try searching for" terms, built from the categories and item titles of the
   * day that was indexed (see searchTermsFromCategories). Empty before indexing.
   */
  suggestedTerms(max = 6) {
    return searchTermsFromCategories(this.categories, max);
  }
  // --- suggestedTerms end ---

  /**
   * Setup search event listeners
   */
  setupEventListeners() {
    this.searchInput = document.getElementById("search-input");
    this.searchBtn = document.getElementById("search-btn");

    if (this.searchInput) {
      // Search on Enter key
      this.searchInput.addEventListener("keypress", e => {
        if (e.key === "Enter") {
          this.performSearch(this.searchInput.value);
        }
      });

      // Real-time search with debounce
      let debounceTimer;
      this.searchInput.addEventListener("input", e => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          if (e.target.value.length >= 2) {
            this.performSearch(e.target.value);
          } else if (e.target.value.length === 0) {
            this.clearSearch();
          }
        }, 300);
      });
    }

    if (this.searchBtn) {
      this.searchBtn.addEventListener("click", () => {
        if (this.searchInput) {
          this.performSearch(this.searchInput.value);
        }
      });
    }
  }

  /**
   * Perform search
   */
  performSearch(query) {
    if (!query || query.trim().length < 2) {
      this.showToast("Please enter at least 2 characters", "warning");
      return;
    }

    this.lastQuery = query.trim().toLowerCase();
    // app.js owns rendering, including the search form and lazy image loading.
    this.updateUrl(this.lastQuery);
  }

  /**
   * Search the index
   */
  search(query) {
    const terms = query.toLowerCase().split(/\s+/);

    return this.searchIndex
      .filter(item => {
        const searchTerms = item.searchTerms;
        // Match all search terms (AND logic)
        return terms.every(term => searchTerms.includes(term));
      })
      .map(item => ({
        ...item,
        relevance: this.calculateRelevance(item, terms),
      }))
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, 50); // Limit to top 50 results
  }

  // --- isWholeWord start ---
  /**
   * True when `term` appears in `text` as a whole word ("cat" in "Window Cat", not "Cathedral").
   */
  isWholeWord(text, term) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "u").test(text);
  }
  // --- isWholeWord end ---

  // --- calculateRelevance start ---
  /**
   * Calculate search relevance score
   */
  calculateRelevance(item, terms) {
    let score = 0;
    const name = (item.item.title || item.item.name || "").toLowerCase();

    terms.forEach(term => {
      // Exact match in name gets highest score
      if (name === term) {
        score += 100;
      }
      // Whole word in the name ranks above a substring such as "Cathedral" for "cat"
      else if (this.isWholeWord(name, term)) {
        score += 90;
      }
      // Name starts with term
      else if (name.startsWith(term)) {
        score += 80;
      }
      // Name contains term
      else if (name.includes(term)) {
        score += 60;
      }
      // Category match
      else if (item.category.toLowerCase().includes(term)) {
        score += 40;
      }
      // Other fields match
      else {
        score += 20;
      }
    });

    return score;
  }
  // --- calculateRelevance end ---

  /**
   * Display search results
   */
  displayResults(results, query) {
    const mainContent = document.getElementById("main-content");
    if (!mainContent) {
      return;
    }

    const resultsHtml = results
      .map(result => {
        // Escape AI-generated content before any HTML interpolation.
        const safeTitle = escapeHtml(result.item.title || result.item.name || "");
        const safeDesc = escapeHtml(
          result.item.description || "Click to view and print this free coloring page!"
        );
        return `
            <div class="relative group" data-item-full='${escapeHtml(JSON.stringify(result.item))}'>
                ${window.FavoritesManager ? window.FavoritesManager.createFavoriteButton(result.category, result.item) : ""}
                <div class="bg-white rounded-xl shadow-md overflow-hidden hover:shadow-lg transition-shadow cursor-pointer category-card"
                     onclick="window.showItemDetail('${escapeHtml(result.category)}', '${escapeHtml(result.item.key || "")}')">
                    <div class="aspect-square overflow-hidden bg-gray-100 relative">
                        <img src="${PLACEHOLDER_IMAGE}"
                             data-src="${window.getImageUrl ? window.getImageUrl(result.item.description, { width: 400, height: 400, seed: window.getDeterministicSeed ? window.getDeterministicSeed(result.category, result.item.key) : result.item.key ? window.stringToHash(result.item.key) : Math.floor(Math.random() * 100000) }) : ""}"
                             alt="${safeTitle} coloring page - Free printable ${escapeHtml(result.category)} coloring sheet for kids"
                             class="w-full h-full object-cover lazy-load"
                             loading="lazy"
                             data-prompt="${safeDesc}"
                             data-width="400"
                             data-height="400"
                             data-seed="${result.item.key ? window.stringToHash(result.item.key) : Math.floor(Math.random() * 100000)}">
                        <div class="absolute bottom-2 left-2 bg-black bg-opacity-70 text-white text-xs px-2 py-1 rounded capitalize">
                            ${escapeHtml(result.categoryName)}
                        </div>
                    </div>
                    <div class="p-4">
                        <h3 class="font-semibold text-gray-800">${this.highlightMatch(safeTitle, query)}</h3>
                        <p class="text-sm text-gray-500 mt-1">${safeDesc}</p>
                    </div>
                </div>
            </div>
        `;
      })
      .join("");

    const safeQuery = escapeHtml(query);
    mainContent.innerHTML = `
            <nav aria-label="breadcrumb" class="flex items-center mb-6 text-sm text-gray-600">
                <a href="#" class="hover:text-primary-600 transition-colors flex items-center" onclick="window.showHomepage(); return false;">
                    <i class="fas fa-home mr-1"></i> Home
                </a>
                <i class="fas fa-chevron-right mx-2 text-gray-400"></i>
                <span class="font-medium text-gray-800">Search Results</span>
            </nav>

            <div class="flex justify-between items-center mb-6">
                <h1 class="text-3xl font-bold">
                    Search Results for "${safeQuery}"
                </h1>
                <span class="text-gray-600">${results.length} coloring pages found</span>
            </div>
            
            <!-- Search refinement -->
            <div class="mb-6 p-4 bg-blue-50 rounded-lg border border-blue-200">
                <p class="text-blue-800">
                    <i class="fas fa-lightbulb mr-2"></i>
                    <strong>Parent Tip:</strong> Click on any coloring page to view, download, or print it! Add pages to your favorites to save them for later.
                </p>
            </div>
            
            <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
                ${resultsHtml}
            </div>
            
            ${
              results.length >= 50
                ? `
                <div class="text-center mt-8">
                    <p class="text-gray-500">Showing top 50 results. Try a more specific search term for better results.</p>
                </div>
            `
                : ""
            }
            
            <!-- Affiliate Section -->
            <div class="mt-12 p-6 bg-gradient-to-r from-yellow-50 to-orange-50 rounded-xl border-2 border-yellow-200">
                <div class="flex flex-col md:flex-row items-center justify-between gap-4">
                    <div>
                        <h3 class="text-xl font-bold text-orange-800 mb-2">
                            <i class="fas fa-book-open mr-2"></i>Looking for More Coloring Fun?
                        </h3>
                        <p class="text-orange-700">Check out these popular coloring books on Amazon - perfect for when you need offline activities!</p>
                    </div>
                    <a href="https://www.amazon.com/s?k=coloring+books+for+kids&ref=nb_sb_noss" 
                       target="_blank" 
                       rel="noopener noreferrer"
                       class="bg-gradient-to-r from-orange-400 to-red-500 text-white font-bold px-6 py-3 rounded-lg hover:shadow-lg transition-shadow flex items-center whitespace-nowrap">
                        <i class="fas fa-external-link-alt mr-2"></i> Browse Coloring Books
                    </a>
                </div>
            </div>
        `;

    // Trigger lazy loading
    if (window.imageObserver) {
      document.querySelectorAll("img.lazy-load").forEach(img => {
        window.imageObserver.observe(img);
      });
    }

    // Update SEO
    if (window.SEOManager) {
      window.SEOManager.updateMetaTags(
        `Search: ${query}`,
        `Found ${results.length} free coloring pages matching "${query}". Download and print high-quality coloring sheets for kids.`,
        null,
        `${window.SEOManager.siteUrl}/#search?q=${encodeURIComponent(query)}`
      );

      // Add structured data for search results
      const searchSchema = {
        "@context": "https://schema.org",
        "@type": "SearchResultsPage",
        name: `Search results for ${query}`,
        about: query,
        mainEntity: {
          "@type": "ItemList",
          itemListElement: results.slice(0, 10).map((result, index) => ({
            "@type": "ListItem",
            position: index + 1,
            item: {
              "@type": "ImageObject",
              name: result.item.title || result.item.name,
              url: `${window.SEOManager.siteUrl}/#item/${result.category}/${result.item.key}`,
            },
          })),
        },
      };
      window.SEOManager.injectStructuredData(searchSchema);
    }
  }

  /**
   * Highlight matching terms in text
   */
  highlightMatch(text, query) {
    const terms = query.toLowerCase().split(/\s+/);
    let highlighted = text;

    terms.forEach(term => {
      const regex = new RegExp(`(${term})`, "gi");
      highlighted = highlighted.replace(
        regex,
        '<mark class="bg-yellow-200 px-1 rounded">$1</mark>'
      );
    });

    return highlighted;
  }

  // --- showNoResults start ---
  /**
   * Show no results message
   */
  showNoResults(query) {
    const mainContent = document.getElementById("main-content");
    if (!mainContent) {
      return;
    }

    const safeQuery = escapeHtml(query);
    mainContent.innerHTML = `
            <nav aria-label="breadcrumb" class="flex items-center mb-6 text-sm text-gray-600">
                <a href="#" class="hover:text-primary-600 transition-colors flex items-center" onclick="window.showHomepage(); return false;">
                    <i class="fas fa-home mr-1"></i> Home
                </a>
                <i class="fas fa-chevron-right mx-2 text-gray-400"></i>
                <span class="font-medium text-gray-800">Search Results</span>
            </nav>

            <div class="text-center py-16">
                <i class="fas fa-search text-6xl text-gray-300 mb-4"></i>
                <h2 class="text-2xl font-semibold text-gray-600 mb-2">No results found</h2>
                <p class="text-gray-500 mb-6">We couldn't find any coloring pages matching "${safeQuery}"</p>
                
                <div class="max-w-2xl mx-auto mb-8">
                    <h3 class="font-semibold mb-3">Try searching for:</h3>
                    <div class="flex flex-wrap justify-center gap-2">
                        ${this.suggestedTerms()
                          .map(
                            term => `
                            <button data-term="${escapeHtml(term)}" onclick="window.SearchManager.performSearch(this.dataset.term)"
                                    class="bg-blue-100 hover:bg-blue-200 text-blue-800 px-4 py-2 rounded-full transition-colors">
                                ${escapeHtml(term)}
                            </button>
                        `
                          )
                          .join("")}
                    </div>
                </div>
                
                <a href="#" class="bg-gradient-to-r from-cyan-500 to-blue-500 text-white px-6 py-3 rounded-lg font-medium inline-flex items-center" 
                   onclick="window.showHomepage(); return false;">
                    <i class="fas fa-th-large mr-2"></i> Browse All Categories
                </a>
            </div>
        `;

    // Update SEO
    if (window.SEOManager) {
      window.SEOManager.updateMetaTags(
        `Search: ${query}`,
        `No coloring pages found for "${query}". Browse our collection of free printable coloring pages for kids.`,
        null,
        `${window.SEOManager.siteUrl}/#search?q=${encodeURIComponent(query)}`
      );
    }
  }
  // --- showNoResults end ---

  /**
   * Clear search and return to homepage
   */
  clearSearch() {
    if (this.searchInput) {
      this.searchInput.value = "";
    }
    this.lastQuery = "";

    // Remove search param from URL
    if (/^#search(?:\?|$)/.test(window.location.hash)) {
      window.location.hash = "";
    }
  }

  /**
   * Update URL with search query
   */
  updateUrl(query) {
    const newHash = `#search?q=${encodeURIComponent(query)}`;
    if (window.location.hash !== newHash) {
      // Hash navigation creates a history entry AND notifies app.js's router.
      window.location.hash = newHash;
    } else {
      window.dispatchEvent(new Event("hashchange"));
    }
  }

  /**
   * Handle browser back/forward for search
   */
  handlePopState() {
    // Native hash navigation can emit popstate with null state. Never rewrite
    // the destination URL or create history entries while traversing history.
    this.checkUrlForSearch();
  }

  /**
   * Check URL for search params on page load
   */
  checkUrlForSearch() {
    const hash = window.location.hash;
    const isSearchRoute = /^#search(?:\?|$)/.test(hash);
    const query = isSearchRoute
      ? new URLSearchParams(hash.substring("#search".length).replace(/^\?/, "")).get("q") || ""
      : "";
    if (this.searchInput) {
      this.searchInput.value = query;
    }
    this.lastQuery = query.trim().toLowerCase();
    return isSearchRoute;
  }

  /**
   * Show toast notification
   */
  showToast(message, type = "info") {
    if (window.showToast) {
      window.showToast(message, type, 2000);
    } else {
      console.log(`[${type}] ${message}`);
    }
  }
}

// Create global instance
const searchManager = new SearchManager();
window.SearchManager = searchManager;

// Handle browser navigation
window.addEventListener("popstate", e => {
  searchManager.handlePopState(e);
});

export default searchManager;
