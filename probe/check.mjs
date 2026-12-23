import fs from "node:fs";
const e = process.env;
fs.mkdirSync("out", { recursive: true });
const clip = (s) => s.replace(/\s+/g, " ").slice(0, 220);
// --- call start ---
async function call(name, url, key, body, onOk) {
  const t = Date.now();
  try {
    const r = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(150000),
    });
    const text = await r.text();
    let info;
    try { info = r.ok && onOk ? onOk(JSON.parse(text)) : clip(text); } catch { info = clip(text); }
    console.log(`RESULT ${name} | ${r.status} | ${Date.now() - t}ms | ${info}`);
  } catch (err) {
    console.log(`RESULT ${name} | ERR | ${Date.now() - t}ms | ${err.message}`);
  }
}
// --- call end ---
const CF = `https://api.cloudflare.com/client/v4`;
const acc = e.CLOUDFLARE_ACCOUNT_ID, cf = e.CLOUDFLARE_API_TOKEN;
await call("cf-token", `${CF}/user/tokens/verify`, cf, null, (j) => j.result.status);
await call("cf-workers-ai", `${CF}/accounts/${acc}/ai/models/search?per_page=1`, cf, null, (j) => `success=${j.success}`);
await call("cf-pages", `${CF}/accounts/${acc}/pages/projects`, cf, null, (j) => j.result.map((p) => p.name).join(","));
await call("cf-workers", `${CF}/accounts/${acc}/workers/scripts`, cf, null, (j) => j.result.map((p) => p.id).join(","));
const R = "https://llm.endemicmedia.com/v1", rk = e.RELAY_API_KEY;
await call("relay-models", `${R}/models`, rk, null, (j) => `${j.data.length} models`);
await call("relay-chat", `${R}/chat/completions`, rk, { model: "deepseek-v4.1-flash", max_tokens: 800, messages: [{ role: "user", content: "Reply OK" }] }, (j) => j.choices[0].message.content);
for (const id of ["mj_b6ae0f6e-464c-443f-bc88-2743cc3c8870", "mj_91364688-25ca-4bbc-8fff-13d1da351a52"])
  await call(`relay-job-${id.slice(0, 11)}`, `${R}/media/jobs/${id}`, rk, null, (j) => `${j.status} ${j.error?.code ?? ""} created=${j.created_at ?? j.created} done=${j.completed_at ?? j.finished_at}`);
const P = "https://gen.pollinations.ai";
await call("pollinations-key", `${P}/account/key`, e.POLLINATIONS_API_KEY, null, (j) => `valid=${j.valid} type=${j.type} budget=${j.pollenBudget}`);
await call("pollinations-chat", `${P}/v1/chat/completions`, e.POLLINATIONS_API_KEY, { model: "openai-fast", messages: [{ role: "user", content: "Reply OK" }] }, (j) => j.choices[0].message.content);
const nv = e.NVIDIA_API;
await call("nvidia-models", "https://integrate.api.nvidia.com/v1/models", nv, null, (j) => `${j.data.length} listed; image-like: ${j.data.map((m) => m.id).filter((i) => /flux|diffusion|sdxl|image|sana/i.test(i)).join(",")}`);
await call("nvidia-chat", "https://integrate.api.nvidia.com/v1/chat/completions", nv, { model: "meta/llama-3.1-8b-instruct", max_tokens: 10, messages: [{ role: "user", content: "Reply OK" }] }, (j) => j.choices[0].message.content);
const prompt = "black and white coloring book page, a friendly dinosaur in a jungle, bold clean outlines, pure white background, no shading, no text";
const flux = { prompt, width: 1024, height: 1024, seed: 1 };
const images = {
  "black-forest-labs/flux.1-schnell": { ...flux, steps: 4 },
  "black-forest-labs/flux.2-klein-4b": { ...flux, steps: 4 },
  "black-forest-labs/flux.1-dev": { ...flux, steps: 28 },
  "stabilityai/stable-diffusion-3-medium": { prompt, aspect_ratio: "1:1", steps: 30, seed: 1 },
  "stabilityai/stable-diffusion-3.5-large": { prompt, aspect_ratio: "1:1", steps: 30, seed: 1 },
  "stabilityai/sdxl-turbo": { text_prompts: [{ text: prompt }], steps: 4, seed: 1 },
  "qwen/qwen-image": { prompt, seed: 1 },
};
for (const [model, body] of Object.entries(images))
  await call(`nvidia-img ${model}`, `https://ai.api.nvidia.com/v1/genai/${model}`, nv, body, (j) => {
    const b64 = j.artifacts?.[0]?.base64 ?? j.image ?? j.data?.[0]?.b64_json;
    if (!b64) return `no image, keys=${Object.keys(j)}`;
    const buf = Buffer.from(b64, "base64");
    fs.writeFileSync(`out/${model.split("/")[1]}.jpg`, buf);
    return `image ${buf.length} bytes ${j.artifacts?.[0]?.finishReason ?? ""}`;
  });
const exp = Number(e.CLAUDE_EXPIRES_AT);
console.log(`RESULT claude-oauth | access=${!!e.CLAUDE_ACCESS_TOKEN} refresh=${!!e.CLAUDE_REFRESH_TOKEN} accessExpired=${exp ? (exp > 1e12 ? exp : exp * 1000) < Date.now() : "unknown"}`);
