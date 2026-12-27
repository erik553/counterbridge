// CounterBridge server — zero dependencies, Node >= 18.
// Mock-first: without SIGN_SPEAK_API_KEY every /api/* job is a labelled mock.
// LIVE v1 (verified 2026-12-21 models/speech; 2026-12-26 generation+translation roundtrip): Bearer key, POST /v1/sign/translations
// {model, input:{url}, sign_language:"ase", language:"en"} (official homepage
// example), POST /v1/sign/generations {model:"slg.3.md", input:{text}, ...},
// POST /v1/audio/speech {input} -> MP3 (live-tested 200). Background jobs
// return 202; poll GET on the job path returned. Key server-side only via
// SIGN_SPEAK_API_KEY, or locally through the custom.sign-speak connector
// helper (surrogate, no raw key): SIGN_SPEAK_CONNECTOR_HELPER=<client.py>.
// Live failure falls back to labelled mock (fallback:true), never silent.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const ROOT = fileURLToPath(new URL("./public/", import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const MODE = process.env.SIGN_SPEAK_MODE === "live" ? "live" : "mock";
const API_KEY = process.env.SIGN_SPEAK_API_KEY || "";
const API_STYLE = process.env.SIGN_SPEAK_API_STYLE || "v1";
const HELPER = process.env.SIGN_SPEAK_CONNECTOR_HELPER || "";
const API_BASE = process.env.SIGN_SPEAK_API_BASE || "https://api.sign-speak.com";

// Official list rates (client.sign-speak.com/portal/pricing, read 2026-12-21).
export const RATES = {
  "iris.5.glimpse": 0.05, "iris.5.glance": 0.125,
  "iris.5.view": 0.20, "iris.5.gaze": 0.30,       // post-production $/min
  avatarBatch: 0.40, stt: 0.01, tts: 0.03,        // $/min
};
export const estimateUsd = (kind, minutes) =>
  Math.round((RATES[kind] ?? 0) * minutes * 10000) / 10000;

// Labelled mock recognition results, keyed by the sample scenarios in the UI.
// In live mode these are replaced by real IRIS segments; the shape is kept
// identical ({text, startSec, endSec, confidence}) so the UI never changes.
export const MOCK_SAMPLES = {
  pharmacy: [
    { text: "Hello, I am here to pick up my prescription.", startSec: 0, endSec: 4.2, confidence: 0.94 },
    { text: "My name is on the label. Please write the instructions down for me.", startSec: 4.6, endSec: 10.1, confidence: 0.89 },
  ],
  clinic: [
    { text: "I have an appointment at two o'clock.", startSec: 0, endSec: 3.8, confidence: 0.92 },
    { text: "I need a sign language interpreter for the doctor, please.", startSec: 4.2, endSec: 9.4, confidence: 0.91 },
  ],
  library: [
    { text: "Can you help me find books about gardening?", startSec: 0, endSec: 4.0, confidence: 0.90 },
    { text: "And I would like to renew my library card.", startSec: 4.4, endSec: 8.2, confidence: 0.88 },
  ],
  upload: [
    { text: "[mock] Recognized signing would appear here as timed English segments.", startSec: 0, endSec: 5.0, confidence: 0.85 },
  ],
};

const jobs = new Map();
function newJob(kind, result, delayMs = 900) {
  const id = randomUUID();
  jobs.set(id, { id, kind, status: "processing", createdAt: Date.now() });
  // delayMs null = live job: completion comes from the API promise, never a timer.
  if (delayMs != null) setTimeout(() => jobs.set(id, { id, kind, status: "done", result }), delayMs);
  return id;
}

async function helperCall(args) {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve, reject) => execFile("python3", [HELPER, ...args],
    { timeout: 180000, maxBuffer: 40_000_000 }, (e, out) => {
      try { const [status, json] = JSON.parse(out); status < 300 ? resolve(json) : reject(new Error(`Sign-Speak HTTP ${status}: ${JSON.stringify(json).slice(0,200)}`)); }
      catch { reject(e || new Error("helper parse failed")); }
    }));
}
async function v1(method, path, body) {
  if (HELPER) {
    // Local vault route: helper attaches the credential, no raw key here.
    // It covers generation-by-text, translation-by-url and job polling;
    // base64 upload needs the direct key route below.
    if (method === "GET") return helperCall(["job", path]);
    if (path.includes("generations")) return helperCall(["generation", body.input.text]);
    if (path.includes("translations") && body.input.url) return helperCall(["translation", body.input.url]);
    throw new Error("base64 upload needs SIGN_SPEAK_API_KEY route (helper covers url/text only)");
  }
  const r = await fetch(`${API_BASE}${path}`, { method,
    headers: { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Sign-Speak HTTP ${r.status}: ${JSON.stringify(json).slice(0,200)}`);
  return json;
}
// Live-verified 2026-12-26: POST returns 202 {id,status:"queued"}; poll
// GET /v1/sign/{generations,translations}/<id> until completed/failed.
// Generation completed in ~4s with output:{url (signed, ~1h),duration_sec};
// translation in ~20s with text, top-level confidence, timed segments.
async function v1Job(path, body, timeoutMs = 180000) {
  let job = await v1("POST", path, body);
  const t0 = Date.now();
  while (!["completed", "failed", "error"].includes(job.status)) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`Sign-Speak job ${job.id} timed out (${job.status})`);
    await new Promise((r) => setTimeout(r, 3000));
    job = await v1("GET", `${path}/${job.id}`);
  }
  if (job.status !== "completed")
    throw new Error(`Sign-Speak job failed: ${JSON.stringify(job.error || job.status).slice(0,200)}`);
  return job;
}
export const normalizeSegments = (raw) => {
  const arr = raw?.segments || raw?.data?.segments || raw?.result?.segments || [];
  const segs = arr.map((x) => ({ text: x.text || x.transcript || "", startSec: x.start ?? x.startSec ?? 0,
    endSec: x.end ?? x.endSec ?? 0, confidence: x.confidence ?? raw?.confidence ?? null })).filter((x) => x.text);
  if (!segs.length && (raw?.text || raw?.transcript))
    segs.push({ text: raw.text || raw.transcript, startSec: 0, endSec: 0, confidence: raw.confidence ?? null });
  return segs;
};
async function liveRecognize({ videoUrl, base64Video, mimeType, model }) {
  // input is exactly one of {file_id}, {url}, {data, mime_type} (API 400, 2026-12-26).
  const input = videoUrl ? { url: videoUrl } : { data: base64Video, mime_type: mimeType || "video/mp4" };
  const raw = await v1Job("/v1/sign/translations",
    { model: model || "iris.5.view", input, sign_language: "ase", language: "en" });
  return { raw, segments: normalizeSegments(raw), confidence: raw.confidence ?? null,
    usageSeconds: raw.usage?.input_seconds ?? null };
}
async function liveGenerate({ text }) {
  const raw = await v1Job("/v1/sign/generations",
    { model: "slg.3.md", input: { text }, sign_language: "ase", language: "en" });
  return { raw, avatarVideoUrl: raw?.output?.url || raw?.video_url || raw?.url || null,
    captionSegments: normalizeSegments(raw), durationSec: raw?.output?.duration_sec ?? null,
    usageSeconds: raw.usage?.input_seconds ?? null };
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}
async function readJson(req) {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 30_000_000) throw new Error("body too large"); }
  return raw ? JSON.parse(raw) : {};
}

export const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/health")
      return send(res, 200, { ok: true, mode: MODE, keyConfigured: Boolean(API_KEY || HELPER), apiStyle: API_STYLE, rates: RATES });

    if (req.method === "POST" && url.pathname === "/api/sign-translations") {
      const b = await readJson(req);
      const model = ["iris.5.glimpse", "iris.5.glance", "iris.5.view", "iris.5.gaze"].includes(b.model) ? b.model : "iris.5.view";
      if (MODE === "live") {
        if (!API_KEY && !HELPER) return send(res, 503, { error: "live mode needs SIGN_SPEAK_API_KEY or SIGN_SPEAK_CONNECTOR_HELPER" });
        if (!b.videoUrl && !b.base64Video) return send(res, 400, { error: "videoUrl or base64Video required in live mode" });
        const id = newJob("sign-translation", null, null);
        liveRecognize({ videoUrl: b.videoUrl, base64Video: b.base64Video, mimeType: b.mimeType, model })
          .then(({ raw, segments, confidence, usageSeconds }) => jobs.set(id, { id, kind: "sign-translation", status: "done", result: { mode: "live", model, segments, confidence, usageSeconds, estUsd: usageSeconds ? estimateUsd(model, usageSeconds / 60) : null } }))
          .catch((e) => jobs.set(id, { id, kind: "sign-translation", status: "done", result: { mode: "mock", fallback: true, model, segments: MOCK_SAMPLES[b.sampleId] || MOCK_SAMPLES.upload, liveError: String(e.message || e) } }));
        return send(res, 202, { id, status: "processing" });
      }
      const segments = MOCK_SAMPLES[b.sampleId] || MOCK_SAMPLES.upload;
      const id = newJob("sign-translation", { mode: "mock", model, segments, estUsd: estimateUsd(model, 0.25) });
      return send(res, 202, { id, status: "processing" });
    }

    if (req.method === "POST" && url.pathname === "/api/sign-generations") {
      const b = await readJson(req);
      const text = String(b.text || "").trim().slice(0, 280);
      if (!text) return send(res, 400, { error: "text required (max 280 chars in demo)" });
      if (MODE === "live") {
        if (!API_KEY && !HELPER) return send(res, 503, { error: "live mode needs SIGN_SPEAK_API_KEY or SIGN_SPEAK_CONNECTOR_HELPER" });
        const id = newJob("sign-generation", null, null);
        liveGenerate({ text })
          .then(({ avatarVideoUrl, captionSegments, durationSec, usageSeconds }) => jobs.set(id, { id, kind: "sign-generation", status: "done", result: { mode: "live", text, avatarVideoUrl, captionSegments, durationSec, usageSeconds, estUsd: usageSeconds ? estimateUsd("avatarBatch", usageSeconds / 60) : null } }))
          .catch((e) => jobs.set(id, { id, kind: "sign-generation", status: "done", result: { mode: "mock", fallback: true, text, avatarVideoUrl: null, liveError: String(e.message || e) } }));
        return send(res, 202, { id, status: "processing" });
      }
      const words = text.split(/\s+/);
      const captionSegments = words.map((w, i) => ({ text: w, startSec: i * 0.45, endSec: (i + 1) * 0.45 }));
      const id = newJob("sign-generation", {
        mode: "mock", text, avatarVideoUrl: null, captionSegments,
        estUsd: estimateUsd("avatarBatch", Math.max(words.length * 0.45, 3) / 60),
      });
      return send(res, 202, { id, status: "processing" });
    }

    const jobMatch = url.pathname.match(/^\/api\/jobs\/([\w-]+)$/);
    if (req.method === "GET" && jobMatch) {
      const job = jobs.get(jobMatch[1]);
      return job ? send(res, 200, job) : send(res, 404, { error: "unknown job" });
    }
    if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "unknown endpoint" });

    const path = normalize(join(ROOT, url.pathname === "/" ? "index.html" : url.pathname));
    if (!path.startsWith(ROOT)) return send(res, 403, { error: "forbidden" });
    const file = await readFile(path).catch(() => null);
    if (!file) return send(res, 404, "not found", "text/plain");
    return send(res, 200, file, MIME[extname(path)] || "application/octet-stream");
  } catch (e) {
    return send(res, 500, { error: String(e.message || e) });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => console.log(`CounterBridge http://localhost:${PORT} mode=${MODE}`));
}
