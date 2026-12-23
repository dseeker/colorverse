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
const nv = e.NVIDIA_API;
const prompt = "black and white coloring book page, a friendly dinosaur in a jungle, bold clean outlines, pure white background, no shading, no text";
const base = { prompt, width: 1024, height: 1024, steps: 4 };
const tries = ["a simple line drawing of a cat", "coloring page of a flower, black outlines on white", "a red apple on a table, photo"].map((p) => ["black-forest-labs/flux.2-klein-4b", { ...base, prompt: p }]);
let n = 0;
for (const [model, b] of tries)
  await call(`nvidia-img ${model}`, `https://ai.api.nvidia.com/v1/genai/${model}`, nv, b, (j) => {
    const b64 = j.artifacts?.[0]?.base64 ?? j.image ?? j.data?.[0]?.b64_json;
    if (!b64) return `no image, keys=${Object.keys(j)}`;
    const buf = Buffer.from(b64, "base64");
    fs.writeFileSync(`out/${model.split("/")[1]}-${n++}.jpg`, buf);
    console.log(`B64 ${n - 1} ${buf.toString("base64")}`);
    return `image ${buf.length} bytes ${j.artifacts?.[0]?.finishReason ?? ""}`;
  });
