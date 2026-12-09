/**
 * Daily set view: one day's baked set, read from the monthly Cloudflare Pages
 * archive (prebake-plan-v4 frontend, steps 9-11). Browser glue only. The rules
 * are pure and tested in src/shared/archive-view.js; the fallback ladder is in
 * src/shared/fallback.js.
 *
 * Nothing here calls a paid API. If the archive does not answer, the section
 * stays hidden and the existing gallery (the Worker path) is what remains.
 */
import { resolveSlot, slotUrl } from "../shared/fallback.js";
import * as view from "../shared/archive-view.js";

const STORAGE_KEY = "colorverse-daily-style";
// In-memory caches for the page session: one manifest per day, one index per month.
const dayCache = new Map();
const indexCache = new Map();
const state = { day: null, selection: view.MIXED, cards: [], dice: null };
const els = {};

// --- utcToday start ---
export function utcToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}
// --- utcToday end ---

// --- fetchJson start ---
async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) {
    const err = new Error(`${url} HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}
// --- fetchJson end ---

// --- loadDay start ---
// manifest.json is fetched once per day and kept in memory. The catalog is optional.
export function loadDay(date) {
  if (!dayCache.has(date)) {
    const promise = Promise.all([
      fetchJson(view.manifestUrl(date)),
      fetchJson(view.catalogUrl(date)).catch(() => null),
    ]).then(([manifest, catalog]) => ({
      date,
      base: view.archiveBase(date),
      manifest,
      catalog,
    }));
    promise.catch(() => dayCache.delete(date));
    dayCache.set(date, promise);
  }
  return dayCache.get(date);
}
// --- loadDay end ---

// --- loadIndex start ---
export function loadIndex(date) {
  const month = view.monthOf(date);
  if (!indexCache.has(month)) {
    const promise = fetchJson(view.archiveIndexUrl(date));
    promise.catch(() => indexCache.delete(month));
    indexCache.set(month, promise);
  }
  return indexCache.get(month);
}
// --- loadIndex end ---

// --- loadTodaySet start ---
// Today's manifest, or the newest baked day in the month's index when today is not baked yet.
export async function loadTodaySet(today = utcToday()) {
  try {
    return await loadDay(today);
  } catch (err) {
    if (err.status !== 404) {
      throw err;
    }
  }
  const index = await loadIndex(today);
  const date = view.pickDayFromIndex(index, today);
  if (!date) {
    throw new Error("no baked day in the archive yet");
  }
  return loadDay(date);
}
// --- loadTodaySet end ---

// --- loadHistory start ---
// Earlier days for the L3 rung. Only fetched when today's slot is missing.
export async function loadHistory(date) {
  let index;
  try {
    index = await loadIndex(date);
  } catch {
    return [];
  }
  const settled = await Promise.allSettled(view.historyDates(index, date).map(day => loadDay(day)));
  return settled.filter(result => result.status === "fulfilled").map(result => result.value);
}
// --- loadHistory end ---

// --- resolveCard start ---
// L1 and L2 use today's manifest only. Anything else walks back through history.
export async function resolveCard(day, card) {
  const args = {
    groupKey: card.groupKey,
    subjectId: card.subjectId,
    style: card.style,
    siblings: view.siblingIds(card.groupKey),
  };
  const local = resolveSlot({ ...args, days: [day] });
  if (local.level === 1 || local.level === 2) {
    return local;
  }
  const history = await loadHistory(day.date);
  return resolveSlot({ ...args, days: [day, ...history] });
}
// --- resolveCard end ---

// --- el start ---
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) {
      continue;
    }
    if (key === "text") {
      node.textContent = value;
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2), value);
    } else {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child) {
      node.append(child);
    }
  }
  return node;
}
// --- el end ---

// --- cardTitle start ---
function cardTitle(card) {
  return view.subjectTitle(state.day?.catalog, card.groupKey, card.subjectId);
}
// --- cardTitle end ---

// --- lockedFace start ---
function lockedFace(reason) {
  return el(
    "div",
    {
      class:
        "flex h-full w-full flex-col items-center justify-center bg-gray-100 p-2 text-center text-xs text-gray-600",
    },
    [
      el("i", { class: "fas fa-lock mb-1 text-lg", "aria-hidden": "true" }),
      el("span", { text: view.lockMessage(reason) }),
    ]
  );
}
// --- lockedFace end ---

// --- textFace start ---
function textFace(text) {
  return el("div", {
    class:
      "flex h-full w-full items-center justify-center bg-gray-50 p-2 text-center text-xs text-gray-500",
    text,
  });
}
// --- textFace end ---

// --- imageFace start ---
// Loading, sample (L5 with no placeholder), or the baked image.
function imageFace(card, title) {
  const resolved = card.resolved;
  if (!resolved) {
    return textFace("Loading...");
  }
  if (!resolved.url) {
    return textFace("Sample page");
  }
  const alt = `${title}, ${view.styleLabel(card.style)}`;
  return el("img", {
    src: resolved.url,
    alt,
    loading: "lazy",
    decoding: "async",
    width: 512,
    height: 512,
    class: "h-full w-full object-contain",
    onerror: event => event.target.replaceWith(textFace("Image unavailable")),
  });
}
// --- imageFace end ---

// --- styleSelect start ---
function styleSelect(card, title) {
  const select = el("select", {
    class:
      "mt-2 w-full min-w-0 rounded-md border border-gray-300 bg-white px-2 py-1 text-xs text-gray-800",
    "aria-label": `Style for ${title}`,
    onchange: event => setCardStyle(card, event.target.value),
  });
  for (const option of view.styleOptions()) {
    if (option.value === view.MIXED) {
      continue;
    }
    select.append(
      el("option", {
        value: option.value,
        text: option.paid ? `${option.label} (paid)` : option.label,
      })
    );
  }
  select.value = card.style;
  return select;
}
// --- styleSelect end ---

// --- cardNode start ---
function cardNode(card, position) {
  const access = view.cardAccess({ style: card.style, position });
  const title = cardTitle(card);
  const caption = `${view.groupTitle(card.groupKey)} · ${view.styleLabel(card.style)}`;
  const face = access.locked ? lockedFace(access.reason) : imageFace(card, title);
  return el(
    "article",
    {
      class: "flex min-w-0 flex-col rounded-xl bg-white p-2 shadow-sm ring-1 ring-gray-200",
      "data-style": card.style || "classic",
      "data-locked": access.locked ? access.reason : null,
    },
    [
      el("div", { class: "relative aspect-square w-full overflow-hidden rounded-lg" }, [face]),
      el("h3", { class: "mt-2 truncate text-sm font-semibold text-gray-800", text: title }),
      el("p", { class: "truncate text-xs text-gray-500", text: caption }),
      card.resolved?.tag
        ? el("p", { class: "truncate text-xs text-purple-700", text: card.resolved.tag })
        : null,
      styleSelect(card, title),
    ]
  );
}
// --- cardNode end ---

// --- refreshCard start ---
// Swaps one card in place and keeps keyboard focus on its style select.
function refreshCard(card) {
  const hadFocus = card.node?.querySelector("select") === document.activeElement;
  const next = cardNode(card, card.position);
  if (card.node?.isConnected) {
    card.node.replaceWith(next);
  }
  card.node = next;
  if (hadFocus) {
    next.querySelector("select")?.focus();
  }
}
// --- refreshCard end ---

// --- requestResolve start ---
// Locked cards never request an image. A stale result (the style changed meanwhile) is dropped.
async function requestResolve(card) {
  if (view.cardAccess({ style: card.style, position: card.position }).locked) {
    return;
  }
  const token = (card.token ?? 0) + 1;
  card.token = token;
  let result;
  try {
    result = await resolveCard(state.day, card);
  } catch (err) {
    console.warn(`[daily-set] could not resolve ${card.subjectId}: ${err.message}`);
    result = { level: 5, url: null, tag: null, day: null };
  }
  if (card.token !== token) {
    return;
  }
  card.resolved = result;
  refreshCard(card);
}
// --- requestResolve end ---

// --- setCardStyle start ---
function setCardStyle(card, style) {
  card.style = style;
  card.resolved = null;
  refreshCard(card);
  requestResolve(card);
}
// --- setCardStyle end ---

// --- captionFor start ---
function captionFor(plan, total) {
  if (total === 0) {
    return "No pages in this set for this style yet.";
  }
  if (plan.paidOnly) {
    return "This style is paid-only. Pick a free style from the menu to see pages.";
  }
  if (total > view.FREE_CARD_LIMIT) {
    return `Free preview: the first ${view.FREE_CARD_LIMIT} of ${total} pages. The rest are locked.`;
  }
  return `${total} pages in this set.`;
}
// --- captionFor end ---

// --- renderGrid start ---
function renderGrid() {
  const paidOnly = view.isPaidOnlyStyle(state.selection);
  const total = state.cards.length;
  const plan = { ...view.teaserPlan({ total, paidOnly }), paidOnly };
  const visible = state.cards.slice(0, plan.shown);
  visible.forEach((card, position) => {
    card.position = position;
    card.resolved = null;
    card.node = cardNode(card, position);
  });
  els.grid.replaceChildren(...visible.map(card => card.node));
  els.note.textContent = captionFor(plan, total);
  for (const card of visible) {
    requestResolve(card);
  }
}
// --- renderGrid end ---

// --- rollDice start ---
// Random pick from the day's ok slots. Only baked slots can come up.
function rollDice() {
  const row = view.pickDiceSlot(state.day.manifest);
  if (!row) {
    els.diceResult.replaceChildren(
      el("p", { class: "text-sm text-gray-600", text: "No pages baked yet today." })
    );
    return;
  }
  const card = {
    ...view.cardFromRow(row),
    position: 0,
    resolved: { level: 1, url: slotUrl(state.day, row), tag: null, day: state.day.date },
  };
  state.dice = card;
  card.node = cardNode(card, 0);
  els.diceResult.replaceChildren(card.node);
  card.node.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
}
// --- rollDice end ---

// --- setSelection start ---
function setSelection(value) {
  state.selection = view.resolveSelection(value);
  storeSelection(state.selection);
  els.style.value = state.selection;
  state.cards = view.cardsFor(state.day.manifest, state.selection);
  renderGrid();
}
// --- setSelection end ---

// --- readStoredSelection start ---
function readStoredSelection() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}
// --- readStoredSelection end ---

// --- storeSelection start ---
function storeSelection(value) {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Private windows can block storage; the choice then lasts for this page only.
  }
}
// --- storeSelection end ---

// --- renderDayMeta start ---
function renderDayMeta() {
  const slots = state.day.manifest?.slots ?? [];
  const ok = slots.filter(row => row.status === "ok").length;
  els.meta.textContent = `Baked ${state.day.date} from the archive · ${ok} pages in the set`;
}
// --- renderDayMeta end ---

// --- populateStyleSelect start ---
function populateStyleSelect() {
  els.style.replaceChildren(
    ...view.styleOptions().map(option =>
      el("option", {
        value: option.value,
        text: option.paid ? `${option.label} (paid)` : option.label,
      })
    )
  );
}
// --- populateStyleSelect end ---

// --- bindElements start ---
function bindElements(doc) {
  els.root = doc.getElementById("daily-set");
  els.style = doc.getElementById("daily-style");
  els.dice = doc.getElementById("daily-dice");
  els.diceResult = doc.getElementById("daily-dice-result");
  els.grid = doc.getElementById("daily-grid");
  els.note = doc.getElementById("daily-set-note");
  els.meta = doc.getElementById("daily-set-meta");
}
// --- bindElements end ---

// --- initDailySet start ---
// Shows the section only when the archive answers. On failure the section stays hidden.
export async function initDailySet(doc = document, today = utcToday()) {
  bindElements(doc);
  if (!els.root) {
    return null;
  }
  try {
    const day = await loadTodaySet(today);
    if (!view.hasBakedPages(day.manifest)) {
      throw new Error("manifest has no baked pages");
    }
    state.day = day;
  } catch (err) {
    console.warn(`[daily-set] archive unavailable, showing the existing gallery: ${err.message}`);
    els.root.hidden = true;
    return null;
  }
  els.root.hidden = false;
  populateStyleSelect();
  renderDayMeta();
  els.style.addEventListener("change", event => setSelection(event.target.value));
  els.dice.addEventListener("click", rollDice);
  setSelection(readStoredSelection() ?? view.MIXED);
  return state.day;
}
// --- initDailySet end ---
