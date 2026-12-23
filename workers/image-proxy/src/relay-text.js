/**
 * Optional Relay text provider for the daily bake (OpenAI-compatible, streaming).
 * Off unless TEXT_PROVIDER is "relay" and the RELAY_API_KEY secret is set.
 * Never throws: null tells the caller to use Workers AI.
 */
export const RELAY_TEXT_URL = "https://llm.endemicmedia.com/v1/chat/completions";
// Concrete ids, in order: "auto" aliases can change the served model.
export const RELAY_TEXT_MODELS = ["deepseek-v4.1-flash", "glm-5.3-flash"];
// Hidden reasoning counts against max_tokens; below about 5000 replies get cut off.
export const RELAY_MAX_TOKENS = 8000;
export const RELAY_ATTEMPT_TIMEOUT_MS = 60000;
// All Relay attempts together, so a tick ends well before the next cron tick.
export const RELAY_TOTAL_TIMEOUT_MS = 150000;
export const RELAY_RETRY_DELAY_MS = 5000;

// --- relayEnabled start ---
export function relayEnabled(env) {
  return env.TEXT_PROVIDER === "relay" && Boolean(env.RELAY_API_KEY);
}
// --- relayEnabled end ---

// The answer text of a finished stream. Throws on an error event or a cut-off reply.
// --- readRelayStream start ---
export function readRelayStream(body) {
  let content = "";
  let finish = null;
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) {
      continue;
    }
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      continue;
    }
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      continue;
    }
    if (event.error) {
      throw new Error(`stream error ${event.error.code ?? "unknown"}`);
    }
    const choice = event.choices?.[0];
    content += choice?.delta?.content ?? "";
    finish = choice?.finish_reason ?? finish;
  }
  if (finish !== "stop") {
    throw new Error(`finish_reason ${finish ?? "missing"}`);
  }
  return content;
}
// --- readRelayStream end ---

// --- requestRelay start ---
async function requestRelay(env, model, messages, timeoutMs) {
  const response = await fetch(RELAY_TEXT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RELAY_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model, messages, max_tokens: RELAY_MAX_TOKENS, stream: true }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.retry = response.status === 502 || response.status === 503;
    throw error;
  }
  return readRelayStream(await response.text());
}
// --- requestRelay end ---

/**
 * First reply that `accept` takes, as { raw, provider }, or null. Each model gets
 * one retry on 502/503.
 */
// --- relayText start ---
export async function relayText(env, messages, accept = () => true, options = {}) {
  if (!relayEnabled(env)) {
    return null;
  }
  const retryDelayMs = options.retryDelayMs ?? RELAY_RETRY_DELAY_MS;
  const deadline = Date.now() + (options.totalTimeoutMs ?? RELAY_TOTAL_TIMEOUT_MS);
  for (const model of RELAY_TEXT_MODELS) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return null;
      }
      try {
        const raw = await requestRelay(
          env,
          model,
          messages,
          Math.min(remaining, RELAY_ATTEMPT_TIMEOUT_MS)
        );
        if (accept(raw)) {
          return { raw, provider: `relay:${model}` };
        }
        console.warn(`[bake] relay ${model}: reply rejected`);
        break;
      } catch (err) {
        console.warn(`[bake] relay ${model} failed: ${err.message}`);
        if (!err.retry || attempt === 2) {
          break;
        }
        await new Promise(resolve => setTimeout(resolve, retryDelayMs));
      }
    }
  }
  return null;
}
// --- relayText end ---
