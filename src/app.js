/**
 * ColorVerse - Free Personalized Coloring Pages
 * Main application script
 */

// --- Constants & Configuration ---
const API_BASE_URL = "https://gen.pollinations.ai/image/";
const DEFAULT_IMAGE_PARAMS = {
  width: 768,
  height: 768,
  seed: () => Math.floor(Math.random() * 100000), // Random seed per image
  nologo: true,
  // Removed model parameter to let API choose default
};

// Debug mode detection - enable with ?debug=true or #debug in URL
const DEBUG_MODE = (() => {
  const url = window.location.href;
  return (
    url.includes("?debug=true") ||
    url.includes("?debug=1") ||
    url.includes("#debug") ||
    url.includes("?dev=true")
  );
})();

// Debug logging utility - only logs when DEBUG_MODE is true
const debug = {
  log: (...args) => DEBUG_MODE && console.log(...args),
  warn: (...args) => DEBUG_MODE && console.warn(...args),
  error: (...args) => console.error(...args), // Always show errors
  info: (...args) => DEBUG_MODE && console.info(...args),
  table: (...args) => DEBUG_MODE && console.table(...args),
  group: (...args) => DEBUG_MODE && console.group(...args),
  groupEnd: () => DEBUG_MODE && console.groupEnd(),
  time: (...args) => DEBUG_MODE && console.time(...args),
  timeEnd: (...args) => DEBUG_MODE && console.timeEnd(...args),
};

if (DEBUG_MODE) {
  console.log("%c🔧 DEBUG MODE ENABLED", "color: #00ff00; font-size: 14px; font-weight: bold;");
  console.log("%cAdd ?debug=true to URL to see all logs", "color: #888;");
}

// Dynamic referrer based on domain name
function getDynamicReferrer() {
  // Always use dseeker.github.io
  return "dseeker.github.io";
}

const REFERRER_ID = getDynamicReferrer(); // Dynamic referrer for API usage tracking
const PLACEHOLDER_IMAGE =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

// --- Static Build Mode ---
// When served from dist/, window.__COLORVERSE_STATIC__ is true and content is pre-generated
const STATIC_MODE = !!window.__COLORVERSE_STATIC__;
const STATIC_DATA_URL = window.__COLORVERSE_DATA_URL__ || "./site-data.json";
const STATIC_IMAGES_BASE = window.__COLORVERSE_IMAGES_BASE__ || "./images";
// Static IMAGES are opt-in: only use the local pre-generated image file map when
// explicitly enabled. Data static mode (above) is independent. On GitHub Pages
// we serve site-data.json from the worker but generate images on-demand through
// the image-proxy worker, so we don't want getImageUrl to return local ./images
// paths that would 404.
const STATIC_IMAGES_ENABLED = !!window.__COLORVERSE_STATIC_IMAGES__;

// --- Worker-centric image + catalog mode (Round 2) ---
// When on, the client fetches the catalog from the content-api /catalog route
// (instead of the legacy image-proxy /data route) and requests images through
// the image-proxy /image route (model fallback chain + API key owned server-side).
// Feature-flagged OFF until Phase 3 (deploy + prime + flip). When off, every
// code path below is byte-for-byte identical to the legacy behavior.
const WORKER_IMAGE_MODE = !!window._env?.WORKER_IMAGE_MODE;
// Content-api base URL for the /catalog route (empty until deployed; see
// window._env in index.html). When WORKER_IMAGE_MODE is on but this is empty,
// the catalog fetch falls back to the legacy DATA_URL.
const WORKER_CONTENT_API_URL = window._env?.CONTENT_API_URL || "";
// Maximum number of /catalog polls while the worker is generating a fresh
// catalog (202 + Retry-After). 12 polls × 10s ≈ 2 min, matching the worker's
// 120s generation-lock TTL.
const CATALOG_MAX_POLLS = 12;

// In static mode, map item keys to local image paths
let staticImageMap = null; // Populated on load in static mode

function sanitizeFilename(str) {
  return str
    .replace(/[^a-z0-9_-]/gi, "_")
    .substring(0, 80)
    .toLowerCase();
}

// Escape AI-generated text before interpolating into HTML.
// Use for any ${itemData.title} / ${itemData.description} that lands in
// template strings rendered via .innerHTML, or in attribute values
// (alt, download, onclick string args). Source content is AI-generated
// and not fully trusted, so block <script>, ", ', etc.
function escapeHtml(value) {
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

// Escape for use inside a single-quoted JS string literal (e.g. onclick="fn('${x}')").
// Handles the quote plus the HTML-context chars that could break the attribute.
function escapeJsAttr(value) {
  return escapeHtml(value).replace(/\\/g, "\\\\").replace(/'/g, "\\&#39;");
}

// Build image lookup map from static site data
function buildStaticImageMap(data) {
  const map = new Map();
  for (const [catKey, catData] of Object.entries(data.categories || {})) {
    let firstItemPath = null;
    for (const itemKey of Object.keys(catData.items || {})) {
      const filename = sanitizeFilename(itemKey) + ".jpg";
      const path = `${STATIC_IMAGES_BASE}/${catKey}/${filename}`;
      map.set(itemKey, path);
      if (!firstItemPath) {
        firstItemPath = path;
      }
    }
    // Map category key to its first item's image (for category thumbnails)
    if (firstItemPath) {
      map.set(catKey, firstItemPath);
    }
  }
  // Seasonal items
  for (const itemKey of Object.keys(data.seasonal_gallery?.items || {})) {
    const filename = sanitizeFilename(itemKey) + ".jpg";
    map.set(itemKey, `${STATIC_IMAGES_BASE}/seasonal/${filename}`);
  }
  return map;
}

/**
 * Creates deterministic 32-bit integer hash from string
 * Same input ALWAYS produces same output (deterministic)
 * DJB2 algorithm: good distribution, fast execution, minimal collisions
 */
function stringToHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return Math.abs(hash);
}

// --- Worker-centric mode: user identity + catalog fetch (Round 2) ---
// Creates (or reuses) a stable per-browser user id and returns its djb2 hash.
// The raw uuid is never sent to the network — only the hash is (as the
// X-ColorVerse-UID header on /catalog and the uid query param on /image), so
// it stays out of CF logs, browser history, and shared URLs.
function getOrCreateUserId() {
  const KEY = "colorverse-user-id";
  let uid;
  try {
    uid = localStorage.getItem(KEY);
  } catch {
    uid = null; // localStorage can throw in private-browsing edge cases
  }
  if (!uid) {
    uid =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
    try {
      localStorage.setItem(KEY, uid);
    } catch (e) {
      console.warn("Failed to persist user id:", e);
    }
  }
  // Hash before sending — keeps raw uuid out of CF logs/browser history
  return stringToHash(uid).toString(16);
}

// Compute once at load; stable for the lifetime of the page session.
const hashedUid = getOrCreateUserId();

// Fetch the catalog from the content-api /catalog route, polling while the
// worker generates a fresh catalog (202 + Retry-After). Resolves with the
// parsed catalog (same site-data.json shape) or null when the worker is
// unreachable / exhausted, so callers can fall back to the legacy path.
// --- fetchWorkerCatalog start ---
async function fetchWorkerCatalog(seed = "") {
  if (!WORKER_CONTENT_API_URL) {
    console.warn(
      "[WorkerMode] WORKER_IMAGE_MODE is on but CONTENT_API_URL is empty — falling back to legacy data route"
    );
    return null;
  }
  const url = `${WORKER_CONTENT_API_URL}/catalog?seed=${encodeURIComponent(seed)}`;
  const headers = { "X-ColorVerse-UID": hashedUid };

  let rateLimitRetries = 0;
  const MAX_RATE_LIMIT_RETRIES = 3;

  for (let attempt = 0; attempt <= CATALOG_MAX_POLLS; attempt++) {
    try {
      const response = await fetch(url, { headers });
      if (response.status === 202) {
        // Catalog is being generated — poll after Retry-After (default 10s)
        const retryAfterHeader = response.headers.get("Retry-After");
        const retryAfter = retryAfterHeader ? parseFloat(retryAfterHeader) : NaN;
        const delayMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 10000;
        if (attempt < CATALOG_MAX_POLLS) {
          await new Promise(resolve => setTimeout(resolve, delayMs));
          continue;
        }
        console.warn("[WorkerMode] Catalog still generating after max polls");
        return null;
      }
      // 429 Too Many Requests — exponential backoff with jitter
      if (response.status === 429) {
        rateLimitRetries++;
        if (rateLimitRetries > MAX_RATE_LIMIT_RETRIES) {
          console.warn("[WorkerMode] Rate limited after max retries, falling back to legacy route");
          return null;
        }
        // Read dynamic Retry-After or X-RateLimit-Reset headers
        const retryAfterHeader = response.headers.get("Retry-After");
        const resetUnix = response.headers.get("X-RateLimit-Reset");
        let waitSeconds;
        if (retryAfterHeader && Number.isFinite(parseFloat(retryAfterHeader))) {
          waitSeconds = parseFloat(retryAfterHeader);
        } else if (resetUnix) {
          // Wait until the hour window resets, minus a small buffer
          waitSeconds = Math.max(
            1,
            Math.ceil((parseInt(resetUnix, 10) * 1000 - Date.now()) / 1000)
          );
        } else {
          // Fallback: exponential backoff with jitter
          waitSeconds = Math.min(300, Math.pow(2, rateLimitRetries));
        }
        // Apply jitter: +/-20%
        const jitter = waitSeconds * (0.8 + Math.random() * 0.4);
        const delayMs = Math.ceil(jitter * 1000);
        console.warn(
          `[WorkerMode] 429 rate limited (attempt ${rateLimitRetries}/${MAX_RATE_LIMIT_RETRIES}), retrying in ${Math.round(jitter)}s`
        );
        await new Promise(resolve => setTimeout(resolve, delayMs));
        continue;
      }
      if (response.status === 200) {
        rateLimitRetries = 0; // Reset counter on success
        const data = await response.json();
        if (!data || typeof data !== "object" || !data.categories) {
          console.warn("[WorkerMode] Catalog response missing categories, falling back");
          return null;
        }
        return data;
      }
      // 503 (unconfigured/kill-switch), 502, 500, 404 — fall back to legacy (no retry for non-429 errors)
      console.warn(`[WorkerMode] Catalog fetch ${response.status}, falling back to legacy route`);
      return null;
    } catch (err) {
      // Network error (offline, CORS, worker down) — fall back to legacy
      console.warn(`[WorkerMode] Catalog fetch network error, falling back: ${err.message}`);
      return null;
    }
  }
  return null;
}
// --- fetchWorkerCatalog end ---

/**
 * Generates consistent seed for items WITH category context
 * Combines categoryKey + itemKey for uniqueness
 * Used for: category grids, item detail pages, related items
 */
function getDeterministicSeed(categoryKey, itemKey) {
  const combined = `${categoryKey}-${itemKey}`;
  return stringToHash(combined);
}

/**
 * Generates seed for items WITHOUT category context
 * Used for: homepage categories, seasonal gallery, standalone items
 */
function getDeterministicSeedFromItemKey(itemKey) {
  return stringToHash(itemKey);
}

// Coloring book styles configuration
const COLORING_STYLES = {
  "": {
    name: "Classic Style",
    prompt: "",
    description: "Traditional simple coloring book style",
  },
  "bold-simple": {
    name: "Bold & Easy",
    prompt:
      "bold thick outlines, heavy line weight, simple clean shapes, easy to color, thick borders, bold line art style, high contrast black lines, no thin lines",
    description: "Thick, clean outlines perfect for beginners",
  },
  intricate: {
    name: "Intricate & Detailed",
    prompt:
      "highly detailed line art, fine hairline strokes, ornate intricate patterns, dense complex details, fine line patterns, decorative elements, precise detailed outlines",
    description: "Complex detailed patterns for advanced colorists",
  },
  geometric: {
    name: "Geometric",
    prompt:
      "geometric precision, angular shapes, symmetrical forms, faceted low-poly planes, crystalline structures, strict geometric design, clean geometric outlines, no curves",
    description: "Perfectly symmetrical geometric shapes and mathematical patterns",
  },
  doodle: {
    name: "Doodle & Sketch",
    prompt:
      "hand-drawn sketchy line art, loose pencil strokes, spontaneous scribbled lines, loose informal drawing style, imperfect hand-drawn lines, rough sketchy outlines, black and white sketch",
    description: "Spontaneous, hand-drawn artistic expression with pencil sketch lines",
  },
  whimsical: {
    name: "Whimsical & Playful",
    prompt:
      "whimsical storybook illustration style, playful ornamental flourishes, charming illustrative design, lighthearted decorative elements, storybook illustration style, playful line art",
    description: "Charming, imaginative designs with fantasy elements",
  },
  vintage: {
    name: "Vintage & Retro",
    prompt:
      "vintage art nouveau style, retro classic illustration, ornate decorative borders, antique design aesthetic, old-fashioned ornate details, vintage line art style",
    description: "Nostalgic designs inspired by past eras",
  },
  fantasy: {
    name: "Fantasy & Surreal",
    prompt:
      "fantasy epic illustration style, mythical ornamental elements, otherworldly dreamlike design, enchanted decorative motifs, mystical ethereal line art, fantasy artwork style, black and white fantasy",
    description: "Imaginative scenes with mythical and magical elements",
  },
  children_friendly: {
    // Alias of bold-simple (prebake-plan-v4 decision A): kept for old links,
    // hidden from the selector and never baked.
    alias: "bold-simple",
    name: "Children Friendly",
    prompt:
      "extra thick outlines, bold heavy lines, simple clean shapes, chunky cartoon style, thick borders, easy to color, large unbroken areas, bold cartoon line art",
    description: "Extra simple drawings with thick lines, perfect for young children",
  },
  futuristic: {
    name: "Futuristic & Sci-Fi",
    prompt:
      "futuristic sci-fi design, sleek technological outlines, cyberpunk angular features, space-age design, high-tech geometric patterns, digital circuit aesthetics, futuristic line art",
    description: "Cutting-edge futuristic designs with sci-fi and tech elements",
  },
  minimalist: {
    name: "Minimalist & One-Line",
    prompt:
      "minimalist line art, clean essential strokes, elegant simplicity, minimal form, clean unbroken lines, simple minimal aesthetic, reduced line art",
    description: "Modern elegant style with minimal lines",
  },
  architectural: {
    name: "Technical",
    prompt:
      "technical blueprint line art, precise engineering lines, mechanical diagram style, architectural drawing style, technical schematic look, engineered precision, structured technical line art",
    description: "Precise, structured technical drawings and mechanical diagrams",
  },
  organic: {
    name: "Organic & Nature",
    prompt:
      "organic natural flowing line art, botanical line patterns, leaf vein line designs, flowing nature-inspired curves, organic botanical line art, flowing organic outlines",
    description: "Natural forms and textures inspired by nature",
  },
  zentangle: {
    name: "Zentangle Style",
    prompt:
      "zentangle meditation art, repetitive intricate patterns, detailed tangle designs, structured tangle motifs, complex repeating patterns, zen-inspired line patterns, zentangle line art",
    description: "Detailed repetitive patterns for meditative coloring",
  },
  kawaii: {
    name: "Kawaii & Cute",
    prompt:
      "kawaii cute illustration style, chibi cartoon design, round bubbly shapes, cute character line art, super cute Japanese aesthetic, endearing kawaii outlines, kawaii line art",
    description: "Adorable Japanese-inspired cute character style",
  },
  mosaic: {
    name: "Mosaic Style",
    prompt:
      "mosaic tile line art, tessellated geometric segments, tiled mosaic art style, segmented geometric patterns, mosaic tile outlines, black and white mosaic design",
    description: "Artistic mosaic patterns with tile-like segments",
  },
  painted_preview: {
    name: "Painted Preview",
    paid: true,
    prompt:
      "hand-colored with colored pencils, visible pencil strokes and slight color spills outside the lines, modest limited pencil palette with soft pastel and earthy tones, slightly uneven color application, manual hand-coloring feel, not digitally rendered, not photorealistic, not 3D, coloring page coloring, simple gentle pencil textures, slightly imperfect human touch, gentle shading with colored pencil",
    description: "A hand-colored preview with simple colored pencils — accessible, not perfect",
  },
};

// Global state for current coloring style
// Selector value for Mixed: every item gets its own style (see styleForItem).
const MIXED_STYLE = "mixed";

// --- resolveStyleKey start ---
// Aliases (children_friendly) map to their target, and paid-only styles fall
// back to the default Mixed choice, so saved values and shared links still work.
function resolveStyleKey(key) {
  const style = COLORING_STYLES[key];
  if (!style) {
    return key;
  }
  if (style.alias) {
    return style.alias;
  }
  return style.paid ? MIXED_STYLE : key;
}
// --- resolveStyleKey end ---

let currentColoringStyle = MIXED_STYLE;

// Theme and seasonal content configuration
const THEMES = {
  light: {
    bgColor: "bg-gray-100",
    textColor: "text-gray-800",
    cardBg: "bg-white",
    accentGradient: "from-cyan-500 to-blue-500",
  },
  dark: {
    bgColor: "bg-gray-900",
    textColor: "text-gray-100",
    cardBg: "bg-gray-800",
    accentGradient: "from-blue-800 to-purple-800",
  },
  colorful: {
    bgColor: "bg-gradient-to-br from-blue-50 to-pink-50",
    textColor: "text-gray-800",
    cardBg: "bg-white",
    accentGradient: "from-pink-500 via-purple-500 to-indigo-500",
  },
};

// Get current season for seasonal content
const getCurrentSeason = () => {
  const month = new Date().getMonth();
  if (month >= 2 && month <= 4) {
    return "spring";
  }
  if (month >= 5 && month <= 7) {
    return "summer";
  }
  if (month >= 8 && month <= 10) {
    return "autumn";
  }
  return "winter";
};

// Seasonal themes and prompts
const SEASONAL_THEMES = {
  spring: {
    name: "Spring Awakening",
    description: "Celebrate the renewal of spring with these fresh and vibrant coloring pages.",
    prompt: "spring blooms, fresh, floral, renewal, nature awakening",
    gradient: "from-green-400 to-emerald-600",
    icon: "fas fa-seedling",
  },
  summer: {
    name: "Summer Fun",
    description: "Dive into summer adventures with these bright and sunny coloring pages.",
    prompt: "summer fun, beach, sunshine, vacation, tropical",
    gradient: "from-yellow-400 to-orange-500",
    icon: "fas fa-sun",
  },
  autumn: {
    name: "Autumn Colors",
    description: "Embrace the cozy atmosphere of autumn with these seasonal coloring pages.",
    prompt: "autumn leaves, harvest, cozy, fall colors, thanksgiving",
    gradient: "from-amber-500 to-red-600",
    icon: "fas fa-leaf",
  },
  winter: {
    name: "Winter Wonders",
    description: "Explore the magic of winter with these festive and snowy coloring pages.",
    prompt: "winter scene, snow, holidays, cozy, festive",
    gradient: "from-blue-400 to-indigo-600",
    icon: "fas fa-snowflake",
  },
};

// Category icons mapping
const CATEGORY_ICONS = {
  animals: "fas fa-paw",
  fantasy: "fas fa-dragon",
  mandalas: "fas fa-dharmachakra",
  vehicles: "fas fa-car",
  nature: "fas fa-leaf",
  food: "fas fa-utensils",
  space: "fas fa-rocket",
  abstract: "fas fa-paint-brush",
  flowers: "fas fa-spa",
  ocean: "fas fa-water",
  dinosaurs: "fas fa-bone",
  mythical: "fas fa-hat-wizard",
  birds: "fas fa-feather-alt",
  insects: "fas fa-bug",
  architecture: "fas fa-landmark",
  sports: "fas fa-basketball-ball",
  seasonal: "fas fa-calendar-alt",
  patterns: "fas fa-shapes",
  science: "fas fa-atom",
  music: "fas fa-music",
  memes: "fas fa-laugh-squint",
  adult_zen: "fas fa-wine-glass",
  spicy_bold: "fas fa-skull",
  children_characters: "fas fa-child",
  vintage_retro: "fas fa-record-vinyl",
  gaming_tech: "fas fa-gamepad",
  holidays: "fas fa-gift",
  music_dance: "fas fa-guitar",
  steampunk: "fas fa-cog",
  tribal_ethnic: "fas fa-mask",
};

// --- Style Management Functions ---
// --- changeColoringStyle start ---
function changeColoringStyle(rawStyle) {
  const newStyle = resolveStyleKey(rawStyle);
  if (DEBUG_MODE) {
    debug.log(`[changeColoringStyle] Called with newStyle: "${newStyle}"`);
    debug.log(`[changeColoringStyle] Current currentColoringStyle: "${currentColoringStyle}"`);
    debug.log(`[changeColoringStyle] COLORING_STYLES["${newStyle}"]:`, COLORING_STYLES[newStyle]);
  }

  // Cancel all pending image downloads and reset queue
  if (window.imageLoadQueue) {
    const canceledCount = window.imageLoadQueue.cancelAll();
    if (DEBUG_MODE) {
      debug.log(`[changeColoringStyle] Canceled ${canceledCount} pending image downloads`);
    }
    showToast(`Canceled ${canceledCount} pending downloads`, "info", 1500);
  }

  // Update current style
  currentColoringStyle = newStyle;
  if (DEBUG_MODE) {
    debug.log(`[changeColoringStyle] Updated currentColoringStyle to: "${currentColoringStyle}"`);
    debug.log(
      `[changeColoringStyle] Verifying style config exists:`,
      COLORING_STYLES[currentColoringStyle]
    );
  }

  // Clear image URL cache since style affects all URLs
  imageUrlCache.clear();
  // A global change replaces every per-card pick
  cardStyleOverrides.clear();

  // Show toast notification about style change
  const styleName =
    newStyle === MIXED_STYLE ? "Mixed" : COLORING_STYLES[newStyle]?.name || "Classic Style";
  showToast(`Switched to ${styleName}`, "success", 2000);

  // Reflect the style in the URL hash so share links reproduce the same
  // image. We only augment #item/ routes — category and home keep a clean
  // hash, since the style applies image-by-image via getImageUrl() anyway.
  syncStyleToHash(newStyle);

  // Reload all images on the page with new style. The style prefix is
  // applied at image-request time in getImageUrl(), so the catalog content
  // (titles, descriptions, item structure) is style-agnostic and does NOT
  // need to be re-fetched from the worker on a style change.
  reloadAllImages();
}
// --- changeColoringStyle end ---

// --- Item URL format: #item/<styleKey>/<categoryKey>/<itemKey>?<params> ---
// The style is a path segment (always present, even "classic") so share
// links reproduce the exact image. Snapshot params (t/d/cat) carry the
// title + description so links survive catalog regenerations.

// Parse the style/category/item from the current hash.
// Returns { styleKey, categoryKey, itemKey } or null.
// Handles both new (3-segment) and legacy (2-segment + ?style=) formats.
// --- parseItemHash start ---
function parseItemHash(hash) {
  if (!hash || !hash.startsWith("#item/")) {
    return null;
  }
  const path = hash.substring("#item/".length);
  const [pathPart, queryString] = path.split("?");
  const segments = pathPart.split("/");
  let styleKey, categoryKey, itemKey;

  if (segments.length === 3) {
    // New format: #item/<style>/<cat>/<item>
    [styleKey, categoryKey, itemKey] = segments;
    styleKey = resolveStyleKey(styleKey);
  } else if (segments.length === 2) {
    // Legacy format: #item/<cat>/<item>?style=<style>
    categoryKey = segments[0];
    itemKey = segments[1];
    const params = new URLSearchParams(queryString || "");
    styleKey = resolveStyleKey(params.get("style") || "classic");
  } else {
    return null;
  }

  if (!categoryKey || !itemKey) {
    return null;
  }
  return { styleKey: styleKey || "classic", categoryKey, itemKey };
}
// --- parseItemHash end ---

// Build a canonical #item/ URL in the new 3-segment format.
// Preserves existing snapshot params (t/d/cat) if params not provided.
function buildItemHash(styleKey, categoryKey, itemKey, params) {
  const safeStyle = styleKey || "classic";
  let qs = "";
  if (params instanceof URLSearchParams) {
    qs = params.toString();
  } else if (typeof params === "string") {
    qs = params;
  }
  return `#item/${safeStyle}/${categoryKey}/${itemKey}${qs ? "?" + qs : ""}`;
}

// Update the URL hash on #item/ routes to carry the style as a path segment.
// No-op on other routes.
function syncStyleToHash(styleKey) {
  const hash = window.location.hash || "";
  if (!hash.startsWith("#item/")) {
    return;
  }
  const parsed = parseItemHash(hash);
  if (!parsed) {
    return;
  }
  // Preserve snapshot params but drop legacy ?style= (now in path)
  const path = hash.substring("#item/".length);
  const [, queryString] = path.split("?");
  const params = new URLSearchParams(queryString || "");
  params.delete("style"); // style is now a path segment
  const newHash = buildItemHash(styleKey, parsed.categoryKey, parsed.itemKey, params);
  if (newHash !== hash) {
    history.replaceState(null, "", newHash);
  }
}

// --- Item snapshot in share URL ---
// The share URL carries the item's title + description so the link is
// self-contained: even if the catalog regenerates with different prompts
// (or the item key is deleted entirely), a recipient sees the same image.
// Encoding is base64url (URL-safe, no padding). We also set ?cat=<title>
// so the breadcrumb can render the category name even if the category no
// longer exists in the current catalog.
function encodeItemSnapshot(str) {
  // base64url: standard base64 with +/→-_, stripped padding
  const b64 = btoa(unescape(encodeURIComponent(str)));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeItemSnapshot(b64url) {
  if (!b64url) {
    return null;
  }
  try {
    const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    return decodeURIComponent(escape(atob(padded)));
  } catch (e) {
    return null;
  }
}

// Stamp the current item's title + description into the URL hash so the
// Share button (which reads window.location.href) carries the snapshot.
// Called from renderItem after the item data is resolved.
function syncItemSnapshotToHash(itemData, category) {
  const hash = window.location.hash || "";
  if (!hash.startsWith("#item/")) {
    return;
  }
  const parsed = parseItemHash(hash);
  if (!parsed) {
    return;
  }
  // Preserve existing params (minus legacy ?style= which is now in path)
  const path = hash.substring("#item/".length);
  const [, queryString] = path.split("?");
  const params = new URLSearchParams(queryString || "");
  params.delete("style");
  if (itemData?.title) {
    params.set("t", encodeItemSnapshot(itemData.title));
  }
  if (itemData?.description) {
    params.set("d", encodeItemSnapshot(itemData.description));
  }
  if (category?.title) {
    params.set("cat", encodeItemSnapshot(category.title));
  }
  const newHash = buildItemHash(parsed.styleKey, parsed.categoryKey, parsed.itemKey, params);
  if (newHash !== hash) {
    history.replaceState(null, "", newHash);
  }
}

// Parse the snapshot (t, d, cat) from the current hash, if present.
function readItemSnapshotFromHash() {
  const hash = window.location.hash || "";
  if (!hash.startsWith("#item/")) {
    return null;
  }
  const path = hash.substring("#item/".length);
  const [, queryString] = path.split("?");
  if (!queryString) {
    return null;
  }
  const params = new URLSearchParams(queryString);
  const t = decodeItemSnapshot(params.get("t"));
  const d = decodeItemSnapshot(params.get("d"));
  const cat = decodeItemSnapshot(params.get("cat"));
  if (!t && !d) {
    return null;
  }
  return { title: t, description: d, categoryTitle: cat };
}

// --- reloadAllImages start ---
function reloadAllImages() {
  // Find all images with data-src (lazy loaded images)
  const lazyImages = document.querySelectorAll("img[data-src]");
  if (DEBUG_MODE) {
    debug.log(`Found ${lazyImages.length} lazy images to reset`);
  }
  lazyImages.forEach(img => {
    // Archive cards: the global style is every card's starting style again
    if (img.dataset.archiveItem) {
      const info = archiveCardInfo(img.dataset.archiveCategory, img.dataset.archiveItem);
      const select = (img.closest("[data-archive-card]") ?? mainContent)?.querySelector(
        "select[data-archive-style-select]"
      );
      if (info?.url) {
        applyArchiveCardImage(img, info, false);
        if (select) {
          select.value = info.selected;
        }
      }
    }
    // Get the original prompt from the image's dataset
    const prompt = img.dataset.archiveItem ? null : img.dataset.prompt;
    if (prompt) {
      // Generate new URL with current style
      const newDataSrc = getImageUrl(prompt, {
        seed: img.dataset.seed,
      });

      if (DEBUG_MODE) {
        debug.log(`Updating lazy image data-src from old style to new style`);
        debug.log(`New data-src: ${newDataSrc.substring(0, 200)}...`);
      }

      // Update the data-src attribute with the new URL
      img.setAttribute("data-src", newDataSrc);
    }

    // Reset image state
    img.classList.add("loading");
    img.classList.remove("error");

    // Show loading indicator if it exists
    const loadingIndicator = img.parentElement.querySelector(".image-loading-indicator");
    if (loadingIndicator) {
      loadingIndicator.style.display = "flex";
    }

    // Hide error indicator if it exists
    const errorIndicator = img.parentElement.querySelector(".image-error-indicator");
    if (errorIndicator) {
      errorIndicator.style.display = "none";
    }

    // Trigger reload by re-observing the image
    if (window.imageObserver) {
      window.imageObserver.unobserve(img);
      window.imageObserver.observe(img);
    }
  });

  // Find all images that are already loaded (have src but no data-src)
  const loadedImages = document.querySelectorAll("img[src]:not([data-src])");
  if (DEBUG_MODE) {
    debug.log(`Found ${loadedImages.length} loaded images to reload`);
  }

  // Process loaded images with a small delay to prevent burst loading
  loadedImages.forEach((img, index) => {
    setTimeout(() => {
      // Get the original prompt from the image's dataset if available
      const prompt = img.dataset.prompt;
      if (prompt) {
        if (DEBUG_MODE) {
          debug.log(`Reloading image with prompt: "${prompt}"`);
        }
        // Generate new URL with current style
        const newSrc = getImageUrl(prompt, {
          seed: img.dataset.seed,
        });

        if (DEBUG_MODE) {
          debug.log(`New image URL: ${newSrc}`);
        }

        // Show loading state
        img.classList.add("loading");
        img.classList.remove("error");

        // Set up loading handler to add hover preview when image loads
        const onLoad = () => {
          setupImageHoverPreview(img);
          img.removeEventListener("load", onLoad);
        };
        img.addEventListener("load", onLoad);

        // Update src to trigger reload
        img.src = newSrc;
      } else {
        if (DEBUG_MODE) {
          debug.log("Image missing data-prompt attribute");
        }
      }
    }, index * 100); // 100ms delay between each image reload
  });

  if (DEBUG_MODE) {
    debug.log(`Reloading ${lazyImages.length + loadedImages.length} images with new style`);
  }
}
// --- reloadAllImages end ---

// --- Toast Notification System ---
function showToast(message, type = "info", duration = 3000) {
  // Create toast container if it doesn't exist
  let toastContainer = document.getElementById("toast-container");
  if (!toastContainer) {
    toastContainer = document.createElement("div");
    toastContainer.id = "toast-container";
    toastContainer.className = "fixed top-4 right-4 z-50 flex flex-col items-end space-y-2";
    document.body.appendChild(toastContainer);
  }

  // Create toast element
  const toast = document.createElement("div");
  toast.className = `transform transition-all duration-300 ease-out opacity-0 translate-y-2 max-w-xs`;

  // Add appropriate styles based on type
  let bgColor, iconClass;
  switch (type) {
    case "success":
      bgColor = "bg-green-500";
      iconClass = "fa-check-circle";
      break;
    case "error":
      bgColor = "bg-red-500";
      iconClass = "fa-exclamation-circle";
      break;
    case "warning":
      bgColor = "bg-yellow-500";
      iconClass = "fa-exclamation-triangle";
      break;
    default: // info
      bgColor = "bg-blue-500";
      iconClass = "fa-info-circle";
      break;
  }

  toast.innerHTML = `
        <div class="${bgColor} text-white px-4 py-3 rounded shadow-lg flex items-center">
            <i class="fas ${iconClass} mr-2"></i>
            <p>${message}</p>
        </div>
    `;

  // Add to container
  toastContainer.appendChild(toast);

  // Trigger enter animation
  setTimeout(() => {
    toast.classList.remove("opacity-0", "translate-y-2");
    toast.classList.add("opacity-100", "translate-y-0");
  }, 10);

  // Remove after duration
  setTimeout(() => {
    toast.classList.remove("opacity-100", "translate-y-0");
    toast.classList.add("opacity-0", "translate-y-2");

    // Remove from DOM after exit animation completes
    setTimeout(() => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 300);
  }, duration);
}

// --- Staggered Loading Queue ---
class ImageLoadQueue {
  constructor(delayBetweenLoads = 300) {
    this.queue = [];
    this.isProcessing = false;
    this.delayBetweenLoads = delayBetweenLoads;
    this.currentAbortController = null; // For canceling current request
    this.shouldCancel = false; // Flag to stop processing
  }

  add(imageElement, src) {
    this.queue.push({ imageElement, src, retryCount: 0 });
    if (!this.isProcessing) {
      this.processQueue();
    }
  }

  // Cancel all pending requests and clear the queue
  cancelAll() {
    debug.log(`Canceling ${this.queue.length} pending image requests`);

    // Set cancellation flag
    this.shouldCancel = true;

    // Cancel current request if one is in progress
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }

    // Clear the queue
    const canceledCount = this.queue.length;
    this.queue = [];
    this.isProcessing = false;
    this.shouldCancel = false;

    debug.log(`Canceled ${canceledCount} pending image requests and cleared queue`);
    return canceledCount;
  }

  // Reset and restart with new queue
  resetAndRestart() {
    this.cancelAll();
    this.isProcessing = false;
    this.shouldCancel = false;
    debug.log("Queue reset and ready for new requests");
  }

  async processQueue() {
    if (this.queue.length === 0 || this.shouldCancel) {
      this.isProcessing = false;
      return;
    }

    this.isProcessing = true;
    const { imageElement, src, retryCount } = this.queue.shift();

    // Check if we should cancel before processing
    if (this.shouldCancel) {
      this.isProcessing = false;
      return;
    }

    try {
      // Ensure the image element is still in the DOM
      if (!document.contains(imageElement)) {
        console.warn("Image element no longer in DOM, skipping:", src);
        // Continue with the next item
        await new Promise(resolve => setTimeout(resolve, this.delayBetweenLoads));
        this.processQueue();
        return;
      }

      // Create abort controller for this request
      this.currentAbortController = new AbortController();

      // Single-attempt load - re-enqueue on timeout instead of retrying immediately
      const success = await loadImageWithRetry(imageElement, src, this.currentAbortController);

      // Clear abort controller after successful completion
      this.currentAbortController = null;

      if (!success && !this.shouldCancel) {
        console.error(`Failed to load image: ${src}`);

        // Show error state for permanent failure
        if (imageElement) {
          imageElement.classList.remove("loading");
          imageElement.classList.add("error");

          // Hide loading indicator
          const loadingIndicator = imageElement.parentNode?.querySelector(
            ".image-loading-indicator"
          );
          if (loadingIndicator) {
            loadingIndicator.style.display = "none";
          }

          // Add error indication if not already present
          const wrapper = imageElement.parentNode;
          if (wrapper && !wrapper.querySelector(".image-error-indicator")) {
            wrapper.classList.add("relative");
            const errorIndicator = document.createElement("div");
            errorIndicator.className =
              "image-error-indicator absolute inset-0 flex items-center justify-center bg-red-100 bg-opacity-50";
            errorIndicator.innerHTML =
              '<i class="fas fa-exclamation-triangle text-red-500 text-2xl"></i>';
            wrapper.appendChild(errorIndicator);
          }
        }
      }
    } catch (error) {
      this.currentAbortController = null;

      // Don't log errors if we're canceling
      if (error.name === "AbortError" || this.shouldCancel) {
        debug.log("Image request canceled:", src);
        this.isProcessing = false;
        return;
      }

      // Check for timeout: re-enqueue at end instead of burning backoff delays
      if (error.message === "Image load timeout after 8 seconds") {
        debug.log(`Timeout on image ${src}, attempt ${retryCount + 1}/5 - re-enqueuing`);
        if (retryCount + 1 < 5) {
          this.queue.push({ imageElement, src, retryCount: retryCount + 1 });
          // Continue with next item immediately (no delay for timeout re-enqueue)
          this.processQueue();
          return;
        } else {
          console.error(`Image permanently failed after 5 attempts: ${src}`);
          if (imageElement) {
            imageElement.classList.remove("loading");
            imageElement.classList.add("error");

            const loadingIndicator = imageElement.parentNode?.querySelector(
              ".image-loading-indicator"
            );
            if (loadingIndicator) {
              loadingIndicator.style.display = "none";
            }

            const wrapper = imageElement.parentNode;
            if (wrapper && !wrapper.querySelector(".image-error-indicator")) {
              wrapper.classList.add("relative");
              const errorIndicator = document.createElement("div");
              errorIndicator.className =
                "image-error-indicator absolute inset-0 flex items-center justify-center bg-red-100 bg-opacity-50";
              errorIndicator.innerHTML =
                '<i class="fas fa-exclamation-triangle text-red-500 text-2xl"></i>';
              wrapper.appendChild(errorIndicator);
            }
          }
        }
      } else {
        // Non-timeout error: immediate retry with backoff
        console.warn(
          `Non-timeout error on image ${src} (attempt ${retryCount + 1}/5):`,
          error.message
        );
        if (retryCount + 1 < 5) {
          const delay = Math.min(2000 * Math.pow(1.5, retryCount), 8000);
          debug.log(`Waiting ${delay}ms before retrying image load for ${src}`);
          await new Promise(resolve => setTimeout(resolve, delay));
          this.queue.push({ imageElement, src, retryCount: retryCount + 1 });
          this.processQueue();
          return;
        } else {
          console.error(`Image permanently failed after 5 attempts: ${src}`);
        }
      }

      // Ensure error state is properly set for other failures
      if (imageElement && !this.shouldCancel) {
        imageElement.classList.remove("loading");
        imageElement.classList.add("error");
      }
    } finally {
      // Delay before next image regardless of success or failure
      await new Promise(resolve => setTimeout(resolve, this.delayBetweenLoads));
    }

    // Stop processing if cancel was requested
    if (this.shouldCancel) {
      this.isProcessing = false;
      return;
    }

    // Continue with the next item
    this.processQueue();
  }
}

// Create an instance of the queue
const imageLoadQueue = new ImageLoadQueue(500); // Increased to 500ms between loads for rate limiting
// Make queue globally accessible for cancellation
window.imageLoadQueue = imageLoadQueue;

// --- Image Preview System ---
function createImagePreview() {
  // Create preview overlay if it doesn't exist
  let previewOverlay = document.getElementById("image-preview-overlay");
  if (!previewOverlay) {
    previewOverlay = document.createElement("div");
    previewOverlay.id = "image-preview-overlay";
    previewOverlay.className =
      "fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-75 opacity-0 pointer-events-none transition-opacity duration-300";
    previewOverlay.style.pointerEvents = "none"; // Ensure the overlay is completely non-interactive
    previewOverlay.innerHTML = `
            <div class="relative w-[80vw] h-[80vh] flex items-center justify-center" style="pointer-events: none;">
                <img id="preview-image" src="" alt="Preview" class="w-full h-full object-contain rounded-lg shadow-2xl" style="pointer-events: none;">
                <div id="preview-loading" class="absolute inset-0 flex items-center justify-center bg-white bg-opacity-90 rounded-lg" style="pointer-events: none;">
                    <div class="spinner"></div>
                </div>
            </div>
        `;
    document.body.appendChild(previewOverlay);

    // Remove click event listener since we want it completely non-interactive
    // The overlay will only be hidden when the original thumbnail loses hover

    // Close preview when pressing escape (still useful for accessibility)
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && !previewOverlay.classList.contains("opacity-0")) {
        hideImagePreview();
      }
    });

    // Hide preview immediately on any click
    document.addEventListener("click", () => {
      if (!previewOverlay.classList.contains("opacity-0")) {
        hideImagePreview();
      }
    });
  }
  return previewOverlay;
}

function showImagePreview(imageSrc, imageAlt = "Preview") {
  const overlay = createImagePreview();
  const previewImage = document.getElementById("preview-image");
  const loadingIndicator = document.getElementById("preview-loading");

  // Reset state
  previewImage.src = "";
  loadingIndicator.style.display = "flex";

  // Show overlay but keep it non-interactive
  overlay.classList.remove("opacity-0");
  overlay.classList.add("opacity-100");
  // Keep pointer-events: none to ensure it doesn't interfere with hover detection
  overlay.style.pointerEvents = "none";

  // Load the image
  const img = new Image();
  img.onload = () => {
    previewImage.src = imageSrc;
    previewImage.alt = imageAlt;
    loadingIndicator.style.display = "none";
  };
  img.onerror = () => {
    hideImagePreview();
    console.error("Failed to load preview image:", imageSrc);
  };
  img.src = imageSrc;
}

function hideImagePreview() {
  const overlay = document.getElementById("image-preview-overlay");
  if (overlay) {
    overlay.classList.add("opacity-0");
    overlay.classList.remove("opacity-100");
    // Keep it non-interactive even when hidden
    overlay.style.pointerEvents = "none";
  }
}

// Global variables to manage hover delays
let isPreviewVisible = false;
// Pending hover timers and a generation counter so a route change can cancel them all
const pendingPreviewTimers = new Set();
let previewGeneration = 0;
let lastTouchTime = 0;
// After a route change the cursor may rest on a new card; a mouseenter at the same
// position as the cursor had at the route change is not a real hover
let lastPointer = null;
let pointerAtCancel = null;

// --- cancelImagePreview start ---
function cancelImagePreview() {
  previewGeneration++;
  pendingPreviewTimers.forEach(timerId => clearTimeout(timerId));
  pendingPreviewTimers.clear();
  isPreviewVisible = false;
  pointerAtCancel = lastPointer ? { ...lastPointer } : null;
  hideImagePreview();
}
// --- cancelImagePreview end ---

// --- hoverPreviewSupported start ---
function hoverPreviewSupported() {
  try {
    return !!(window.matchMedia && window.matchMedia("(hover: hover)").matches);
  } catch {
    return false;
  }
}
// --- hoverPreviewSupported end ---

// Route changes and touches must never leave the overlay open
window.addEventListener("hashchange", cancelImagePreview);
window.addEventListener("popstate", cancelImagePreview);
document.addEventListener(
  "mousemove",
  event => {
    lastPointer = { x: event.clientX, y: event.clientY };
  },
  { passive: true }
);
document.addEventListener(
  "touchstart",
  () => {
    lastTouchTime = Date.now();
    cancelImagePreview();
  },
  { passive: true }
);

// --- setupImageHoverPreview start ---
function setupImageHoverPreview(imageElement) {
  if (!imageElement || imageElement.hasAttribute("data-hover-setup")) {
    return;
  }
  // Touch-only devices have no hover: never wire the preview there
  if (!hoverPreviewSupported()) {
    return;
  }

  const imageSrc = imageElement.getAttribute("data-src") || imageElement.src;
  const imageAlt = imageElement.alt || "Preview";

  // Mark as setup to avoid duplicate listeners
  imageElement.setAttribute("data-hover-setup", "true");

  // Store hover state for this specific element
  let isHovering = false;
  let elementTimeout = null;

  // Add hover event listeners
  imageElement.addEventListener("mouseenter", event => {
    // Emulated mouseenter after a tap must not start a preview
    if (Date.now() - lastTouchTime < 1000) {
      return;
    }
    // The page changed under a resting cursor: not a hover
    if (
      pointerAtCancel &&
      event.clientX === pointerAtCancel.x &&
      event.clientY === pointerAtCancel.y
    ) {
      return;
    }
    pointerAtCancel = null;
    isHovering = true;

    // Clear any existing timeout
    if (elementTimeout) {
      clearTimeout(elementTimeout);
      pendingPreviewTimers.delete(elementTimeout);
    }

    const generation = previewGeneration;
    // Set a delay before showing preview to avoid accidental triggers
    elementTimeout = setTimeout(() => {
      pendingPreviewTimers.delete(elementTimeout);
      // Only show if still hovering and no route change happened meanwhile
      if (isHovering && generation === previewGeneration) {
        // Get the current src in case it changed after initial setup
        const currentSrc = imageElement.getAttribute("data-src") || imageElement.src;

        // Check if image is properly loaded and not in error state
        const isImageLoaded = imageElement.complete && imageElement.naturalWidth > 0;
        const hasErrorClass = imageElement.classList.contains("error");
        const hasLoadingClass = imageElement.classList.contains("loading");
        const isPlaceholderImage = currentSrc === PLACEHOLDER_IMAGE;

        // Also check if parent container has error indicator
        const parentContainer = imageElement.parentNode;
        const hasErrorIndicator =
          parentContainer && parentContainer.querySelector(".image-error-indicator");

        // Only show preview if image is loaded successfully and not in error/loading state
        if (
          currentSrc &&
          !isPlaceholderImage &&
          !hasErrorClass &&
          !hasLoadingClass &&
          !hasErrorIndicator &&
          isImageLoaded
        ) {
          showImagePreview(currentSrc, imageAlt);
          isPreviewVisible = true;
        }
      }
    }, 500); // 500ms delay
    pendingPreviewTimers.add(elementTimeout);
  });

  imageElement.addEventListener("mouseleave", () => {
    isHovering = false;

    // Clear the timeout if mouse leaves before delay completes
    if (elementTimeout) {
      clearTimeout(elementTimeout);
      elementTimeout = null;
    }

    // Hide preview if it's currently visible
    if (isPreviewVisible) {
      hideImagePreview();
      isPreviewVisible = false;
    }
  });

  // Also setup for the parent container to make the hover area larger
  const parentCard = imageElement.closest(".category-card");
  if (parentCard) {
    parentCard.addEventListener("mouseleave", () => {
      isHovering = false;

      if (elementTimeout) {
        clearTimeout(elementTimeout);
        elementTimeout = null;
      }
      if (isPreviewVisible) {
        hideImagePreview();
        isPreviewVisible = false;
      }
    });
  }
}
// --- setupImageHoverPreview end ---

// --- Lazy Loading Setup ---
function setupLazyLoading() {
  // Clear any existing observers to prevent duplicates
  if (window.imageObserver) {
    window.imageObserver.disconnect();
  }

  if (!("IntersectionObserver" in window)) {
    // Fallback for browsers that don't support IntersectionObserver
    document.querySelectorAll("img[data-src]").forEach(img => {
      // Ensure the image hasn't already been loaded
      if (img.src !== img.getAttribute("data-src")) {
        img.src = img.getAttribute("data-src");
      }
    });
    return;
  }

  // First look for any stuck loading indicators and ensure they're visible
  document.querySelectorAll(".image-loading-indicator").forEach(indicator => {
    // Only show indicators for images that haven't loaded yet
    const img = indicator.parentNode?.querySelector("img");
    if (img && !img.complete) {
      indicator.style.display = "flex"; // Ensure loading indicators are visible
    }
  });

  // Create the IntersectionObserver to watch for images entering the viewport
  window.imageObserver = new IntersectionObserver(
    (entries, observer) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const lazyImage = entry.target;
          const src = lazyImage.getAttribute("data-src");

          if (src) {
            debug.log("Image intersecting viewport, loading:", src);
            // Add to the staggered loading queue
            imageLoadQueue.add(lazyImage, src);

            // Stop observing the image
            observer.unobserve(lazyImage);
          }
        }
      });
    },
    {
      root: null, // viewport
      rootMargin: "50px", // Load images when they're 50px from viewport
      threshold: 0.1, // 10% of the item visible
    }
  );

  // Observe all images with data-src that haven't been loaded yet
  document.querySelectorAll("img[data-src]").forEach(img => {
    // Skip if already loaded
    if (img.src === img.getAttribute("data-src") && img.complete) {
      // Hide loading indicator if it exists
      const loadingIndicator = img.parentNode?.querySelector(".image-loading-indicator");
      if (loadingIndicator) {
        loadingIndicator.style.display = "none";
      }
      // Setup hover preview for already loaded images
      setupImageHoverPreview(img);
      return;
    }

    // Add loading indicator if not already present
    const wrapper = img.parentNode;
    if (wrapper) {
      let loader = wrapper.querySelector(".image-loading-indicator");
      if (!loader) {
        wrapper.classList.add("relative");
        loader = document.createElement("div");
        loader.className =
          "image-loading-indicator absolute inset-0 flex items-center justify-center bg-gray-100 bg-opacity-50 z-0";
        loader.innerHTML = '<div class="spinner"></div>';
        wrapper.insertBefore(loader, wrapper.firstChild); // Insert loader before the image
      } else {
        // Ensure loader is visible for unloaded images
        loader.style.display = "flex";
      }

      // Make sure the image has a higher z-index
      img.style.position = "relative";
      img.style.zIndex = "10";
    }

    // Setup hover preview for all images
    setupImageHoverPreview(img);

    // Start observing
    window.imageObserver.observe(img);
  });
}

// --- Cache Constants ---
const CACHE_KEY_SITE_DATA = "colorverse-site-data";
const CACHE_KEY_TIMESTAMP = "colorverse-cache-timestamp";
// v2: bumped from "colorverse-image-urls" so stale legacy URLs (with model=
// and key= params) from pre-WORKER_IMAGE_MODE sessions don't persist after
// the flag flips — the /image route URL shape has no model/key params.
const CACHE_KEY_IMAGE_URLS = "colorverse-image-urls-v2";
const CACHE_DURATION = {
  HOURS: 168, // Cache expires after 7 days in production
  DEV_MINUTES: 10, // Cache expires after 10 minutes in dev mode
};

// --- DOM Elements ---
const mainContent = document.getElementById("main-content");
const loadingIndicator = document.getElementById("loading-indicator");
const bodyElement = document.body;

// --- LRU Cache for Image URLs (max 100 entries) ---
const MAX_CACHE_SIZE = 100;

class LRUCache {
  constructor(maxSize = 100) {
    this.maxSize = maxSize;
    this.cache = new Map();
  }

  get(key) {
    if (!this.cache.has(key)) {
      return undefined;
    }
    const value = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, value);
    return value;
  }

  set(key, value) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxSize) {
      const firstKey = this.cache.keys().next().value;
      this.cache.delete(firstKey);
    }
    this.cache.set(key, value);
  }

  has(key) {
    return this.cache.has(key);
  }

  delete(key) {
    return this.cache.delete(key);
  }

  clear() {
    this.cache.clear();
  }

  get size() {
    return this.cache.size;
  }

  entries() {
    return this.cache.entries();
  }

  keys() {
    return this.cache.keys();
  }

  values() {
    return this.cache.values();
  }
}

// --- State ---
let siteData = null;
// Expose siteData on window so onclick handlers (e.g. toggleFavoriteFromItem)
// can read the in-memory data without a separate export dance. A property
// getter keeps the two names in sync automatically.
Object.defineProperty(window, "siteData", {
  get: () => siteData,
  configurable: true,
});
let currentSeason = getCurrentSeason();
let featuredCategories = []; // Will store our featured categories
const imageUrlCache = new LRUCache(MAX_CACHE_SIZE); // LRU Cache for image URLs (max 100 entries)

// --- Archive image source ---
// Shown for a paid-only style: a lock, no request, nothing charged.
const LOCKED_IMAGE_URL =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="100%" height="100%" fill="#f3f4f6"/><text x="50%" y="50%" font-size="16" text-anchor="middle" fill="#6b7280" font-family="sans-serif">Paid style</text></svg>'
  );

// The monthly archive supplies baked images. app.js is a classic script, so the
// module is loaded with a dynamic import. archiveMod/archiveDays stay null when
// the archive is unreachable and getImageUrl then keeps the Worker /image path.
let archiveMod = null;
let archiveDays = null;

// --- loadArchiveSource start ---
async function loadArchiveSource() {
  try {
    archiveMod = await import("./services/dailySet.js?v=3");
  } catch (err) {
    console.warn("[archive] module not loaded, using the Worker image path:", err);
    return;
  }
  const day = await Promise.race([
    archiveMod.loadArchiveDay(),
    new Promise(resolve => setTimeout(() => resolve(null), 2500)),
  ]);
  if (!day) {
    return;
  }
  archiveDays = [day];
  imageUrlCache.clear();
  // Earlier days feed the L3 rung; they arrive in the background.
  archiveMod.loadHistory(day.date).then(history => {
    archiveDays = [day, ...history];
  });
}
// --- loadArchiveSource end ---

// --- findItemIdentity start ---
// Which site item an image belongs to. Image calls pass the item description, and
// most also pass the item key (a category key for category thumbnails).
let itemIndexSource = null;
let itemIndex = null;
function findItemIdentity(prompt, params) {
  if (itemIndexSource !== siteData) {
    itemIndexSource = siteData;
    itemIndex = new Map();
    const add = (categoryKey, items) => {
      for (const [itemKey, item] of Object.entries(items || {})) {
        if (item?.description && !itemIndex.has(item.description)) {
          itemIndex.set(item.description, { categoryKey, itemKey });
        }
      }
    };
    for (const [categoryKey, category] of Object.entries(siteData?.categories || {})) {
      add(categoryKey, category.items);
    }
    add("seasonal", siteData?.seasonal_gallery?.items);
  }
  const byPrompt = itemIndex.get(prompt);
  if (byPrompt) {
    return byPrompt;
  }
  if (params.itemKey) {
    const isCategory = !!siteData?.categories?.[params.itemKey];
    return { categoryKey: isCategory ? params.itemKey : "", itemKey: params.itemKey };
  }
  return null;
}
// --- findItemIdentity end ---

// --- styleForItem start ---
// The style one item uses. A specific selector choice applies to every item.
// Mixed picks per item from hash(day + item key): from the archive's baked
// styles when it answered, otherwise from the free styles of COLORING_STYLES.
function styleForItem(identity, prompt) {
  if (currentColoringStyle !== MIXED_STYLE) {
    return currentColoringStyle;
  }
  const itemKey = identity?.itemKey || prompt;
  if (archiveMod && archiveDays) {
    return archiveMod.resolveItemImage({
      days: archiveDays,
      categoryKey: identity?.categoryKey || "",
      itemKey,
      selection: MIXED_STYLE,
    }).style;
  }
  const free = Object.keys(COLORING_STYLES)
    .filter(key => key && !COLORING_STYLES[key].alias && !COLORING_STYLES[key].paid)
    .sort();
  const today = new Date().toISOString().slice(0, 10);
  return free[stringToHash(`${today}|${itemKey}`) % free.length];
}
// --- styleForItem end ---

// --- archiveImageUrl start ---
// Baked image for an item (L1 to L5 through resolveSlot), or null to use the Worker.
function archiveImageUrl(identity, style) {
  if (!archiveMod || !archiveDays || !identity) {
    return null;
  }
  return archiveMod.resolveItemImage({
    days: archiveDays,
    categoryKey: identity.categoryKey,
    itemKey: identity.itemKey,
    selection: style,
  });
}
// --- archiveImageUrl end ---

// --- Archive items and per-card style ---
// Per-card style picks, "<categoryKey>/<itemKey>" -> style key. A pick overrides the
// global selector until the global selector changes (see changeColoringStyle).
const cardStyleOverrides = new Map();

// --- archiveLive start ---
function archiveLive() {
  return !!(archiveMod && archiveDays);
}
// --- archiveLive end ---

// --- archiveCategory start ---
// Archive mode: the category's items are the baked subjects of its group, keyed by
// subjectId and titled from it. Returns null for a category that has no group or no
// baked subject (hidden). Name and description stay those of the catalog.
function archiveCategory(categoryKey, category) {
  if (!archiveLive() || !category) {
    return category;
  }
  const rows = archiveMod.archiveCategoryItems(
    archiveDays[0].manifest,
    categoryKey,
    archiveDays[0].catalog
  );
  if (rows.length === 0) {
    return null;
  }
  const items = {};
  for (const row of rows) {
    items[row.subjectId] = {
      title: row.title,
      description: `${row.title} coloring page`,
      archive: { groupKey: row.groupKey, subjectId: row.subjectId },
    };
  }
  return { ...category, items, archive: true };
}
// --- archiveCategory end ---

// --- archiveSiteData start ---
// The site data as the home and category lists show it: archive categories only.
function archiveSiteData(data) {
  if (!archiveLive() || !data?.categories) {
    return data;
  }
  const categories = {};
  for (const [key, category] of Object.entries(data.categories)) {
    const view = archiveCategory(key, category);
    if (view) {
      categories[key] = view;
    }
  }
  return { ...data, categories };
}
// --- archiveSiteData end ---

// --- archiveCardInfo start ---
// Style, options and image URL of one archive card (null when the archive is down).
function archiveCardInfo(categoryKey, itemKey) {
  const groupKey = archiveLive() ? archiveMod.CATEGORY_GROUPS[categoryKey] : null;
  if (!groupKey) {
    return null;
  }
  return archiveMod.resolveCardImage({
    days: archiveDays,
    groupKey,
    subjectId: itemKey,
    selection: currentColoringStyle,
    override: cardStyleOverrides.get(`${categoryKey}/${itemKey}`),
  });
}
// --- archiveCardInfo end ---

// --- archiveStyleSelectHtml start ---
// The small style select under a card or item title. 44 px tall, never wider than its card.
function archiveStyleSelectHtml(categoryKey, itemKey, info, title) {
  const options = info.options
    .map(
      option =>
        `<option value="${escapeHtml(option.value)}"${option.value === info.selected ? " selected" : ""}>${escapeHtml(option.label)}</option>`
    )
    .join("");
  return `<select data-archive-style-select data-category="${escapeHtml(categoryKey)}" data-item="${escapeHtml(itemKey)}"
                  aria-label="Style for ${escapeHtml(title)}"
                  class="card-style-select mt-2 block w-full max-w-full text-sm rounded border border-gray-300 bg-white text-gray-800 px-2"
                  style="min-height:44px;width:100%;max-width:100%;box-sizing:border-box">${options}</select>`;
}
// --- archiveStyleSelectHtml end ---

// --- applyArchiveCardImage start ---
// Point one image at the card's current style. `direct` loads it now (a per-card
// pick); otherwise only data-src changes and the lazy loader fetches it.
function applyArchiveCardImage(img, info, direct) {
  if (!img || !info?.url) {
    return;
  }
  img.setAttribute("data-src", info.url);
  img.title = info.tag || "";
  if (!direct) {
    return;
  }
  if (window.imageLoadQueue) {
    window.imageLoadQueue.queue = window.imageLoadQueue.queue.filter(
      entry => entry.imageElement !== img
    );
  }
  img.classList.remove("error");
  img.src = info.url;
  const indicator = img.parentNode?.querySelector(".image-loading-indicator");
  if (indicator) {
    indicator.style.display = "none";
  }
}
// --- applyArchiveCardImage end ---

// --- onArchiveCardStyleChange start ---
// A card's select changed: remember the pick and swap only that card's image.
function onArchiveCardStyleChange(select) {
  const { category, item } = select.dataset;
  cardStyleOverrides.set(`${category}/${item}`, select.value);
  const info = archiveCardInfo(category, item);
  if (!info) {
    return;
  }
  select.value = info.selected;
  const card = select.closest("[data-archive-card]");
  const img = card ? card.querySelector("img") : document.getElementById("coloring-image");
  applyArchiveCardImage(img, info, true);
  if (!card && info.url) {
    const download = document.querySelector(".actions-panel a[download]");
    if (download) {
      download.setAttribute("href", info.url);
    }
  }
}
// --- onArchiveCardStyleChange end ---

// --- setupArchiveCardSelects start ---
// One delegated change listener. The select sits next to the card link, not inside
// it, so it needs no special handling to avoid following the link.
function setupArchiveCardSelects() {
  document.addEventListener("change", event => {
    if (event.target?.matches?.("select[data-archive-style-select]")) {
      onArchiveCardStyleChange(event.target);
    }
  });
}
// --- setupArchiveCardSelects end ---

// --- API Functions ---
// --- getImageUrl start ---
function getImageUrl(prompt, params = {}) {
  try {
    // Static mode: resolve to local image path if available
    if (STATIC_IMAGES_ENABLED && STATIC_MODE && staticImageMap && params.itemKey) {
      const localPath = staticImageMap.get(params.itemKey);
      if (localPath) {
        return localPath;
      }
    }

    // Mixed picks a style per item; a specific style applies to every item
    const identity = findItemIdentity(prompt, params);
    const itemStyle = styleForItem(identity, prompt);

    if (DEBUG_MODE) {
      debug.log(`getImageUrl called with item style: "${itemStyle}"`);
    }

    // Include the item style and the archive day in the cache key
    const cacheKey = JSON.stringify({
      prompt,
      params,
      style: currentColoringStyle,
      archive: archiveDays ? archiveDays[0].date : "",
    });

    // Check if we have this URL cached
    if (imageUrlCache.has(cacheKey)) {
      if (DEBUG_MODE) {
        debug.log(`Using cached URL for style "${itemStyle}"`);
      }
      return imageUrlCache.get(cacheKey);
    }

    // Archive first: baked images through the fallback ladder. A paid-only style
    // is locked and requests nothing; an unanswered archive keeps the Worker path.
    const archived = archiveImageUrl(identity, itemStyle);
    if (archived?.locked) {
      return LOCKED_IMAGE_URL;
    }
    if (archived?.url) {
      imageUrlCache.set(cacheKey, archived.url);
      return archived.url;
    }

    const fullParams = { ...DEFAULT_IMAGE_PARAMS, ...params };

    // Use deterministic seed if not explicitly provided as number
    let seed; // Declare seed outside the if block so it's accessible later
    if (!fullParams.seed || typeof fullParams.seed !== "number") {
      // Hash prompt to ensure consistency across all views (Q2-B)
      seed = stringToHash(prompt);
      fullParams.seed = seed;
      if (DEBUG_MODE) {
        debug.log(`[Seed] Using deterministic seed for prompt: ${seed}`);
      }
    } else {
      seed = typeof fullParams.seed === "function" ? fullParams.seed() : fullParams.seed;
      fullParams.seed = seed;
    }

    // Add seasonal keywords if seasonal theme is active and not already in prompt
    let enhancedPrompt = prompt;
    const seasonalTheme = SEASONAL_THEMES[currentSeason];
    if (params.seasonal && seasonalTheme && !prompt.toLowerCase().includes(currentSeason)) {
      enhancedPrompt = `${prompt}, ${seasonalTheme.prompt}`;
    }

    // Add current coloring style to the prompt with HIGH PRIORITY
    const styleConfig = COLORING_STYLES[itemStyle];
    if (DEBUG_MODE) {
      debug.log(`[getImageUrl] itemStyle: "${itemStyle}"`);
      debug.log(`[getImageUrl] styleConfig:`, styleConfig);
      debug.log(`[getImageUrl] styleConfig.prompt:`, styleConfig?.prompt);
      debug.log(`[getImageUrl] enhancedPrompt BEFORE style:`, enhancedPrompt);
    }

    // Create coloring prompt with STYLE-FIRST approach for maximum effect
    let coloringPrompt;
    if (styleConfig && styleConfig.prompt) {
      // Special handling for painted preview style - generate colored artwork instead of line art.
      // Hand-colored pencil aesthetic, not watercolor/3D.
      if (itemStyle === "painted_preview") {
        coloringPrompt = `${styleConfig.prompt}, coloring page of ${enhancedPrompt}, hand-colored with colored pencils, visible pencil strokes, limited pencil palette, slightly imperfect, not digitally rendered`;
        if (DEBUG_MODE) {
          debug.log(`Applied PAINTED PREVIEW style - generating COLORED artwork`);
        }
      } else {
        // Put style at the BEGINNING for maximum priority and effect
        coloringPrompt = `${styleConfig.prompt}, coloring page of ${enhancedPrompt}, black and white line art, no color, no shading, no grayscale, pure outlines only, EMPHASIZE THE STYLE: ${styleConfig.prompt}`;
        if (DEBUG_MODE) {
          debug.log(`Applied DOMINANT style "${itemStyle}": ${styleConfig.prompt}`);
        }
      }
    } else {
      // For unstyled images, use the classic approach
      coloringPrompt = `high contrast black and white line art coloring page, ${enhancedPrompt}, pure outlines with no shading, no color, no grayscale, thick clean lines, simple contours only`;
      if (DEBUG_MODE) {
        debug.log(`No style applied - using classic approach`);
      }
    }

    if (DEBUG_MODE) {
      debug.log(`Final coloring prompt: ${coloringPrompt.substring(0, 200)}...`);
      debug.log(
        `Style applied: ${styleConfig ? "YES" : "NO"} - Using ${styleConfig ? "style-aware" : "generic"} base prompt`
      );
    }

    const query = new URLSearchParams({
      width: fullParams.width,
      height: fullParams.height,
      seed: seed,
      nologo: fullParams.nologo,
      referrer: REFERRER_ID,
      // Default model — worker applies the full fallback chain if this one fails.
      // Decided 2026-10-09 after visual comparison of 24 test images.
      model: "microsoft/mai-image-2.6-flash",
      // enhance=false so style keywords reach the model unmodified — Pollinations'
      // prompt enhancer was diluting the style prompts (the root cause of the
      // "style dropdown does nothing" bug).
      enhance: "false",
      quality: "medium", // Balance between quality and speed
    });
    // Only send a key when the feature flag is on AND a key is configured.
    // NOTE: anonymous tier 401s on fresh flux requests as of Oct 2026 — flip flag with a valid
    // pk_* key, or set IMAGE_PROXY_URL to the deployed worker (sk_* server-side, no key in client).
    if (window._env?.USE_POLLINATIONS_API_KEY && window._env?.POLLINATIONS_API_KEY) {
      query.set("key", window._env.POLLINATIONS_API_KEY);
    }

    // If image proxy is configured, route through it (keeps API key server-side)
    const imageProxyUrl = window._env?.IMAGE_PROXY_URL;
    if (imageProxyUrl) {
      if (WORKER_IMAGE_MODE) {
        // /image route: the worker owns the model fallback chain + API key, so
        // model, key, referrer, enhance, quality, nologo are all dropped from
        // the client URL. The prompt is the cache key — keep the assembly
        // above (style-first, deterministic) exactly as-is.
        const imageQuery = new URLSearchParams({
          prompt: coloringPrompt,
          seed: seed,
          width: fullParams.width,
          height: fullParams.height,
          uid: hashedUid,
        });
        const imageUrl = `${imageProxyUrl}/image?${imageQuery.toString()}`;
        imageUrlCache.set(cacheKey, imageUrl);
        persistImageCache();
        return imageUrl;
      }
      const proxyParams = new URLSearchParams(query);
      proxyParams.set("prompt", coloringPrompt);
      const imageUrl = `${imageProxyUrl}?${proxyParams.toString()}`;
      imageUrlCache.set(cacheKey, imageUrl);
      persistImageCache();
      return imageUrl;
    }

    const imageUrl = `${API_BASE_URL}${encodeURIComponent(coloringPrompt)}?${query.toString()}`;

    // Cache the URL
    imageUrlCache.set(cacheKey, imageUrl);
    persistImageCache();

    return imageUrl;
  } catch (error) {
    console.error("Error generating image URL:", error, "for prompt:", prompt);
    // Return a placeholder or default image URL if there's an error
    return "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZjBmMGYwIi8+PHRleHQgeD0iNTAlIiB5PSI1MCUiIGZvbnQtc2l6ZT0iMjAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGFsaWdubWVudC1iYXNlbGluZT0ibWlkZGxlIiBmb250LWZhbWlseT0ic2Fucy1zZXJpZiIgZmlsbD0iIzk5OTk5OSI+SW1hZ2UgRXJyb3I8L3RleHQ+PC9zdmc+";
  }
}
// --- getImageUrl end ---

/** Persist the in-memory image URL cache to localStorage (throttled). */
let _lastImageCacheSave = 0;
function persistImageCache() {
  const now = Date.now();
  // Throttle to at most once per 2 seconds to avoid excessive localStorage writes
  if (now - _lastImageCacheSave < 2000) {
    return;
  }
  _lastImageCacheSave = now;
  try {
    const cachedUrls = Object.fromEntries(imageUrlCache.entries());
    localStorage.setItem(CACHE_KEY_IMAGE_URLS, JSON.stringify(cachedUrls));
  } catch (e) {
    console.warn("Failed to persist image URL cache:", e);
  }
}

// --- Cache Utility Functions ---
function isCacheValid() {
  const timestamp = localStorage.getItem(CACHE_KEY_TIMESTAMP);
  if (!timestamp) {
    return false;
  }

  const cacheTime = new Date(parseInt(timestamp));
  const now = new Date();

  // Calculate expiration time based on environment
  let expirationTime;
  if (DEBUG_MODE) {
    expirationTime = new Date(cacheTime.getTime() + CACHE_DURATION.DEV_MINUTES * 60 * 1000);
    debug.log(`Dev mode: Cache expires in ${CACHE_DURATION.DEV_MINUTES} minutes`);
  } else {
    expirationTime = new Date(cacheTime.getTime() + CACHE_DURATION.HOURS * 60 * 60 * 1000);
  }

  return now < expirationTime;
}

function saveToCache(data) {
  try {
    // Check if data is valid before caching
    if (!data || !data.categories) {
      console.warn("Skipping cache save - invalid data structure");
      return false;
    }

    // Check available storage space (if supported)
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(estimate => {
        const percentage = (estimate.usage / estimate.quota) * 100;
        if (percentage > 90) {
          console.warn("Storage is almost full - clearing cache");
          localStorage.removeItem(CACHE_KEY_SITE_DATA);
        }
      });
    }

    localStorage.setItem(CACHE_KEY_SITE_DATA, JSON.stringify(data));
    localStorage.setItem(CACHE_KEY_TIMESTAMP, Date.now().toString());
    debug.log("Site data cached successfully");
    return true;
  } catch (error) {
    console.warn("Failed to cache site data:", error);
    // If storage is full, clear it and try again
    try {
      localStorage.clear();
      localStorage.setItem(CACHE_KEY_SITE_DATA, JSON.stringify(data));
      localStorage.setItem(CACHE_KEY_TIMESTAMP, Date.now().toString());
      debug.log("Site data cached successfully after clearing");
      return true;
    } catch (e) {
      console.error("Still failed to cache after clearing localStorage:", e);
      return false;
    }
  }
}

function loadFromCache() {
  try {
    const cachedData = localStorage.getItem(CACHE_KEY_SITE_DATA);
    if (cachedData) {
      const parsedData = JSON.parse(cachedData);

      // Validate the cached data structure
      if (!parsedData || !parsedData.categories) {
        console.warn("Cached data is invalid - missing required fields");
        return null;
      }

      // Check if we have enough categories
      const categoryCount = Object.keys(parsedData.categories).length;
      if (categoryCount < 5) {
        console.warn(`Cached data has insufficient categories (${categoryCount})`);
        return null;
      }

      debug.log(`Loaded valid cached data with ${categoryCount} categories`);
      categoryLoadingState.loadedCategories = new Set(
        (Array.isArray(parsedData.expandedCategories) ? parsedData.expandedCategories : []).filter(
          key =>
            parsedData.categories[key]?.items &&
            Object.keys(parsedData.categories[key].items).length >= CATEGORY_TARGET_SIZE
        )
      );
      return parsedData;
    }
  } catch (error) {
    console.warn("Failed to load cached site data:", error);
    // Clear invalid cache data
    localStorage.removeItem(CACHE_KEY_SITE_DATA);
    localStorage.removeItem(CACHE_KEY_TIMESTAMP);
  }
  return null;
}

// Function to get a category icon
function getCategoryIcon(categoryKey) {
  // Default to paintbrush if no specific icon is found
  return CATEGORY_ICONS[categoryKey] || "fas fa-paint-brush";
}

// Function to get a random pastel gradient for colorful theme
function getRandomPastelGradient() {
  const gradients = [
    "from-pink-200 to-purple-200",
    "from-yellow-200 to-green-200",
    "from-blue-200 to-indigo-200",
    "from-red-200 to-yellow-200",
    "from-green-200 to-blue-200",
    "from-purple-200 to-pink-200",
    "from-indigo-200 to-purple-200",
    "from-yellow-200 to-orange-200",
    "from-lime-200 to-emerald-200",
    "from-cyan-200 to-sky-200",
  ];
  return gradients[Math.floor(Math.random() * gradients.length)];
}

// Function to apply theme to UI - simplified
function applyTheme(themeName) {
  if (!["light", "dark", "colorful"].includes(themeName)) {
    themeName = "light"; // Fallback to light theme
  }

  // 1. Remove all theme classes and add the selected one
  bodyElement.classList.remove("theme-light", "theme-dark", "theme-colorful");
  bodyElement.classList.add(`theme-${themeName}`);

  // 1b. Toggle Tailwind `dark` class on <html> and swap body utilities.
  // Tailwind config uses darkMode: 'class', so <html> must carry `dark`.
  // Also clear the inline backgroundColor set by initThemeHandlers so the
  // utility classes (bg-gray-50 / dark:bg-gray-900) can take effect.
  const htmlEl = document.documentElement;
  bodyElement.classList.remove(
    "bg-gray-50",
    "text-gray-900",
    "dark:bg-gray-900",
    "dark:text-gray-100"
  );
  bodyElement.style.backgroundColor = "";
  if (themeName === "dark") {
    htmlEl.classList.add("dark");
    bodyElement.classList.add("dark:bg-gray-900", "dark:text-gray-100");
    bodyElement.style.backgroundColor = "#121826";
  } else if (themeName === "colorful") {
    htmlEl.classList.remove("dark");
    bodyElement.classList.add("bg-gray-50", "text-gray-900");
    bodyElement.style.backgroundColor = "#f0f9ff";
  } else {
    htmlEl.classList.remove("dark");
    bodyElement.classList.add("bg-gray-50", "text-gray-900");
  }

  // 2. Save the selection in local storage
  localStorage.setItem("colorverse-theme", themeName);

  // 3. Update theme button active states
  const themeButtons = {
    light: document.getElementById("theme-light"),
    dark: document.getElementById("theme-dark"),
    colorful: document.getElementById("theme-colorful"),
  };

  // Clear active state from all buttons
  Object.values(themeButtons).forEach(button => {
    if (button) {
      button.classList.remove("bg-white", "bg-opacity-30", "text-white", "font-bold");
    }
  });

  // Add active state to current theme button
  if (themeButtons[themeName]) {
    themeButtons[themeName].classList.add("bg-white", "bg-opacity-30", "text-white", "font-bold");
  }

  // 4. Update carousel buttons
  const carouselButtons = document.querySelectorAll("#carousel-prev, #carousel-next");
  if (carouselButtons) {
    carouselButtons.forEach(button => {
      // First remove all theme-specific classes
      button.classList.remove(
        "bg-white",
        "hover:bg-gray-100",
        "bg-gray-700",
        "hover:bg-gray-600",
        "text-white"
      );

      // Then add theme-specific classes
      if (themeName === "dark") {
        button.classList.add("bg-gray-700", "hover:bg-gray-600", "text-white");
      } else {
        button.classList.add("bg-white", "hover:bg-gray-100");
      }
    });
  }

  // 5. Apply theme-specific image loading indicator styling
  document.querySelectorAll(".image-loading-indicator").forEach(el => {
    el.classList.remove("bg-gray-100", "bg-gray-700");
    el.classList.add(themeName === "dark" ? "bg-gray-700" : "bg-gray-100");
  });

  debug.log(`Theme switched to: ${themeName}`);
}

// --- Rendering Functions ---

// Helper function to wrap sections with theme-appropriate backgrounds
function renderSection(content, title = "", id = "") {
  const currentTheme = localStorage.getItem("colorverse-theme") || "light";
  let sectionClasses = "mb-12 p-6 rounded-xl";

  // Add theme-specific classes
  if (currentTheme === "dark") {
    sectionClasses += " bg-gray-800 bg-opacity-50 text-gray-100";
  } else if (currentTheme === "colorful") {
    const gradient = getRandomPastelGradient();
    sectionClasses += ` bg-gradient-to-r ${gradient} bg-opacity-80`;
  } else {
    // Light theme - subtle background
    sectionClasses += " bg-white bg-opacity-60 shadow-sm";
  }

  return `
    <section ${id ? `id="${id}"` : ""} class="${sectionClasses}">
        ${title ? `<h2 class="text-2xl font-bold mb-6">${title}</h2>` : ""}
        ${content}
    </section>
    `;
}

function renderHomepage(data) {
  if (!data || !data.categories) {
    return '<p class="text-center text-red-500">Error: Could not load categories.</p>';
  }

  // Select featured categories if not already done
  if (featuredCategories.length === 0) {
    // Catalogs may contain empty category shells. Feature pages visitors can
    // actually open, rather than sending them into on-demand text generation.
    const categoryKeys = Object.keys(data.categories).filter(
      key => Object.keys(data.categories[key]?.items || {}).length > 0
    );
    // Randomly select 4 categories but ensure they're always the same for consistency
    const shuffled = [...categoryKeys].sort(() => 0.5 - Math.random());
    featuredCategories = shuffled.slice(0, 4);
  }

  let html = "";

  // Start with hero banner - this one keeps its colors regardless of theme
  html += `
    <section class="mb-10 mt-4">
        <div class="rounded-xl overflow-hidden relative bg-gradient-to-r ${SEASONAL_THEMES[currentSeason].gradient} text-white p-8 shadow-lg">
            <div class="absolute inset-0 opacity-10" style="background-image: url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAiIGhlaWdodD0iMjAiIHZpZXdCb3g9IjAgMCAyMCAyMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cGF0aCBkPSJNMCAwaDEwdjEwaC0xMHpNMTAgMTBoMTB2MTBoLTEweiIgZmlsbD0iI2ZmZmZmZiIgZmlsbC1vcGFjaXR5PSIwLjEiLz48cGF0aCBkPSJNMTAgMGgxMHYxMGgtMTB6TTAgMTBoMTB2MTBoLTEweiIgZmlsbD0iI2ZmZmZmZiIgZmlsbC1vcGFjaXR5PSIwLjA1Ii8+PC9zdmc+')"></div>
            <div class="md:flex items-center justify-between relative z-10">
                <div class="md:w-2/3">
                    <h1 class="text-3xl md:text-4xl font-bold mb-3">${SEASONAL_THEMES[currentSeason].name}</h1>
                    <p class="text-lg opacity-90 mb-6">${SEASONAL_THEMES[currentSeason].description}</p>
                    <a href="#category/seasonal" class="inline-flex items-center bg-white text-${currentSeason === "winter" ? "blue" : currentSeason === "autumn" ? "amber" : currentSeason === "summer" ? "orange" : "green"}-600 px-6 py-3 rounded-lg font-bold shadow-md hover:shadow-lg transition-all transform hover:-translate-y-1">
                        <i class="${SEASONAL_THEMES[currentSeason].icon} mr-2"></i>
                        Explore ${SEASONAL_THEMES[currentSeason].name}
                    </a>
                </div>
                <div class="mt-6 md:mt-0 flex justify-center">
                    <div class="w-32 h-32 md:w-48 md:h-48 rounded-full bg-white bg-opacity-20 flex items-center justify-center text-5xl md:text-6xl">
                        <i class="${SEASONAL_THEMES[currentSeason].icon}"></i>
                    </div>
                </div>
            </div>
        </div>
    </section>
    
    <!-- Featured Categories Section -->
    <section class="mb-12">
        <div class="flex justify-between items-center mb-6">
            <h2 class="text-2xl font-bold">${window.t("homepage.featured")}</h2>
            <a href="#all-categories" class="text-primary-600 hover:text-primary-800 font-medium flex items-center">
                ${window.t("homepage.view_all")} <i class="fas fa-arrow-right ml-2"></i>
            </a>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
    `;

  // Add featured categories
  featuredCategories.forEach(key => {
    const category = data.categories[key];
    if (!category) {
      return;
    }

    const firstItemKey = Object.keys(category.items || {})[0];
    const firstItem = firstItemKey ? category.items[firstItemKey] : null;

    // Ensure firstItem has the expected structure with description
    let itemDescription = "coloring page design";
    if (firstItem && firstItem.description) {
      itemDescription = firstItem.description;
    } else if (firstItem && typeof firstItem === "string") {
      // Handle old data format where item was just a string
      itemDescription = firstItem;
    } else {
      // Fallback: use category description to generate an appropriate image
      itemDescription = `${category.description || category.title || key} coloring page design`;
    }

    const thumbnailUrl = getImageUrl(itemDescription, {
      itemKey: key,
      seed: getDeterministicSeedFromItemKey(key), // ✅ Deterministic seed for consistency
    });

    const escCatTitle = escapeHtml(category.title);
    const escCatDesc = escapeHtml(category.description);
    const escItemDesc = escapeHtml(itemDescription);
    html += `
            <a href="#category/${key}" class="category-card block rounded-xl shadow-md overflow-hidden hover:shadow-xl transition duration-300 group">
                <div class="relative aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                        <div class="spinner"></div>
                    </div>
                    <img src="${PLACEHOLDER_IMAGE}" data-src="${thumbnailUrl}"
                         data-prompt="${escItemDesc}"
                         alt="${escCatTitle}"
                         class="w-full aspect-square object-contain group-hover:opacity-90 transition-opacity relative z-10">
                    <div class="absolute top-3 right-3 w-10 h-10 bg-white rounded-full flex items-center justify-center shadow-md z-20">
                        <i class="${getCategoryIcon(key)} text-primary-600"></i>
                    </div>
                </div>
                <div class="p-4 bg-white dark:bg-gray-800">
                    <h3 class="text-lg font-semibold text-gray-800 dark:text-white flex items-center">
                        ${escCatTitle}
                    </h3>
                    <p class="text-sm text-gray-600 dark:text-gray-300 mt-1 line-clamp-2">${escCatDesc}</p>
                </div>
            </a>
        `;
  });

  html += `
        </div>
    </section>
    
    <!-- Today's Pick Section -->
    <section class="mb-12">
        <div class="accent-panel p-6 mb-8">
            <div class="flex flex-col md:flex-row items-center">
                <div class="md:w-1/3 mb-4 md:mb-0 md:pr-6">
                    <h2 class="text-2xl font-bold text-white mb-3">${window.t("homepage.daily_pick_title") || "Today's Special Pick"}</h2>
                    <p class="text-white text-opacity-90">${window.t("homepage.daily_pick_desc") || "A new hand-selected coloring page every day. Download, print, and color!"}</p>

                    <a href="#daily-pick" class="mt-4 inline-flex items-center bg-white text-primary-600 px-4 py-2 rounded-lg font-medium">
                        ${window.t("homepage.get_today_page") || "Get Today's Page"} <i class="fas fa-download ml-2"></i>
                    </a>
                </div>
                <div class="md:w-2/3 bg-white dark:bg-gray-800 p-3 rounded-lg shadow-lg">
                    <!-- Dynamic daily pick would be generated here -->
                    ${renderDailyPick(data)}
                </div>
            </div>
        </div>
    </section>
    
    <!-- Recent Additions -->
    <section class="mb-12">
        <h2 class="text-2xl font-bold mb-4">${window.t("homepage.new_additions") || "New Additions"}</h2>
        <div class="relative">
            <div class="carousel flex space-x-4 overflow-x-auto pb-4">
                ${renderRecentAdditions(data)}
            </div>
            <button class="absolute left-0 top-1/2 transform -translate-y-1/2 bg-white rounded-full shadow-lg p-2 hover:bg-gray-100 transition" id="carousel-prev">
                <i class="fas fa-chevron-left"></i>
                <span class="sr-only">${window.t("pagination.sr_previous") || "Previous"}</span>
            </button>
            <button class="absolute right-0 top-1/2 transform -translate-y-1/2 bg-white rounded-full shadow-lg p-2 hover:bg-gray-100 transition" id="carousel-next">
                <i class="fas fa-chevron-right"></i>
                <span class="sr-only">${window.t("pagination.sr_next") || "Next"}</span>
            </button>
        </div>
    </section>
    
    <!-- All Categories -->
    <section id="all-categories">
        <h2 class="text-2xl font-bold mb-6">${window.t("all_categories.title") || "All Coloring Categories"}</h2>
        <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
    `;

  // Add all categories with icons - use staggered loading
  let delay = 0;
  for (const [key, category] of Object.entries(data.categories)) {
    const firstItemKey = Object.keys(category.items)[0];
    const firstItem = category.items[firstItemKey];
    const thumbnailUrl = firstItem
      ? getImageUrl(firstItem.description, {
          itemKey: key,
          seed: getDeterministicSeedFromItemKey(key), // ✅ Deterministic
        })
      : "placeholder.png";
    delay += 50; // Stagger the API requests

    const escCatTitle = escapeHtml(category.title);
    const escCatDesc = escapeHtml(category.description);
    const escFirstDesc = escapeHtml(firstItem ? firstItem.description : "");
    html += `
            <a href="#category/${key}" class="category-card flex flex-col rounded-xl shadow-md overflow-hidden hover:shadow-xl transition duration-300 bg-white dark:bg-gray-800">
                <div class="relative aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                        <div class="spinner"></div>
                    </div>
                    <img src="${PLACEHOLDER_IMAGE}" data-src="${thumbnailUrl}"
                         data-prompt="${escFirstDesc}"
                         data-width="400"
                         data-height="400"
                         data-seed="${getDeterministicSeedFromItemKey(key)}"
                         alt="${escCatTitle}"
                         class="w-full aspect-square object-contain group-hover:opacity-90 transition-opacity relative z-10">
                </div>
                <div class="p-4 flex-grow flex flex-col">
                    <div class="flex items-center mb-2">
                        <div class="w-8 h-8 rounded-full bg-primary-100 text-primary-600 flex items-center justify-center mr-3">
                            <i class="${getCategoryIcon(key)}"></i>
                        </div>
                        <h3 class="text-lg font-semibold text-gray-800 dark:text-white">${escCatTitle}</h3>
                    </div>
                    <p class="text-sm text-gray-600 dark:text-gray-300 flex-grow">${escCatDesc}</p>
                </div>
            </a>
        `;
  }

  html += `
        </div>
    </section>
    
    <!-- Newsletter Section -->
    <section class="mt-16 mb-8 bg-gradient-to-r from-purple-500 to-indigo-600 rounded-xl p-8 text-white">
        <div class="md:flex items-center justify-between">
            <div class="md:w-2/3 mb-6 md:mb-0">
                <h2 class="text-2xl font-bold mb-2">${window.t("homepage.newsletter_title")}</h2>
                <p>${window.t("homepage.newsletter_desc")}</p>
            </div>
            <div class="md:w-1/3">
                <form id="newsletter-form" class="flex">
                    <input type="email" placeholder="${window.t("footer.subscribe_email")}" class="px-4 py-3 rounded-l-lg w-full text-gray-800" required aria-label="${window.t("footer.subscribe_email")}">
                    <button type="submit" class="bg-yellow-400 hover:bg-yellow-500 text-black font-bold px-4 py-3 rounded-r-lg transition duration-300">
                        ${window.t("footer.subscribe_btn")}
                    </button>
                </form>
            </div>
        </div>
    </section>
    `;

  // Add carousel control script
  setTimeout(() => {
    const carousel = document.querySelector(".carousel");
    const prevBtn = document.getElementById("carousel-prev");
    const nextBtn = document.getElementById("carousel-next");

    if (carousel && prevBtn && nextBtn) {
      prevBtn.addEventListener("click", () => {
        carousel.scrollBy({ left: -300, behavior: "smooth" });
      });

      nextBtn.addEventListener("click", () => {
        carousel.scrollBy({ left: 300, behavior: "smooth" });
      });
    }
  }, 100);

  return html;
}

// --- Newsletter form ---------------------------------------------------------
// The newsletter form is injected via innerHTML by renderHomepage, so its
// submit listener must be attached after the DOM is painted. Called from the
// home branch of handleRouteChange right after renderHomepage(siteData).
//
// Privacy note: we only store a flag in localStorage to remember that this
// browser already subscribed. The email address itself is never persisted,
// logged, or transmitted anywhere (no backend).
function wireNewsletterForm() {
  const form = document.getElementById("newsletter-form");
  if (!form) {
    return;
  }

  // Already subscribed on this device: swap the form for a thank-you note.
  if (localStorage.getItem("colorverse_newsletter_subscribed")) {
    form.outerHTML = '<p class="font-semibold">You\'re already subscribed, thanks!</p>';
    return;
  }

  form.addEventListener("submit", e => {
    e.preventDefault();
    const input = form.querySelector("input[type='email']");
    const email = input ? input.value.trim() : "";

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showToast(
        window.t ? window.t("newsletter.email_error") : "Please enter a valid email address.",
        "error"
      );
      return;
    }

    // Success. Remember the subscription locally — count-only analytics
    // event, no props (and never the email address itself).
    localStorage.setItem("colorverse_newsletter_subscribed", "1");
    if (window.analytics && typeof window.analytics.track === "function") {
      window.analytics.track("newsletter_subscribe");
    }
    showToast(
      window.t ? window.t("newsletter.subscribe_success") : "Thanks! You're subscribed.",
      "success"
    );
    form.outerHTML =
      '<p class="font-semibold">' +
      (window.t ? window.t("newsletter.subscribe_success") : "Thanks! You're subscribed.") +
      "</p>";
  });
}

// Render all categories page
function renderAllCategoriesPage(data) {
  if (!data || !data.categories) {
    return (
      '<p class="text-center">' +
      (window.t ? window.t("category.loading_all") : "Categories are still loading...") +
      "</p>"
    );
  }

  let html = `
        <nav aria-label="breadcrumb" class="mb-6 mt-2 text-sm py-2" style="color: var(--text-color);">
            <a href="#" class="hover:underline hover:text-primary-600">${window.t("breadcrumb_home")}</a> &raquo;
            <span class="mx-1 font-medium">${window.t("all_categories.title")}</span>
        </nav>

        <h1 class="text-4xl font-bold mb-4" style="color: var(--text-color);">${window.t("all_categories.title")}</h1>
        <p class="text-lg mb-8" style="color: var(--text-color); opacity: 0.8;">
            Explore our complete collection of ${Object.keys(data.categories).length} coloring page categories. 
            From animals and nature to fantasy and mandalas, find the perfect coloring pages for every mood and skill level.
        </p>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
    `;

  // Sort categories alphabetically for better organization
  const sortedCategories = Object.entries(data.categories).sort(([, a], [, b]) =>
    a.title.localeCompare(b.title)
  );

  sortedCategories.forEach(([categoryKey, category]) => {
    // Count items in category
    const itemCount = Object.keys(category.items || {}).length;

    // Create a style-aware prompt for the category thumbnail
    const categoryPrompt = `Simple black and white line art coloring page style illustration representing ${category.title}, clean minimalist design, suitable for coloring, white background`;

    // Generate preview image URL using getImageUrl to apply current style
    const previewImageUrl = getImageUrl(categoryPrompt, {
      width: 300,
      height: 200,
      seed: categoryKey.length,
    });

    const escCatTitle = escapeHtml(category.title);
    const escCatDesc = escapeHtml(category.description);
    const escCatPrompt = escapeHtml(categoryPrompt);
    html += `
            <div class="category-card group" style="background-color: var(--card-bg); border: 1px solid var(--border-color);">
                <a href="#category/${categoryKey}" class="block h-full p-6 rounded-lg shadow-md hover:shadow-lg transition-all duration-300 transform hover:-translate-y-1">
                    <div class="w-full h-40 mb-4 rounded-lg overflow-hidden" style="background-color: var(--bg-secondary);">
                        <img src="${PLACEHOLDER_IMAGE}"
                             data-src="${previewImageUrl}"
                             data-prompt="${escCatPrompt}"
                             data-width="300"
                             data-height="200"
                             data-seed="${categoryKey.length}"
                             alt="${escCatTitle} preview"
                             class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 lazy-load-image">
                    </div>

                    <h2 class="text-xl font-bold mb-2 group-hover:text-primary-600 transition-colors" style="color: var(--text-color);">
                        ${escCatTitle}
                    </h2>

                    <p class="text-sm mb-3 line-clamp-2" style="color: var(--text-color); opacity: 0.7;">
                        ${escCatDesc}
                    </p>

                    <div class="flex items-center justify-between text-sm" style="color: var(--text-color); opacity: 0.6;">
                        <span class="flex items-center">
                            <i class="fas fa-palette mr-1"></i>
                            ${itemCount} ${window.t(`category.items_count_${itemCount === 1 ? "one" : "other"}`, { count: itemCount })}
                        </span>
                        <span class="text-primary-600 group-hover:underline">
                            ${window.t("category.explore") || "Explore \u2192"}
                        </span>
                    </div>
                </a>
            </div>
        `;
  });

  html += `
        </div>
        
        <!-- Back to Home Button -->
        <div class="text-center mt-12">
            <a href="#" class="inline-flex items-center px-6 py-3 bg-primary-600 hover:bg-primary-700 text-white font-medium rounded-lg transition-colors">
                <i class="fas fa-home mr-2"></i>
                ${window.t("category.back_to_home") || "Back to Home"}
            </a>
        </div>
    `;

  return html;
}

// --- archiveDailyPickHref start ---
// Archive mode: the item page of the first ok subject of the newest baked day, or null.
function archiveDailyPickHref() {
  if (!archiveLive()) {
    return null;
  }
  const slot = (archiveDays[0]?.manifest?.slots ?? []).find(
    row => row.status === "ok" && row.group && row.subjectId
  );
  if (!slot) {
    return null;
  }
  const categoryKey = Object.keys(archiveMod.CATEGORY_GROUPS).find(
    key =>
      archiveMod.CATEGORY_GROUPS[key] === slot.group &&
      (key === "seasonal" ? !!siteData?.seasonal_gallery : !!siteData?.categories?.[key])
  );
  if (!categoryKey) {
    return null;
  }
  return buildItemHash(currentColoringStyle, categoryKey, slot.subjectId);
}
// --- archiveDailyPickHref end ---

// --- renderDailyPick start ---
// Generate a daily special pick
function renderDailyPick(data) {
  // Use the daily pick from the data if available
  const dailyPick = data.daily_pick || {};

  // If no specific daily pick, create a fallback
  const pickItem = dailyPick.item || {
    title: "Daily Coloring Adventure",
    description: "A delightful coloring page to brighten your day",
  };

  // Use the first spring category if seasonal_gallery exists
  const categoryKey = data.seasonal_gallery ? "seasonal" : Object.keys(data.categories)[0];

  // Generate image with a consistent seed
  const today = new Date();
  const seed = +`${today.getFullYear()}${today.getMonth()}${today.getDate()}`;
  const imageUrl = getImageUrl(pickItem.description, { seed: seed });

  const escPickTitle = escapeHtml(pickItem.title);
  const escPickDesc = escapeHtml(pickItem.description);
  const escDailyTitle = escapeHtml(dailyPick.title || "Today's Pick");
  const pickHref = escapeHtml(archiveDailyPickHref() || `#category/${categoryKey}`);
  return `
        <div class="flex flex-col md:flex-row">
            <div class="md:w-2/3 relative">
                <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                    <div class="spinner"></div>
                </div>
                <img src="${PLACEHOLDER_IMAGE}" data-src="${imageUrl}"
                     data-prompt="${escPickDesc}"
                     data-width="600"
                     data-height="600"
                     data-seed="${seed}"
                     alt="${escPickTitle}"
                     class="w-full h-auto object-contain rounded relative z-10">
            </div>
            <div class="md:w-1/3 p-4 flex flex-col justify-between">
                <div>
                    <span class="text-xs font-medium text-primary-600 bg-primary-100 dark:bg-gray-700 dark:text-primary-200 px-2 py-1 rounded-full">
                        ${escDailyTitle}
                    </span>
                    <h3 class="text-xl font-bold mt-2 text-gray-900 dark:text-gray-100">${escPickTitle}</h3>
                    <p class="text-sm text-gray-600 dark:text-gray-300 mt-2">${escPickDesc}</p>
                </div>
                <a href="${pickHref}" class="mt-4 bg-primary-700 hover:bg-primary-800 text-white py-2 px-4 rounded-lg font-medium text-center">
                    ${window.t("category.view_download") || "View & Download"}
                </a>
            </div>
        </div>
    `;
}
// --- renderDailyPick end ---

// Render the full Today's Special Pick page
function renderDailyPickPage(dailyPickData) {
  const today = new Date();
  const seed = +`${today.getFullYear()}${today.getMonth()}${today.getDate()}`;

  // Use the daily pick from the data if available
  const dailyPick = dailyPickData || {};

  // If no specific daily pick, create a fallback
  const pickItem = dailyPick.item || {
    title: "Mystical Garden Sanctuary",
    description:
      "A serene garden with mystical creatures, magical flowers, and hidden pathways through an enchanted landscape",
  };

  const categoryKey = dailyPick.category || "fantasy";
  const imageUrl = getImageUrl(pickItem.description, { seed });
  const escPickTitle = escapeHtml(pickItem.title);
  const escPickDesc = escapeHtml(pickItem.description);

  return `
        <nav aria-label="breadcrumb" class="flex items-center mb-6 mt-2 text-sm text-gray-600 py-2">
            <a href="#" class="hover:text-primary-600 transition-colors flex items-center">
                <i class="fas fa-home mr-1"></i> ${window.t("breadcrumb_home") || "Home"}
            </a>
            <i class="fas fa-chevron-right mx-2 text-gray-400"></i>
            <span class="font-medium text-gray-800">${window.t("daily_pick.breadcrumb_title") || "Today's Special Pick"}</span>
        </nav>

        <div class="bg-gradient-to-r from-purple-600 to-indigo-600 rounded-xl p-8 text-white mb-8">
            <div class="flex items-center mb-4">
                <div class="bg-white bg-opacity-20 rounded-full p-3 mr-4">
                    <i class="fas fa-star text-2xl"></i>
                </div>
                <div>
                    <h1 class="text-3xl font-bold">${window.t("daily_pick.h1") || "Today's Special Pick"}</h1>
                    <p class="text-white text-opacity-90">${new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}</p>
                </div>
            </div>
            <p class="text-lg text-white text-opacity-90">${window.t("daily_pick.desc") || "A hand-selected coloring page designed to inspire creativity and relaxation."}</p>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-8 mb-8">
            <div class="bg-white dark:bg-gray-800 rounded-xl shadow-lg overflow-hidden">
                <div class="relative aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                        <div class="spinner"></div>
                    </div>
                    <img src="${PLACEHOLDER_IMAGE}" data-src="${imageUrl}"
                         data-prompt="${escPickDesc}"
                         data-width="800"
                         data-height="800"
                         data-seed="${seed}"
                         alt="${escPickTitle}"
                         class="w-full h-auto object-contain relative z-10">
                </div>
            </div>
            
            <div class="bg-white dark:bg-gray-800 rounded-xl shadow-lg p-6">
                <h2 class="text-2xl font-bold mb-4">${escPickTitle}</h2>
                <p class="text-gray-600 dark:text-gray-300 mb-6">${escPickDesc}</p>
                
                <div class="space-y-4">
                    <div class="flex items-center justify-between p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                        <span class="font-medium">Difficulty Level:</span>
                        <span class="bg-yellow-100 text-yellow-800 px-3 py-1 rounded-full text-sm">Intermediate</span>
                    </div>
                    
                    <div class="flex items-center justify-between p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                        <span class="font-medium">Category:</span>
                        <span class="bg-primary-100 text-primary-800 px-3 py-1 rounded-full text-sm">${categoryKey.charAt(0).toUpperCase() + categoryKey.slice(1)}</span>
                    </div>
                    
                    <div class="flex items-center justify-between p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                        <span class="font-medium">Estimated Time:</span>
                        <span class="text-gray-600 dark:text-gray-300">45-60 minutes</span>
                    </div>
                </div>
                
                <div class="mt-6 space-y-3">
                    <button onclick="window.print()" class="w-full bg-primary-600 hover:bg-primary-700 text-white py-3 px-6 rounded-lg font-medium flex items-center justify-center">
                        <i class="fas fa-print mr-2"></i> ${window.t("daily_pick.print") || "Print This Page"}
                    </button>

                    <a href="#category/${categoryKey}" class="w-full bg-gray-200 hover:bg-gray-300 text-gray-800 py-3 px-6 rounded-lg font-medium flex items-center justify-center">
                        <i class="fas fa-th-large mr-2"></i> ${window.t("daily_pick.browse_category").replace("{{category}}", categoryKey.charAt(0).toUpperCase() + categoryKey.slice(1))}
                    </a>
                </div>
            </div>
        </div>
        
        <div class="bg-gradient-to-r from-green-500 to-teal-600 rounded-xl p-6 text-white">
            <h3 class="text-xl font-bold mb-2">${window.t("daily_pick.tips_header") || "Coloring Tips for Today's Pick"}</h3>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <div class="flex items-start">
                    <i class="fas fa-lightbulb mr-2 mt-1"></i>
                    <span>${window.t("coloring_tips.tip_1") || "Start with lighter colors and gradually build up intensity for depth."}</span>
                </div>
                <div class="flex items-start">
                    <i class="fas fa-palette mr-2 mt-1"></i>
                    <span>${window.t("coloring_tips.tip_2") || "Use complementary colors to make certain elements pop from the background."}</span>
                </div>
                <div class="flex items-start">
                    <i class="fas fa-pencil-alt mr-2 mt-1"></i>
                    <span>${window.t("coloring_tips.tip_3") || "Consider using different textures and patterns within each section."}</span>
                </div>
                <div class="flex items-start">
                    <i class="fas fa-heart mr-2 mt-1"></i>
                    <span>${window.t("coloring_tips.tip_4") || "Remember, there's no right or wrong way - let your creativity flow!"}</span>
                </div>
            </div>
        </div>
    `;
}

// Render seasonal gallery section
// --- renderSeasonalGallery start ---
function renderSeasonalGallery(data) {
  // Get current season for dynamic display
  const currentSeason = getCurrentSeason();
  const seasonalTheme = SEASONAL_THEMES[currentSeason];

  // Use seasonal_gallery from data if available
  const seasonalGallery = data.seasonal_gallery || {
    title: seasonalTheme.name,
    subtitle: seasonalTheme.description,
    description: seasonalTheme.description,
    items: {},
  };
  const escGalleryTitle = escapeHtml(seasonalGallery.title);
  const escGallerySubtitle = escapeHtml(seasonalGallery.subtitle);
  const escGalleryDesc = escapeHtml(seasonalGallery.description);

  let html = `
        <div class="bg-gradient-to-r ${seasonalTheme.gradient} rounded-xl p-6 text-white mb-6">
            <div class="flex items-center justify-between">
                <div>
                    <h2 class="text-2xl font-bold mb-2">${escGalleryTitle}</h2>
                    <p class="text-lg opacity-90 mb-1">${escGallerySubtitle}</p>
                    <p class="text-sm opacity-80">${escGalleryDesc}</p>
                </div>
                <div class="hidden md:block">
                    <i class="${seasonalTheme.icon} text-4xl opacity-50"></i>
                </div>
            </div>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
    `;

  // Render seasonal gallery items (up to 12 items)
  const items = Object.entries(seasonalGallery.items || {}).slice(0, 12);

  items.forEach(([itemKey, item]) => {
    const thumbnailUrl = getImageUrl(item.description, {
      itemKey: itemKey,
      seed: getDeterministicSeed("seasonal", itemKey), // match detail view's seed
    });
    const escItemTitle = escapeHtml(item.title);
    const escItemDesc = escapeHtml(item.description);

    html += `
            <a href="#item/${currentColoringStyle || "classic"}/seasonal/${itemKey}" class="category-card block bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-all duration-300 transform hover:-translate-y-1 group">
                <div class="relative aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                        <div class="spinner"></div>
                    </div>
                    <img src="${PLACEHOLDER_IMAGE}" data-src="${thumbnailUrl}"
                         data-prompt="${escItemDesc}"
                         data-seed="${getDeterministicSeedFromItemKey(itemKey)}"
                         alt="${escItemTitle}"
                         class="w-full aspect-square object-contain group-hover:opacity-80 transition-opacity relative z-10">
                </div>
                <div class="p-2">
                    <h3 class="text-xs font-medium line-clamp-2">${escItemTitle}</h3>
                </div>
            </a>
        `;
  });

  html += `
        </div>
    `;

  return html;
}
// --- renderSeasonalGallery end ---

// --- chipLabel start ---
// Chip text breaks at spaces only: "&" stays glued to the word after it.
function chipLabel(escapedText) {
  return String(escapedText).replace(/ &amp; /g, " &amp;&nbsp;");
}
// --- chipLabel end ---

// --- renderRecentAdditions start ---
// Generate recent additions carousel
function renderRecentAdditions(data) {
  // For demo, we'll select 12 random items from across categories (increased from 8)
  // In a real app, this would use actual timestamp data
  let allItems = [];

  for (const [categoryKey, category] of Object.entries(data.categories)) {
    for (const [itemKey, item] of Object.entries(category.items)) {
      allItems.push({
        categoryKey,
        itemKey,
        item,
        categoryTitle: category.title,
      });
    }
  }

  // Shuffle and take first 12 (increased from 8)
  allItems = allItems.sort(() => 0.5 - Math.random()).slice(0, 12);

  let html = "";

  allItems.forEach(({ categoryKey, itemKey, item, categoryTitle }) => {
    const thumbnailUrl = getImageUrl(item.description, {
      itemKey: itemKey,
      seed: getDeterministicSeed(categoryKey, itemKey), // ✅ Consistent
    });
    const escItemTitle = escapeHtml(item.title);
    const escItemDesc = escapeHtml(item.description);
    const escCatTitle = escapeHtml(categoryTitle);

    html += `
            <a href="#item/${currentColoringStyle || "classic"}/${categoryKey}/${itemKey}" class="flex-shrink-0 w-36 sm:w-48 md:w-64 bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition duration-300">
                <div class="relative aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                        <div class="spinner"></div>
                    </div>
                    <img src="${PLACEHOLDER_IMAGE}" data-src="${thumbnailUrl}"
                         data-prompt="${escItemDesc}"
                         alt="${escItemTitle}"
                         class="w-full aspect-square object-contain relative z-10">
                </div>
                <div class="p-3">
                    <span class="cv-chip inline-block max-w-full text-xs font-medium text-primary-600 bg-primary-100 px-2 py-0.5 rounded-full">${chipLabel(escCatTitle)}</span>
                    <h3 class="text-sm font-medium mt-1 line-clamp-2">${escItemTitle}</h3>
                </div>
            </a>
        `;
  });

  html += `
        <div class="text-center mt-8">
            <p class="text-gray-500">${window.t("homepage.newsletter_desc")}</p>
        </div>
    `;

  return html;
}
// --- renderRecentAdditions end ---

// --- renderCategory start ---
function renderCategory(categoryData, categoryKey, currentPage = 1, sortBy = "popular") {
  if (!categoryData) {
    return (
      '<p class="text-center text-red-500">' +
      (window.t ? window.t("category.not_found_title") : "Category not found.") +
      "</p>"
    );
  }

  const categoryIcon = getCategoryIcon(categoryKey);
  const itemsPerPage = 20; // Show 20 items per page
  const archiveItemCount = Object.keys(categoryData?.items || {}).length;
  // Archive mode lists the baked subjects only; otherwise a fixed 8 pages as requested
  const totalPages = categoryData?.archive
    ? Math.max(1, Math.ceil(archiveItemCount / itemsPerPage))
    : 8;

  const escCatTitle = escapeHtml(categoryData.title);
  const escCatDesc = escapeHtml(categoryData.description || "");

  if (Object.keys(categoryData.items || {}).length === 0) {
    return `
      <section class="text-center py-8">
        <h1 class="text-3xl font-bold mb-4">${escCatTitle}</h1>
        <p role="status">No coloring pages are available in this category yet.</p>
        <a href="#all-categories" class="inline-block mt-4 text-primary-600">Browse all categories</a>
      </section>`;
  }

  let html = `
        <nav aria-label="breadcrumb" class="flex items-center mb-6 mt-2 text-sm text-gray-600 dark:text-gray-400 py-2">
            <a href="#" class="hover:text-primary-600 transition-colors flex items-center">
                <i class="fas fa-home mr-1"></i> Home
            </a>
            <i class="fas fa-chevron-right mx-2 text-gray-400"></i>
            <span class="font-medium text-gray-800 dark:text-gray-200">${escCatTitle}</span>
        </nav>
        
        <div class="bg-gradient-to-r from-primary-500 to-primary-700 rounded-xl p-6 text-white mb-8 relative overflow-hidden">
            <div class="absolute inset-0 opacity-10" aria-hidden="true" style="background-image: url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAiIGhlaWdodD0iMjAiIHZpZXdCb3g9IjAgMCAyMCAyMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cGF0aCBkPSJNMCAwaDEwdjEwaC0xMHpNMTAgMTBoMTB2MTBoLTEweiIgZmlsbD0iI2ZmZmZmZiIgZmlsbC1vcGFjaXR5PSIwLjEiLz48cGF0aCBkPSJNMTAgMGgxMHYxMGgtMTB6TTAgMTBoMTB2MTBoLTEweiIgZmlsbD0iI2ZmZmZmZiIgZmlsbC1vcGFjaXR5PSIwLjA1Ii8+PC9zdmc+')"></div>
            <div class="flex flex-col md:flex-row items-start md:items-center relative z-10">
                <div class="rounded-full bg-white bg-opacity-20 p-4 mr-6 mb-4 md:mb-0">
                    <i class="${categoryIcon} text-3xl" aria-hidden="true"></i>
                </div>
                <div>
                    <h1 class="text-3xl font-bold">${escCatTitle}</h1>
                    <p class="mt-2 text-white text-opacity-90 max-w-2xl">${escCatDesc}</p>
                </div>
            </div>
        </div>
        
        <!-- Filter Controls -->
        <div class="mb-6 flex flex-wrap gap-4 items-center">
            <div class="bg-white dark:bg-gray-800 rounded-lg shadow px-4 py-2 flex flex-wrap gap-3">
                <span class="text-gray-700 dark:text-gray-300">Sort by:</span>
                <button onclick="sortCategory('${categoryKey}', 'popular')" class="${sortBy === "popular" ? "bg-primary-100 text-primary-800 dark:bg-primary-800 dark:text-primary-100" : "text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700"} px-3 py-1 rounded-md text-sm transition-colors">${window.t("category.sort_popular")}</button>
                <button onclick="sortCategory('${categoryKey}', 'newest')" class="${sortBy === "newest" ? "bg-primary-100 text-primary-800 dark:bg-primary-800 dark:text-primary-100" : "text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700"} px-3 py-1 rounded-md text-sm transition-colors">${window.t("category.sort_newest")}</button>
                <button onclick="sortCategory('${categoryKey}', 'az')" class="${sortBy === "az" ? "bg-primary-100 text-primary-800 dark:bg-primary-800 dark:text-primary-100" : "text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700"} px-3 py-1 rounded-md text-sm transition-colors">${window.t("category.sort_az")}</button>
            </div>
            <div class="ml-auto">
                <span class="text-gray-600 dark:text-gray-400 text-sm">${categoryData.archive ? archiveItemCount : totalPages * itemsPerPage} items across ${totalPages} ${totalPages === 1 ? "page" : "pages"}</span>
            </div>
        </div>
        
        <!-- Items Grid -->
        <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4" id="category-items-grid">
    `;

  // Generate items for the current page with unique content per page
  const itemsForPage = generateCategoryPageItems(
    categoryData,
    categoryKey,
    currentPage,
    itemsPerPage,
    sortBy
  );

  itemsForPage.forEach(({ itemKey, item }) => {
    // Archive items: the image and the style select come from the same baked subject
    const archiveCard = item.archive ? archiveCardInfo(categoryKey, itemKey) : null;
    const thumbnailUrl =
      archiveCard?.url ??
      getImageUrl(item.description, {
        itemKey: itemKey,
        seed: getDeterministicSeed(categoryKey, itemKey), // ✅ Deterministic across pagination
      });
    const escItemTitle = escapeHtml(item.title || "Untitled");
    const escItemDesc = escapeHtml(item.description);
    const cardChrome =
      "bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-all duration-300 transform hover:-translate-y-1";
    const archiveSelect = archiveCard
      ? `<div class="px-3 pb-3">${archiveStyleSelectHtml(categoryKey, itemKey, archiveCard, item.title || "Untitled")}</div>`
      : "";
    // Archive cards: the link and the select are siblings inside the card box
    html += `${archiveCard ? `<div class="archive-card ${cardChrome}" data-archive-card>` : ""}
            <a href="#item/${currentColoringStyle || "classic"}/${categoryKey}/${itemKey}" class="category-card block ${archiveCard ? "" : cardChrome} group">
                <div class="relative aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                        <div class="spinner"></div>
                    </div>
                    <img src="${PLACEHOLDER_IMAGE}" data-src="${thumbnailUrl}"
                         data-prompt="${escItemDesc}"
                         data-seed="${getDeterministicSeed(categoryKey, itemKey)}"
                         ${archiveCard ? `data-archive-category="${escapeHtml(categoryKey)}" data-archive-item="${escapeHtml(itemKey)}" title="${escapeHtml(archiveCard.tag || "")}"` : ""}
                         alt="${escItemTitle}"
                         class="w-full aspect-square object-contain group-hover:opacity-80 transition-opacity relative z-10">
                    <div class="absolute inset-0 bg-primary-600 bg-opacity-0 group-hover:bg-opacity-20 transition-all duration-300 flex items-center justify-center z-20 pointer-events-none">
                        <div class="bg-white p-2 rounded-full opacity-0 group-hover:opacity-100 transform scale-50 group-hover:scale-100 transition-all duration-300">
                            <i class="fas fa-eye text-primary-600"></i>
                        </div>
                    </div>
                </div>
                <div class="${archiveCard ? "px-3 pt-3" : "p-3"}">
                    <h2 class="text-sm font-medium text-gray-800 dark:text-gray-200 line-clamp-2">${escItemTitle}</h2>
                </div>
            </a>
            ${archiveSelect}
            ${archiveCard ? "</div>" : ""}
        `;
  });

  html += "</div>";

  // Add pagination
  html += `
        <div class="mt-8 flex justify-center">
            <nav class="flex items-center space-x-2" aria-label="Pagination">
                ${
                  currentPage > 1
                    ? `<button onclick="goToPage('${categoryKey}', ${currentPage - 1}, '${sortBy}')" class="px-3 py-1 rounded-md bg-gray-100 hover:bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600 transition-colors">${window.t("pagination.previous") || "Previous"}</button>`
                    : `<span class="px-3 py-1 rounded-md bg-gray-200 text-gray-500 cursor-not-allowed">${window.t("pagination.previous") || "Previous"}</span>`
                }
    `;

  // Page numbers
  for (let page = 1; page <= totalPages; page++) {
    if (page === currentPage) {
      html += `<span class="px-3 py-1 rounded-md bg-primary-600 text-white font-medium">${page}</span>`;
    } else if (
      page === 1 ||
      page === totalPages ||
      (page >= currentPage - 1 && page <= currentPage + 1)
    ) {
      html += `<button onclick="goToPage('${categoryKey}', ${page}, '${sortBy}')" class="px-3 py-1 rounded-md hover:bg-gray-200 text-gray-700 dark:text-gray-300 dark:hover:bg-gray-600 transition-colors">${page}</button>`;
    } else if (page === currentPage - 2 || page === currentPage + 2) {
      html += `<span class="px-2 text-gray-500">...</span>`;
    }
  }

  html += `
                ${
                  currentPage < totalPages
                    ? `<button onclick="goToPage('${categoryKey}', ${currentPage + 1}, '${sortBy}')" class="px-3 py-1 rounded-md bg-gray-100 hover:bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600 transition-colors">${window.t("pagination.next") || "Next"}</button>`
                    : `<span class="px-3 py-1 rounded-md bg-gray-200 text-gray-500 cursor-not-allowed">${window.t("pagination.next") || "Next"}</span>`
                }
            </nav>
        </div>
    `;

  return html;
}
// --- renderCategory end ---

// Generate unique items for each page of a category
// --- generateCategoryPageItems start ---
function generateCategoryPageItems(
  categoryData,
  categoryKey,
  page,
  itemsPerPage,
  sortBy = "popular"
) {
  const allItems = Object.entries(categoryData.items || {});

  if (allItems.length === 0) {
    return [];
  }

  // Calculate start and end indices for the current page
  const startIndex = (page - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;

  // Get items for the current page
  const pageItems = allItems.slice(startIndex, endIndex).map(([itemKey, item], index) => ({
    itemKey,
    item,
    page,
    originalIndex: startIndex + index,
  }));

  // If we don't have enough items for this page, generate some based on existing items
  // Archive mode lists only the baked subjects: nothing is padded in
  if (pageItems.length < itemsPerPage && page <= 8 && !categoryData.archive) {
    const existingCount = pageItems.length;
    const neededCount = itemsPerPage - existingCount;

    // Create variations based on existing items for missing slots
    for (let i = 0; i < neededCount; i++) {
      const baseIndex = i % allItems.length;
      const [baseKey, baseItem] = allItems[baseIndex];

      const variations = [
        " with intricate patterns",
        " in detailed style",
        " with decorative elements",
        " featuring elaborate designs",
        " with artistic flourishes",
        " in ornate style",
        " with fine details",
        " in vintage style",
      ];

      const variationIndex = (startIndex + existingCount + i) % variations.length;
      const variation = variations[variationIndex];

      const newKey = `${baseKey}_var_${page}_${i}`;
      const newItem = {
        title: `${baseItem.title} - Style ${i + 1}`,
        description: baseItem.description + variation,
      };

      pageItems.push({
        itemKey: newKey,
        item: newItem,
        page,
        originalIndex: startIndex + existingCount + i,
      });
    }
  }

  // Apply sorting
  switch (sortBy) {
    case "newest":
      // Reverse order to simulate newest first
      pageItems.reverse();
      break;
    case "az":
      // Sort alphabetically by title
      pageItems.sort((a, b) => a.item.title.localeCompare(b.item.title));
      break;
    case "popular":
    default:
      // Keep default order (popular)
      break;
  }

  return pageItems;
}
// --- generateCategoryPageItems end ---

// Global functions for pagination and sorting
window.goToPage = function (categoryKey, page, sortBy = "popular") {
  // Cancel pending loads when changing pages
  if (window.imageLoadQueue) {
    const canceledCount = window.imageLoadQueue.cancelAll();
    if (canceledCount > 0) {
      debug.log(`[Pagination] Canceled ${canceledCount} pending downloads for page change`);
    }
  }

  // Update URL to include page and sort parameters
  const newHash = `#category/${categoryKey}?page=${page}&sort=${sortBy}`;
  window.location.hash = newHash;
};

window.sortCategory = function (categoryKey, sortBy) {
  // Cancel pending loads when changing sort order
  if (window.imageLoadQueue) {
    const canceledCount = window.imageLoadQueue.cancelAll();
    if (canceledCount > 0) {
      debug.log(`[Sort Change] Canceled ${canceledCount} pending downloads for sort change`);
    }
  }

  // Get current page from URL or default to 1
  const currentPage = getCurrentPageFromHash() || 1;
  const newHash = `#category/${categoryKey}?page=${currentPage}&sort=${sortBy}`;
  window.location.hash = newHash;
};

// Helper function to extract page and sort from URL hash
function getCurrentPageFromHash() {
  const hash = window.location.hash;
  const urlParams = new URLSearchParams(hash.split("?")[1] || "");
  return parseInt(urlParams.get("page")) || 1;
}

function getCurrentSortFromHash() {
  const hash = window.location.hash;
  const urlParams = new URLSearchParams(hash.split("?")[1] || "");
  return urlParams.get("sort") || "popular";
}

// --- renderItem start ---
function renderItem(itemData, categoryKey, itemKey) {
  if (!itemData) {
    return (
      '<p class="text-center text-red-500">' +
      (window.t("item.not_found") || "Item not found.") +
      "</p>"
    );
  }

  const baseCategory = siteData.categories[categoryKey] ||
    siteData.seasonal_gallery || { title: categoryKey.replace(/_/g, " "), items: {} };
  // Archive item: previous/next and the breadcrumb follow the baked subjects
  const category = (itemData.archive && archiveCategory(categoryKey, baseCategory)) || baseCategory;

  // Stamp the item's title + description into the URL hash so the Share
  // button (which reads window.location.href) carries a self-contained
  // snapshot. This is a no-op if the hash already carries a matching
  // snapshot. We do it before rendering so the share URL is ready.
  syncItemSnapshotToHash(itemData, category);

  // Create a unique cache key for this specific item
  const itemCacheKey = `colorverse-item-cache-${categoryKey}-${itemKey}`;

  // Try to retrieve cached image generation details
  const cachedItemData = localStorage.getItem(itemCacheKey);
  let imageUrl, generationParams;

  if (cachedItemData) {
    try {
      const parsedCache = JSON.parse(cachedItemData);
      // Use cached seed and other params to regenerate the exact same image
      generationParams = {
        seed: parsedCache.seed,
        width: parsedCache.width,
        height: parsedCache.height,
        itemKey: itemKey,
      };
      imageUrl = getImageUrl(itemData.description, generationParams);
      debug.log("Using cached image generation parameters");
    } catch (e) {
      console.warn("Failed to parse cached item data:", e);
      // Fallback to default image generation
      imageUrl = getImageUrl(itemData.description, { itemKey: itemKey });
    }
  } else {
    // Generate new image with deterministic seed
    const seed = getDeterministicSeed(categoryKey, itemKey); // ✅ Consistent every visit
    generationParams = {
      itemKey: itemKey,
      seed: seed,
    };
    imageUrl = getImageUrl(itemData.description, generationParams);

    // Cache the generation parameters
    try {
      localStorage.setItem(
        itemCacheKey,
        JSON.stringify({
          seed: generationParams.seed,
          width: generationParams.width,
          height: generationParams.height,
          timestamp: Date.now(),
        })
      );
    } catch (e) {
      console.warn("Failed to cache item image details:", e);
    }
  }

  // Archive item: the image and the style select come from the same card logic
  const archiveCard = itemData.archive ? archiveCardInfo(categoryKey, itemKey) : null;
  if (archiveCard?.url) {
    imageUrl = archiveCard.url;
  }

  // Simple next/prev logic
  const itemKeys = Object.keys(category.items);
  const currentIndex = itemKeys.indexOf(itemKey);
  const prevItemKey = currentIndex > 0 ? itemKeys[currentIndex - 1] : null;
  const nextItemKey = currentIndex < itemKeys.length - 1 ? itemKeys[currentIndex + 1] : null;

  // Escape AI-generated content for safe HTML interpolation.
  const escTitle = escapeHtml(itemData.title);
  const escDesc = escapeHtml(itemData.description);
  const escCatTitle = escapeHtml(category.title);
  // For use inside single-quoted JS string literals in onclick handlers.
  const jsTitle = escapeJsAttr(itemData.title);
  // For the download attribute (filename): strip quotes/slashes too.
  const downloadSlug = escapeHtml(
    (itemData.title || itemKey)
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9_-]/gi, "_")
      .substring(0, 80)
  );

  // .item-page lets the phone CSS move the title above the image (index.html, max-width 640px)
  const html = `
        <div class="item-page">
        <nav aria-label="breadcrumb" class="mb-6 mt-2 text-sm py-2" style="color: var(--text-color);">
          <a href="#" class="hover:underline hover:text-primary-600">Home</a> &raquo;
          <a href="#category/${categoryKey}" class="hover:underline hover:text-primary-600 mx-1">${escCatTitle}</a> &raquo;
          <span class="mx-1 font-medium">${escTitle}</span>
        </nav>

        <div class="p-4 shadow-lg rounded-lg flex flex-col lg:flex-row gap-6"
            style="background-color: var(--card-bg); color: var(--card-text); border: 1px solid var(--border-color);">
            <!-- Image Area -->
            <div class="flex-grow flex justify-center items-center lg:pr-6 relative" style="border-right: 1px solid var(--border-color);">
                <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                    <div class="spinner"></div>
                </div>
                <img id="coloring-image" src="${PLACEHOLDER_IMAGE}" data-src="${imageUrl}"
                     data-prompt="${escDesc}"
                     data-width="${generationParams.width}"
                     data-height="${generationParams.height}"
                     data-seed="${generationParams.seed}"
                     ${archiveCard ? `data-archive-category="${escapeHtml(categoryKey)}" data-archive-item="${escapeHtml(itemKey)}" title="${escapeHtml(archiveCard.tag || "")}"` : ""}
                     alt="Coloring page: ${escTitle}"
                     class="max-w-full max-h-[70vh] object-contain rounded shadow relative z-10">
            </div>

            <!-- Controls & Info Area -->
            <div class="lg:w-1/4 flex flex-col gap-4 actions-panel">
                <h2 class="text-xl font-semibold pb-2 border-b" style="color: var(--text-color); border-color: var(--border-color);" id="item-actions-heading">${window.t("item.actions") || "Actions"}</h2>
                <a href="${imageUrl}" download="${categoryKey}-${itemKey}-${escapeHtml(currentColoringStyle || "classic")}-${downloadSlug}.jpg"
                   aria-label="Download image of ${escTitle}"
                   onclick="if (window.analytics &amp;&amp; window.analytics.track) { window.analytics.track('download'); }"
                   class="block w-full text-center bg-green-500 hover:bg-green-600 text-white font-bold py-2 px-4 rounded transition duration-300">
                   ${window.t("item.download") || "Download Image"}
                </a>
                <button onclick="printColoringPage('${jsTitle}')"
                        aria-label="Print ${escTitle} coloring page"
                        class="w-full bg-purple-500 hover:bg-purple-600 text-white font-bold py-2 px-4 rounded transition duration-300">
                   ${window.t("item.print") || "Print Coloring Page"}
                </button>
                <button onclick="sharePage('${jsTitle}', window.location.href)"
                        aria-label="Share ${escTitle} page"
                        class="w-full bg-blue-500 hover:bg-blue-600 text-white font-bold py-2 px-4 rounded transition duration-300">
                   ${window.t("item.share") || "Share"}
                </button>
                 <a href="#donate"
                        class="w-full text-center bg-yellow-400 hover:bg-yellow-500 text-black font-bold py-2 px-4 rounded transition duration-300">
                    ${window.t("footer.donate") || "Support Us (Donate)"}
                 </a>
                <!-- Favorite toggle. Reads initial state at render time;
                     the click handler updates localStorage, classes, and the
                     header count badge via FavoritesManager. -->
                <button id="favorite-toggle-${categoryKey}-${itemKey}"
                        onclick="window.toggleFavoriteFromItem('${escapeJsAttr(categoryKey)}', '${escapeJsAttr(itemKey)}', this)"
                        aria-pressed="${window.FavoritesManager && window.FavoritesManager.isFavorite(categoryKey, itemKey) ? "true" : "false"}"
                        aria-label="${window.FavoritesManager && window.FavoritesManager.isFavorite(categoryKey, itemKey) ? `Remove ${escTitle} from favorites` : `Add ${escTitle} to favorites`}"
                        class="favorite-toggle-btn w-full font-bold py-2 px-4 rounded transition duration-300 ${window.FavoritesManager && window.FavoritesManager.isFavorite(categoryKey, itemKey) ? "bg-pink-500 hover:bg-pink-600 text-white" : "bg-gray-200 hover:bg-gray-300 text-gray-800"}">
                    <i class="fas fa-heart mr-2" aria-hidden="true"></i><span class="fav-label">${window.FavoritesManager && window.FavoritesManager.isFavorite(categoryKey, itemKey) ? window.t("item.remove_from_favorites") || "Remove from Favorites" : window.t("item.add_to_favorites") || "Add to Favorites"}</span>
                </button>

                <h2 class="text-xl font-semibold pb-2 mt-4 border-b" style="color: var(--text-color); border-color: var(--border-color);" id="item-navigation-heading">Navigation</h2>
                 <div class="flex justify-between gap-2">
                    ${prevItemKey ? `<a href="#item/${currentColoringStyle || "classic"}/${categoryKey}/${prevItemKey}" class="flex-1 text-center font-bold py-2 px-4 rounded transition duration-300" style="background-color: #e5e7eb; color: var(--text-color); hover: opacity-90;">&laquo; ${window.t("item.nav_previous") || "Previous"}</a>` : '<div class="flex-1"></div>'}
                    ${nextItemKey ? `<a href="#item/${currentColoringStyle || "classic"}/${categoryKey}/${nextItemKey}" class="flex-1 text-center font-bold py-2 px-4 rounded transition duration-300" style="background-color: #e5e7eb; color: var(--text-color); hover: opacity-90;">${window.t("item.nav_next") || "Next"} &raquo;</a>` : '<div class="flex-1"></div>'}
                 </div>
                 <a href="#category/${categoryKey}" class="block text-center mt-2 hover:underline" style="color: var(--accent-color);">${window.t("category.back_to_home") || "Back to"} ${escCatTitle}</a>

                 <!-- Placeholder for Affiliate Links -->
                 <div class="mt-6 pt-4 border-t" style="border-color: var(--border-color);">
                     <h3 class="text-md font-semibold mb-2" style="color: var(--text-color);">${window.t("item.get_supplies") || "Get Coloring Supplies!"}</h3>
                     <a href="#" target="_blank" rel="noopener noreferrer sponsored" class="text-sm hover:underline block" style="color: var(--accent-color);">${window.t("item.shop_pencils") || "Shop Pencils on Amazon (Affiliate)"}</a>
                     <a href="#" target="_blank" rel="noopener noreferrer sponsored" class="text-sm hover:underline block" style="color: var(--accent-color);">${window.t("item.shop_markers") || "Shop Markers on Amazon (Affiliate)"}</a>
                     <p class="text-xs mt-1" style="color: var(--text-color); opacity: 0.7;">${window.t("item.amazon_affiliate") || "(As an Amazon Associate we earn from qualifying purchases)"}</p>
                 </div>
            </div>
        </div>

        <h1 class="text-3xl font-bold mt-6 mb-2" style="color: var(--text-color);">${escTitle}</h1>
        ${archiveCard ? `<div class="mb-4 max-w-xs">${archiveStyleSelectHtml(categoryKey, itemKey, archiveCard, itemData.title)}</div>` : ""}
        <p class="mb-6" style="color: var(--text-color);">${escDesc}</p>

        <!-- Placeholder for Ads -->
        <div class="mt-8 p-4 rounded-lg text-center border"
            style="background-color: var(--bg-color); color: var(--text-color); border-color: var(--border-color); opacity: 0.8;">
            ${window.t("item.advertisement_placeholder") || "Advertisement Placeholder"}
        </div>

        <!-- Suggested Palettes -->
        ${
          window.PalettesManager && window.PalettesManager.getSuggestedPalettes
            ? (() => {
                const suggestedPalettes = window.PalettesManager.getSuggestedPalettes();
                if (suggestedPalettes && suggestedPalettes.length > 0) {
                  let paletteHtml = `<div class="suggested-palettes mt-8"><h2 class="text-xl font-bold mb-4">${window.t ? window.t("item.suggested_palettes") || "Suggested Palettes" : "Suggested Palettes"}</h2><div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">`;
                  suggestedPalettes.forEach(palette => {
                    const colorSwatches = palette.colors
                      .map(c => `<div class="w-full h-8 rounded" style="background:${c}"></div>`)
                      .join("");
                    paletteHtml += `<button onclick="window.PalettesManager.openPalettesOverlay('${palette.id}')" class="palette-card block w-full text-left p-3 bg-white rounded-lg shadow hover:shadow-md transition-shadow cursor-pointer"><div class="grid grid-cols-5 gap-1 mb-2">${colorSwatches}</div><div class="text-sm font-medium text-gray-800">${escapeHtml(palette.name)}</div></button>`;
                  });
                  paletteHtml += `</div></div>`;
                  return paletteHtml;
                }
                return "";
              })()
            : ""
        }
        </div>
    `;
  return html;
}
// --- renderItem end ---

// --- Helper Functions ---

// Generate related items from the same category
// --- renderRelatedItems start ---
function renderRelatedItems(category, categoryKey, currentItemKey) {
  const allItems = Object.entries(category.items)
    .filter(([key]) => key !== currentItemKey)
    .sort(() => 0.5 - Math.random())
    .slice(0, 5);

  let html = "";

  allItems.forEach(([itemKey, item]) => {
    const thumbnailUrl = getImageUrl(item.description, {
      itemKey: itemKey,
      seed: getDeterministicSeed(categoryKey, itemKey), // ✅ Consistent
    });

    html += `
            <a href="#item/${currentColoringStyle || "classic"}/${categoryKey}/${itemKey}" class="category-card block bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-all duration-300">
                <div class="relative aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                        <div class="spinner"></div>
                    </div>
                    <img src="${PLACEHOLDER_IMAGE}" data-src="${thumbnailUrl}"
                         data-prompt="${escapeHtml(item.description)}"
                         alt="${escapeHtml(item.title)}"
                         class="w-full aspect-square object-contain relative z-10">
                </div>
                <div class="p-3">
                    <h4 class="text-sm font-medium text-gray-800 dark:text-gray-200 line-clamp-2">${escapeHtml(item.title)}</h4>
                </div>
            </a>
        `;
  });

  return html;
}
// --- renderRelatedItems end ---

// Handle image load errors globally
function setupGlobalImageErrorHandling() {
  document.addEventListener(
    "error",
    function (event) {
      const target = event.target;

      // Only handle image errors
      if (target.tagName === "IMG") {
        // Skip false positives where src is empty, missing, or resolves to the page URL
        const pageUrl = window.location.href.split("#")[0];
        const src = target.getAttribute("src");
        if (!src || !target.src || target.src === pageUrl || target.src === pageUrl + "/") {
          return;
        }
        console.error(`Failed to load image: ${target.src}`);
        target.classList.add("error");

        // Create error indicator if not inside lazy loading system or hover preview overlay
        if (!target.hasAttribute("data-src") && !target.closest("#image-preview-overlay")) {
          const wrapper = target.parentNode;
          if (wrapper) {
            wrapper.classList.add("relative");
            const errorIndicator = document.createElement("div");
            errorIndicator.className =
              "image-error-indicator absolute inset-0 flex items-center justify-center bg-red-100 bg-opacity-50";
            errorIndicator.innerHTML =
              '<i class="fas fa-exclamation-triangle text-red-500 text-2xl"></i>';
            wrapper.appendChild(errorIndicator);
          }
        }

        // Replace with error image
        target.src =
          "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZjBmMGYwIi8+PHRleHQgeD0iNTAlIiB5PSI1MCUiIGZvbnQtc2l6ZT0iMjAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGFsaWdubWVudC1iYXNlbGluZT0ibWlkZGxlIiBmb250LWZhbWlseT0ic2Fucy1zZXJpZiIgZmlsbD0iIzk5OTk5OSI+SW1hZ2UgRXJyb3I8L3RleHQ+PC9zdmc+";
      }
    },
    true
  ); // Use capture phase to catch all image errors
}

// Enhanced image loading with timeout and cancellation support.
// Retries are handled by the caller (processQueue in ImageLoadQueue)
// so timeouts can be re-enqueued instead of burning backoff delays.
async function loadImageWithRetry(imageElement, src, abortController = null) {
  // Validate input
  if (!imageElement || !src) {
    console.error("Invalid parameters for loadImageWithRetry");
    return false;
  }

  // Check if request is already aborted
  if (abortController?.signal?.aborted) {
    debug.log("Request aborted before starting:", src);
    throw new Error("AbortError");
  }

  // Add loading class to show loading state
  imageElement.classList.add("loading");
  imageElement.classList.remove("error");

  try {
    await new Promise((resolve, reject) => {
      const img = new Image();

      // Set up abort handler
      const abortHandler = () => {
        debug.log(`Image load aborted:`, src);
        reject(new Error("AbortError"));
      };

      if (abortController?.signal) {
        abortController.signal.addEventListener("abort", abortHandler);
      }

      img.onload = () => {
        if (abortController?.signal) {
          abortController.signal.removeEventListener("abort", abortHandler);
        }
        debug.log(`Image loaded successfully: ${src}`);
        resolve();
      };

      img.onerror = error => {
        if (abortController?.signal) {
          abortController.signal.removeEventListener("abort", abortHandler);
        }
        console.warn(`Image load error for ${src}:`, error);
        reject(new Error(`Image load failed: ${error?.message || "Unknown error"}`));
      };

      img.src = src;

      // 8s timeout — gives CF AI ~2-5s response + buffer, fails fast if queued server-side
      const timeoutId = setTimeout(() => {
        if (abortController?.signal) {
          abortController.signal.removeEventListener("abort", abortHandler);
        }
        console.warn(`Image load timeout for ${src}`);
        reject(new Error("Image load timeout after 8 seconds"));
      }, 8000);

      // Clear timeout on abort
      if (abortController?.signal) {
        abortController.signal.addEventListener("abort", () => {
          clearTimeout(timeoutId);
        });
      }
    });

    // Check one more time before applying the image
    if (abortController?.signal?.aborted) {
      debug.log(`Request aborted before applying image:`, src);
      throw new Error("AbortError");
    }

    // If we get here, the image loaded successfully
    imageElement.src = src;
    imageElement.classList.remove("loading", "error");

    // Hide loading indicator if it exists
    const loadingIndicator = imageElement.parentNode?.querySelector(".image-loading-indicator");
    if (loadingIndicator) {
      loadingIndicator.style.display = "none";
    }

    // Setup hover preview for successfully loaded images
    setupImageHoverPreview(imageElement);

    return true;
  } catch (error) {
    // Handle abort errors specifically
    if (error.message === "AbortError" || error.name === "AbortError") {
      debug.log(`Image load aborted for ${src}`);
      throw error; // Re-throw abort errors
    }
    // All other errors (timeout, network, 404) propagate to processQueue
    // which decides: timeout → re-enqueue, other → immediate backoff retry
    console.warn(`Image load failed for ${src}:`, error.message || error);
    throw error;
  }
}

// Toggle favorite state for the current item. Called from the favorite button
// in renderItem. Reads the item from siteData so FavoritesManager gets the
// full payload (title, description, etc.) without us having to thread it
// through the onclick string. Falls back gracefully if the manager or data
// is missing.
function toggleFavoriteFromItem(categoryKey, itemKey, btnEl) {
  const mgr = window.FavoritesManager;
  if (!mgr || typeof mgr.isFavorite !== "function") {
    if (typeof showToast === "function") {
      showToast(
        window.t ? window.t("favorite.unavailable") : "Favorites unavailable right now.",
        "error"
      );
    }
    return;
  }

  // Resolve the item payload from the in-memory site data.
  let itemData = null;
  if (categoryKey === "seasonal" && window.siteData?.seasonal_gallery?.items) {
    itemData = window.siteData.seasonal_gallery.items[itemKey];
  } else {
    itemData = window.siteData?.categories?.[categoryKey]?.items?.[itemKey];
  }
  if (!itemData) {
    if (typeof showToast === "function") {
      showToast(
        window.t ? window.t("favorite.not_found") : "Couldn't find that item to save.",
        "error"
      );
    }
    return;
  }

  // FavoritesManager expects item.key to be set; live data items don't carry it.
  const item = Object.assign({ key: itemKey }, itemData);

  // Find the image URL from the rendered <img> on the page so the favorites
  // grid can show the same thumbnail.
  const img = document.getElementById("coloring-image");
  const imageUrl = img?.src || img?.getAttribute("data-src") || "";

  const isFav = mgr.isFavorite(categoryKey, itemKey);
  if (isFav) {
    mgr.removeFavorite(categoryKey, itemKey);
  } else {
    mgr.addFavorite(categoryKey, item, imageUrl);
  }

  // Update the button's visual + label state. The manager's notifyListeners
  // path also updates the header count badge.
  if (btnEl) {
    const label = btnEl.querySelector(".fav-label");
    const itemName = itemData.title || itemKey;
    const nowFav = mgr.isFavorite(categoryKey, itemKey);
    if (nowFav) {
      btnEl.classList.remove("bg-gray-200", "hover:bg-gray-300", "text-gray-800");
      btnEl.classList.add("bg-pink-500", "hover:bg-pink-600", "text-white");
      if (label) {
        label.textContent = window.t("item.remove_from_favorites") || "Remove from Favorites";
      }
    } else {
      btnEl.classList.remove("bg-pink-500", "hover:bg-pink-600", "text-white");
      btnEl.classList.add("bg-gray-200", "hover:bg-gray-300", "text-gray-800");
      if (label) {
        label.textContent = window.t("item.add_to_favorites") || "Add to Favorites";
      }
    }
    btnEl.setAttribute("aria-pressed", nowFav ? "true" : "false");
    btnEl.setAttribute(
      "aria-label",
      nowFav ? `Remove ${itemName} from favorites` : `Add ${itemName} to favorites`
    );
  }
}

// Function to print the coloring page
function printColoringPage(title) {
  if (window.analytics && typeof window.analytics.track === "function") {
    window.analytics.track("print");
  }
  const img = document.getElementById("coloring-image");

  // Make sure the image is fully loaded
  if (img.complete && img.naturalHeight !== 0) {
    doPrint(img.src, title);
  } else {
    // If image is not loaded yet, load from data-src
    const actualSrc = img.getAttribute("data-src");
    // Show loading toast
    if (typeof showToast === "function") {
      showToast(
        window.t ? window.t("print.preparing") : "Preparing coloring page for printing...",
        "info"
      );
    }

    const tempImg = new Image();
    tempImg.onload = function () {
      doPrint(actualSrc, title);
    };
    tempImg.onerror = function () {
      if (typeof showToast === "function") {
        showToast(window.t ? window.t("print.error") : "Error preparing image for print.", "error");
      } else {
        alert(window.t ? window.t("print.error") : "Error preparing image for print.");
      }
    };
    tempImg.src = actualSrc;
  }

  function doPrint(imgSrc, pageTitle) {
    // Get the current theme
    const currentTheme = localStorage.getItem("colorverse-theme") || "light";

    // Get a sample element to extract computed CSS variables
    const sampleEl = document.createElement("div");
    sampleEl.className = `theme-${currentTheme}`;
    document.body.appendChild(sampleEl);

    // We'll provide fallback values in case the CSS variables aren't accessible
    let bgColor, textColor, cardBg;

    // Try to get CSS variables from our element, fall back to theme-specific defaults if needed
    try {
      // This may fail in some contexts, so we have fallbacks
      const computedStyle = getComputedStyle(sampleEl);
      sampleEl.remove();

      bgColor =
        currentTheme === "colorful"
          ? "linear-gradient(135deg, #fdf2f8, #e0f2fe, #ecfdf5)"
          : currentTheme === "dark"
            ? "#1a202c"
            : "#ffffff";

      textColor = currentTheme === "dark" ? "#e2e8f0" : "#333333";
      cardBg = currentTheme === "dark" ? "#2d3748" : "#ffffff";
    } catch (e) {
      console.warn("Could not access CSS variables, using fallbacks");
      // Fallback values
      bgColor =
        currentTheme === "dark"
          ? "#1a202c"
          : currentTheme === "colorful"
            ? "linear-gradient(135deg, #fdf2f8, #e0f2fe, #ecfdf5)"
            : "#ffffff";
      textColor = currentTheme === "dark" ? "#e2e8f0" : "#333333";
      cardBg = currentTheme === "dark" ? "#2d3748" : "#ffffff";
    }

    const printWindow = window.open("", "_blank");
    const escPageTitle = escapeHtml(pageTitle);
    printWindow.document.write(`
            <!DOCTYPE html>
            <html>
            <head>
                <title>ColorVerse - ${escPageTitle}</title>
                <style>
                    body {
                        margin: 0;
                        padding: 20px;
                        text-align: center;
                        font-family: Arial, sans-serif;
                        background: ${bgColor};
                        color: ${textColor};
                    }
                    h1 {
                        font-size: 24px;
                        margin-bottom: 20px;
                        color: ${textColor};
                    }
                    img {
                        max-width: 100%;
                        max-height: 90vh;
                        margin: 0 auto;
                        display: block;
                        background-color: #ffffff;
                        border-radius: 5px;
                        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
                    }
                    .footer {
                        margin-top: 20px;
                        font-size: 12px;
                        color: ${textColor};
                        opacity: 0.8;
                    }
                    .print-button {
                        padding: 10px 20px; 
                        background-color: #3182ce; 
                        color: white; 
                        border: none; 
                        border-radius: 5px; 
                        cursor: pointer; 
                        font-weight: bold; 
                        margin-top: 10px;
                    }
                    .print-button:hover {
                        background-color: #2c5282;
                    }
                    @media print {
                        .no-print {
                            display: none;
                        }
                        body {
                            padding: 0;
                            background-color: white !important;
                            color: black !important;
                        }
                        h1 {
                            margin-top: 0;
                            color: black !important;
                        }
                        img {
                            background-color: white !important;
                            padding: 0 !important;
                        }
                        .footer {
                            color: #666 !important;
                        }
                    }
                </style>
            </head>
            <body>
                <h1>${escPageTitle} - Coloring Page</h1>
                <img src="${imgSrc}" alt="${escPageTitle}">
                <div class="footer">
                    <p>Downloaded from ${window.t("app.title") || "ColorVerse"} - ${window.t("seo.main.description") || "Free Personalized Coloring Pages"}</p>
                    <p class="no-print">
                        <button onclick="window.print();" class="print-button">
                            ${window.t("homepage.print_page") || "Click to Print"}
                        </button>
                    </p>
                </div>
                <script>
                    // Auto-print when loaded
                    window.onload = function() {
                        setTimeout(function() {
                            window.print();
                        }, 500);
                    };
                </script>
            </body>
            </html>
        `);
    printWindow.document.close();
  }
}

// --- Share modal ---------------------------------------------------------------
// Per-platform share options for browsers without (or cancelled) Web Share API.
// Modal is keyboard-navigable: focus trap, Escape to close, click outside to
// close, and focus returns to the triggering Share button on close.

const SHARE_PLATFORMS = [
  {
    id: "twitter",
    label: "Twitter / X",
    icon: "fab fa-x-twitter",
    className: "bg-[#1d9bf0] hover:bg-[#0d8ae0] text-white",
    buildUrl: (title, url) =>
      `https://twitter.com/intent/tweet?url=${encodeURIComponent(url)}&text=${encodeURIComponent(title)}`,
  },
  {
    id: "pinterest",
    label: "Pinterest",
    icon: "fab fa-pinterest",
    className: "bg-[#bd081c] hover:bg-[#9a0617] text-white",
    buildUrl: (title, url) =>
      `https://pinterest.com/pin/create/button/?url=${encodeURIComponent(url)}&description=${encodeURIComponent(title)}`,
  },
  {
    id: "facebook",
    label: "Facebook",
    icon: "fab fa-facebook-f",
    className: "bg-[#1877f2] hover:bg-[#125ecb] text-white",
    buildUrl: (title, url) =>
      `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`,
  },
  {
    id: "whatsapp",
    label: "WhatsApp",
    icon: "fab fa-whatsapp",
    className: "bg-[#25d366] hover:bg-[#1ebe5a] text-white",
    buildUrl: (title, url) => `https://wa.me/?text=${encodeURIComponent(title + " " + url)}`,
  },
  {
    id: "reddit",
    label: "Reddit",
    icon: "fab fa-reddit-alien",
    className: "bg-[#ff4500] hover:bg-[#e03d00] text-white",
    buildUrl: (title, url) =>
      `https://reddit.com/submit?url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}`,
  },
  {
    id: "email",
    label: "Email",
    icon: "fas fa-envelope",
    className: "bg-gray-600 hover:bg-gray-700 text-white",
    buildUrl: (title, url) =>
      `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(url)}`,
  },
];

// Count-only analytics (no props, no platform name) — privacy contract.
function trackShare() {
  if (window.analytics && typeof window.analytics.track === "function") {
    window.analytics.track("share");
  }
}

function shareModalButtonHtml(platform, title, url) {
  const href = escapeHtml(platform.buildUrl(title, url));
  const ariaLabel = escapeHtml(`Share on ${platform.label}`);
  // Web platforms open in a new tab with noopener/noreferrer. Email uses a
  // mailto: link, which must stay in the current context (no target).
  const targetAttrs = platform.id === "email" ? "" : ' target="_blank" rel="noopener noreferrer"';
  return `<a href="${href}"${targetAttrs} class="share-platform-btn flex items-center justify-center gap-2 w-full py-3 px-4 rounded-lg font-bold transition duration-200 ${platform.className}" aria-label="${ariaLabel}"><i class="${platform.icon} text-lg" aria-hidden="true"></i>${escapeHtml(platform.label)}</a>`;
}

function openShareModal(title, url, triggerEl) {
  // Only one share modal at a time; close the previous one cleanly so its
  // document-level keydown listener is removed too.
  const existing = document.getElementById("share-modal-overlay");
  if (existing && typeof existing.__closeShareModal === "function") {
    existing.__closeShareModal();
  } else if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }

  const overlay = document.createElement("div");
  overlay.id = "share-modal-overlay";
  overlay.className =
    "fixed inset-0 z-50 flex items-center justify-center p-4 bg-black bg-opacity-50";

  const copyUrl = escapeHtml(url);
  const modalHtml = `
      <div id="share-modal" role="dialog" aria-modal="true" aria-label="${window.t("sharing.title") || "Share this page"}"
           class="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full max-w-sm p-5">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-semibold text-gray-900 dark:text-gray-100" id="share-modal-title">${window.t("sharing.title") || "Share this page"}</h3>
          <button type="button" id="share-modal-close" aria-label="Close share options"
                  class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xl leading-none px-1"
                  aria-label="${window.t("share.close_label") || "Close share options"}">
            <i class="fas fa-times" aria-hidden="true"></i>
          </button>
        </div>
        <div class="grid grid-cols-2 gap-3">
          ${SHARE_PLATFORMS.map(p => shareModalButtonHtml(p, title, url)).join("")}
          <button type="button" id="share-modal-copy" data-share-copy-url="${copyUrl}"
                  class="flex items-center justify-center gap-2 w-full py-3 px-4 rounded-lg font-bold transition duration-200 bg-blue-500 hover:bg-blue-600 text-white"
                  aria-label="Copy link to clipboard">
            <i class="fas fa-link text-lg" aria-hidden="true"></i>${window.t("sharing.copy_link") || "Copy Link"}
          </button>
        </div>
      </div>
    `;
  overlay.innerHTML = modalHtml;
  document.body.appendChild(overlay);

  const modal = document.getElementById("share-modal");
  const closeBtn = document.getElementById("share-modal-close");
  const copyBtn = document.getElementById("share-modal-copy");

  function close() {
    if (overlay.__closeShareModal) {
      overlay.__closeShareModal = null;
    }
    document.removeEventListener("keydown", onKeyDown, true);
    overlay.removeEventListener("click", onOverlayClick);
    if (overlay.parentNode) {
      overlay.parentNode.removeChild(overlay);
    }
    if (triggerEl && typeof triggerEl.focus === "function") {
      triggerEl.focus();
    }
  }

  function onOverlayClick(e) {
    // Click on the dimmed backdrop (outside the dialog content) closes the modal.
    if (e.target === overlay) {
      close();
    }
  }

  function getFocusable() {
    return modal.querySelectorAll(
      'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
    );
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "Tab") {
      return;
    }
    // Focus trap: keep Tab/Shift+Tab cycling within the modal.
    const focusable = Array.from(getFocusable());
    if (focusable.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !modal.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !modal.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }

  overlay.addEventListener("click", onOverlayClick);
  document.addEventListener("keydown", onKeyDown, true);
  overlay.__closeShareModal = close;

  // Platform buttons: navigation is native (target="_blank" + rel="noopener
  // noreferrer"), we only track the share on actual click, not modal open.
  modal.querySelectorAll(".share-platform-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      trackShare();
      close();
    });
  });

  copyBtn.addEventListener("click", () => {
    trackShare();
    const copyTarget = copyBtn.getAttribute("data-share-copy-url") || "";
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(copyTarget).then(
        () => {
          showToast(window.t ? window.t("share.copy_success") : "Link copied!", "success");
          close();
        },
        () => {
          showToast(window.t ? window.t("share.copy_error") : "Could not copy link", "error");
        }
      );
    } else {
      // Clipboard API unavailable (e.g., insecure context): fall back to a
      // read-only selection the user can copy manually.
      const helper = document.createElement("textarea");
      helper.value = copyTarget;
      helper.setAttribute("readonly", "");
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      helper.parentNode.removeChild(helper);
      if (ok) {
        showToast(window.t ? window.t("share.copy_success") : "Link copied!", "success");
        close();
      } else {
        showToast(window.t ? window.t("share.copy_error") : "Could not copy link", "error");
      }
    }
  });

  closeBtn.addEventListener("click", close);

  // Move focus into the modal (close button first so Escape always works).
  closeBtn.focus();
}

async function sharePage(title, url) {
  // Best UX on mobile: native share sheet first.
  if (navigator.share) {
    try {
      await navigator.share({
        title: `Coloring Page: ${title}`,
        text: `Check out this free coloring page: ${title}`,
        url: url,
      });
      trackShare();
      debug.log("Page shared successfully");
      return;
    } catch (err) {
      // AbortError = user dismissed the native sheet; show our own options
      // so the share intent isn't silently dropped.
      if (err && err.name === "AbortError") {
        debug.log("Native share cancelled by user; showing share modal");
      } else {
        console.error("Share failed:", err.message);
      }
    }
  }

  // Fallback (or cancelled native share): accessible per-platform modal.
  const triggerEl = document.activeElement;
  openShareModal(title, url, triggerEl);
}

function showLoading(isLoading) {
  if (isLoading) {
    bodyElement.classList.add("loading");
  } else {
    bodyElement.classList.remove("loading");
  }
}

// --- SEO: structured data + meta tags per route ---
// Defers to window.SEOManager (src/services/seoManager.js). No-op if not loaded.
// --- Admin analytics dashboard -----------------------------------------------

function renderDashboardShell(state, detail) {
  // state: "loading" | "error" | "empty" | "disabled" | "data"
  const heading = `
    <div class="mb-6">
      <h1 class="text-3xl font-bold mb-2">${window.t("static.analytics.title") || "Analytics Dashboard"}</h1>
      <p class="text-gray-600 dark:text-gray-400">
        Aggregate event counts served by the content-api worker.
      </p>
    </div>`;

  if (state === "loading") {
    return (
      heading +
      `<div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-8 text-center">
        <div class="inline-block w-8 h-8 border-4 border-primary-500 border-t-transparent rounded-full animate-spin"></div>
        <p class="mt-4 text-gray-600 dark:text-gray-400">Loading stats&hellip;</p>
      </div>`
    );
  }

  if (state === "disabled") {
    return (
      heading +
      `<div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-8 text-center">
        <p class="text-gray-700 dark:text-gray-300">Dashboard disabled.</p>
        <p class="mt-2 text-sm text-gray-500 dark:text-gray-400">
          Set <code>window._env.ANALYTICS_DASHBOARD_TOKEN</code> in index.html to enable it.
        </p>
      </div>`
    );
  }

  if (state === "error") {
    return (
      heading +
      `<div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-8 text-center">
        <p class="text-red-500">Failed to load stats.</p>
        <p class="mt-2 text-sm text-gray-500 dark:text-gray-400">${escapeHtml(detail)}</p>
      </div>`
    );
  }

  return heading;
}

function renderDashboardEventsTable(events) {
  const entries = Object.entries(events || {}).sort(
    (a, b) => (b[1] || 0) - (a[1] || 0) || (a[0] < b[0] ? -1 : 1)
  );
  const total = entries.reduce((sum, [, n]) => sum + (n || 0), 0);
  const rows = entries
    .map(
      ([name, count]) => `
        <tr class="border-b border-gray-100 dark:border-gray-700 last:border-0">
          <td class="py-2 pr-4 font-mono text-sm">${escapeHtml(name)}</td>
          <td class="py-2 text-right font-semibold tabular-nums">${escapeHtml(count)}</td>
        </tr>`
    )
    .join("");
  return `
    <div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6 mb-8">
      <h2 class="text-xl font-semibold mb-4 text-gray-900 dark:text-gray-100">${window.t("dashboard.events_by_type") || "Events by type"}</h2>
      <table class="w-full text-left">
        <thead>
          <tr class="text-sm uppercase text-gray-500 dark:text-gray-400">
            <th class="pb-2">Event</th>
            <th class="pb-2 text-right">Count</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr class="border-t-2 border-gray-200 dark:border-gray-600">
            <td class="py-2 pr-4 font-semibold">Total</td>
            <td class="py-2 text-right font-bold tabular-nums">${escapeHtml(total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>`;
}

function renderDashboardPathsTable(topPaths) {
  const rows = topPaths
    .map(
      (entry, i) => `
        <tr class="border-b border-gray-100 dark:border-gray-700 last:border-0">
          <td class="py-2 pr-4 text-gray-400 tabular-nums">${escapeHtml(i + 1)}</td>
          <td class="py-2 pr-4 font-mono text-sm break-all">${escapeHtml(entry.path)}</td>
          <td class="py-2 text-right font-semibold tabular-nums">${escapeHtml(entry.count)}</td>
        </tr>`
    )
    .join("");
  return `
    <div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6 mb-8">
      <h2 class="text-xl font-semibold mb-4 text-gray-900 dark:text-gray-100">
        Top page views <span class="text-sm font-normal text-gray-500 dark:text-gray-400">(top 20 paths)</span>
      </h2>
      <table class="w-full text-left">
        <thead>
          <tr class="text-sm uppercase text-gray-500 dark:text-gray-400">
            <th class="pb-2 w-10">#</th>
            <th class="pb-2">Path</th>
            <th class="pb-2 text-right">Views</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

/**
 * Admin-only analytics dashboard (reachable by URL, not in the main nav).
 * Reads aggregate counters from the content-api worker's /events/stats
 * endpoint using the Bearer token from window._env.ANALYTICS_DASHBOARD_TOKEN.
 */
function renderDashboard() {
  const cfg = window._env || {};
  const token = cfg.ANALYTICS_DASHBOARD_TOKEN;
  mainContent.innerHTML = renderDashboardShell("loading");
  mainContent.classList.remove("hidden");

  if (!token) {
    mainContent.innerHTML = renderDashboardShell("disabled");
    return;
  }

  const base = cfg.ANALYTICS_ENDPOINT || cfg.CONTENT_API_URL || "";
  if (!base) {
    mainContent.innerHTML = renderDashboardShell(
      "error",
      "No analytics endpoint configured (ANALYTICS_ENDPOINT / CONTENT_API_URL)."
    );
    return;
  }
  const statsUrl = base.replace(/\/+$/, "") + "/events/stats";

  fetch(statsUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  })
    .then(resp => {
      if (!resp.ok) {
        const err = new Error("HTTP " + resp.status);
        err.status = resp.status;
        throw err;
      }
      return resp.json();
    })
    .then(data => {
      const hasData =
        Object.keys(data.events || {}).length > 0 ||
        (Array.isArray(data.topPaths) && data.topPaths.length > 0);
      if (!hasData) {
        mainContent.innerHTML =
          renderDashboardShell("data") +
          `<div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-8 text-center">
            <p class="text-gray-700 dark:text-gray-300">${window.t("dashboard.no_data_yet") || "No analytics data yet."}</p>
            <p class="mt-2 text-sm text-gray-500 dark:text-gray-400">
              ${window.t("dashboard.events_waiting") || "Events will appear here once the site starts sending them to the worker."}
            </p>
          </div>`;
        return;
      }
      mainContent.innerHTML =
        renderDashboardShell("data") +
        renderDashboardEventsTable(data.events) +
        renderDashboardPathsTable(data.topPaths || []);
    })
    .catch(err => {
      const detail =
        err.status === 401
          ? "Invalid token (401). Check ANALYTICS_DASHBOARD_TOKEN."
          : err.status === 403
            ? "Stats endpoint not enabled on the server (403). Set ANALYTICS_ADMIN_TOKEN on the worker."
            : err.status === 503
              ? "Stats storage not configured on the server (503). Bind ANALYTICS_KV."
              : err.message;
      mainContent.innerHTML = renderDashboardShell("error", detail);
    });
}

function updateSEO({ type, categoryKey, category, item, itemKey, title, description } = {}) {
  const seo = window.SEOManager;
  if (!seo) {
    return;
  }

  const fullUrl = window.location.href.split("#")[0] + window.location.hash;
  let seoTitle = seo.siteName;
  let seoDescription =
    "Free personalized coloring pages for kids and adults. Download and print high-quality coloring sheets.";
  let image = null;
  const schemas = [];

  if (type === "home") {
    schemas.push(seo.generateWebsiteSchema(), seo.generateOrganizationSchema());
    if (siteData?.categories) {
      schemas.push(seo.generateCollectionSchema(siteData.categories));
    }
  } else if (type === "collection") {
    seoTitle = "All Coloring Page Categories";
    seoDescription =
      "Browse all coloring page categories on ColorVerse — animals, fantasy, mandalas, and more.";
    if (siteData?.categories) {
      schemas.push(seo.generateCollectionSchema(siteData.categories));
    }
  } else if (type === "category") {
    const cat = category || siteData?.categories?.[categoryKey];
    if (cat) {
      seoTitle = `${cat.title || categoryKey} Coloring Pages`;
      seoDescription = cat.description || seoDescription;
      schemas.push(seo.generateBreadcrumbSchema(cat.title || categoryKey));
    }
  } else if (type === "item") {
    if (item) {
      const name = item.title || item.name || "Coloring page";
      seoTitle = `${name} Coloring Page`;
      seoDescription = item.description || `Free printable ${name.toLowerCase()} coloring page.`;
      // Rebuild the same image URL the renderer uses so JSON-LD matches the <img>.
      try {
        image = getImageUrl(item.description, {
          itemKey: itemKey,
          seed: getDeterministicSeed(categoryKey, itemKey),
        });
      } catch (_) {
        image = null;
      }
      const cat = siteData?.categories?.[categoryKey];
      const catTitle = cat?.title || categoryKey;
      schemas.push(
        seo.generateColoringPageSchema(catTitle, item, image),
        seo.generateBreadcrumbSchema(catTitle, item)
      );
    }
  } else if (type === "static") {
    // title/description passed by caller (e.g. #about, #search, #favorites).
    if (title) {
      seoTitle = title;
    }
    if (description) {
      seoDescription = description;
    }
  }

  seo.updateMetaTags(seoTitle === seo.siteName ? null : seoTitle, seoDescription, image, fullUrl);
  // Inject structured data (replace any previous JSON-LD from prior route).
  if (schemas.length) {
    // Combine multiple schemas into a single @graph so injectStructuredData replaces cleanly.
    seo.injectStructuredData(
      schemas.length === 1 ? schemas[0] : { "@context": "https://schema.org", "@graph": schemas }
    );
  }
}

// --- Search Page ---

// Render the #search route. Result cards follow the same pattern as
// renderCategory: placeholder + data-src lazy loading, deterministic seed,
// and escapeHtml on all AI-generated text.
// --- renderSearchPage start ---
function renderSearchPage(query) {
  const trimmed = (query || "").trim();

  let html = `
        <nav aria-label="breadcrumb" class="flex items-center mb-6 mt-2 text-sm text-gray-600 dark:text-gray-400 py-2">
            <a href="#" class="hover:text-primary-600 transition-colors flex items-center">
                <i class="fas fa-home mr-1"></i> ${window.t("breadcrumb_home")}
            </a>
            <i class="fas fa-chevron-right mx-2 text-gray-400"></i>
            <span class="font-medium text-gray-800 dark:text-gray-200">${window.t("search.breadcrumb")}</span>
        </nav>

        <div class="bg-gradient-to-r from-primary-500 to-primary-700 rounded-xl p-6 text-white mb-8">
            <h1 class="text-3xl font-bold mb-4"><i class="fas fa-search mr-3" aria-hidden="true"></i>${window.t("search.page_h1")}</h1>
            <form id="search-form" class="flex gap-3 max-w-xl" role="search">
                <input type="search" id="search-page-input" name="q" value="${escapeHtml(query || "")}"
                    placeholder="${window.t("search.form_placeholder")}"
                    class="flex-1 rounded-lg px-4 py-2 text-gray-800 bg-white border-none focus:outline-none focus:ring-2 focus:ring-white"
                    aria-label="${window.t("search.placeholder") || "Search coloring pages"}">
                <button type="submit" class="bg-primary-700 hover:bg-primary-800 text-white font-medium px-5 py-2 rounded-lg transition-colors">
                    <i class="fas fa-search mr-2"></i>${window.t("search.form_button")}
                </button>
            </form>
        </div>
    `;

  if (!trimmed) {
    html += `
        <div class="text-center py-16">
            <i class="fas fa-search text-6xl text-gray-300 mb-4"></i>
            <h2 class="text-2xl font-semibold text-gray-600 dark:text-gray-300 mb-2">${window.t("search.searching_title")}</h2>
            <p class="text-gray-500 dark:text-gray-400 mb-6">${window.t("search.searching_desc")}</p>
            <div class="flex flex-wrap justify-center gap-2">
                ${["animals", "fantasy", "mandalas", "space", "dinosaurs", "flowers"]
                  .map(
                    term => `
                    <a href="#search?q=${encodeURIComponent(term)}" class="bg-primary-100 hover:bg-primary-200 text-primary-800 dark:bg-primary-900 dark:text-primary-100 px-4 py-2 rounded-full transition-colors">${term}</a>
                    `
                  )
                  .join("")}
            </div>
        </div>
    `;
    return html;
  }

  if (!window.SearchManager) {
    html += `
        <div class="text-center py-16">
            <h2 class="text-2xl font-semibold text-gray-600 dark:text-gray-300 mb-2">${window.t("search.unavailable_title")}</h2>
            <p class="text-gray-500 dark:text-gray-400">${window.t("search.unavailable_desc")}</p>
        </div>
    `;
    return html;
  }

  // (Re)build the index on every render so background data refreshes are
  // picked up; it is O(N) over the category map and cheap.
  let results = [];
  if (siteData && siteData.categories) {
    window.SearchManager.buildSearchIndex(siteData.categories);
    results = window.SearchManager.search(trimmed);
  }

  if (results.length === 0) {
    html += `
        <div class="text-center py-16">
            <i class="fas fa-search text-6xl text-gray-300 mb-4"></i>
            <h2 class="text-2xl font-semibold text-gray-600 dark:text-gray-300 mb-2">${window.t("search.no_results_title")}</h2>
            <p class="text-gray-500 dark:text-gray-400 mb-6">${window.t("search.no_results_desc", { query: escapeHtml(trimmed) })}</p>
            <a href="#" class="inline-block bg-primary-600 hover:bg-primary-700 text-white font-medium py-2 px-6 rounded-lg transition-colors">${window.t("search.return_home")}</a>
        </div>
    `;
    return html;
  }

  html += `
        <div class="flex justify-between items-center mb-6">
            <h2 class="text-2xl font-bold text-gray-800 dark:text-gray-100">Results for &quot;${escapeHtml(trimmed)}&quot;</h2>
            <span class="text-gray-600 dark:text-gray-400">${window.t("search.results_count", { count: results.length })}</span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
    `;

  for (const result of results) {
    const categoryKey = result.category;
    const item = result.item;
    const itemKey = item.key;
    const itemTitle = item.title || item.name || "Untitled";
    const itemDescription = item.description || "";
    const categoryTitle = result.categoryName || categoryKey;
    const thumbnailUrl = getImageUrl(itemDescription || itemTitle, {
      itemKey: itemKey,
      seed: getDeterministicSeed(categoryKey, itemKey), // ✅ Deterministic
    });
    const escItemTitle = escapeHtml(itemTitle);
    const escItemDesc = escapeHtml(itemDescription);
    const escCatTitle = escapeHtml(categoryTitle);

    html += `
            <a href="#item/${currentColoringStyle || "classic"}/${categoryKey}/${itemKey}" class="category-card block bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-all duration-300 transform hover:-translate-y-1 group">
                <div class="relative aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                        <div class="spinner"></div>
                    </div>
                    <img src="${PLACEHOLDER_IMAGE}" data-src="${thumbnailUrl}"
                         data-prompt="${escItemDesc}"
                         data-seed="${getDeterministicSeed(categoryKey, itemKey)}"
                         alt="${escItemTitle} coloring page - free printable ${escCatTitle} coloring sheet for kids"
                         class="w-full aspect-square object-contain group-hover:opacity-80 transition-opacity relative z-10">
                </div>
                <div class="p-3">
                    <span class="cv-chip inline-block max-w-full text-xs font-medium text-primary-600 bg-primary-100 px-2 py-0.5 rounded-full">${chipLabel(escCatTitle)}</span>
                    <h3 class="text-sm font-medium text-gray-800 dark:text-gray-200 mt-1 line-clamp-2">${escItemTitle}</h3>
                </div>
            </a>
        `;
  }

  html += "        </div>";

  if (results.length >= 50) {
    html += `
        <div class="text-center mt-8">
            <p class="text-gray-500 dark:text-gray-400">Showing top 50 results. Try a more specific search term for better results.</p>
        </div>
    `;
  }

  return html;
}
// --- renderSearchPage end ---

// --- Routing and Initialization ---

/**
 * Render a skeleton placeholder grid matching the destination route's grid
 * classes. Keeps layout height stable between route changes so the page
 * doesn't collapse/flicker while the real content computes. Replaced by the
 * real render inside handleRouteChange's setTimeout.
 */
function renderSkeletonGrid(hash) {
  let gridClass = "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4";
  let count = 10;
  if (hash === "#" || hash === "#/") {
    gridClass = "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6";
    count = 8;
  } else if (hash.startsWith("#search")) {
    gridClass = "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6";
    count = 8;
  } else if (hash.startsWith("#item/")) {
    // Item detail is a single column, not a grid — keep main visible height via a single placeholder
    return `<div class="max-w-4xl mx-auto px-4 py-8 animate-pulse">
      <div class="h-8 bg-gray-200 dark:bg-gray-700 rounded w-1/2 mb-4"></div>
      <div class="aspect-square bg-gray-200 dark:bg-gray-700 rounded-lg mb-6"></div>
      <div class="h-4 bg-gray-200 dark:bg-gray-700 rounded w-3/4 mb-2"></div>
      <div class="h-4 bg-gray-200 dark:bg-gray-700 rounded w-2/3"></div>
    </div>`;
  }
  const cards = Array.from(
    { length: count },
    () =>
      `<div class="bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden animate-pulse"><div class="aspect-square bg-gray-200 dark:bg-gray-700"></div><div class="p-3 space-y-2"><div class="h-3 bg-gray-200 dark:bg-gray-700 rounded w-3/4"></div></div></div>`
  ).join("");
  return `<div class="${gridClass} px-4 py-6">${cards}</div>`;
}

// --- handleRouteChange start ---
function handleRouteChange() {
  cancelImagePreview();
  showLoading(true);
  const hash = window.location.hash || "#";
  if (window.SearchManager) {
    window.SearchManager.checkUrlForSearch();
  }

  // Cancel all pending image downloads when navigation occurs
  if (window.imageLoadQueue) {
    const canceledCount = window.imageLoadQueue.cancelAll();
    if (canceledCount > 0) {
      console.log(
        `[Navigation] Canceled ${canceledCount} pending image downloads due to page change`
      );
      showToast(`Canceled ${canceledCount} pending downloads`, "info", 1500);
    }
  }

  mainContent.innerHTML = renderSkeletonGrid(hash); // Stable placeholder, replaced by real render
  mainContent.classList.remove("hidden");

  // Disconnect any existing IntersectionObserver to prevent memory leaks
  if (window.imageObserver) {
    window.imageObserver.disconnect();
  }

  // Hide all static content sections
  document.querySelectorAll('[id^="static-"]').forEach(element => {
    element.classList.add("hidden");
  });

  // Small delay to allow UI to show loading state
  setTimeout(() => {
    try {
      // One page-view per route. The analytics manager strips query params
      // and is a no-op when window._env.ENABLE_ANALYTICS is false.
      if (window.analytics && typeof window.analytics.trackPageView === "function") {
        window.analytics.trackPageView(hash);
      }
      if (hash === "#" || hash === "#/") {
        mainContent.innerHTML = renderHomepage(archiveSiteData(siteData));
        mainContent.classList.remove("hidden");
        updateSEO({ type: "home" });
        // Attach the newsletter submit listener synchronously — the render
        // above is synchronous, so the form is in the DOM right now.
        wireNewsletterForm();
      } else if (hash.startsWith("#category/")) {
        const categoryPath = hash.substring("#category/".length);
        const [categoryKey, queryString] = categoryPath.split("?");

        // Parse query parameters for page and sort
        const urlParams = new URLSearchParams(queryString || "");
        const currentPage = parseInt(urlParams.get("page")) || 1;
        const sortBy = urlParams.get("sort") || "popular";

        // Handle seasonal category specially
        if (categoryKey === "seasonal" && siteData.seasonal_gallery) {
          // Create a temporary category structure for seasonal content
          const seasonalCategory = {
            title: siteData.seasonal_gallery.title,
            description: siteData.seasonal_gallery.description,
            items: siteData.seasonal_gallery.items,
          };
          mainContent.innerHTML = renderCategory(
            archiveCategory(categoryKey, seasonalCategory) ?? seasonalCategory,
            categoryKey,
            currentPage,
            sortBy
          );
          updateSEO({ type: "category", categoryKey, category: seasonalCategory });
        } else {
          // Use progressive loading for regular categories
          renderCategoryWithProgressiveLoading(categoryKey, currentPage, sortBy);
          updateSEO({ type: "category", categoryKey, category: siteData.categories[categoryKey] });
          return; // Exit early since renderCategoryWithProgressiveLoading handles everything
        }
        mainContent.classList.remove("hidden");
      } else if (hash.startsWith("#item/")) {
        // URL format: #item/<styleKey>/<categoryKey>/<itemKey>?t=<b64>&d=<b64>&cat=<b64>
        // Legacy format: #item/<categoryKey>/<itemKey>?style=<styleKey>&...
        // Legacy URLs are normalized to the new 3-segment format below.
        const parsed = parseItemHash(hash);
        if (parsed) {
          const { styleKey, categoryKey, itemKey } = parsed;

          // Normalize legacy 2-segment URLs to the new 3-segment format
          const canonicalHash = buildItemHash(
            styleKey,
            categoryKey,
            itemKey,
            (() => {
              const path = hash.substring("#item/".length);
              const [, qs] = path.split("?");
              const p = new URLSearchParams(qs || "");
              p.delete("style"); // style is now a path segment
              return p;
            })()
          );
          if (canonicalHash !== hash) {
            history.replaceState(null, "", canonicalHash);
          }

          // Apply the style from the URL before rendering
          if (
            styleKey &&
            (COLORING_STYLES[styleKey] || styleKey === MIXED_STYLE) &&
            styleKey !== currentColoringStyle
          ) {
            currentColoringStyle = styleKey;
            imageUrlCache.clear();
            cardStyleOverrides.clear();
            const styleName = COLORING_STYLES[styleKey]?.name || "Mixed";
            showToast(`Applied shared style: ${styleName}`, "info", 2000);
            const styleSelector = document.getElementById("style-selector");
            if (styleSelector) {
              styleSelector.value = styleKey;
            }
          }

          let itemData = null;
          let categoryData = null;

          // Archive mode: an item key that is a baked subject of the category is an archive item
          const archiveBase = archiveLive()
            ? archiveCategory(
                categoryKey,
                siteData?.categories?.[categoryKey] ||
                  (categoryKey === "seasonal" ? siteData?.seasonal_gallery : null)
              )
            : null;
          const archiveItem = archiveBase?.items?.[itemKey] ?? null;

          // Check if it's a seasonal item
          if (archiveItem) {
            itemData = archiveItem;
            categoryData = archiveBase;
          } else if (categoryKey === "seasonal" && siteData?.seasonal_gallery?.items?.[itemKey]) {
            itemData = siteData.seasonal_gallery.items[itemKey];
            categoryData = {
              title: siteData.seasonal_gallery.title,
              items: siteData.seasonal_gallery.items,
            };
          } else {
            // Regular category item
            categoryData = siteData?.categories?.[categoryKey];
            itemData = categoryData?.items?.[itemKey];
          }

          // Fall back to / augment with the snapshot encoded in the URL.
          // This keeps shared links working across catalog regenerations:
          // if the item was deleted or its description changed, the
          // snapshot's title + description still drive the image.
          const snapshot = archiveItem ? null : readItemSnapshotFromHash();
          if (snapshot) {
            if (!itemData) {
              // Item no longer in the catalog — reconstruct from snapshot
              itemData = {
                title: snapshot.title || itemKey.replace(/_/g, " "),
                description: snapshot.description || snapshot.title || itemKey.replace(/_/g, " "),
              };
              // Category may also be gone — reconstruct a minimal shell
              if (!categoryData) {
                categoryData = {
                  title: snapshot.categoryTitle || categoryKey.replace(/_/g, " "),
                  items: {},
                };
              }
              showToast("Showing shared page (item not in current catalog)", "info", 3000);
            } else {
              // Item exists — prefer the snapshot's description so the
              // image matches what the sender saw, but keep the live item's
              // other fields intact.
              if (snapshot.description) {
                itemData.description = snapshot.description;
              }
              if (snapshot.title) {
                itemData.title = snapshot.title;
              }
            }
          }

          mainContent.innerHTML = renderItem(itemData, categoryKey, itemKey);
          mainContent.classList.remove("hidden");
          updateSEO({ type: "item", categoryKey, item: itemData, itemKey });
        } else {
          mainContent.innerHTML =
            '<p class="text-center text-red-500">' +
            (window.t("item.invalid_url") || "Invalid item URL.") +
            "</p>";
          mainContent.classList.remove("hidden");
          updateSEO({ type: "home" });
        }
      } else if (hash === "#about") {
        // Show static about page content
        document.getElementById("static-about").classList.remove("hidden");
        mainContent.classList.add("hidden");
        updateSEO({
          type: "static",
          title: window.t("static.about.title") || "About ColorVerse",
          description:
            window.t("static.about.description") || "About the ColorVerse project and team.",
        });
      } else if (hash === "#privacy") {
        // Show static privacy policy content
        document.getElementById("static-privacy").classList.remove("hidden");
        mainContent.classList.add("hidden");
        updateSEO({
          type: "static",
          title: window.t("static.privacy.title") || "Privacy Policy",
          description:
            window.t("static.privacy.description") ||
            "How ColorVerse handles your data and privacy.",
        });
      } else if (hash === "#terms") {
        // Show static terms of service content
        document.getElementById("static-terms").classList.remove("hidden");
        mainContent.classList.add("hidden");
        updateSEO({
          type: "static",
          title: window.t("static.terms.title") || "Terms of Service",
          description:
            window.t("static.terms.description") || "Terms of service for using ColorVerse.",
        });
      } else if (hash === "#contact") {
        // Show static contact page content
        document.getElementById("static-contact").classList.remove("hidden");
        mainContent.classList.add("hidden");
        updateSEO({
          type: "static",
          title: window.t("static.contact.title") || "Contact Us",
          description:
            window.t("static.contact.description") || "Get in touch with the ColorVerse team.",
        });
      } else if (hash === "#daily-pick") {
        // Handle Today's Special Pick page
        const dailyPickData = siteData.daily_pick || {};
        mainContent.innerHTML = renderDailyPickPage(dailyPickData);
        mainContent.classList.remove("hidden");
        updateSEO({
          type: "item",
          categoryKey: "daily-pick",
          item: dailyPickData,
          itemKey: "daily-pick",
        });
      } else if (hash === "#donate") {
        mainContent.innerHTML = `
                    <nav aria-label="breadcrumb" class="flex items-center mb-6 mt-2 text-sm py-2">
                        <a href="#" class="hover:text-primary-600 transition-colors flex items-center opacity-70">
                            <i class="fas fa-home mr-1"></i> ${window.t("breadcrumb_home") || "Home"}
                        </a>
                        <i class="fas fa-chevron-right mx-2 opacity-50"></i>
                        <span class="font-medium">${window.t("footer.donate") || "Support ColorVerse"}</span>
                    </nav>

                    <h1 class="text-3xl font-bold mb-6">${window.t("footer.donate") || "Support ColorVerse"}</h1>
                    
                    <div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6 mb-8">
                        <h2 class="text-2xl font-semibold mb-4 text-gray-900 dark:text-gray-100">${window.t("donate.why_title") || "Why Support Us?"}</h2>
                        <p class="mb-4 text-gray-700 dark:text-gray-300">${window.t("donate.body") || "ColorVerse is dedicated to making high-quality coloring pages accessible to everyone. We provide all our content for free, but maintaining and improving our platform requires resources. Your support helps us:"}</p>

                        <ul class="list-disc ml-6 mb-6 space-y-2 text-gray-700 dark:text-gray-300">
                            <li>${window.t("donate.benefits.1") || "Keep our coloring pages completely free for everyone"}</li>
                            <li>${window.t("donate.benefits.2") || "Develop new features and improve our personalization technology"}</li>
                            <li>${window.t("donate.benefits.3") || "Add more diverse categories and designs"}</li>
                            <li>${window.t("donate.benefits.4") || "Cover our server and development costs"}</li>
                            <li>${window.t("donate.benefits.5") || "Keep ads minimal and non-intrusive"}</li>
                        </ul>

                        <p class="text-gray-700 dark:text-gray-300">${window.t("donate.footnote") || "Every contribution, no matter the size, makes a difference in our ability to continue providing this creative resource."}</p>
                    </div>
                    
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-8 mb-8">
                        <div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6">
                            <h2 class="text-2xl font-semibold mb-4 flex items-center text-gray-900 dark:text-gray-100">
                                <i class="fas fa-heart text-red-500 mr-3"></i>
                                One-Time Donation
                            </h2>
                            <p class="mb-6 text-gray-700 dark:text-gray-300">Make a single contribution to support our ongoing efforts. Every donation helps!</p>
                            
                            <div class="space-y-4">
                                <button class="w-full py-3 bg-primary-100 hover:bg-primary-200 text-primary-800 font-medium rounded-lg transition-colors">$5 Donation</button>
                                <button class="w-full py-3 bg-primary-500 hover:bg-primary-600 text-white font-medium rounded-lg transition-colors">$10 Donation</button>
                                <button class="w-full py-3 bg-primary-100 hover:bg-primary-200 text-primary-800 font-medium rounded-lg transition-colors">$25 Donation</button>
                                <button class="w-full py-3 bg-primary-100 hover:bg-primary-200 text-primary-800 font-medium rounded-lg transition-colors">Custom Amount</button>
                            </div>
                            
                            <div class="mt-6 flex flex-wrap gap-3">
                                <button class="flex-1 py-2 bg-blue-500 hover:bg-blue-600 text-white font-medium rounded-lg transition-colors flex items-center justify-center">
                                    <i class="fab fa-paypal mr-2"></i> PayPal
                                </button>
                                <button class="flex-1 py-2 bg-indigo-500 hover:bg-indigo-600 text-white font-medium rounded-lg transition-colors flex items-center justify-center">
                                    <i class="fas fa-credit-card mr-2"></i> ${window.t("donate.card") || "Card"}
                                </button>
                            </div>
                        </div>
                        
                        <div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6">
                            <h2 class="text-2xl font-semibold mb-4 flex items-center text-gray-900 dark:text-gray-100">
                                <i class="fas fa-star text-yellow-500 mr-3"></i>
                                ${window.t("donate.become_patron") || "Become a Patron"}
                            </h2>
                            <p class="mb-6 text-gray-700 dark:text-gray-300">${window.t("donate.monthly_message") || "Support us monthly and receive special perks as a thank you for your ongoing support!"}</p>
                            
                            <div class="space-y-6">
                                <div class="p-4 border border-gray-200 dark:border-gray-700 rounded-lg">
                                    <h3 class="font-semibold text-lg mb-2 text-gray-900 dark:text-gray-100">Art Enthusiast - $5/month</h3>
                                    <ul class="text-sm space-y-1 mb-3 text-gray-600 dark:text-gray-400">
                                        <li>• Ad-free browsing experience</li>
                                        <li>• Special thank you in our monthly newsletter</li>
                                    </ul>
                                </div>
                                
                                <div class="p-4 border-2 border-primary-500 rounded-lg relative">
                                    <span class="absolute top-0 right-0 transform translate-x-1/3 -translate-y-1/2 bg-primary-500 text-white px-3 py-1 rounded-full text-sm font-medium">${window.t("donate.popular_badge") || "Popular"}</span>
                                    <h3 class="font-semibold text-lg mb-2 text-gray-900 dark:text-gray-100">Creative Supporter - $10/month</h3>
                                    <ul class="text-sm space-y-1 mb-3 text-gray-600 dark:text-gray-400">
                                        <li>• All Art Enthusiast benefits</li>
                                        <li>• Early access to new coloring page collections</li>
                                        <li>• Vote on upcoming coloring page themes</li>
                                    </ul>
                                </div>
                            </div>
                            
                            <a href="https://patreon.com/" target="_blank" rel="noopener noreferrer" class="mt-6 block w-full py-3 bg-orange-500 hover:bg-orange-600 text-white font-medium rounded-lg transition-colors text-center">
                                <i class="fab fa-patreon mr-2"></i> ${window.t("donate.patreon_cta") || "Join on Patreon"}
                            </a>
                        </div>
                    </div>
                    
                    <div class="accent-panel p-6 text-white mb-8">
                        <h2 class="text-2xl font-semibold mb-4">${window.t("support.other_ways") || "Other Ways to Support"}</h2>
                        <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
                            <div>
                                <div class="rounded-full bg-white bg-opacity-20 w-16 h-16 flex items-center justify-center text-3xl mb-4">
                                    <i class="fas fa-share-alt"></i>
                                </div>
                                <h3 class="text-xl font-medium mb-2">${window.t("share_modal.title") || "Share ColorVerse"}</h3>
                                <p class="text-white text-opacity-90">${window.t("support.share_desc") || "Help us grow by sharing ColorVerse with friends, family, and on social media."}</p>
                            </div>
                            
                            <div>
                                <div class="rounded-full bg-white bg-opacity-20 w-16 h-16 flex items-center justify-center text-3xl mb-4">
                                    <i class="fas fa-comment"></i>
                                </div>
                                <h3 class="text-xl font-medium mb-2">${window.t("support.feedback_title") || "Provide Feedback"}</h3>
                                <p class="text-white text-opacity-90">${window.t("support.feedback_desc") || "Your input helps us improve! Let us know what you like and how we can make ColorVerse even better."}</p>
                            </div>
                            
                            <div>
                                <div class="rounded-full bg-white bg-opacity-20 w-16 h-16 flex items-center justify-center text-3xl mb-4">
                                    <i class="fas fa-envelope"></i>
                                </div>
                                <h3 class="text-xl font-medium mb-2">${window.t("newsletter.section_title") || "Subscribe"}</h3>
                                <p class="text-white text-opacity-90">${window.t("support.newsletter_desc") || "Join our newsletter to stay updated and engaged with our growing community."}</p>
                            </div>
                        </div>
                    </div>
                    
                    <div class="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6 text-center">
                        <h2 class="text-2xl font-semibold mb-3 text-gray-900 dark:text-gray-100">${window.t("support.thank_you") || "Thank You!"}</h2>
                        <p class="mb-4 text-gray-700 dark:text-gray-300">${window.t("support.thank_you_desc") || "We're grateful for every form of support. Your contributions help us continue to provide free, high-quality coloring pages to our community."}</p>
                        <p class="text-sm text-gray-500 dark:text-gray-400">${window.t("support.not_for_profit") || "ColorVerse is not a registered non-profit organization. Donations are not tax-deductible."}</p>
                    </div>
                `;
        mainContent.classList.remove("hidden");
        updateSEO({
          type: "static",
          title: window.t("footer.donate") || "Support ColorVerse",
          description:
            window.t("footer.donate_desc") ||
            "Support ColorVerse and keep our coloring pages free for everyone.",
        });
      } else if (hash === "#all-categories") {
        // Show all categories page
        mainContent.innerHTML = renderAllCategoriesPage(archiveSiteData(siteData));
        mainContent.classList.remove("hidden");
        updateSEO({ type: "collection" });
      } else if (hash === "#favorites") {
        // My Favorites — backed by FavoritesManager (localStorage)
        if (
          window.FavoritesManager &&
          typeof window.FavoritesManager.showFavoritesView === "function"
        ) {
          window.FavoritesManager.showFavoritesView();
          mainContent.classList.remove("hidden");
        } else {
          mainContent.innerHTML =
            '<div class="text-center py-8 text-red-500"><h2>' +
            (window.t ? window.t("static.favorites.heading") : "My Favorites") +
            "</h2><p>" +
            (window.t
              ? window.t("static.favorites.description")
              : "Your saved coloring pages on ColorVerse.") +
            "</p></div>";
          mainContent.classList.remove("hidden");
        }
        updateSEO({
          type: "static",
          title: window.t("nav.favorites") || "My Favorites",
          description:
            window.t("static.favorites.description") || "Your saved coloring pages on ColorVerse.",
        });
      } else if (hash === "#dashboard") {
        // Admin-only analytics dashboard. Deliberately absent from the main
        // nav — reachable by URL and gated on a Bearer token.
        renderDashboard();
        updateSEO({
          type: "static",
          title: window.t("static.analytics.title") || "Analytics Dashboard",
          description:
            window.t("static.analytics.description") ||
            "Internal analytics dashboard for ColorVerse.",
        });
      } else if (hash === "#palettes") {
        // Palette library — open as overlay (reference only, no page nav)
        if (window.PalettesManager) {
          window.PalettesManager.openPalettesOverlay();
        }
        // Clear the hash so it doesn't re-trigger on reload
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } else if (hash.startsWith("#palette/")) {
        // Single palette detail — open overlay to that palette
        const paletteId = hash.substring("#palette/".length);
        if (window.PalettesManager) {
          window.PalettesManager.openPalettesOverlay(paletteId);
        }
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } else if (hash.startsWith("#search")) {
        // Search: #search or #search?q=term
        const searchQuery = new URLSearchParams(
          hash.substring("#search".length).replace(/^\?/, "")
        ).get("q");
        const trimmedQuery = (searchQuery || "").trim();

        mainContent.innerHTML = renderSearchPage(searchQuery || "");
        mainContent.classList.remove("hidden");

        // Attach the submit listener synchronously — the render above is
        // synchronous, so the form is in the DOM right now. (A delayed
        // attach would let an early Enter press fall through to a default
        // form submission and navigate to the no-hash URL.)
        const searchForm = document.getElementById("search-form");
        const searchInput = document.getElementById("search-page-input");
        if (searchForm && searchInput) {
          searchForm.addEventListener("submit", e => {
            e.preventDefault();
            const value = searchInput.value.trim();
            // Count-only event, fired on executed searches (form submit),
            // never on every keystroke. No props — see analytics allowlist.
            if (window.analytics && typeof window.analytics.track === "function") {
              window.analytics.track("search");
            }
            const nextHash = value ? `#search?q=${encodeURIComponent(value)}` : "#search";
            if (nextHash === hash) {
              // Use the normal route lifecycle so the replacement form is
              // wired too, even after repeated same-query submissions.
              handleRouteChange();
            } else {
              window.location.hash = nextHash;
            }
          });
        }

        updateSEO({
          type: "static",
          title: trimmedQuery
            ? `${trimmedQuery} ${window.t ? window.t("seo.search.title") : "Search Coloring Pages — ColorVerse"}`
            : window.t
              ? window.t("seo.search.title")
              : "Search Coloring Pages — ColorVerse",
          description: trimmedQuery
            ? `Free printable coloring pages matching "${trimmedQuery}". Download and print high-quality coloring sheets for kids.`
            : "Search hundreds of free printable coloring pages by name, category, or theme.",
        });
      } else {
        // Handle any other routes
        mainContent.innerHTML = `<div class="text-center py-8">
                    <h1 class="text-2xl font-semibold mb-4">${window.t ? window.t("common.page_not_found") : "Page Not Found"}</h1>
                    <p class="mb-4">${window.t ? window.t("common.page_not_found_desc") : "Sorry, the page you're looking for doesn't exist or is still under construction."}</p>
                    <a href="#" class="inline-block bg-primary-600 hover:bg-primary-700 text-white font-medium py-2 px-6 rounded-lg transition-colors">${window.t ? window.t("search.return_home") : "Return Home"}</a>
                </div>`;
        mainContent.classList.remove("hidden");
        updateSEO({
          type: "static",
          title: window.t ? window.t("common.page_not_found") : "Page Not Found",
          description: window.t
            ? window.t("seo.search.description")
            : "Search hundreds of free printable coloring pages by name, category, or theme.",
        });
      }
    } catch (error) {
      console.error("Error rendering route:", error);
      mainContent.innerHTML =
        '<p class="text-center text-red-500">An error occurred while loading this page. Please try again later.</p>';
      mainContent.classList.remove("hidden");
    } finally {
      showLoading(false);
      window.scrollTo(0, 0); // Scroll to top on page change

      // Initialize lazy loading for images
      setTimeout(() => {
        setupLazyLoading();

        // Setup hover preview for any existing loaded images that don't have it
        document.querySelectorAll("img[src]:not([data-src])").forEach(img => {
          if (img.src && img.src !== PLACEHOLDER_IMAGE && !img.hasAttribute("data-hover-setup")) {
            setupImageHoverPreview(img);
            img.setAttribute("data-hover-setup", "true");
          }
        });
      }, 100);
    }
  }, 100); // Short delay for visual feedback
}
// --- handleRouteChange end ---

// --- AI Data Generation ---

// Check if we need to refresh the cache
function shouldRefreshCache() {
  // First check if we have cached data at all
  const cachedData = localStorage.getItem(CACHE_KEY_SITE_DATA);
  if (!cachedData) {
    return true;
  }

  // Check if cached data has the expected structure with 25 categories
  try {
    const parsedData = JSON.parse(cachedData);
    const categoryCount = Object.keys(parsedData.categories || {}).length;

    // If we don't have all 25 categories, force refresh — but only if the
    // cache is also expired (handled below). A partial cache is better than
    // no cache, so we keep it as a fallback even with fewer categories.
    if (categoryCount < 25) {
      debug.log(
        `Cached data has only ${categoryCount} categories (expected 25) — will refresh in background`
      );
    }

    // Check if categories have proper item structure with title/description
    let hasProperStructure = true;
    for (const [catKey, category] of Object.entries(parsedData.categories || {})) {
      const items = Object.values(category.items || {});
      if (items.length === 0) {
        hasProperStructure = false;
        break;
      }

      // Check if first item has proper structure
      const firstItem = items[0];
      if (!firstItem || !firstItem.title || !firstItem.description) {
        debug.log(`Category ${catKey} has improper item structure, forcing refresh`);
        hasProperStructure = false;
        break;
      }
    }

    if (!hasProperStructure) {
      debug.log("Cached data has structural issues — will try worker, fall back to cache");
      // Don't force refresh — let the timestamp check decide. A partial
      // cache with some broken categories is still usable as a fallback.
    }
  } catch (e) {
    debug.log("Error parsing cached data, forcing refresh");
    return true;
  }

  // If we have good data, check timestamp
  const timestamp = localStorage.getItem(CACHE_KEY_TIMESTAMP);
  if (!timestamp) {
    return true;
  }

  const cacheTime = new Date(parseInt(timestamp));
  const now = new Date();

  // Calculate expiration time based on environment
  let refreshInterval;
  if (DEBUG_MODE) {
    // Dev mode: Refresh every 10 minutes
    refreshInterval = CACHE_DURATION.DEV_MINUTES * 60 * 1000;
    debug.log(`Dev mode: Cache refresh interval is ${CACHE_DURATION.DEV_MINUTES} minutes`);
  } else {
    // Production mode: Refresh 4 times a day (every 6 hours)
    refreshInterval = CACHE_DURATION.HOURS * 60 * 60 * 1000;
  }

  // Check if we've exceeded our refresh interval
  return now.getTime() - cacheTime.getTime() > refreshInterval;
}

async function generateSiteData() {
  debug.log("Initializing site data...");
  showLoading(true); // Ensure loading is shown during generation

  // --- Cache-first: serve from localStorage if valid (not expired) ---
  // This prevents content from changing on every reload when the cache is still fresh.
  const validCachedData = loadFromCache();
  const needsRefresh = shouldRefreshCache();

  if (validCachedData && !needsRefresh) {
    debug.log("Loading site data from cache...");
    siteData = validCachedData;

    // Load cached image URLs if available
    try {
      const cachedImageUrls = localStorage.getItem(CACHE_KEY_IMAGE_URLS);
      if (cachedImageUrls) {
        const urlMap = JSON.parse(cachedImageUrls);
        for (const [key, value] of Object.entries(urlMap)) {
          imageUrlCache.set(key, value);
        }
        debug.log(`Loaded ${imageUrlCache.size} cached image URLs`);
      }
    } catch (e) {
      console.warn("Failed to load cached image URLs:", e);
    }

    showLoading(false);
    return validCachedData;
  }

  // --- Worker-centric mode: fetch catalog from the content-api /catalog route ---
  // Only reached when cache is missing or expired. The response body is the
  // same site-data.json shape, so downstream code is unchanged. Falls back to
  // the legacy DATA_URL route on 503 / network error / empty CONTENT_API_URL.
  if (WORKER_IMAGE_MODE) {
    debug.log("[WorkerMode] Loading catalog from content-api /catalog route...");
    const catalogData = await fetchWorkerCatalog("");
    if (catalogData) {
      siteData = catalogData;
      staticImageMap = buildStaticImageMap(catalogData);
      saveToCache(catalogData);
      debug.log(
        `[WorkerMode] Loaded ${Object.keys(catalogData.categories || {}).length} categories from /catalog`
      );
      showLoading(false);
      return catalogData;
    }
    console.warn("[WorkerMode] Catalog fetch failed, falling back to legacy data route");
  }

  // --- Static mode: load pre-generated data from JSON ---
  if (STATIC_MODE) {
    debug.log("[Static] Loading pre-generated site data...");
    try {
      const response = await fetch(STATIC_DATA_URL);
      if (!response.ok) {
        throw new Error(`Failed to load ${STATIC_DATA_URL}: ${response.status}`);
      }
      const data = await response.json();
      siteData = data;
      staticImageMap = buildStaticImageMap(data);
      debug.log(
        `[Static] Loaded ${Object.keys(data.categories || {}).length} categories, ${staticImageMap.size} images`
      );
      showLoading(false);
      return data;
    } catch (err) {
      console.error("[Static] Failed to load site-data.json:", err);
      // Fall through to live generation as fallback
    }
  }

  // If we have cached data (even if stale/expired), use it as a last-resort fallback
  // before attempting fresh generation. This keeps content stable between reloads.
  if (validCachedData) {
    debug.log("Serving stale cache while refresh is needed...");
    siteData = validCachedData;
    showLoading(false);
    return validCachedData;
  }

  // If we have cached data but need a refresh, use the cached data first
  // and update in the background
  if (validCachedData && needsRefresh) {
    debug.log("Using cached data while refreshing in background...");
    siteData = validCachedData;
    showLoading(false);

    // Start a background refresh
    setTimeout(() => {
      fetchFreshData()
        .then(newData => {
          if (newData) {
            debug.log("Background refresh complete");
            siteData = newData;
            saveToCache(newData);
            // Don't force a page reload here, let natural navigation handle it
          }
        })
        .catch(err => {
          console.warn("Background refresh failed:", err);
          // Continue using the cached data
        });
    }, 100);

    return validCachedData;
  }

  debug.log("Cache invalid or not found, generating front page data first...");
  return fetchFrontPageData();
}

// Progressive loading state
const categoryLoadingState = {
  isComplete: false,
  loadedCategories: new Set(),
  loadingPromises: new Map(),
  frontPageDataOnly: false,
};

// Keep each response small enough for the content worker's 30-second deadline.
const CATEGORY_EXPANSION_SIZE = 12;
const CATEGORY_TARGET_SIZE = 160;

// Generate just the front page data (brand, seasonal, and basic category info)
async function fetchFrontPageData() {
  const currentSeason = getCurrentSeason();
  const seasonalTheme = SEASONAL_THEMES[currentSeason];

  // Define the 25 categories with just basic info for the front page
  const categoryList = [
    "animals",
    "fantasy",
    "mandalas",
    "vehicles",
    "nature",
    "food",
    "space",
    "abstract",
    "flowers",
    "ocean",
    "dinosaurs",
    "mythical",
    "birds",
    "architecture",
    "sports",
    "memes",
    "adult_zen",
    "spicy_bold",
    "children_characters",
    "vintage_retro",
    "gaming_tech",
    "holidays",
    "music_dance",
    "steampunk",
    "tribal_ethnic",
  ];

  const prompt = `
Generate front page data for 'ColorVerse', a free coloring page website.
The output MUST be a valid JSON object with this EXACT structure:
{
  "brand": {
    "name": "ColorVerse",
    "vision": "A short, inspiring vision statement for the ColorVerse brand."
  },
  "seasonal_gallery": {
    "title": "${seasonalTheme.name}",
    "subtitle": "${seasonalTheme.description}",
    "description": "${seasonalTheme.description}",
    "items": {
      "seasonal_item_1": { "title": "Unique ${currentSeason} Title 1", "description": "Detailed description for ${currentSeason} themed coloring page 1" },
      "seasonal_item_2": { "title": "Unique ${currentSeason} Title 2", "description": "Detailed description for ${currentSeason} themed coloring page 2" },
      "seasonal_item_3": { "title": "Unique ${currentSeason} Title 3", "description": "Detailed description for ${currentSeason} themed coloring page 3" },
      "seasonal_item_4": { "title": "Unique ${currentSeason} Title 4", "description": "Detailed description for ${currentSeason} themed coloring page 4" },
      "seasonal_item_5": { "title": "Unique ${currentSeason} Title 5", "description": "Detailed description for ${currentSeason} themed coloring page 5" },
      "seasonal_item_6": { "title": "Unique ${currentSeason} Title 6", "description": "Detailed description for ${currentSeason} themed coloring page 6" },
      "seasonal_item_7": { "title": "Unique ${currentSeason} Title 7", "description": "Detailed description for ${currentSeason} themed coloring page 7" },
      "seasonal_item_8": { "title": "Unique ${currentSeason} Title 8", "description": "Detailed description for ${currentSeason} themed coloring page 8" },
      "seasonal_item_9": { "title": "Unique ${currentSeason} Title 9", "description": "Detailed description for ${currentSeason} themed coloring page 9" },
      "seasonal_item_10": { "title": "Unique ${currentSeason} Title 10", "description": "Detailed description for ${currentSeason} themed coloring page 10" },
      "seasonal_item_11": { "title": "Unique ${currentSeason} Title 11", "description": "Detailed description for ${currentSeason} themed coloring page 11" },
      "seasonal_item_12": { "title": "Unique ${currentSeason} Title 12", "description": "Detailed description for ${currentSeason} themed coloring page 12" }
    }
  },
  "categories": {
    "animals": { "title": "Animal Kingdom", "description": "Discover the wonderful world of animals from cute pets to wild creatures.", "keywords": ["animals", "wildlife", "pets", "zoo", "creatures"], "items": { "sample_item": { "title": "Majestic Mountain Eagle", "description": "A detailed animal coloring page" } } },
    "fantasy": { "title": "Fantasy & Magic", "description": "Enter magical realms filled with dragons, unicorns, and mystical adventures.", "keywords": ["fantasy", "magic", "dragons", "unicorns", "mystical"], "items": { "sample_item": { "title": "Enchanted Forest Dragon", "description": "A detailed fantasy coloring page" } } },
    "mandalas": { "title": "Mandala Meditation", "description": "Find peace and focus with intricate mandala patterns for mindful coloring.", "keywords": ["mandalas", "meditation", "patterns", "zen", "mindfulness"], "items": { "sample_item": { "title": "Cosmic Flower Mandala", "description": "A detailed mandala coloring page" } } },
    "vehicles": { "title": "Vehicles & Transportation", "description": "Explore cars, trucks, planes, and all kinds of amazing vehicles.", "keywords": ["vehicles", "cars", "trucks", "planes", "transportation"], "items": { "sample_item": { "title": "Vintage Racing Speedster", "description": "A detailed vehicle coloring page" } } },
    "nature": { "title": "Nature & Landscapes", "description": "Beautiful scenes from nature including forests, mountains, and gardens.", "keywords": ["nature", "landscapes", "trees", "flowers", "outdoors"], "items": { "sample_item": { "title": "Sunset Forest Clearing", "description": "A detailed nature coloring page" } } },
    "food": { "title": "Delicious Food & Treats", "description": "Tasty treats, healthy foods, and culinary delights to color.", "keywords": ["food", "treats", "cooking", "desserts", "cuisine"], "items": { "sample_item": { "title": "Gourmet Pizza Delight", "description": "A detailed food coloring page" } } },
    "space": { "title": "Space & Astronomy", "description": "Blast off to explore planets, stars, and cosmic adventures.", "keywords": ["space", "planets", "stars", "astronomy", "rockets"], "items": { "sample_item": { "title": "Galactic Space Station", "description": "A detailed space coloring page" } } },
    "abstract": { "title": "Abstract Art", "description": "Creative abstract designs and artistic patterns for imagination.", "keywords": ["abstract", "art", "patterns", "creative", "artistic"], "items": { "sample_item": { "title": "Flowing Energy Patterns", "description": "A detailed abstract coloring page" } } },
    "flowers": { "title": "Beautiful Flowers", "description": "Gorgeous floral designs from simple blooms to elaborate bouquets.", "keywords": ["flowers", "floral", "gardens", "blooms", "botanical"], "items": { "sample_item": { "title": "Rose Garden Paradise", "description": "A detailed flower coloring page" } } },
    "ocean": { "title": "Ocean & Sea Life", "description": "Dive into underwater worlds filled with sea creatures and coral reefs.", "keywords": ["ocean", "sea", "marine", "underwater", "aquatic"], "items": { "sample_item": { "title": "Coral Reef Adventure", "description": "A detailed ocean coloring page" } } },
    "dinosaurs": { "title": "Prehistoric Dinosaurs", "description": "Travel back in time to the age of mighty dinosaurs and ancient creatures.", "keywords": ["dinosaurs", "prehistoric", "fossils", "ancient", "paleontology"], "items": { "sample_item": { "title": "T-Rex Jungle Hunter", "description": "A detailed dinosaur coloring page" } } },
    "mythical": { "title": "Mythical Creatures", "description": "Legendary beings from folklore and mythology around the world.", "keywords": ["mythical", "legends", "folklore", "creatures", "mythology"], "items": { "sample_item": { "title": "Phoenix Fire Dancer", "description": "A detailed mythical creature coloring page" } } },
    "birds": { "title": "Birds & Flight", "description": "Soar with beautiful birds from tiny hummingbirds to majestic eagles.", "keywords": ["birds", "flight", "wings", "feathers", "avian"], "items": { "sample_item": { "title": "Peacock Feather Glory", "description": "A detailed bird coloring page" } } },
    "architecture": { "title": "Buildings & Architecture", "description": "Explore amazing buildings, castles, and architectural wonders.", "keywords": ["architecture", "buildings", "castles", "monuments", "structures"], "items": { "sample_item": { "title": "Gothic Cathedral Spires", "description": "A detailed architecture coloring page" } } },
    "sports": { "title": "Sports & Recreation", "description": "Active sports, games, and recreational activities for all ages.", "keywords": ["sports", "games", "recreation", "athletics", "competition"], "items": { "sample_item": { "title": "Soccer Championship Match", "description": "A detailed sports coloring page" } } },
    "memes": { "title": "Internet Memes & Pop Culture", "description": "Fun and trendy internet memes, viral content, and pop culture references.", "keywords": ["memes", "internet", "viral", "trending", "pop culture"], "items": { "sample_item": { "title": "Viral Cat Sensation", "description": "A detailed meme coloring page" } } },
    "adult_zen": { "title": "Adult Zen & Sophistication", "description": "Complex, sophisticated designs for adult colorists seeking detailed meditation.", "keywords": ["adult", "sophisticated", "complex", "detailed", "zen"], "items": { "sample_item": { "title": "Wine Cellar Meditation", "description": "A detailed zen coloring page" } } },
    "spicy_bold": { "title": "Bold & Spicy Designs", "description": "Edgy, bold patterns with attitude - skulls, tattoo-style, and rock themes.", "keywords": ["bold", "edgy", "skulls", "tattoo", "rock"], "items": { "sample_item": { "title": "Skull Rock Anthem", "description": "A detailed bold coloring page" } } },
    "children_characters": { "title": "Cute Children's Characters", "description": "Beloved children's characters and friendly cartoon companions for young colorists.", "keywords": ["children", "characters", "cartoon", "friendly", "kids"], "items": { "sample_item": { "title": "Happy Teddy Bear Picnic", "description": "A detailed children's character coloring page" } } },
    "vintage_retro": { "title": "Vintage & Retro Vibes", "description": "Nostalgic designs from past decades with classic style and charm.", "keywords": ["vintage", "retro", "classic", "nostalgic", "antique"], "items": { "sample_item": { "title": "1950s Diner Dreams", "description": "A detailed vintage coloring page" } } },
    "gaming_tech": { "title": "Gaming & Technology", "description": "Video game characters, retro gaming, robots, and futuristic technology.", "keywords": ["gaming", "technology", "robots", "futuristic", "digital"], "items": { "sample_item": { "title": "Cyber Robot Guardian", "description": "A detailed gaming coloring page" } } },
    "holidays": { "title": "Holidays & Celebrations", "description": "Festive designs for all holidays and special celebrations year-round.", "keywords": ["holidays", "celebrations", "festive", "seasonal", "traditions"], "items": { "sample_item": { "title": "Christmas Morning Magic", "description": "A detailed holiday coloring page" } } },
    "music_dance": { "title": "Music & Dance", "description": "Musical instruments, dance poses, and rhythm-inspired artistic designs.", "keywords": ["music", "dance", "instruments", "rhythm", "performance"], "items": { "sample_item": { "title": "Jazz Orchestra Night", "description": "A detailed music coloring page" } } },
    "steampunk": { "title": "Steampunk & Victorian", "description": "Intricate steampunk machinery, Victorian elegance, and clockwork mechanisms.", "keywords": ["steampunk", "victorian", "gears", "clockwork", "mechanical"], "items": { "sample_item": { "title": "Clockwork Airship Captain", "description": "A detailed steampunk coloring page" } } },
    "tribal_ethnic": { "title": "Tribal & Cultural Patterns", "description": "Beautiful traditional patterns and designs from cultures around the world.", "keywords": ["tribal", "cultural", "traditional", "ethnic", "patterns"], "items": { "sample_item": { "title": "Aztec Sun Ceremony", "description": "A detailed tribal coloring page" } } }
  }
}

Focus on ${seasonalTheme.prompt} themes for seasonal items.
Examples: ${
    currentSeason === "spring"
      ? "cherry blossoms, Easter, baby animals, garden flowers, rain showers"
      : currentSeason === "summer"
        ? "beaches, pools, ice cream, camping, outdoor activities"
        : currentSeason === "autumn"
          ? "Halloween, harvest, falling leaves, pumpkins, cozy scenes"
          : "Christmas, snow, winter sports, hot cocoa, holiday celebrations"
  }

CRITICAL TITLE REQUIREMENTS:
- ALL seasonal item titles must be unique, creative, and evocative
- NO generic patterns like "Seasonal Item Title X" or "Sample X"
- Use descriptive adjectives + specific nouns that evoke the actual coloring page
- Each title should paint a vivid picture of what someone would color
- Make titles engaging and specific to the ${currentSeason} theme

Examples of GOOD titles for ${currentSeason}:
- "Snowflake Ballet Dancer" (winter)
- "Autumn Harvest Festival" (fall)
- "Cherry Blossom Garden" (spring)
- "Beach Sandcastle Adventure" (summer)

Examples of BAD titles (NEVER use these patterns):
- "Seasonal Item Title 1"
- "Sample ${currentSeason}"
- "Unique ${currentSeason} Title X"
- Any generic numbered pattern

Create 12 unique, engaging titles that capture the magic of ${currentSeason} coloring pages.

Output ONLY the JSON object, no explanations.`;

  try {
    debug.log("Generating front page data...");
    showToast("Loading homepage content...", "info", 3000);

    const frontPageData = await callAIAPI(prompt);

    // Mark as front page only
    categoryLoadingState.frontPageDataOnly = true;
    categoryLoadingState.isComplete = false;
    categoryLoadingState.loadedCategories.clear();

    siteData = frontPageData;
    showLoading(false);

    // Start loading full categories in background
    setTimeout(() => {
      loadCategoriesInBackground();
    }, 1000);

    return frontPageData;
  } catch (error) {
    console.error("Failed to generate front page data:", error);
    showToast("Failed to load content. Using sample data.", "error");

    const sampleData = getSampleSiteData();
    siteData = sampleData;
    showLoading(false);
    return sampleData;
  }
}

// Load individual categories in the background
async function loadCategoriesInBackground() {
  const categoryList = [
    "animals",
    "fantasy",
    "mandalas",
    "vehicles",
    "nature",
    "food",
    "space",
    "abstract",
    "flowers",
    "ocean",
    "dinosaurs",
    "mythical",
    "birds",
    "architecture",
    "sports",
    "memes",
    "adult_zen",
    "spicy_bold",
    "children_characters",
    "vintage_retro",
    "gaming_tech",
    "holidays",
    "music_dance",
    "steampunk",
    "tribal_ethnic",
  ];

  debug.log("Starting parallel category loading (concurrency: 2)...");
  showToast("Loading additional categories in parallel...", "info", 2000);

  let loadedCount = 0;
  const failedCategories = [];
  const totalCategories = categoryList.length;
  const CONCURRENCY_LIMIT = 2; // Conservative parallel loading (Q3-A)

  // Load categories in parallel batches of 2
  for (let i = 0; i < categoryList.length; i += CONCURRENCY_LIMIT) {
    const batch = categoryList.slice(i, i + CONCURRENCY_LIMIT);
    debug.log(`Loading batch ${Math.ceil(i / CONCURRENCY_LIMIT) + 1}: ${batch.join(", ")}`);

    try {
      // Load 2 categories in PARALLEL (75-80% faster!)
      await Promise.all(
        batch.map(async categoryKey => {
          try {
            await loadSingleCategory(categoryKey);
            loadedCount++;

            const progress = Math.round((loadedCount / totalCategories) * 100);
            console.log(
              `✅ ${categoryKey} loaded (${loadedCount}/${totalCategories} - ${progress}%)`
            );

            if (loadedCount % 5 === 0) {
              showToast(
                `Loaded ${loadedCount}/${totalCategories} categories (${progress}%)`,
                "info",
                2000
              );
            }
          } catch (error) {
            failedCategories.push(categoryKey);
            console.error(`❌ Failed to load ${categoryKey}:`, error);
          }
        })
      );

      // Short delay between batches (2 seconds instead of 5)
      if (i + CONCURRENCY_LIMIT < categoryList.length) {
        debug.log("Waiting 2 seconds before next batch...");
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    } catch (error) {
      console.error(`❌ Batch ${Math.ceil(i / CONCURRENCY_LIMIT) + 1} failed:`, error);

      // Slightly longer delay after batch failure
      if (i + CONCURRENCY_LIMIT < categoryList.length) {
        debug.log("Waiting 3 seconds after batch error...");
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
    }
  }

  // Mark as complete
  categoryLoadingState.isComplete = failedCategories.length === 0;
  categoryLoadingState.frontPageDataOnly = loadedCount === 0;

  if (failedCategories.length > 0) {
    showToast(
      `Loaded ${loadedCount}/${totalCategories} categories. ${failedCategories.length} failed; existing pages remain available. Open a category to retry.`,
      "warning",
      5000
    );
  } else {
    showToast("All categories loaded successfully!", "success", 3000);
  }
  return { loadedCount, totalCategories, failedCategories };
}

// Reach the full category size using bounded batches, preserving existing pages.
async function loadSingleCategory(categoryKey) {
  // Check if already loaded or loading
  if (categoryLoadingState.loadedCategories.has(categoryKey)) {
    return siteData.categories[categoryKey];
  }

  if (categoryLoadingState.loadingPromises.has(categoryKey)) {
    return categoryLoadingState.loadingPromises.get(categoryKey);
  }

  const categoryInfo = getCategoryInfo(categoryKey);
  if (!categoryInfo) {
    throw new Error(`Unknown category: ${categoryKey}`);
  }

  const existingCategory = siteData?.categories?.[categoryKey];
  const existingItems = existingCategory?.items || {};
  const loadingPromise = (async () => {
    try {
      const mergedItems = { ...existingItems };
      while (Object.keys(mergedItems).length < CATEGORY_TARGET_SIZE) {
        const batchSize = Math.min(
          CATEGORY_EXPANSION_SIZE,
          CATEGORY_TARGET_SIZE - Object.keys(mergedItems).length
        );
        const existingTitles = Object.values(mergedItems).map(item => item.title);
        const prompt = `
Generate ${batchSize} additional coloring pages for "${categoryKey}" in ColorVerse.
Output MUST be a valid JSON object with this EXACT structure:
{
  "title": "${categoryInfo.title}",
  "description": "${categoryInfo.description}",
  "keywords": ${JSON.stringify(categoryInfo.keywords)},
  "items": {
    "${categoryKey}_item_1": { "title": "Majestic Mountain Eagle", "description": "An eagle perched above a mountain valley, in black-and-white line art." }
  }
}

Create exactly ${batchSize} unique items for ${categoryKey}, keyed "${categoryKey}_item_1" through "${categoryKey}_item_${batchSize}".
Each item MUST have both "title" and "description" properties.
Keep each description under 40 words. Do not repeat these existing titles: ${JSON.stringify(existingTitles)}.

CRITICAL REQUIREMENTS FOR TITLES:
- Each title MUST be unique, creative, and specific to the actual coloring page content
- NEVER use generic words like "Sample", "Item", "Title", or category names as prefixes
- Examples of GOOD titles: "Majestic Mountain Eagle", "Enchanted Forest Dragon", "Victorian Steam Locomotive", "Delicate Rose Garden"
- Examples of BAD titles: "Sample Animal", "Item Title 1", "Steampunk Page", "Fantasy Design"
- Titles should evoke the specific subject and mood of the coloring page
- Use descriptive adjectives and specific nouns that paint a clear picture

Item descriptions MUST be detailed enough for AI image generation of black and white line art coloring pages.
Include variety in complexity levels - some simple for beginners, some complex for advanced colorists.
${categoryInfo.specialInstructions || ""}

Output ONLY the JSON object, no explanations.`;

        debug.log(`Loading category: ${categoryKey}`);
        const generated = await callAIAPI(prompt);
        const items = generated?.items;
        if (
          !items ||
          Array.isArray(items) ||
          typeof items !== "object" ||
          Object.keys(items).length !== batchSize
        ) {
          throw new Error(`Invalid ${categoryKey} expansion: expected ${batchSize} items`);
        }
        const titles = new Set(existingTitles.map(title => String(title).trim().toLowerCase()));
        for (const item of Object.values(items)) {
          if (
            !item ||
            typeof item.title !== "string" ||
            !item.title.trim() ||
            typeof item.description !== "string" ||
            !item.description.trim() ||
            titles.has(item.title.trim().toLowerCase())
          ) {
            throw new Error(`Invalid ${categoryKey} expansion: missing content or duplicate title`);
          }
          titles.add(item.title.trim().toLowerCase());
        }

        let nextIndex = 1;
        for (const item of Object.values(items)) {
          while (mergedItems[`${categoryKey}_item_${nextIndex}`]) {
            nextIndex++;
          }
          const key = `${categoryKey}_item_${nextIndex++}`;
          mergedItems[key] = { ...item, key };
        }
      }
      const categoryData = {
        ...categoryInfo,
        ...existingCategory,
        items: mergedItems,
      };
      delete categoryData.specialInstructions;
      siteData.categories[categoryKey] = categoryData;
      categoryLoadingState.loadedCategories.add(categoryKey);
      saveToCache({
        ...siteData,
        expandedCategories: [...categoryLoadingState.loadedCategories],
      });
      return categoryData;
    } catch (error) {
      console.error(`Failed to load category ${categoryKey}:`, error);
      throw error;
    } finally {
      categoryLoadingState.loadingPromises.delete(categoryKey);
    }
  })();

  categoryLoadingState.loadingPromises.set(categoryKey, loadingPromise);
  return loadingPromise;
}

// Get category information for generation
function getCategoryInfo(categoryKey) {
  const categoryMap = {
    animals: {
      title: "Animal Kingdom",
      description: "Discover the wonderful world of animals from cute pets to wild creatures.",
      keywords: ["animals", "wildlife", "pets", "zoo", "creatures"],
      specialInstructions:
        "Include domestic pets, wild animals, farm animals, zoo animals, and marine life.",
    },
    fantasy: {
      title: "Fantasy & Magic",
      description: "Enter magical realms filled with dragons, unicorns, and mystical adventures.",
      keywords: ["fantasy", "magic", "dragons", "unicorns", "mystical"],
      specialInstructions:
        "Include dragons, unicorns, fairies, wizards, magical castles, and mythical creatures.",
    },
    mandalas: {
      title: "Mandala Meditation",
      description: "Find peace and focus with intricate mandala patterns for mindful coloring.",
      keywords: ["mandalas", "meditation", "patterns", "zen", "mindfulness"],
      specialInstructions:
        "Include geometric mandalas, floral mandalas, sacred geometry, and meditation patterns.",
    },
    vehicles: {
      title: "Vehicles & Transportation",
      description: "Explore cars, trucks, planes, and all kinds of amazing vehicles.",
      keywords: ["vehicles", "cars", "trucks", "planes", "transportation"],
      specialInstructions:
        "Include cars, trucks, airplanes, boats, trains, motorcycles, and emergency vehicles.",
    },
    nature: {
      title: "Nature & Landscapes",
      description: "Beautiful scenes from nature including forests, mountains, and gardens.",
      keywords: ["nature", "landscapes", "trees", "flowers", "outdoors"],
      specialInstructions:
        "Include forests, mountains, beaches, gardens, trees, and natural landscapes.",
    },
    food: {
      title: "Delicious Food & Treats",
      description: "Tasty treats, healthy foods, and culinary delights to color.",
      keywords: ["food", "treats", "cooking", "desserts", "cuisine"],
      specialInstructions:
        "Include fruits, vegetables, desserts, cooking scenes, and international cuisine.",
    },
    space: {
      title: "Space & Astronomy",
      description: "Blast off to explore planets, stars, and cosmic adventures.",
      keywords: ["space", "planets", "stars", "astronomy", "rockets"],
      specialInstructions:
        "Include planets, rockets, astronauts, space stations, and cosmic scenes.",
    },
    abstract: {
      title: "Abstract Art",
      description: "Creative abstract designs and artistic patterns for imagination.",
      keywords: ["abstract", "art", "patterns", "creative", "artistic"],
      specialInstructions:
        "Include geometric patterns, abstract shapes, artistic designs, and creative compositions.",
    },
    flowers: {
      title: "Beautiful Flowers",
      description: "Gorgeous floral designs from simple blooms to elaborate bouquets.",
      keywords: ["flowers", "floral", "gardens", "blooms", "botanical"],
      specialInstructions:
        "Include roses, sunflowers, daisies, bouquets, and botanical illustrations.",
    },
    ocean: {
      title: "Ocean & Sea Life",
      description: "Dive into underwater worlds filled with sea creatures and coral reefs.",
      keywords: ["ocean", "sea", "marine", "underwater", "aquatic"],
      specialInstructions:
        "Include fish, dolphins, coral reefs, underwater scenes, and marine life.",
    },
    dinosaurs: {
      title: "Prehistoric Dinosaurs",
      description: "Travel back in time to the age of mighty dinosaurs and ancient creatures.",
      keywords: ["dinosaurs", "prehistoric", "fossils", "ancient", "paleontology"],
      specialInstructions:
        "Include T-Rex, Triceratops, Stegosaurus, and various dinosaur species in prehistoric settings.",
    },
    mythical: {
      title: "Mythical Creatures",
      description: "Legendary beings from folklore and mythology around the world.",
      keywords: ["mythical", "legends", "folklore", "creatures", "mythology"],
      specialInstructions:
        "Include griffins, phoenixes, centaurs, and creatures from various mythologies.",
    },
    birds: {
      title: "Birds & Flight",
      description: "Soar with beautiful birds from tiny hummingbirds to majestic eagles.",
      keywords: ["birds", "flight", "wings", "feathers", "avian"],
      specialInstructions: "Include eagles, hummingbirds, owls, peacocks, and birds in flight.",
    },
    architecture: {
      title: "Buildings & Architecture",
      description: "Explore amazing buildings, castles, and architectural wonders.",
      keywords: ["architecture", "buildings", "castles", "monuments", "structures"],
      specialInstructions:
        "Include castles, cathedrals, modern buildings, and architectural landmarks.",
    },
    sports: {
      title: "Sports & Recreation",
      description: "Active sports, games, and recreational activities for all ages.",
      keywords: ["sports", "games", "recreation", "athletics", "competition"],
      specialInstructions:
        "Include soccer, basketball, swimming, and various recreational activities.",
    },
    memes: {
      title: "Internet Memes & Pop Culture",
      description: "Fun and trendy internet memes, viral content, and pop culture references.",
      keywords: ["memes", "internet", "viral", "trending", "pop culture"],
      specialInstructions:
        "Include popular meme formats, viral animals, and internet culture references suitable for coloring.",
    },
    adult_zen: {
      title: "Adult Zen & Sophistication",
      description:
        "Complex, sophisticated designs for adult colorists seeking detailed meditation.",
      keywords: ["adult", "sophisticated", "complex", "detailed", "zen"],
      specialInstructions:
        "Include intricate patterns, wine themes, coffee art, and sophisticated motifs.",
    },
    spicy_bold: {
      title: "Bold & Spicy Designs",
      description: "Edgy, bold patterns with attitude - skulls, tattoo-style, and rock themes.",
      keywords: ["bold", "edgy", "skulls", "tattoo", "rock"],
      specialInstructions:
        "Include skull art, tattoo designs, rock band themes, and edgy patterns.",
    },
    children_characters: {
      title: "Cute Children's Characters",
      description:
        "Beloved children's characters and friendly cartoon companions for young colorists.",
      keywords: ["children", "characters", "cartoon", "friendly", "kids"],
      specialInstructions:
        "Include popular children's cartoon characters, fairy tale characters, and kid-friendly mascots.",
    },
    vintage_retro: {
      title: "Vintage & Retro Vibes",
      description: "Nostalgic designs from past decades with classic style and charm.",
      keywords: ["vintage", "retro", "classic", "nostalgic", "antique"],
      specialInstructions:
        "Include 1950s diner themes, vintage cars, retro patterns, and classic designs.",
    },
    gaming_tech: {
      title: "Gaming & Technology",
      description: "Video game characters, retro gaming, robots, and futuristic technology.",
      keywords: ["gaming", "technology", "robots", "futuristic", "digital"],
      specialInstructions: "Include game controllers, pixel art, robots, and sci-fi technology.",
    },
    holidays: {
      title: "Holidays & Celebrations",
      description: "Festive designs for all holidays and special celebrations year-round.",
      keywords: ["holidays", "celebrations", "festive", "seasonal", "traditions"],
      specialInstructions:
        "Include Christmas, Halloween, Easter, birthdays, and cultural holidays.",
    },
    music_dance: {
      title: "Music & Dance",
      description: "Musical instruments, dance poses, and rhythm-inspired artistic designs.",
      keywords: ["music", "dance", "instruments", "rhythm", "performance"],
      specialInstructions: "Include guitars, pianos, dancers, music notes, and concert scenes.",
    },
    steampunk: {
      title: "Steampunk & Victorian",
      description: "Intricate steampunk machinery, Victorian elegance, and clockwork mechanisms.",
      keywords: ["steampunk", "victorian", "gears", "clockwork", "mechanical"],
      specialInstructions:
        "Include gears, steam machines, Victorian ladies, and clockwork animals.",
    },
    tribal_ethnic: {
      title: "Tribal & Cultural Patterns",
      description: "Beautiful traditional patterns and designs from cultures around the world.",
      keywords: ["tribal", "cultural", "traditional", "ethnic", "patterns"],
      specialInstructions:
        "Include tribal masks, cultural symbols, traditional patterns, and ethnic art.",
    },
  };

  return categoryMap[categoryKey] || null;
}

// --- Multi-provider AI configuration loaded from src/modules/aiProviders.js ---

// --- renderCategoryWithProgressiveLoading start ---
async function renderCategoryWithProgressiveLoading(
  categoryKey,
  currentPage = 1,
  sortBy = "popular"
) {
  console.log(
    "Rendering category with progressive loading:",
    categoryKey,
    "Page:",
    currentPage,
    "Sort:",
    sortBy
  );

  // Cancel any pending image loads from previous category
  if (window.imageLoadQueue) {
    const canceledCount = window.imageLoadQueue.cancelAll();
    if (canceledCount > 0) {
      console.log(
        `[Category Loading] Canceled ${canceledCount} pending image downloads for new category`
      );
    }
  }

  try {
    // Show loading state first
    mainContent.innerHTML = `
            <div class="text-center py-8">
                <div class="spinner inline-block mr-2"></div>
                <span>${window.t("category.loading") || "Loading category..."}</span>
            </div>
        `;

    // Ensure category is loaded. Archive mode: a category with no bake group is hidden
    // (not loaded, not rendered); the others list their baked subjects.
    const hiddenByArchive = archiveLive() && !archiveMod.hasArchiveGroup(categoryKey);
    let categoryData = hiddenByArchive ? null : await ensureCategoryLoaded(categoryKey);
    let archiveHidden = hiddenByArchive;
    if (categoryData && archiveLive()) {
      categoryData = archiveCategory(categoryKey, categoryData);
      archiveHidden = !categoryData;
    }

    if (archiveHidden) {
      // Archive mode: a hidden category is not an error, send the visitor home
      window.location.replace("#");
      return;
    }

    if (!categoryData) {
      const t = window.t ? window.t.bind(window) : k => k;
      mainContent.innerHTML = `<div class="text-center py-8 text-red-500"><h1>${t("category.not_found_title")}</h1><p>${t("category.not_found_desc")}</p><button onclick="window.location.hash = '#'" class="mt-4 px-4 py-2 bg-primary-600 text-white rounded hover:bg-primary-700">${t("search.return_home")}</button></div>`;
      mainContent.classList.remove("hidden");
      showLoading(false);
      return;
    }

    // Use the existing renderCategory function
    const categoryHTML = renderCategory(categoryData, categoryKey, currentPage, sortBy);
    mainContent.innerHTML = categoryHTML;
    mainContent.classList.remove("hidden");

    // Initialize lazy loading for images
    setupLazyLoading();

    // Update page title
    document.title = `${categoryData.title || "Category"} - ColorVerse`;

    showLoading(false);
  } catch (error) {
    console.error("Error loading category:", error);
    const escErrorMsg = escapeHtml(error.message);
    mainContent.innerHTML = `
            <div class="text-center py-8 text-red-500">
                <h1>${window.t("common.error_loading_category") || "Error Loading Category"}</h1>
                <p>${escErrorMsg}</p>
                <button onclick="window.location.hash = '#'" class="mt-4 px-4 py-2 bg-primary-600 text-white rounded hover:bg-primary-700">
                    ${window.t("search.return_home") || "Return Home"}
                </button>
            </div>
        `;
    mainContent.classList.remove("hidden");
    showLoading(false);
  }
}
// --- renderCategoryWithProgressiveLoading end ---

// Public function to ensure a category is loaded
async function ensureCategoryLoaded(categoryKey) {
  // Worker/static catalogs are authoritative. Navigation must not start
  // client-side generation (including for an empty category shell).
  const existing = siteData?.categories?.[categoryKey];
  if (WORKER_IMAGE_MODE || STATIC_MODE) {
    return existing;
  }

  if (categoryLoadingState.loadedCategories.has(categoryKey)) {
    return siteData.categories[categoryKey];
  }

  if (categoryLoadingState.isComplete) {
    return siteData.categories[categoryKey];
  }

  // If the cached site-data already has items for this category, render
  // them immediately and add a bounded batch of new pages in the background.
  // This keeps navigation snappy when site-data.json was pre-generated.
  if (existing && existing.items && Object.keys(existing.items).length > 0) {
    debug.log(
      `Using cached ${categoryKey} (${Object.keys(existing.items).length} items), upgrading in background`
    );
    loadSingleCategory(categoryKey).catch(err => {
      console.error(`Background upgrade failed for ${categoryKey}:`, err);
      showToast(
        `Could not load additional ${categoryKey} pages. Existing pages are still available; reopen the category to retry.`,
        "warning",
        5000
      );
    });
    return existing;
  }

  // Load this specific category immediately
  debug.log(`Loading category on demand: ${categoryKey}`);
  showToast(`Loading ${categoryKey} category...`, "info", 2000);

  return await loadSingleCategory(categoryKey);
}

// Sample data for fallback when AI service is unavailable
function getSampleSiteData() {
  const currentSeason = getCurrentSeason();
  const seasonalTheme = SEASONAL_THEMES[currentSeason];

  // Create season-appropriate sample items
  const seasonalItems =
    currentSeason === "spring"
      ? {
          spring_flowers: {
            title: "Spring Flower Garden",
            description:
              "A garden bursting with tulips, daffodils, and cherry blossoms with butterflies",
          },
          easter_bunny: {
            title: "Easter Bunny",
            description: "A cute bunny with Easter eggs and spring flowers in a meadow",
          },
          baby_animals: {
            title: "Baby Farm Animals",
            description: "Adorable baby chicks, lambs, and calves in a springtime farm setting",
          },
        }
      : currentSeason === "summer"
        ? {
            beach_paradise: {
              title: "Beach Paradise",
              description:
                "A detailed beach scene with palm trees, surfboards, beach umbrellas, sandcastles, and playful dolphins jumping in the waves",
            },
            summer_camping: {
              title: "Summer Camping Adventure",
              description:
                "A cozy campsite with tents, campfire, marshmallow roasting, star-filled sky, and friendly forest animals",
            },
            ice_cream_truck: {
              title: "Ice Cream Truck Delight",
              description:
                "A colorful ice cream truck surrounded by happy children, various ice cream treats, summer treats, and park setting",
            },
          }
        : currentSeason === "autumn"
          ? {
              pumpkin_patch: {
                title: "Pumpkin Patch",
                description:
                  "A festive pumpkin patch with various sized pumpkins, autumn leaves, and harvest decorations",
              },
              halloween_scene: {
                title: "Halloween Night",
                description:
                  "A spooky but fun Halloween scene with jack-o'-lanterns, bats, and trick-or-treaters",
              },
              autumn_leaves: {
                title: "Falling Autumn Leaves",
                description:
                  "Trees with colorful falling leaves, acorns, and woodland creatures preparing for winter",
              },
            }
          : {
              winter_wonderland: {
                title: "Winter Wonderland",
                description:
                  "A magical winter scene with snow-covered trees, snowmen, and winter animals",
              },
              christmas_tree: {
                title: "Christmas Tree",
                description:
                  "A decorated Christmas tree with ornaments, presents, and holiday decorations",
              },
              hot_cocoa: {
                title: "Hot Cocoa Time",
                description:
                  "A cozy winter scene with hot cocoa, marshmallows, warm blankets, and snow outside",
              },
            };

  return {
    brand: {
      name: "ColorVerse",
      vision: "Inspiring creativity through personalized coloring pages made for everyone.",
    },
    seasonal_gallery: {
      title: seasonalTheme.name,
      subtitle: seasonalTheme.description,
      description: seasonalTheme.description,
      items: seasonalItems,
    },
    categories: {
      animals: {
        title: "Animal Kingdom",
        description: "Coloring pages featuring animals from around the world.",
        keywords: ["animals", "wildlife", "creatures", "zoo", "pets"],
        items: {
          cute_cat: {
            title: "Cute Cat",
            description: "An adorable cat with big eyes sitting curled up, clean line art style",
          },
          playful_dog: {
            title: "Playful Dog",
            description: "A happy dog with floppy ears running in a field, clean line art style",
          },
          majestic_lion: {
            title: "Majestic Lion",
            description: "A regal lion with a full mane standing on a rock, clean line art style",
          },
          graceful_deer: {
            title: "Graceful Deer",
            description: "A deer with antlers in a forest clearing, clean line art style",
          },
          fluffy_rabbit: {
            title: "Fluffy Rabbit",
            description: "A cute rabbit with long ears sitting among flowers, clean line art style",
          },
          wise_owl: {
            title: "Wise Owl",
            description:
              "A detailed owl perched on a branch with intricate feather patterns, clean line art style",
          },
          jumping_kangaroo: {
            title: "Jumping Kangaroo",
            description:
              "A kangaroo mid-jump with joey in pouch in Australian outback setting, clean line art style",
          },
          swimming_dolphin: {
            title: "Swimming Dolphin",
            description:
              "A graceful dolphin leaping through ocean waves with splashing water, clean line art style",
          },
        },
      },
      fantasy: {
        title: "Fantasy Worlds",
        description: "Magical creatures and enchanted settings for your imagination.",
        keywords: ["fantasy", "magic", "dragons", "unicorns", "fairies"],
        items: {
          mighty_dragon: {
            title: "Mighty Dragon",
            description:
              "A powerful dragon with wings soaring over mountains, clean line art style",
          },
          graceful_unicorn: {
            title: "Graceful Unicorn",
            description: "A unicorn with a spiraled horn in a magical forest, clean line art style",
          },
          fairy_queen: {
            title: "Fairy Queen",
            description:
              "A fairy with delicate wings and a crown in a flower garden, clean line art style",
          },
          castle_wizard: {
            title: "Wizard's Castle",
            description: "A mystical castle with towers and magical symbols, clean line art style",
          },
          enchanted_forest: {
            title: "Enchanted Forest",
            description:
              "A forest with glowing mushrooms and magical creatures, clean line art style",
          },
          phoenix_rising: {
            title: "Phoenix Rising",
            description:
              "A magnificent phoenix with spread wings surrounded by flames and mystical energy, clean line art style",
          },
          mermaid_palace: {
            title: "Mermaid Palace",
            description:
              "An underwater palace with mermaids, sea horses, and coral decorations, clean line art style",
          },
        },
      },
      mandalas: {
        title: "Mandalas",
        description: "Intricate circular patterns for relaxation and focus.",
        keywords: ["mandalas", "patterns", "zen", "meditation", "geometric"],
        items: {
          floral_mandala: {
            title: "Floral Mandala",
            description: "A circular pattern with intricate flower designs, clean line art style",
          },
          geometric_mandala: {
            title: "Geometric Mandala",
            description: "A symmetrical pattern with geometric shapes, clean line art style",
          },
          sacred_geometry: {
            title: "Sacred Geometry",
            description: "A mandala based on sacred geometric principles, clean line art style",
          },
          nature_mandala: {
            title: "Nature Mandala",
            description:
              "A circular design with leaves, vines, and natural elements, clean line art style",
          },
          cosmic_mandala: {
            title: "Cosmic Mandala",
            description:
              "A mandala with stars, planets, and celestial patterns, clean line art style",
          },
          butterfly_mandala: {
            title: "Butterfly Mandala",
            description:
              "A symmetrical mandala featuring butterfly wings and flight patterns, clean line art style",
          },
          ocean_mandala: {
            title: "Ocean Mandala",
            description:
              "A circular design with wave patterns, shells, and marine elements, clean line art style",
          },
        },
      },
      vehicles: {
        title: "Vehicles",
        description: "Cars, planes, boats, and other transportation for young enthusiasts.",
        keywords: ["vehicles", "cars", "trucks", "planes", "trains"],
        items: {
          race_car: {
            title: "Race Car",
            description: "A sleek racing car with aerodynamic design, clean line art style",
          },
          airplane_sky: {
            title: "Airplane in Sky",
            description: "A commercial airplane flying through clouds, clean line art style",
          },
          sailboat_ocean: {
            title: "Sailboat Ocean",
            description: "A sailboat with billowing sails on calm waters, clean line art style",
          },
          fire_truck: {
            title: "Fire Truck",
            description: "An emergency fire truck with ladder and sirens, clean line art style",
          },
          train_journey: {
            title: "Train Journey",
            description: "A locomotive with connected cars on railway tracks, clean line art style",
          },
          helicopter_rescue: {
            title: "Helicopter Rescue",
            description:
              "A rescue helicopter with spinning rotors in mountain rescue scene, clean line art style",
          },
          motorcycle_adventure: {
            title: "Motorcycle Adventure",
            description: "A detailed motorcycle on a winding mountain road, clean line art style",
          },
        },
      },
      memes: {
        title: "Internet Memes & Pop Culture",
        description: "Fun and trendy internet memes and pop culture references.",
        keywords: ["memes", "internet", "viral", "trending", "pop culture"],
        items: {
          grumpy_cat: {
            title: "Grumpy Cat",
            description:
              "A cat with an annoyed expression sitting with crossed arms, internet meme style line art",
          },
          doge_wow: {
            title: "Doge Wow",
            description:
              "A Shiba Inu dog with characteristic expression surrounded by comic text bubbles, clean line art style",
          },
          distracted_boyfriend: {
            title: "Distracted Person",
            description:
              "Three people in the classic distracted boyfriend meme pose, clean line art style",
          },
          this_is_fine: {
            title: "This Is Fine",
            description:
              "A dog sitting in a room with flames around saying this is fine, clean line art style",
          },
          success_kid: {
            title: "Success Kid",
            description:
              "A toddler with fist pumped in victory pose on beach, clean line art style",
          },
        },
      },
      adult_zen: {
        title: "Adult Zen & Sophistication",
        description:
          "Complex, sophisticated designs for adult colorists seeking detailed meditation.",
        keywords: ["adult", "sophisticated", "complex", "detailed", "zen"],
        items: {
          wine_vineyard: {
            title: "Wine Vineyard",
            description:
              "Intricate vineyard scene with wine bottles, grape vines, and wine glasses, sophisticated line art style",
          },
          coffee_culture: {
            title: "Coffee Culture",
            description:
              "Detailed coffee shop scene with espresso machines, latte art, and coffee beans, sophisticated line art style",
          },
          zen_garden: {
            title: "Zen Garden",
            description:
              "A peaceful zen garden with raked sand patterns, stones, and meditation elements, detailed line art style",
          },
          abstract_meditation: {
            title: "Abstract Meditation",
            description:
              "Complex abstract patterns designed for meditative coloring, intricate line art style",
          },
          elegant_patterns: {
            title: "Elegant Patterns",
            description:
              "Sophisticated geometric and floral patterns with fine details, complex line art style",
          },
        },
      },
      spicy_bold: {
        title: "Bold & Spicy Designs",
        description: "Edgy, bold patterns with attitude - skulls, tattoo-style, and rock themes.",
        keywords: ["bold", "edgy", "skulls", "tattoo", "rock"],
        items: {
          sugar_skull: {
            title: "Sugar Skull",
            description:
              "Ornate Day of the Dead sugar skull with intricate decorative patterns, bold line art style",
          },
          rock_guitar: {
            title: "Rock Guitar",
            description: "Electric guitar with flames and rock music symbols, edgy line art style",
          },
          tribal_dragon: {
            title: "Tribal Dragon",
            description:
              "Dragon design in tribal tattoo style with bold geometric patterns, strong line art style",
          },
          skull_roses: {
            title: "Skull and Roses",
            description:
              "Gothic skull surrounded by detailed roses and thorns, dramatic line art style",
          },
          motorcycle_skull: {
            title: "Motorcycle Skull",
            description:
              "Skull wearing motorcycle helmet with flames and bike elements, bold line art style",
          },
        },
      },
    },
  };
}
// Function to fetch fresh site data from the API (keep original for fallback)
async function fetchFreshData() {
  // Get current season for dynamic content
  const currentSeason = getCurrentSeason();
  const seasonalTheme = SEASONAL_THEMES[currentSeason];

  const prompt = `
Generate website content data for 'ColorVerse', a free coloring page website.
The output MUST be a valid JSON object adhering strictly to the following structure:
{
  "brand": {
    "name": "ColorVerse",
    "vision": "A short, inspiring vision statement for the ColorVerse brand."
  },
  "seasonal_gallery": {
    "title": "${seasonalTheme.name}",
    "subtitle": "${seasonalTheme.description}",
    "description": "${seasonalTheme.description}",
    "items": {
      "seasonal_item_1": { "title": "Seasonal Item Title 1", "description": "Detailed description for ${currentSeason} themed coloring page 1" },
      "seasonal_item_2": { "title": "Seasonal Item Title 2", "description": "Detailed description for ${currentSeason} themed coloring page 2" },
      // ... continue to 12 ${currentSeason}-themed items total
      // Focus on ${seasonalTheme.prompt} themes
      // Examples: ${
        currentSeason === "spring"
          ? "cherry blossoms, Easter, baby animals, garden flowers, rain showers"
          : currentSeason === "summer"
            ? "beaches, pools, ice cream, camping, outdoor activities"
            : currentSeason === "autumn"
              ? "Halloween, harvest, falling leaves, pumpkins, cozy scenes"
              : "Christmas, snow, winter sports, hot cocoa, holiday celebrations"
      }
      "seasonal_item_12": { "title": "Seasonal Item Title 12", "description": "Detailed description for ${currentSeason} themed coloring page 12" }
    }
  },
  "categories": {
    "animals": {
      "title": "Animal Kingdom",
      "description": "Discover the wonderful world of animals from cute pets to wild creatures.",
      "keywords": ["animals", "wildlife", "pets", "zoo", "creatures"],
      "items": {
        "animal_item_1": { "title": "Animal Item Title 1", "description": "Detailed animal coloring page description 1" },
        "animal_item_2": { "title": "Animal Item Title 2", "description": "Detailed animal coloring page description 2" },
        // ... continue to exactly 160 animal items total
        "animal_item_160": { "title": "Animal Item Title 160", "description": "Detailed animal coloring page description 160" }
      }
    },
    "fantasy": {
      "title": "Fantasy & Magic",
      "description": "Enter magical realms filled with dragons, unicorns, and mystical adventures.",
      "keywords": ["fantasy", "magic", "dragons", "unicorns", "mystical"],
      "items": {
        "fantasy_item_1": { "title": "Fantasy Item Title 1", "description": "Detailed fantasy coloring page description 1" },
        "fantasy_item_2": { "title": "Fantasy Item Title 2", "description": "Detailed fantasy coloring page description 2" },
        // ... continue to exactly 160 fantasy items total
        "fantasy_item_160": { "title": "Fantasy Item Title 160", "description": "Detailed fantasy coloring page description 160" }
      }
    },
    "mandalas": {
      "title": "Mandala Meditation",
      "description": "Find peace and focus with intricate mandala patterns for mindful coloring.",
      "keywords": ["mandalas", "meditation", "patterns", "zen", "mindfulness"],
      "items": {
        "mandala_item_1": { "title": "Mandala Item Title 1", "description": "Detailed mandala coloring page description 1" },
        "mandala_item_2": { "title": "Mandala Item Title 2", "description": "Detailed mandala coloring page description 2" },
        // ... continue to exactly 160 mandala items total
        "mandala_item_160": { "title": "Mandala Item Title 160", "description": "Detailed mandala coloring page description 160" }
      }
    },
    "vehicles": {
      "title": "Vehicles & Transportation",
      "description": "Explore cars, trucks, planes, and all kinds of amazing vehicles.",
      "keywords": ["vehicles", "cars", "trucks", "planes", "transportation"],
      "items": {
        "vehicle_item_1": { "title": "Vehicle Item Title 1", "description": "Detailed vehicle coloring page description 1" },
        "vehicle_item_2": { "title": "Vehicle Item Title 2", "description": "Detailed vehicle coloring page description 2" },
        // ... continue to exactly 160 vehicle items total
        "vehicle_item_160": { "title": "Vehicle Item Title 160", "description": "Detailed vehicle coloring page description 160" }
      }
    },
    "nature": {
      "title": "Nature & Landscapes",
      "description": "Beautiful scenes from nature including forests, mountains, and gardens.",
      "keywords": ["nature", "landscapes", "trees", "flowers", "outdoors"],
      "items": {
        "nature_item_1": { "title": "Nature Item Title 1", "description": "Detailed nature coloring page description 1" },
        "nature_item_2": { "title": "Nature Item Title 2", "description": "Detailed nature coloring page description 2" },
        // ... continue to exactly 160 nature items total
        "nature_item_160": { "title": "Nature Item Title 160", "description": "Detailed nature coloring page description 160" }
      }
    },
    "food": {
      "title": "Delicious Food & Treats",
      "description": "Tasty treats, healthy foods, and culinary delights to color.",
      "keywords": ["food", "treats", "cooking", "desserts", "cuisine"],
      "items": {
        "food_item_1": { "title": "Food Item Title 1", "description": "Detailed food coloring page description 1" },
        "food_item_2": { "title": "Food Item Title 2", "description": "Detailed food coloring page description 2" },
        // ... continue to exactly 160 food items total
        "food_item_160": { "title": "Food Item Title 160", "description": "Detailed food coloring page description 160" }
      }
    },
    "space": {
      "title": "Space & Astronomy",
      "description": "Blast off to explore planets, stars, and cosmic adventures.",
      "keywords": ["space", "planets", "stars", "astronomy", "rockets"],
      "items": {
        "space_item_1": { "title": "Space Item Title 1", "description": "Detailed space coloring page description 1" },
        "space_item_2": { "title": "Space Item Title 2", "description": "Detailed space coloring page description 2" },
        // ... continue to exactly 160 space items total
        "space_item_160": { "title": "Space Item Title 160", "description": "Detailed space coloring page description 160" }
      }
    },
    "abstract": {
      "title": "Abstract Art",
      "description": "Creative abstract designs and artistic patterns for imagination.",
      "keywords": ["abstract", "art", "patterns", "creative", "artistic"],
      "items": {
        "abstract_item_1": { "title": "Abstract Item Title 1", "description": "Detailed abstract coloring page description 1" },
        "abstract_item_2": { "title": "Abstract Item Title 2", "description": "Detailed abstract coloring page description 2" },
        // ... continue to exactly 160 abstract items total
        "abstract_item_160": { "title": "Abstract Item Title 160", "description": "Detailed abstract coloring page description 160" }
      }
    },
    "flowers": {
      "title": "Beautiful Flowers",
      "description": "Gorgeous floral designs from simple blooms to elaborate bouquets.",
      "keywords": ["flowers", "floral", "gardens", "blooms", "botanical"],
      "items": {
        "flower_item_1": { "title": "Flower Item Title 1", "description": "Detailed flower coloring page description 1" },
        "flower_item_2": { "title": "Flower Item Title 2", "description": "Detailed flower coloring page description 2" },
        // ... continue to exactly 160 flower items total
        "flower_item_160": { "title": "Flower Item Title 160", "description": "Detailed flower coloring page description 160" }
      }
    },
    "ocean": {
      "title": "Ocean & Sea Life",
      "description": "Dive into underwater worlds filled with sea creatures and coral reefs.",
      "keywords": ["ocean", "sea", "marine", "underwater", "aquatic"],
      "items": {
        "ocean_item_1": { "title": "Ocean Item Title 1", "description": "Detailed ocean coloring page description 1" },
        "ocean_item_2": { "title": "Ocean Item Title 2", "description": "Detailed ocean coloring page description 2" },
        // ... continue to exactly 160 ocean items total
        "ocean_item_160": { "title": "Ocean Item Title 160", "description": "Detailed ocean coloring page description 160" }
      }
    },
    "dinosaurs": {
      "title": "Prehistoric Dinosaurs",
      "description": "Travel back in time to the age of mighty dinosaurs and ancient creatures.",
      "keywords": ["dinosaurs", "prehistoric", "fossils", "ancient", "paleontology"],
      "items": {
        "dinosaur_item_1": { "title": "Dinosaur Item Title 1", "description": "Detailed dinosaur coloring page description 1" },
        "dinosaur_item_2": { "title": "Dinosaur Item Title 2", "description": "Detailed dinosaur coloring page description 2" },
        // ... continue to exactly 160 dinosaur items total
        "dinosaur_item_160": { "title": "Dinosaur Item Title 160", "description": "Detailed dinosaur coloring page description 160" }
      }
    },
    "mythical": {
      "title": "Mythical Creatures",
      "description": "Legendary beings from folklore and mythology around the world.",
      "keywords": ["mythical", "legends", "folklore", "creatures", "mythology"],
      "items": {
        "mythical_item_1": { "title": "Mythical Item Title 1", "description": "Detailed mythical creature coloring page description 1" },
        "mythical_item_2": { "title": "Mythical Item Title 2", "description": "Detailed mythical creature coloring page description 2" },
        // ... continue to exactly 160 mythical items total
        "mythical_item_160": { "title": "Mythical Item Title 160", "description": "Detailed mythical creature coloring page description 160" }
      }
    },
    "birds": {
      "title": "Birds & Flight",
      "description": "Soar with beautiful birds from tiny hummingbirds to majestic eagles.",
      "keywords": ["birds", "flight", "wings", "feathers", "avian"],
      "items": {
        "bird_item_1": { "title": "Bird Item Title 1", "description": "Detailed bird coloring page description 1" },
        "bird_item_2": { "title": "Bird Item Title 2", "description": "Detailed bird coloring page description 2" },
        // ... continue to exactly 160 bird items total
        "bird_item_160": { "title": "Bird Item Title 160", "description": "Detailed bird coloring page description 160" }
      }
    },
    "architecture": {
      "title": "Buildings & Architecture",
      "description": "Explore amazing buildings, castles, and architectural wonders.",
      "keywords": ["architecture", "buildings", "castles", "monuments", "structures"],
      "items": {
        "architecture_item_1": { "title": "Architecture Item Title 1", "description": "Detailed architecture coloring page description 1" },
        "architecture_item_2": { "title": "Architecture Item Title 2", "description": "Detailed architecture coloring page description 2" },
        // ... continue to exactly 160 architecture items total
        "architecture_item_160": { "title": "Architecture Item Title 160", "description": "Detailed architecture coloring page description 160" }
      }
    },
    "sports": {
      "title": "Sports & Recreation",
      "description": "Active sports, games, and recreational activities for all ages.",
      "keywords": ["sports", "games", "recreation", "athletics", "competition"],
      "items": {
        "sport_item_1": { "title": "Sport Item Title 1", "description": "Detailed sports coloring page description 1" },
        "sport_item_2": { "title": "Sport Item Title 2", "description": "Detailed sports coloring page description 2" },
        // ... continue to exactly 160 sports items total
        "sport_item_160": { "title": "Sport Item Title 160", "description": "Detailed sports coloring page description 160" }
      }
    },
    "memes": {
      "title": "Internet Memes & Pop Culture",
      "description": "Fun and trendy internet memes, viral content, and pop culture references.",
      "keywords": ["memes", "internet", "viral", "trending", "pop culture"],
      "items": {
        "meme_item_1": { "title": "Meme Item Title 1", "description": "Detailed meme/pop culture coloring page description 1" },
        "meme_item_2": { "title": "Meme Item Title 2", "description": "Detailed meme/pop culture coloring page description 2" },
        // ... continue to exactly 160 meme items total - popular meme formats, viral animals, internet culture references
        "meme_item_160": { "title": "Meme Item Title 160", "description": "Detailed meme/pop culture coloring page description 160" }
      }
    },
    "adult_zen": {
      "title": "Adult Zen & Sophistication",
      "description": "Complex, sophisticated designs for adult colorists seeking detailed meditation.",
      "keywords": ["adult", "sophisticated", "complex", "detailed", "zen"],
      "items": {
        "zen_item_1": { "title": "Zen Item Title 1", "description": "Detailed sophisticated adult coloring page description 1" },
        "zen_item_2": { "title": "Zen Item Title 2", "description": "Detailed sophisticated adult coloring page description 2" },
        // ... continue to exactly 160 zen items total - intricate patterns, wine themes, coffee art, sophisticated motifs
        "zen_item_160": { "title": "Zen Item Title 160", "description": "Detailed sophisticated adult coloring page description 160" }
      }
    },
    "spicy_bold": {
      "title": "Bold & Spicy Designs",
      "description": "Edgy, bold patterns with attitude - skulls, tattoo-style, and rock themes.",
      "keywords": ["bold", "edgy", "skulls", "tattoo", "rock"],
      "items": {
        "bold_item_1": { "title": "Bold Item Title 1", "description": "Detailed bold/edgy coloring page description 1" },
        "bold_item_2": { "title": "Bold Item Title 2", "description": "Detailed bold/edgy coloring page description 2" },
        // ... continue to exactly 160 bold items total - skull art, tattoo designs, rock band themes, edgy patterns
        "bold_item_160": { "title": "Bold Item Title 160", "description": "Detailed bold/edgy coloring page description 160" }
      }
    },
    "children_characters": {
      "title": "Cute Children's Characters",
      "description": "Beloved children's characters and friendly cartoon companions for young colorists.",
      "keywords": ["children", "characters", "cartoon", "friendly", "kids"],
      "items": {
        "character_item_1": { "title": "Character Item Title 1", "description": "Detailed children's character coloring page description 1" },
        "character_item_2": { "title": "Character Item Title 2", "description": "Detailed children's character coloring page description 2" },
        // ... continue to exactly 160 character items total - cartoon characters, fairy tale characters, kid-friendly mascots
        "character_item_160": { "title": "Character Item Title 160", "description": "Detailed children's character coloring page description 160" }
      }
    },
    "vintage_retro": {
      "title": "Vintage & Retro Vibes",
      "description": "Nostalgic designs from past decades with classic style and charm.",
      "keywords": ["vintage", "retro", "classic", "nostalgic", "antique"],
      "items": {
        "vintage_item_1": { "title": "Vintage Item Title 1", "description": "Detailed vintage/retro coloring page description 1" },
        "vintage_item_2": { "title": "Vintage Item Title 2", "description": "Detailed vintage/retro coloring page description 2" },
        // ... continue to exactly 160 vintage items total - 1950s diner themes, vintage cars, retro patterns, classic pin-ups
        "vintage_item_160": { "title": "Vintage Item Title 160", "description": "Detailed vintage/retro coloring page description 160" }
      }
    },
    "gaming_tech": {
      "title": "Gaming & Technology",
      "description": "Video game characters, retro gaming, robots, and futuristic technology.",
      "keywords": ["gaming", "technology", "robots", "futuristic", "digital"],
      "items": {
        "gaming_item_1": { "title": "Gaming Item Title 1", "description": "Detailed gaming/tech coloring page description 1" },
        "gaming_item_2": { "title": "Gaming Item Title 2", "description": "Detailed gaming/tech coloring page description 2" },
        // ... continue to exactly 160 gaming items total - game controllers, pixel art, robots, sci-fi tech
        "gaming_item_160": { "title": "Gaming Item Title 160", "description": "Detailed gaming/tech coloring page description 160" }
      }
    },
    "holidays": {
      "title": "Holidays & Celebrations",
      "description": "Festive designs for all holidays and special celebrations year-round.",
      "keywords": ["holidays", "celebrations", "festive", "seasonal", "traditions"],
      "items": {
        "holiday_item_1": { "title": "Holiday Item Title 1", "description": "Detailed holiday/celebration coloring page description 1" },
        "holiday_item_2": { "title": "Holiday Item Title 2", "description": "Detailed holiday/celebration coloring page description 2" },
        // ... continue to exactly 160 holiday items total - Christmas, Halloween, Easter, birthdays, cultural holidays
        "holiday_item_160": { "title": "Holiday Item Title 160", "description": "Detailed holiday/celebration coloring page description 160" }
      }
    },
    "music_dance": {
      "title": "Music & Dance",
      "description": "Musical instruments, dance poses, and rhythm-inspired artistic designs.",
      "keywords": ["music", "dance", "instruments", "rhythm", "performance"],
      "items": {
        "music_item_1": { "title": "Music Item Title 1", "description": "Detailed music/dance coloring page description 1" },
        "music_item_2": { "title": "Music Item Title 2", "description": "Detailed music/dance coloring page description 2" },
        // ... continue to exactly 160 music items total - guitars, pianos, dancers, music notes, concert scenes
        "music_item_160": { "title": "Music Item Title 160", "description": "Detailed music/dance coloring page description 160" }
      }
    },
    "steampunk": {
      "title": "Steampunk & Victorian",
      "description": "Intricate steampunk machinery, Victorian elegance, and clockwork mechanisms.",
      "keywords": ["steampunk", "victorian", "gears", "clockwork", "mechanical"],
      "items": {
        "steampunk_item_1": { "title": "Steampunk Item Title 1", "description": "Detailed steampunk/victorian coloring page description 1" },
        "steampunk_item_2": { "title": "Steampunk Item Title 2", "description": "Detailed steampunk/victorian coloring page description 2" },
        // ... continue to exactly 160 steampunk items total - gears, steam machines, Victorian ladies, clockwork animals
        "steampunk_item_160": { "title": "Steampunk Item Title 160", "description": "Detailed steampunk/victorian coloring page description 160" }
      }
    },
    "tribal_ethnic": {
      "title": "Tribal & Cultural Patterns",
      "description": "Beautiful traditional patterns and designs from cultures around the world.",
      "keywords": ["tribal", "cultural", "traditional", "ethnic", "patterns"],
      "items": {
        "tribal_item_1": { "title": "Tribal Item Title 1", "description": "Detailed tribal/cultural coloring page description 1" },
        "tribal_item_2": { "title": "Tribal Item Title 2", "description": "Detailed tribal/cultural coloring page description 2" },
        // ... continue to exactly 160 tribal items total - tribal masks, cultural symbols, traditional patterns, ethnic art
        "tribal_item_160": { "title": "Tribal Item Title 160", "description": "Detailed tribal/cultural coloring page description 160" }
      }
    }
  }
}

Constraints & Guidelines:
- Create exactly 25 distinct and diverse categories including unexpected themes like memes, adult sophistication, and bold designs.
- Each category must contain exactly 160 unique items.
- The seasonal_gallery should have 12 ${currentSeason}-themed items that match the current season (${seasonalTheme.name}).
- Category keys and item keys should be lowercase, descriptive, and use underscores instead of spaces.
- Each item MUST have both "title" and "description" properties with the exact structure shown above.
- Item descriptions MUST be detailed enough to serve as effective prompts for an AI image generator to create black and white line art coloring pages.
- Include variety in complexity levels - some simple for beginners, some complex for advanced colorists.
- For adult/sophisticated themes, focus on intricate patterns, wine culture, coffee art, and elegant designs rather than inappropriate content.
- For bold/spicy themes, use skull art, tattoo-inspired designs, rock music themes, and edgy patterns.
- Ensure the final output is ONLY the JSON object, with no introductory text, explanations, or markdown formatting.
`;

  const url = "https://gen.pollinations.ai/v1/chat/completions";
  const payload = {
    model: "openai-large", // Use the openai model which works with anonymous tier
    messages: [
      {
        role: "system",
        content:
          "You are an AI assistant that generates structured JSON data based on user requirements. Output ONLY the requested JSON object.",
      },
      { role: "user", content: prompt },
    ],
    response_format: { type: "json_object" }, // Request JSON output
    temperature: 0.5, // Use the same temperature as in test.html
    referrer: REFERRER_ID, // Add referrer to help with API access
  };
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  try {
    debug.log("Calling Pollinations AI with intelligent fallback system");

    // Show a toast notification about data loading
    if (typeof showToast === "function") {
      showToast("Loading fresh coloring page content...", "info", 5000);
    }

    // Use the enhanced API calling function with fallback
    const parsedData = await callAIAPI(prompt, "openai-large");

    // Basic validation (can be expanded)
    if (
      !parsedData.brand ||
      !parsedData.categories ||
      Object.keys(parsedData.categories).length === 0
    ) {
      throw new Error("Generated JSON data is missing required fields (brand/categories).");
    }

    // Validate category structure
    const categoryKeys = Object.keys(parsedData.categories);
    if (categoryKeys.length !== 25) {
      console.warn(`Expected 25 categories, but got ${categoryKeys.length}`);
      if (typeof showToast === "function") {
        showToast(
          `Expected 25 categories, but received ${categoryKeys.length}. Some categories may be missing.`,
          "warning"
        );
      }
    }

    // Validate items in each category
    let validCategories = 0;
    const totalCategories = categoryKeys.length;
    for (const [catKey, category] of Object.entries(parsedData.categories)) {
      if (category.items && Object.keys(category.items).length >= 50) {
        // At least 50 items per category (reduced from 160 for tolerance)
        validCategories++;
      } else {
        const itemCount = category.items ? Object.keys(category.items).length : 0;
        console.warn(`Category ${catKey} has insufficient items: ${itemCount}`);
        if (typeof showToast === "function") {
          showToast(
            `Category "${category.title || catKey}" has only ${itemCount} items (expected 160).`,
            "warning"
          );
        }
      }
    }

    debug.log(`Validated categories: ${validCategories}/${totalCategories}`);

    debug.log("Site data generated and parsed successfully");
    siteData = parsedData; // Store globally

    // Cache the data
    saveToCache(parsedData);

    // Show success message
    if (typeof showToast === "function") {
      showToast("Content loaded successfully!", "success");
    }

    return parsedData; // Resolve the promise
  } catch (error) {
    console.error("Error generating or parsing site data:", error);

    // Show error message to user
    if (typeof showToast === "function") {
      if (error.name === "AbortError") {
        showToast("Request timed out. Please check your connection and try again.", "error");
      } else {
        showToast("Failed to load content. Using cached data if available.", "error");
      }
    }

    // Try to load from cache as a fallback
    const cachedData = loadFromCache();
    if (cachedData) {
      debug.log("Using cached data as fallback");
      if (typeof showToast === "function") {
        showToast("Showing cached content.", "info");
      }
      siteData = cachedData;
      showLoading(false);
      return cachedData;
    }

    // If no cached data, use sample data as last resort
    debug.log("Using sample data as last resort");
    if (typeof showToast === "function") {
      showToast("Showing sample content.", "warning");
    }
    const sampleData = getSampleSiteData();
    siteData = sampleData;
    showLoading(false);
    return sampleData;
  }
}

// Make the static content functions available globally for use in links
window.printColoringPage = printColoringPage;
window.sharePage = sharePage;
window.toggleFavoriteFromItem = toggleFavoriteFromItem;

// Handle form submissions on static pages
document.addEventListener("submit", function (event) {
  // Check if this is a form in our static content
  if (event.target.closest("#static-contact")) {
    event.preventDefault();
    alert(
      "Thank you for your message! This is a demo form. In a production environment, this would submit your information to our team."
    );
  }
});

// --- syncHeaderOffset start ---
// The header is fixed and its height varies with the viewport (wrapping controls), so
// the page offset follows its measured height through the --header-h variable.
function syncHeaderOffset() {
  const header = document.querySelector("header");
  if (!header) {
    return;
  }
  const apply = () => {
    document.documentElement.style.setProperty("--header-h", `${header.offsetHeight}px`);
  };
  apply();
  window.addEventListener("resize", apply);
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(apply).observe(header);
  }
}
// --- syncHeaderOffset end ---
syncHeaderOffset();

// --- Global Event Listeners ---
window.addEventListener("hashchange", handleRouteChange);

// Cancel all pending downloads when user navigates away from the site
window.addEventListener("beforeunload", () => {
  if (window.imageLoadQueue) {
    const canceledCount = window.imageLoadQueue.cancelAll();
    if (canceledCount > 0) {
      debug.log(`[Page Unload] Canceled ${canceledCount} pending downloads before page unload`);
    }
  }
});

// --- Theme Initialization and Event Listeners ---
function initThemeHandlers() {
  // Set up theme switcher buttons
  const lightThemeBtn = document.getElementById("theme-light");
  const darkThemeBtn = document.getElementById("theme-dark");
  const colorfulThemeBtn = document.getElementById("theme-colorful");

  // Apply saved theme from localStorage or use default
  const savedTheme = localStorage.getItem("colorverse-theme") || "light";
  applyTheme(savedTheme);

  // Apply dark mode to body background immediately
  if (savedTheme === "dark") {
    document.body.style.backgroundColor = "#121826";
  } else if (savedTheme === "colorful") {
    document.body.style.backgroundColor = "#f0f9ff";
  }

  if (lightThemeBtn && darkThemeBtn && colorfulThemeBtn) {
    lightThemeBtn.addEventListener("click", () => applyTheme("light"));
    darkThemeBtn.addEventListener("click", () => applyTheme("dark"));
    colorfulThemeBtn.addEventListener("click", () => applyTheme("colorful"));
  }
}

// --- Style Selector Initialization ---
// --- initStyleSelector start ---
function initStyleSelector() {
  const styleSelector = document.getElementById("style-selector");

  if (styleSelector) {
    // Clear existing options
    styleSelector.innerHTML = "";

    // Mixed is the default: each item gets its own style
    const mixedOption = document.createElement("option");
    mixedOption.value = MIXED_STYLE;
    mixedOption.textContent = "Mixed";
    mixedOption.className = "text-gray-800";
    styleSelector.appendChild(mixedOption);

    // Dynamically populate options from COLORING_STYLES (aliases and paid-only styles stay hidden)
    Object.entries(COLORING_STYLES).forEach(([key, style]) => {
      if (style.alias || style.paid) {
        return;
      }
      const option = document.createElement("option");
      option.value = key;
      option.textContent = style.name;
      option.className = "text-gray-800";
      styleSelector.appendChild(option);
    });

    // Load saved style from localStorage or use default
    const savedStyle = resolveStyleKey(localStorage.getItem("colorverse-style") ?? MIXED_STYLE);
    currentColoringStyle = savedStyle;
    styleSelector.value = savedStyle;

    // Add change event listener
    styleSelector.addEventListener("change", event => {
      const newStyle = event.target.value;
      debug.log(`Style selector changed to: "${newStyle}"`);

      // Save to localStorage
      localStorage.setItem("colorverse-style", newStyle);

      // Apply the new style
      changeColoringStyle(newStyle);
    });

    console.log(
      `Style selector initialized with ${Object.keys(COLORING_STYLES).length} styles, current: "${currentColoringStyle}"`
    );
  } else {
    console.warn("Style selector element not found");
  }
}
// --- initStyleSelector end ---

// Load cached image URLs on startup
function loadCachedImageUrls() {
  try {
    const cachedImageUrls = localStorage.getItem(CACHE_KEY_IMAGE_URLS);
    if (cachedImageUrls) {
      const urlMap = JSON.parse(cachedImageUrls);
      for (const [key, value] of Object.entries(urlMap)) {
        imageUrlCache.set(key, value);
      }
      debug.log(`Loaded ${imageUrlCache.size} cached image URLs`);
      return true;
    }
  } catch (e) {
    console.warn("Failed to load cached image URLs:", e);
  }
  return false;
}

// --- Initialization ---
// --- initApp start ---
document.addEventListener("DOMContentLoaded", async () => {
  try {
    debug.log("Initializing ColorVerse app...");

    // Initialize i18n BEFORE any rendering so window.t() resolves keys
    // instead of returning the raw key string. Without this, renderHomepage
    // runs before i18next initializes and emits literal "homepage.featured"
    // etc. as visible text.
    if (typeof window !== "undefined" && window.cvI18n && window.cvI18n.initI18n) {
      try {
        await window.cvI18n.initI18n();
      } catch (e) {
        console.warn("i18n init failed, falling back to keys:", e);
      }
    }

    // Pre-load cached image URLs to speed up initial render
    loadCachedImageUrls();

    // Initialize theme handlers first
    initThemeHandlers();

    // Initialize style selector
    initStyleSelector();
    setupArchiveCardSelects();

    // Set up global error handling for images
    setupGlobalImageErrorHandling();

    // Set up seasonal themes based on current date
    currentSeason = getCurrentSeason();
    debug.log(`Setting up seasonal theme for: ${currentSeason}`);

    // Archive image source (never blocks the page for long; Worker path if it fails)
    await loadArchiveSource();

    // Generate site data (this will use cache if available)
    await generateSiteData();

    if (window.SearchManager) {
      window.SearchManager.initialize(siteData.categories);
    }

    // Render the initial route
    handleRouteChange();

    // Additional initialization for image loading
    debug.log("Setting up lazy loading for images");
    // Will be called again after route changes, but ensure it's also set up initially
    setTimeout(() => {
      setupLazyLoading();
    }, 300);

    // Simplified window load handler
    window.addEventListener("load", () => {
      debug.log("Window fully loaded");
      document.body.classList.remove("loading");
    });

    // MutationObserver removed as it was causing performance issues

    debug.log("Initialization complete");
  } catch (error) {
    console.error("Initialization failed:", error);

    // Try to recover with any cached data that might be available
    const cachedData = loadFromCache();
    if (cachedData) {
      console.warn("Recovering with cached data");
      siteData = cachedData;
      handleRouteChange();
    }
  }
});
// --- initApp end ---

// Clear cache function for development
function clearAllCache() {
  localStorage.removeItem("colorverse-site-data");
  localStorage.removeItem("colorverse-cache-timestamp");
  localStorage.removeItem("colorverse-image-urls");
  debug.log("All cache cleared!");
}

// Make functions accessible from HTML
window.sharePage = sharePage;
