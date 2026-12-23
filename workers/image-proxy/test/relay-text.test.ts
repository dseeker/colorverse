import { describe, it, expect, vi, afterEach } from "vitest";
import { relayText, readRelayStream, RELAY_TEXT_MODELS } from "../src/relay-text.js";
import { BAKE_TEXT_CALL_ESTIMATE, BAKE_TEXT_MODEL, freshState, runTextStep } from "../src/bake.js";
import { textBatches } from "../../../src/shared/bake-core.js";

const DAY = "2026-12-23";
const ENV = { TEXT_PROVIDER: "relay", RELAY_API_KEY: "test-key" };

// --- sse start ---
function sse(content: string, finish = "stop"): Response {
  const events = [
    { choices: [{ delta: { content } }] },
    { choices: [{ delta: {}, finish_reason: finish }] },
  ];
  const body = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200 });
}
// --- sse end ---

// --- goodReply start ---
function goodReply(): string {
  const subjects = textBatches(DAY)[0].flatMap((g: any) => g.subjects);
  return JSON.stringify({
    items: Object.fromEntries(
      subjects.map((s: any) => [s.id, { title: `Relay ${s.id}`, description: "A nice picture." }])
    ),
  });
}
// --- goodReply end ---

// --- makeEnv start ---
function makeEnv(extra: Record<string, string> = ENV) {
  const run = vi.fn(async () => ({ response: goodReply() }));
  return { AI: { run }, IMAGE_CACHE: { get: async () => null }, ...extra };
}
// --- makeEnv end ---

// --- stubFetch start ---
function stubFetch(...replies: Array<() => Response>) {
  let call = 0;
  const mock = vi.fn(async (_url: string, _init: any) =>
    replies[Math.min(call++, replies.length - 1)]()
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}
// --- stubFetch end ---

// --- modelsAsked start ---
function modelsAsked(mock: ReturnType<typeof stubFetch>) {
  return mock.mock.calls.map(([, init]) => JSON.parse(init.body).model);
}
// --- modelsAsked end ---

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("relayText", () => {
  it("is off without the var or the secret", async () => {
    const mock = stubFetch(() => sse("x"));
    expect(await relayText({ RELAY_API_KEY: "k" }, [])).toBeNull();
    expect(await relayText({ TEXT_PROVIDER: "relay" }, [])).toBeNull();
    expect(mock).not.toHaveBeenCalled();
  });

  it("streams from the pinned first model", async () => {
    const mock = stubFetch(() => sse("hello"));
    expect(await relayText(ENV, [])).toEqual({
      raw: "hello",
      provider: `relay:${RELAY_TEXT_MODELS[0]}`,
    });
    const body = JSON.parse(mock.mock.calls[0][1].body);
    expect(body).toMatchObject({ stream: true, max_tokens: 8000 });
    expect(mock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("retries a 502 once, then moves to the next model", async () => {
    const bad = () => new Response("Proxy Error", { status: 502 });
    const mock = stubFetch(bad, bad, () => sse("ok"));
    const reply = await relayText(ENV, [], undefined, { retryDelayMs: 0 });
    expect(reply?.provider).toBe(`relay:${RELAY_TEXT_MODELS[1]}`);
    expect(modelsAsked(mock)).toEqual([
      RELAY_TEXT_MODELS[0],
      RELAY_TEXT_MODELS[0],
      RELAY_TEXT_MODELS[1],
    ]);
  });

  it("returns null when every model times out", async () => {
    const mock = stubFetch(() => {
      throw new DOMException("timed out", "TimeoutError");
    });
    expect(await relayText(ENV, [])).toBeNull();
    expect(mock).toHaveBeenCalledTimes(RELAY_TEXT_MODELS.length);
  });

  it("rejects a cut-off or errored stream", () => {
    expect(() => readRelayStream('data: {"choices":[{"finish_reason":"length"}]}')).toThrow();
    expect(() => readRelayStream('data: {"error":{"code":"timeout"}}')).toThrow();
    expect(() => readRelayStream('data: {"choices":[{"delta":{"content":"a"}}]}')).toThrow();
  });
});

describe("text step with Relay", () => {
  it("uses the Relay reply and charges no neurons", async () => {
    stubFetch(() => sse(goodReply()));
    const env = makeEnv();
    const state: any = freshState(DAY);
    const result = await runTextStep(env, state);
    expect(result.outcome).toBe("ok");
    expect(state.textProvider).toBe(`relay:${RELAY_TEXT_MODELS[0]}`);
    expect(state.textSpent).toBe(0);
    expect(state.spent).toBe(0);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("falls back to Workers AI when Relay replies are unusable", async () => {
    const mock = stubFetch(() => sse('{"items":{"horizon":{"title":"x","description":"y"}}}'));
    const env = makeEnv();
    const state: any = freshState(DAY);
    const result = await runTextStep(env, state);
    expect(modelsAsked(mock)).toEqual(RELAY_TEXT_MODELS);
    expect(result.outcome).toBe("ok");
    expect(state.textProvider).toBe("workers-ai");
    expect(state.textSpent).toBe(BAKE_TEXT_CALL_ESTIMATE);
    expect(env.AI.run).toHaveBeenCalledWith(BAKE_TEXT_MODEL, expect.anything());
  });

  it("uses Workers AI without calling Relay when the secret is missing", async () => {
    const mock = stubFetch(() => sse(goodReply()));
    const env = makeEnv({ TEXT_PROVIDER: "relay" });
    const state: any = freshState(DAY);
    await runTextStep(env, state);
    expect(mock).not.toHaveBeenCalled();
    expect(state.textProvider).toBe("workers-ai");
  });
});
