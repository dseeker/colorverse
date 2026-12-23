/**
 * ColorVerse - Free Personalized Coloring Pages
 * Main application script
 */

// --- Constants & Configuration ---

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

const PLACEHOLDER_IMAGE =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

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

// Coloring book styles: the one list is src/shared/prompts.js COLORING_STYLES, handed over by the
// inline module in index.html as window.CV_STYLES. Filled in at the start of the
// DOMContentLoaded handler, before anything renders. The style list is not category data.
let COLORING_STYLES = {};

// --- loadSharedModules start ---
async function loadSharedModules() {
  if (window.cvModulesReady) {
    await window.cvModulesReady;
  }
  COLORING_STYLES = window.CV_STYLES || {};
}
// --- loadSharedModules end ---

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
// links reproduce the exact image. The title and description come from the
// day's catalog, so the link needs no extra parameters.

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
  // Keep any query parameters but drop legacy ?style= (now in the path)
  const path = hash.substring("#item/".length);
  const [, queryString] = path.split("?");
  const params = new URLSearchParams(queryString || "");
  params.delete("style"); // style is now a path segment
  const newHash = buildItemHash(styleKey, parsed.categoryKey, parsed.itemKey, params);
  if (newHash !== hash) {
    history.replaceState(null, "", newHash);
  }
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
// --- isArchiveImageUrl start ---
// True for a file in the daily archive (static, cached on the CDN).
function isArchiveImageUrl(src) {
  return /^https:\/\/colorverse-archive-[\d-]+\.pages\.dev\//.test(src || "");
}
// --- isArchiveImageUrl end ---

// --- loadArchiveThumb start ---
// Show an archive thumbnail as soon as it has loaded. No fade and no dimming:
// the spinner is removed when the image arrives, or the error mark when it fails.
function loadArchiveThumb(img, src) {
  const indicator = img.parentNode?.querySelector(".image-loading-indicator");
  const hide = () => {
    if (indicator) {
      indicator.style.display = "none";
    }
  };
  if (img.getAttribute("src") === src && img.complete && img.naturalWidth > 0) {
    img.classList.remove("loading", "error");
    hide();
    setupImageHoverPreview(img);
    return;
  }
  img.decoding = "async";
  img.onload = () => {
    img.classList.remove("loading", "error");
    hide();
    setupImageHoverPreview(img);
  };
  img.onerror = () => {
    img.classList.remove("loading");
    img.classList.add("error");
    hide();
  };
  img.setAttribute("src", src);
}
// --- loadArchiveThumb end ---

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
            if (isArchiveImageUrl(src)) {
              // Static CDN files: load now, in parallel, no queue delay.
              loadArchiveThumb(lazyImage, src);
            } else {
              // Other images keep the rate-limited queue.
              imageLoadQueue.add(lazyImage, src);
            }

            // Stop observing the image
            observer.unobserve(lazyImage);
          }
        }
      });
    },
    {
      root: null, // viewport
      rootMargin: "300px", // start loading shortly before the image scrolls into view
      threshold: 0.01,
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
const imageUrlCache = new LRUCache(MAX_CACHE_SIZE); // LRU Cache for image URLs (max 100 entries)

// --- Archive image source ---
// Shown for a paid-only style: a lock, no request, nothing charged.
const LOCKED_IMAGE_URL =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="100%" height="100%" fill="#f3f4f6"/><text x="50%" y="50%" font-size="16" text-anchor="middle" fill="#6b7280" font-family="sans-serif">Paid style</text></svg>'
  );

// The monthly archive supplies the day's catalog and the baked images. app.js is a
// classic script, so src/services/dailySet.js is loaded with a dynamic import
// (see loadSiteData). archiveMod/archiveDays stay null when the archive has no valid
// day; items then have no image and the page shows its empty state.
let archiveMod = null;
let archiveDays = null;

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

// --- itemArchiveRef start ---
// The baked subject { groupKey, subjectId } of a site item, or null.
function itemArchiveRef(identity) {
  if (!identity) {
    return null;
  }
  return siteData?.categories?.[identity.categoryKey]?.items?.[identity.itemKey]?.archive ?? null;
}
// --- itemArchiveRef end ---

// --- styleForItem start ---
// The style one item uses. A specific selector choice applies to every item.
// Mixed picks per item from hash(day + item key) among the styles baked that day.
function styleForItem(identity) {
  if (currentColoringStyle !== MIXED_STYLE) {
    return currentColoringStyle;
  }
  const ref = itemArchiveRef(identity);
  if (!archiveMod || !archiveDays || !ref) {
    return "";
  }
  return archiveMod.resolveItemImage({
    days: archiveDays,
    groupKey: ref.groupKey,
    subjectId: ref.subjectId,
    selection: MIXED_STYLE,
  }).style;
}
// --- styleForItem end ---

// --- archiveImageUrl start ---
// The baked image of an item (L1 to L5 through resolveSlot), or null when the day has none.
function archiveImageUrl(identity, style) {
  const ref = itemArchiveRef(identity);
  if (!archiveMod || !archiveDays || !ref) {
    return null;
  }
  return archiveMod.resolveItemImage({
    days: archiveDays,
    groupKey: ref.groupKey,
    subjectId: ref.subjectId,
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

// --- archiveCardInfo start ---
// Style, options and image URL of one card (null when the item has no image).
function archiveCardInfo(categoryKey, itemKey) {
  const ref = archiveLive() ? siteData?.categories?.[categoryKey]?.items?.[itemKey]?.archive : null;
  if (!ref) {
    return null;
  }
  const info = archiveMod.resolveCardImage({
    days: archiveDays,
    groupKey: ref.groupKey,
    subjectId: ref.subjectId,
    selection: currentColoringStyle,
    override: cardStyleOverrides.get(`${categoryKey}/${itemKey}`),
  });
  // An item with no style baked and no earlier image has nothing to select or show
  return info.options.length > 0 || info.url ? info : null;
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

// --- newTodayBadgeHtml start ---
// The small "New today" badge on a card whose shown image was baked on the latest day.
function newTodayBadgeHtml(info) {
  return info?.isNew
    ? '<span data-new-today class="new-today-badge absolute top-2 left-2 z-30 rounded-full bg-primary-600 text-white text-xs font-semibold px-2 py-0.5">New today</span>'
    : "";
}
// --- newTodayBadgeHtml end ---

// --- updateNewTodayBadge start ---
// Add or remove the badge after a per-card style change.
function updateNewTodayBadge(card, info) {
  const box = card.querySelector("img")?.parentNode;
  if (!box) {
    return;
  }
  box.querySelector("[data-new-today]")?.remove();
  if (info?.isNew) {
    box.insertAdjacentHTML("beforeend", newTodayBadgeHtml(info));
  }
}
// --- updateNewTodayBadge end ---

// --- todayHeaderLine start ---
// "Today: <category> in <n> styles" for the category page header; "" when no image of
// the category was baked on the latest day.
function todayHeaderLine(categoryKey) {
  const category = siteData?.categories?.[categoryKey];
  const day = archiveDays?.[0];
  if (!category || !day || !archiveMod) {
    return "";
  }
  const count = archiveMod.todayStyleCount(day, category.group);
  if (count === 0) {
    return "";
  }
  return `<p class="mt-2 text-white font-medium" data-today-line>Today: ${escapeHtml(category.title)} in ${count} ${count === 1 ? "style" : "styles"}</p>`;
}
// --- todayHeaderLine end ---

// --- applyArchiveCardImage start ---
// Point one image at the card's current style. `direct` loads it now (a per-card
// pick); otherwise only data-src changes and the lazy loader fetches it.
function applyArchiveCardImage(img, info, direct) {
  if (!img || !info?.url) {
    return;
  }
  // The item page's image (also printed and saved) is the full file; cards use the thumbnail.
  const isItemPage = img.id === "coloring-image";
  const src = isItemPage ? info.url : (info.thumbUrl ?? info.url);
  img.setAttribute("data-src", src);
  if (isItemPage) {
    document.querySelector(".actions-panel a[download]")?.setAttribute("href", info.url);
  }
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
  img.src = src;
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
  if (card) {
    updateNewTodayBadge(card, info);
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

// --- Image URLs ---
// --- getImageUrl start ---
// The image of an item comes only from the day's manifest (archive). `prompt` is the item
// description, which identifies the item (see findItemIdentity). An item with no image in
// the day gets the empty placeholder; a paid-only style gets the lock image. Nothing is
// requested from a generator.
function getImageUrl(prompt, params = {}) {
  try {
    const identity = findItemIdentity(prompt, params);
    const itemStyle = styleForItem(identity);

    // Include the item style and the archive day in the cache key
    const cacheKey = JSON.stringify({
      prompt,
      itemKey: params.itemKey ?? "",
      style: currentColoringStyle,
      archive: archiveDays ? archiveDays[0].date : "",
      full: params.full === true,
    });
    if (imageUrlCache.has(cacheKey)) {
      return imageUrlCache.get(cacheKey);
    }

    const archived = archiveImageUrl(identity, itemStyle);
    if (archived?.locked) {
      return LOCKED_IMAGE_URL;
    }
    if (archived?.url) {
      const listUrl = params.full ? archived.url : (archived.thumbUrl ?? archived.url);
      imageUrlCache.set(cacheKey, listUrl);
      return listUrl;
    }
    return PLACEHOLDER_IMAGE;
  } catch (error) {
    console.error("Error resolving image URL:", error, "for prompt:", prompt);
    return PLACEHOLDER_IMAGE;
  }
}
// --- getImageUrl end ---

// --- getCategoryIcon start ---
// The category's icon class, from the day's catalog.
function getCategoryIcon(categoryKey) {
  return archiveMod ? archiveMod.categoryIcon(siteData, categoryKey) : "";
}
// --- getCategoryIcon end ---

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
// --- renderHomepage start ---

function renderHomepage(data) {
  if (!data || !data.categories) {
    return '<p class="text-center text-red-500">Error: Could not load categories.</p>';
  }

  // The featured categories are the ones the day's catalog flags, in `order`
  const featuredCategories = archiveMod.featuredCategoryKeys(data);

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
                    <a href="#all-categories" class="inline-flex items-center bg-white text-${currentSeason === "winter" ? "blue" : currentSeason === "autumn" ? "amber" : currentSeason === "summer" ? "orange" : "green"}-600 px-6 py-3 rounded-lg font-bold shadow-md hover:shadow-lg transition-all transform hover:-translate-y-1">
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
    
    ${renderDailyPickSection(data)}
    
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
      : PLACEHOLDER_IMAGE;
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
// --- renderHomepage end ---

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

// --- renderAllCategoriesPage start ---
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
            Explore our complete collection of ${Object.keys(data.categories).length} coloring page categories${categoryNamesText(data)}.
        </p>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
    `;

  // Categories keep the order of the day's catalog
  Object.entries(data.categories).forEach(([categoryKey, category]) => {
    // Count items in category
    const itemCount = Object.keys(category.items || {}).length;

    // --- category preview start ---
    // The first item's thumbnail, as on the home page.
    const firstItem = Object.values(category.items || {})[0];
    const previewImageUrl = firstItem
      ? getImageUrl(firstItem.description, { itemKey: categoryKey })
      : PLACEHOLDER_IMAGE;
    // --- category preview end ---

    const escCatTitle = escapeHtml(category.title);
    const escCatDesc = escapeHtml(category.description);
    const escCatPrompt = escapeHtml(firstItem?.description ?? "");
    html += `
            <div class="category-card group" style="background-color: var(--card-bg); border: 1px solid var(--border-color);">
                <a href="#category/${categoryKey}" class="block h-full p-6 rounded-lg shadow-md hover:shadow-lg transition-all duration-300 transform hover:-translate-y-1">
                    <div class="w-full h-40 mb-4 rounded-lg overflow-hidden" style="background-color: var(--bg-secondary);">
                        <img src="${PLACEHOLDER_IMAGE}"
                             data-src="${previewImageUrl}"
                             data-prompt="${escCatPrompt}"
                             data-width="300"
                             data-height="200"
                             data-seed="${getDeterministicSeedFromItemKey(categoryKey)}"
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
// --- renderAllCategoriesPage end ---

// --- categoryNamesText start ---
// ", from Animals to Space" style tail built from the first and last category titles
// of the day, or "" when there are fewer than two.
function categoryNamesText(data) {
  const titles = Object.values(data?.categories ?? {}).map(category => category.title);
  if (titles.length < 2) {
    return "";
  }
  return `, from ${escapeHtml(titles[0])} to ${escapeHtml(titles[titles.length - 1])}`;
}
// --- categoryNamesText end ---

// --- renderDailyPickSection start ---
// The Today's Pick panel of the home page, or "" when the day has no pick.
function renderDailyPickSection(data) {
  if (!data.dailyPick) {
    return "";
  }
  return `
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
                    ${renderDailyPick(data)}
                </div>
            </div>
        </div>
    </section>`;
}
// --- renderDailyPickSection end ---

// --- renderDailyPick start ---
// The day's pick: the first baked item of the day (site-model dailyPick).
function renderDailyPick(data) {
  const { categoryKey, itemKey } = data.dailyPick;
  const category = data.categories[categoryKey];
  const pickItem = category.items[itemKey];
  const imageUrl = getImageUrl(pickItem.description, {
    itemKey,
    seed: getDeterministicSeed(categoryKey, itemKey),
  });

  const escPickTitle = escapeHtml(pickItem.title);
  const escPickDesc = escapeHtml(pickItem.description);
  const escDailyTitle = escapeHtml(category.title);
  const pickHref = escapeHtml(buildItemHash(currentColoringStyle, categoryKey, itemKey));
  return `
        <div class="flex flex-col md:flex-row">
            <div class="md:w-2/3 relative">
                <div class="image-loading-indicator absolute inset-0 flex items-center justify-center z-0">
                    <div class="spinner"></div>
                </div>
                <img src="${PLACEHOLDER_IMAGE}" data-src="${imageUrl}"
                     data-prompt="${escPickDesc}"
                     data-seed="${getDeterministicSeed(categoryKey, itemKey)}"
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

// --- renderDailyPickPage start ---
// Render the full Today's Special Pick page. `dailyPick` is { categoryKey, itemKey }
// from the site data; without one the page shows the empty state.
function renderDailyPickPage(dailyPick) {
  const category = dailyPick ? siteData?.categories?.[dailyPick.categoryKey] : null;
  const pickItem = category?.items?.[dailyPick.itemKey];
  if (!pickItem) {
    return renderEmptyState();
  }
  const categoryKey = dailyPick.categoryKey;
  const seed = getDeterministicSeed(categoryKey, dailyPick.itemKey);
  const imageUrl = getImageUrl(pickItem.description, {
    itemKey: dailyPick.itemKey,
    seed,
    full: true,
  });
  const escPickTitle = escapeHtml(pickItem.title);
  const escPickDesc = escapeHtml(pickItem.description);
  const escCategoryTitle = escapeHtml(category.title);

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
                    <img id="daily-pick-image" src="${PLACEHOLDER_IMAGE}" data-src="${imageUrl}"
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
                        <span class="bg-primary-100 text-primary-800 px-3 py-1 rounded-full text-sm">${escCategoryTitle}</span>
                    </div>
                    
                    <div class="flex items-center justify-between p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                        <span class="font-medium">Estimated Time:</span>
                        <span class="text-gray-600 dark:text-gray-300">45-60 minutes</span>
                    </div>
                </div>
                
                <div class="mt-6 space-y-3">
                    <button onclick="printColoringPage('${escapeJsAttr(pickItem.title)}', 'daily-pick-image')" class="w-full bg-primary-600 hover:bg-primary-700 text-white py-3 px-6 rounded-lg font-medium flex items-center justify-center">
                        <i class="fas fa-print mr-2"></i> ${window.t("daily_pick.print") || "Print This Page"}
                    </button>

                    <a href="#category/${categoryKey}" class="w-full bg-gray-200 hover:bg-gray-300 text-gray-800 py-3 px-6 rounded-lg font-medium flex items-center justify-center">
                        <i class="fas fa-th-large mr-2"></i> ${window.t("daily_pick.browse_category").replace("{{category}}", escCategoryTitle)}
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
// --- renderDailyPickPage end ---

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
  // The category lists the day's items only
  const totalPages = Math.max(1, Math.ceil(archiveItemCount / itemsPerPage));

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
                    ${todayHeaderLine(categoryKey)}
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
                <span class="text-gray-600 dark:text-gray-400 text-sm">${archiveItemCount} items across ${totalPages} ${totalPages === 1 ? "page" : "pages"}</span>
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
      archiveCard?.thumbUrl ??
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
                    ${archiveCard ? newTodayBadgeHtml(archiveCard) : ""}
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

  const category = siteData?.categories?.[categoryKey] || {
    title: categoryKey.replace(/_/g, " "),
    items: {},
  };

  // The image and the style select come from the same card logic. An item with no
  // image in the day shows the empty placeholder.
  const generationParams = {
    itemKey: itemKey,
    seed: getDeterministicSeed(categoryKey, itemKey),
    full: true,
  };
  let imageUrl = getImageUrl(itemData.description, generationParams);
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
                     data-seed="${generationParams.seed}"
                     ${archiveCard ? `data-archive-category="${escapeHtml(categoryKey)}" data-archive-item="${escapeHtml(itemKey)}" title="${escapeHtml(archiveCard.tag || "")}"` : ""}
                     alt="Coloring page: ${escTitle}"
                     class="max-w-full max-h-[70vh] object-contain rounded shadow relative z-10">
            </div>

            <!-- Controls & Info Area -->
            <div class="lg:w-1/4 flex flex-col gap-4 actions-panel">
                <h2 class="text-xl font-semibold pb-2 border-b" style="color: var(--text-color); border-color: var(--border-color);" id="item-actions-heading">${window.t("item.actions") || "Actions"}</h2>
                <a href="${imageUrl}" download="${categoryKey}-${itemKey}-${escapeHtml(currentColoringStyle || "classic")}-${downloadSlug}.webp"
                   aria-label="Download image of ${escTitle}"
                   onclick="return window.downloadImage(event, this)"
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

// --- toggleFavoriteFromItem start ---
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
  const itemData = window.siteData?.categories?.[categoryKey]?.items?.[itemKey];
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
// --- toggleFavoriteFromItem end ---

// Function to print the coloring page
function printColoringPage(title, imageId = "coloring-image") {
  if (window.analytics && typeof window.analytics.track === "function") {
    window.analytics.track("print");
  }
  const img = document.getElementById(imageId);

  // Make sure the image is fully loaded (the lazy placeholder does not count)
  if (img.src !== PLACEHOLDER_IMAGE && img.complete && img.naturalHeight !== 0) {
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

// --- downloadImage start ---
// The archive is another origin, so the link's download attribute is ignored: fetch the
// file and save it from a blob URL. If that fails, open the image in a new tab.
async function downloadImage(event, link) {
  event.preventDefault();
  window.analytics?.track?.("download");
  const url = link.getAttribute("href");
  try {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    // Offline, the service worker answers with the offline page: not an image.
    if (!blob.type.startsWith("image/")) {
      throw new Error(`not an image: ${blob.type}`);
    }
    const blobUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = link.getAttribute("download");
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
  } catch (error) {
    console.warn("[download] failed:", error);
    // A popup blocker may refuse a window opened after the fetch: then use this tab.
    const tab = window.open(url, "_blank");
    if (tab) {
      tab.opener = null;
    } else {
      window.location.assign(url);
    }
  }
}
// --- downloadImage end ---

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
// --- updateSEO start ---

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
    const titles = Object.values(siteData?.categories ?? {})
      .slice(0, 3)
      .map(category => category.title);
    seoDescription = titles.length
      ? `Browse all coloring page categories on ColorVerse — ${titles.join(", ")}, and more.`
      : seoDescription;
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
          full: true,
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
// --- updateSEO end ---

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
                ${(window.SearchManager?.suggestedTerms?.() ?? [])
                  .map(
                    term => `
                    <a href="#search?q=${encodeURIComponent(term)}" class="bg-primary-100 hover:bg-primary-200 text-primary-800 dark:bg-primary-900 dark:text-primary-100 px-4 py-2 rounded-full transition-colors">${escapeHtml(term)}</a>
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

// --- isDataRoute start ---
// Routes that render from the site data (the day's catalog).
function isDataRoute(hash) {
  return (
    hash === "#" ||
    hash === "#/" ||
    hash === "#all-categories" ||
    hash === "#daily-pick" ||
    hash.startsWith("#category/") ||
    hash.startsWith("#item/") ||
    hash.startsWith("#search")
  );
}
// --- isDataRoute end ---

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
      if (!siteData && isDataRoute(hash)) {
        // No valid archive day: one short message instead of a page
        mainContent.innerHTML = renderEmptyState();
        mainContent.classList.remove("hidden");
        updateSEO({
          type: "static",
          title: "ColorVerse",
          description: "New coloring pages are being prepared.",
        });
        return;
      }
      if (hash === "#" || hash === "#/") {
        mainContent.innerHTML = renderHomepage(siteData);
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

        renderCategoryPage(categoryKey, currentPage, sortBy);
        updateSEO({ type: "category", categoryKey, category: siteData.categories[categoryKey] });
        // renderCategoryPage fills the page itself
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

          // The item and its category come from the day's site data.
          const categoryData = siteData?.categories?.[categoryKey] ?? null;
          const itemData = categoryData?.items?.[itemKey] ?? null;
          const archiveItem = itemData?.archive ? itemData : null;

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
        const dailyPick = siteData.dailyPick;
        const pickItem = dailyPick
          ? siteData.categories[dailyPick.categoryKey]?.items?.[dailyPick.itemKey]
          : null;
        mainContent.innerHTML = renderDailyPickPage(dailyPick);
        mainContent.classList.remove("hidden");
        updateSEO({
          type: "item",
          categoryKey: dailyPick?.categoryKey,
          item: pickItem,
          itemKey: dailyPick?.itemKey,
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
        mainContent.innerHTML = renderAllCategoriesPage(siteData);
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

// --- Site data (the day's catalog.json and manifest.json) ---

// --- loadSiteData start ---
// The one data source of the page: the newest valid archive day. Its catalog.json and
// manifest.json are loaded by src/services/dailySet.js and turned into the site data
// the renderers use by buildSiteData() (src/shared/site-model.js). When the archive has
// no valid day, siteData stays null and every data route shows the empty state.
async function loadSiteData() {
  showLoading(true);
  siteData = null;
  archiveDays = null;
  try {
    archiveMod = await import("./services/dailySet.js?v=6");
  } catch (err) {
    console.warn("[archive] module not loaded:", err);
    // The browser remembers a failed module import, so the one retry is a reload.
    try {
      if (!sessionStorage.getItem("cv-module-reload")) {
        sessionStorage.setItem("cv-module-reload", "1");
        window.location.reload();
      }
    } catch {
      // storage blocked: no reload, so it cannot loop
    }
    showLoading(false);
    return null;
  }
  try {
    sessionStorage.removeItem("cv-module-reload");
  } catch {
    // storage blocked
  }
  const day = await archiveMod.loadArchiveDay();
  const data = day ? archiveMod.buildSiteData(day) : null;
  if (data) {
    archiveDays = [day];
    siteData = data;
    imageUrlCache.clear();
    // Without current.json, earlier days feed the L3 rung of the image ladder; they
    // arrive in the background. The rolling images already hold the newest of every pair.
    if (!day.current) {
      archiveMod.loadHistory(day.date).then(history => {
        archiveDays = [day, ...history];
      });
    }
  }
  showLoading(false);
  return siteData;
}
// --- loadSiteData end ---

// --- renderEmptyState start ---
// Shown on every data route while there is no valid archive day.
function renderEmptyState() {
  return `
    <section class="text-center py-16" data-empty-state>
      <i class="fas fa-palette text-5xl text-gray-300 mb-4" aria-hidden="true"></i>
      <h1 class="text-2xl font-semibold mb-3">No coloring pages yet</h1>
      <p role="status">New coloring pages are being prepared. Please check back soon.</p>
    </section>`;
}
// --- renderEmptyState end ---

// --- renderFooterCategories start ---
// The footer category links come from the day, the first three categories in order.
function renderFooterCategories() {
  const list = document.getElementById("footer-categories");
  if (!list) {
    return;
  }
  const keys = siteData ? archiveMod.orderedCategoryKeys(siteData).slice(0, 3) : [];
  list.innerHTML = keys
    .map(
      key =>
        `<li><a href="#category/${encodeURIComponent(key)}" class="hover:text-primary-300 transition-colors">${escapeHtml(siteData.categories[key].title)}</a></li>`
    )
    .join("");
}
// --- renderFooterCategories end ---

// --- renderCategoryPage start ---
// Category route: the category and its items come from siteData. An unknown category
// shows the not-found message.
function renderCategoryPage(categoryKey, currentPage = 1, sortBy = "popular") {
  // Cancel any pending image loads from previous category
  if (window.imageLoadQueue) {
    window.imageLoadQueue.cancelAll();
  }

  const categoryData = siteData?.categories?.[categoryKey];
  if (!categoryData) {
    const t = window.t ? window.t.bind(window) : k => k;
    mainContent.innerHTML = `<div class="text-center py-8 text-red-500"><h1>${t("category.not_found_title")}</h1><p>${t("category.not_found_desc")}</p><button onclick="window.location.hash = '#'" class="mt-4 px-4 py-2 bg-primary-600 text-white rounded hover:bg-primary-700">${t("search.return_home")}</button></div>`;
    mainContent.classList.remove("hidden");
    showLoading(false);
    return;
  }

  mainContent.innerHTML = renderCategory(categoryData, categoryKey, currentPage, sortBy);
  mainContent.classList.remove("hidden");

  // Initialize lazy loading for images
  setupLazyLoading();

  document.title = `${categoryData.title || "Category"} - ColorVerse`;
  showLoading(false);
}
// --- renderCategoryPage end ---

// Make the static content functions available globally for use in links
window.printColoringPage = printColoringPage;
window.downloadImage = downloadImage;
window.getCategoryTitle = key => siteData?.categories?.[key]?.title;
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

// --- Initialization ---
// --- initApp start ---
document.addEventListener("DOMContentLoaded", async () => {
  try {
    debug.log("Initializing ColorVerse app...");

    // Shared modules (the style list) from the inline module in index.html.
    await loadSharedModules();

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

    // The day's catalog and manifest are the only data source (null: empty state)
    await loadSiteData();
    renderFooterCategories();

    if (window.SearchManager) {
      window.SearchManager.initialize(siteData?.categories ?? {});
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
    showLoading(false);
    mainContent.innerHTML = renderEmptyState();
    mainContent.classList.remove("hidden");
  }
});
// --- initApp end ---

// Make functions accessible from HTML
window.sharePage = sharePage;
