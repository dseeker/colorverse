// --- buildMultipart start ---
function buildMultipart(fields) {
  const boundary = `----probeBoundary${Math.random().toString(16).slice(2)}`;
  let text = "";
  for (const [name, value] of Object.entries(fields)) {
    text += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  }
  text += `--${boundary}--\r\n`;
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}
// --- buildMultipart end ---

// --- base64ToBytes start ---
function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
// --- base64ToBytes end ---

// --- runSize start ---
async function runSize(env, size) {
  const { body, contentType } = buildMultipart({
    prompt: "coloring page of a cat sitting, bold black line art, white background",
    width: String(size),
    height: String(size),
  });
  const started = Date.now();
  const response = await env.AI.run("@cf/black-forest-labs/flux-2-klein-4b", {
    multipart: { body, contentType },
  });
  if (!response?.image) {
    throw new Error("no image in AI response");
  }
  const bytes = base64ToBytes(response.image);
  return { size, ms: Date.now() - started, bytes: bytes.length };
}
// --- runSize end ---

// --- fetch start ---
export default {
  async fetch(request, env) {
    const size = Number(new URL(request.url).searchParams.get("size"));
    if (size !== 512 && size !== 1024) {
      return new Response("size must be 512 or 1024", { status: 400 });
    }
    try {
      return Response.json(await runSize(env, size));
    } catch (err) {
      return Response.json({ size, error: String(err) }, { status: 500 });
    }
  },
};
// --- fetch end ---
