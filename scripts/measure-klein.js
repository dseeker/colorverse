#!/usr/bin/env node
/**
 * Measure flux-2-klein-4b on the live account (prebake-plan-v4 V4, V5).
 *
 *   node scripts/measure-klein.js --n 10 --invalid 2
 *
 * Makes N valid 512x512 calls and optional invalid calls (size 1), then prints a
 * JSON summary. Neuron usage is not returned by the API, so the operator reads
 * the Workers AI usage in the Cloudflare dashboard before and after the run and
 * compares the delta with the expected value printed here.
 */
import { callImage } from "./bake.js";
import { requireEnv } from "./bake.js";

// --- parseMeasureArgs start ---
export function parseMeasureArgs(argv) {
  const opts = { n: 10, invalid: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--n") {
      opts.n = Number(argv[++i]);
    } else if (argv[i] === "--invalid") {
      opts.invalid = Number(argv[++i]);
    } else {
      throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return opts;
}
// --- parseMeasureArgs end ---

// --- measureKlein start ---
export async function measureKlein(opts, env, fetchImpl = fetch) {
  const { accountId, token } = requireEnv(env);
  const valid = [];
  for (let i = 0; i < opts.n; i += 1) {
    const started = Date.now();
    try {
      const buf = await callImage({
        accountId,
        token,
        prompt: `coloring page of a simple flower number ${i + 1}, black and white line art, pure outlines only`,
        fetchImpl,
      });
      valid.push({ ok: true, bytes: buf.length, ms: Date.now() - started });
    } catch (err) {
      valid.push({
        ok: false,
        status: err.status ?? null,
        message: err.message,
        ms: Date.now() - started,
      });
    }
  }
  const invalid = [];
  for (let i = 0; i < opts.invalid; i += 1) {
    try {
      await callImage({ accountId, token, prompt: "x", size: 1, fetchImpl });
      invalid.push({ ok: true });
    } catch (err) {
      invalid.push({ ok: false, status: err.status ?? null, message: err.message });
    }
  }
  const summary = {
    validCalls: valid.length,
    validOk: valid.filter(r => r.ok).length,
    expectedNeurons: Math.round(valid.length * 26.05 * 100) / 100,
    passMark: 266,
    invalidCalls: invalid.length,
    invalidResults: invalid,
    sample: valid.slice(0, 3),
  };
  return summary;
}
// --- measureKlein end ---

// --- main start ---
export async function main(argv = process.argv.slice(2), env = process.env) {
  const summary = await measureKlein(parseMeasureArgs(argv), env);
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}
// --- main end ---

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
