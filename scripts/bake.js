#!/usr/bin/env node
/**
 * Daily bake (prebake-plan-v4 section 8). Runs in GitHub Actions on a schedule.
 *
 *   node scripts/bake.js --date 2027-01-01 --dry-run          # plan + budget only, no network
 *   node scripts/bake.js --date 2027-01-01 --text-only        # text batches only
 *   node scripts/bake.js --date 2027-01-01 --limit 5          # first N image calls (smoke test)
 *
 * Live mode needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Workers AI: Run).
 * Output goes to --out (default out/<date>/). Existing images are skipped, so a
 * rerun resumes the same day.
 */
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { COLORING_STYLES } from "../src/shared/prompts.js";
import {
  CONFIG_VERSION,
  IMAGE_CALLS,
  IMAGE_SIZE,
  NEURONS_PER_IMAGE,
  GROUPS,
  SEASONAL_GROUP,
  planDay,
  dayBudget,
} from "../src/shared/bake-config.js";
import {
  createBudget,
  orderSlots,
  maxAttemptsForTier,
  slotKey,
  imagePromptFor,
  parseCatalogBatch,
  textBatches,
  canSpendText,
  findSubject,
} from "./lib/bake-core.js";

const TEXT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const IMAGE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const TEXT_CALL_ESTIMATE = 86;
const CONCURRENCY = 4;

// --- parseArgs start ---
export function parseArgs(argv) {
  const opts = {
    date: new Date().toISOString().slice(0, 10),
    dryRun: false,
    textOnly: false,
    limit: Infinity,
    out: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--date") {
      opts.date = argv[++i];
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--text-only") {
      opts.textOnly = true;
    } else if (arg === "--limit") {
      opts.limit = Number(argv[++i]);
    } else if (arg === "--out") {
      opts.out = argv[++i];
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) {
    throw new Error(`bad --date ${opts.date}`);
  }
  opts.out ||= path.join("out", opts.date);
  return opts;
}
// --- parseArgs end ---

// --- cfUrl start ---
export function cfUrl(accountId, model) {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
}
// --- cfUrl end ---

// --- requireEnv start ---
export function requireEnv(env) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required for live runs");
  }
  return { accountId, token };
}
// --- requireEnv end ---

// --- textSystemPrompt start ---
export function textSystemPrompt() {
  return (
    "You write short catalog entries for a children's and adult coloring-page site. " +
    'Reply with ONLY a JSON object: {"items": {"<subjectId>": {"title": "...", "description": "..."}}}. ' +
    "Titles are 2 to 6 words. Descriptions are one friendly sentence of 5 to 25 words. " +
    "Never mention art styles, colours or drawing techniques."
  );
}
// --- textSystemPrompt end ---

// --- textUserPrompt start ---
export function textUserPrompt(groups) {
  const lines = [];
  for (const group of groups) {
    lines.push(`Category: ${group.title}`);
    for (const subject of group.subjects) {
      lines.push(`- subjectId "${subject.id}": ${subject.prompt}`);
    }
  }
  return lines.join("\n");
}
// --- textUserPrompt end ---

// --- callText start ---
export async function callText({ accountId, token, groups, fetchImpl = fetch }) {
  const body = {
    messages: [
      { role: "system", content: textSystemPrompt() },
      { role: "user", content: textUserPrompt(groups) },
    ],
    max_tokens: 2500,
  };
  const res = await fetchImpl(cfUrl(accountId, TEXT_MODEL), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`text HTTP ${res.status}`);
  }
  const json = await res.json();
  return json?.result?.response ?? json?.result?.choices?.[0]?.message?.content ?? "";
}
// --- callText end ---

// --- callImage start ---
export async function callImage({
  accountId,
  token,
  prompt,
  size = IMAGE_SIZE,
  fetchImpl = fetch,
}) {
  const res = await fetchImpl(cfUrl(accountId, IMAGE_MODEL), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, width: size, height: size }),
  });
  if (!res.ok) {
    const err = new Error(`image HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const type = res.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const json = await res.json();
    if (!json?.result?.image) {
      throw new Error("image JSON without result.image");
    }
    return Buffer.from(json.result.image, "base64");
  }
  return Buffer.from(await res.arrayBuffer());
}
// --- callImage end ---

// --- toWebp start ---
export async function toWebp(buffer) {
  return sharp(buffer)
    .resize(IMAGE_SIZE, IMAGE_SIZE, { fit: "cover" })
    .grayscale()
    .webp({ quality: 70 })
    .toBuffer();
}
// --- toWebp end ---

// --- buildCatalog start ---
export function buildCatalog(date, groupsText) {
  const groups = {};
  for (const group of [...GROUPS, SEASONAL_GROUP]) {
    const items = groupsText[group.key] ?? {};
    groups[group.key] = { title: group.title, items };
  }
  return { date, configVersion: CONFIG_VERSION, groups };
}
// --- buildCatalog end ---

// --- runPool start ---
export async function runPool(list, limit, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const item = list[next];
      next += 1;
      await worker(item);
    }
  });
  await Promise.all(runners);
}
// --- runPool end ---

// --- planOnly start ---
export function planOnly(opts) {
  const planned = planDay(opts.date);
  const budget = dayBudget(planned);
  const ordered = orderSlots(planned);
  return {
    budget,
    slots: ordered.map(slot => ({
      key: slotKey(slot),
      group: slot.group,
      subjectId: slot.subjectId,
      style: slot.style,
      tier: slot.tier,
      status: "planned",
      prompt: imagePromptFor(slot),
    })),
  };
}
// --- planOnly end ---

// --- bakeLive start ---
export async function bakeLive(opts, env, fetchImpl = fetch) {
  const { accountId, token } = requireEnv(env);
  const { budget: dayPlan, slots: plannedRows } = planOnly(opts);
  const outDir = opts.out;
  await fs.mkdir(outDir, { recursive: true });

  let textSpent = 0;
  const groupsText = {};
  const textFallbacks = [];

  for (const batch of textBatches()) {
    if (!canSpendText(textSpent, TEXT_CALL_ESTIMATE, dayPlan.textCap)) {
      textFallbacks.push(batch.map(g => g.key));
      continue;
    }
    textSpent += TEXT_CALL_ESTIMATE;
    const expected = batch.flatMap(g => g.subjects.map(s => s.id));
    let parsed = { ok: false, items: {}, errors: [] };
    for (let attempt = 0; attempt < 2 && !parsed.ok; attempt += 1) {
      try {
        const raw = await callText({ accountId, token, groups: batch, fetchImpl });
        parsed = parseCatalogBatch(raw, expected);
      } catch (err) {
        parsed = { ok: false, items: {}, errors: [err.message] };
      }
    }
    if (parsed.ok) {
      for (const group of batch) {
        groupsText[group.key] = Object.fromEntries(
          group.subjects.map(s => [s.id, parsed.items[s.id]])
        );
      }
    } else {
      textFallbacks.push(batch.map(g => g.key));
    }
  }
  await fs.writeFile(
    path.join(outDir, "catalog.json"),
    JSON.stringify(buildCatalog(opts.date, groupsText), null, 2)
  );

  if (opts.textOnly) {
    return { mode: "text-only", textSpent, textFallbacks };
  }

  const ledger = createBudget({ initialSpent: textSpent });
  const rows = plannedRows.slice(0, Math.min(opts.limit, plannedRows.length));
  const results = [];
  await runPool(rows, CONCURRENCY, async row => {
    const file = path.join(
      outDir,
      row.group,
      `${row.subjectId}__${row.style === "" ? "classic" : row.style}.webp`
    );
    try {
      await fs.access(file);
      results.push({ ...row, status: "ok", attempts: 0, resumed: true });
      return;
    } catch {
      // not yet baked
    }
    const maxAttempts = maxAttemptsForTier(row.tier);
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (!ledger.canSpendImage()) {
        results.push({ ...row, status: "absent", attempts: attempt - 1, reason: "budget" });
        return;
      }
      ledger.spend(NEURONS_PER_IMAGE);
      try {
        const png = await callImage({ accountId, token, prompt: row.prompt, fetchImpl });
        const webp = await toWebp(png);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, webp);
        results.push({ ...row, status: "ok", attempts: attempt });
        return;
      } catch (err) {
        if (err.status === 429) {
          results.push({ ...row, status: "absent", attempts: attempt, reason: "quota" });
          return;
        }
      }
    }
    results.push({ ...row, status: "absent", attempts: maxAttempts, reason: "failed" });
  });

  const manifest = {
    date: opts.date,
    configVersion: CONFIG_VERSION,
    imageCalls: IMAGE_CALLS,
    neuronsEstimate: Math.round(ledger.spent * 100) / 100,
    textSpent,
    textFallbacks,
    slots: results.sort((a, b) => a.key.localeCompare(b.key)),
  };
  await fs.writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  const classicMissing = manifest.slots.filter(s => s.tier === 1 && s.status !== "ok").length;
  return {
    mode: "live",
    okCount: manifest.slots.filter(s => s.status === "ok").length,
    classicMissing,
  };
}
// --- bakeLive end ---

// --- main start ---
export async function main(argv = process.argv.slice(2), env = process.env) {
  const opts = parseArgs(argv);
  if (opts.dryRun) {
    const { budget, slots } = planOnly(opts);
    await fs.mkdir(opts.out, { recursive: true });
    await fs.writeFile(
      path.join(opts.out, "manifest.json"),
      JSON.stringify({ date: opts.date, configVersion: CONFIG_VERSION, budget, slots }, null, 2)
    );
    const perStyle = Object.fromEntries(
      Object.keys(COLORING_STYLES).map(k => [
        k || "classic",
        slots.filter(s => s.style === k).length,
      ])
    );
    console.log(
      JSON.stringify({
        date: opts.date,
        plannedImages: budget.plannedImages,
        neurons: budget.plannedNeurons,
        fitsLine: budget.fitsLine,
        perStyle,
      })
    );
    return { mode: "dry-run", budget };
  }
  const result = await bakeLive(opts, env);
  console.log(JSON.stringify({ date: opts.date, ...result }));
  return result;
}
// --- main end ---

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

export { findSubject };
