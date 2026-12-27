// Smoke tests: node test.mjs  (starts the server on an ephemeral port)
import { server, estimateUsd, MOCK_SAMPLES, normalizeSegments } from "./server.mjs";
import assert from "node:assert";

assert.equal(estimateUsd("iris.5.view", 1), 0.2);
assert.equal(estimateUsd("avatarBatch", 2), 0.8);
assert.ok(MOCK_SAMPLES.pharmacy.length >= 2);
// Real v1 translation shape, live-verified 2026-12-26 (avatar roundtrip):
const liveSegs = normalizeSegments({ confidence: 0.944, text: "Your prescription is ready. Take one tablet twice a day.",
  segments: [{ start: 0.3, end: 1.733, text: "Your prescription is ready." },
             { start: 1.9, end: 4.0, text: "Take one tablet twice a day." }] });
assert.equal(liveSegs.length, 2);
assert.equal(liveSegs[0].startSec, 0.3); assert.equal(liveSegs[1].endSec, 4.0);
assert.equal(liveSegs[0].confidence, 0.944);

await new Promise((res) => server.listen(0, res));
const base = `http://127.0.0.1:${server.address().port}`;
const j = async (path, opts) => { const r = await fetch(base + path, opts); return [r.status, await r.json()]; };

const [hs, health] = await j("/api/health");
assert.equal(hs, 200); assert.equal(health.mode, "mock");

const [s1, job1] = await j("/api/sign-translations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sampleId: "clinic", model: "iris.5.view" }) });
assert.equal(s1, 202);
await new Promise((r) => setTimeout(r, 1100));
const [, done1] = await j(`/api/jobs/${job1.id}`);
assert.equal(done1.status, "done");
assert.match(done1.result.segments[0].text, /appointment/);
assert.equal(done1.result.mode, "mock");

const [s2, job2] = await j("/api/sign-generations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Your prescription is ready." }) });
assert.equal(s2, 202);
await new Promise((r) => setTimeout(r, 1100));
const [, done2] = await j(`/api/jobs/${job2.id}`);
assert.equal(done2.result.captionSegments.length, 4);

const [s3] = await j("/api/sign-generations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: " " }) });
assert.equal(s3, 400);
const [s4] = await j("/api/jobs/nope");
assert.equal(s4, 404);
const home = await fetch(base + "/");
assert.equal(home.status, 200);
assert.match(await home.text(), /CounterBridge/);

server.close();
console.log("ALL TESTS PASS");
