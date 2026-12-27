"use strict";
const $ = (id) => document.getElementById(id);
const FLOWS = {
  pharmacy: { label: "💊 Pharmacy", hint: "Pickup, dosage instructions, allergies. Dosage is always confirmed in writing before the customer leaves.",
    phrases: ["Your prescription is ready.", "Take one tablet twice a day with food.", "Do you have any allergies?", "Please wait five minutes."] },
  clinic: { label: "🏥 Clinic check-in", hint: "Appointments and interpreter requests. Anything clinical escalates to a qualified interpreter.",
    phrases: ["What time is your appointment?", "Please take a seat, we will call your name on the screen.", "I will book an interpreter for you.", "Do you need help filling in this form?"] },
  library: { label: "📚 Library", hint: "Finding books, renewals, events — the everyday counter where no interpreter is ever booked.",
    phrases: ["I can help you find that book.", "Your card is renewed for one year.", "The reading room is upstairs.", "Would you like a printed receipt?"] },
  campus: { label: "🎓 Campus desk", hint: "Student services, ID cards, room bookings for Deaf students and staff.",
    phrases: ["Your student card is ready to collect.", "The office opens at nine tomorrow.", "Please sign here.", "I will email you the summary."] },
};
let flow = "pharmacy";
const conversation = [];

async function pollJob(id) {
  for (let i = 0; i < 120; i++) {
    const r = await fetch(`/api/jobs/${id}`);
    const job = await r.json();
    if (job.status === "done") return job.result;
    if (job.status === "error") throw new Error(job.error || "job failed");
    await new Promise((res) => setTimeout(res, 700));
  }
  throw new Error("Timed out waiting for the API job");
}
async function postJob(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return pollJob(data.id);
}

function renderFlows() {
  $("flows").innerHTML = "";
  for (const [key, f] of Object.entries(FLOWS)) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = f.label;
    b.setAttribute("aria-pressed", String(key === flow));
    b.onclick = () => { flow = key; renderFlows(); };
    $("flows").appendChild(b);
  }
  $("flowHint").textContent = FLOWS[flow].hint;
  $("phraseChips").innerHTML = "";
  for (const p of FLOWS[flow].phrases) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = p;
    b.onclick = () => { $("staffText").value = p; };
    $("phraseChips").appendChild(b);
  }
  if (FLOWS[flow]) $("sampleSel").value = ["pharmacy", "clinic", "library"].includes(flow) ? flow : "pharmacy";
}

function renderLog() {
  $("log").innerHTML = conversation.map((m) =>
    `<li><span class="who">${m.who}:</span> ${m.text.replace(/</g, "&lt;")}</li>`).join("")
    || "<li class='hint'>Nothing yet — confirmed messages from both sides collect here.</li>";
}
function addToLog(who, text) {
  if (!text.trim()) return;
  conversation.push({ who, text: text.trim() });
  renderLog();
}

$("recognizeBtn").onclick = async () => {
  const btn = $("recognizeBtn"); btn.disabled = true; btn.textContent = "Translating…";
  try {
    let body = { sampleId: $("sampleSel").value, model: $("modelSel").value };
    const file = $("videoFile").files[0];
    if (file) {
      if (file.size > 3_000_000) throw new Error("Demo limit: video must be under 3 MB (a short 15-30 second clip).");
      body = { sampleId: "upload", model: body.model, mimeType: file.type || "video/mp4",
        base64Video: await new Promise((res, rej) => {
          const fr = new FileReader();
          fr.onload = () => res(String(fr.result).split(",")[1]);
          fr.onerror = rej; fr.readAsDataURL(file);
        }) };
    }
    const result = await postJob("/api/sign-translations", body);
    const segments = result.segments || [];
    $("recognized").innerHTML = segments.map((s) => {
      const pct = Math.round((s.confidence ?? 0) * 100);
      const low = pct < 90 ? " conf-low" : "";
      return `<div class="segment"><div>${s.text.replace(/</g, "&lt;")}</div>
        <div class="meta">${s.startSec.toFixed(1)}s–${s.endSec.toFixed(1)}s ·
        <span class="${low}">confidence ${pct}%${pct < 90 ? " — please confirm or re-sign" : ""}</span></div></div>`;
    }).join("") + (result.fallback
      ? "<p class='hint'>Live call failed, so this is a labelled mock result — not real recognition.</p>"
      : result.mode === "mock"
      ? "<p class='hint'>Demo mock result — connect the Sign-Speak API key to run real IRIS 5 recognition.</p>"
      : `<p class='hint'>Live IRIS 5 result${result.confidence != null ? `, overall confidence ${Math.round(result.confidence * 100)}%` : ""}.</p>`);
    $("confirmText").value = segments.map((s) => s.text).join(" ");
  } catch (e) {
    $("recognized").innerHTML = `<p class="conf-low">Could not translate: ${e.message}. You can type instead — the counter keeps working.</p>`;
  } finally { btn.disabled = false; btn.textContent = "Translate signing"; }
};

$("videoFile").onchange = () => {
  const f = $("videoFile").files[0];
  if (f) { $("preview").src = URL.createObjectURL(f); $("preview").hidden = false; }
};
$("speakBtn").onclick = () => {
  const text = $("confirmText").value.trim();
  if (!text) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = "en-US";
  speechSynthesis.cancel(); speechSynthesis.speak(u);
};
$("addSignBtn").onclick = () => addToLog("Customer (signed, confirmed)", $("confirmText").value);
$("addStaffBtn").onclick = () => addToLog("Staff", $("staffText").value);
document.querySelectorAll(".clarify").forEach((b) => b.onclick = () => addToLog("Customer", b.textContent));
$("interpreterBtn").onclick = () => {
  $("interpreterNote").hidden = false;
  addToLog("Customer", "Request a qualified interpreter, please.");
};

$("micBtn").onclick = () => {
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Rec) { $("staffText").placeholder = "Dictation is not available in this browser — please type."; return; }
  const rec = new Rec(); rec.lang = "en-US";
  rec.onresult = (e) => { $("staffText").value = e.results[0][0].transcript; };
  rec.start();
};

$("avatarBtn").onclick = async () => {
  const text = $("staffText").value.trim();
  if (!text) return;
  const btn = $("avatarBtn"); btn.disabled = true; btn.textContent = "Generating avatar…";
  try {
    const result = await postJob("/api/sign-generations", { text });
    if (result.avatarVideoUrl) {
      $("avatarBox").innerHTML = `<video controls autoplay playsinline src="${result.avatarVideoUrl}"></video>
        <p class="signing-words">${text.replace(/</g, "&lt;")}</p>`;
    } else {
      // Mock/fallback: timed caption card standing in for the avatar video.
      const words = text.split(/\s+/);
      $("avatarBox").innerHTML =
        `<p class="hint">${result.fallback ? "Live call failed — labelled mock captions, no avatar video." : "Demo mock — in live mode the Sign-Speak signing avatar video plays here."}</p>
         <p class="signing-words">${words.map((w, i) => `<span id="w${i}">${w.replace(/</g, "&lt;")}</span>`).join(" ")}</p>`;
      if (!document.body.classList.contains("reduce-motion")) {
        words.forEach((_, i) => setTimeout(() => {
          words.forEach((__, j) => $(`w${j}`)?.classList.toggle("on", i === j));
        }, i * 450));
      }
    }
  } catch (e) {
    $("avatarBox").innerHTML = `<p class="conf-low">Avatar failed: ${e.message}. Captions still work:</p>
      <p class="signing-words">${text.replace(/</g, "&lt;")}</p>`;
  } finally { btn.disabled = false; btn.textContent = "Show as signing avatar"; }
};

$("downloadBtn").onclick = () => {
  const text = `CounterBridge summary — ${FLOWS[flow].label}\n\n` +
    conversation.map((m) => `${m.who}: ${m.text}`).join("\n") + "\n";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = "counterbridge-summary.txt"; a.click();
  URL.revokeObjectURL(a.href);
};
$("clearBtn").onclick = () => {
  conversation.length = 0; renderLog();
  $("confirmText").value = ""; $("staffText").value = ""; $("recognized").innerHTML = "";
  speechSynthesis.cancel();
};

let scale = 1;
$("fontBtn").onclick = () => { scale = scale >= 1.5 ? 1 : scale + 0.25; document.documentElement.style.setProperty("--scale", scale); };
$("contrastBtn").onclick = (e) => {
  const on = document.body.classList.toggle("hc");
  e.currentTarget.setAttribute("aria-pressed", String(on));
};
$("motionBtn").onclick = (e) => {
  const on = document.body.classList.toggle("reduce-motion");
  e.currentTarget.setAttribute("aria-pressed", String(on));
};

fetch("/api/health").then((r) => r.json()).then((h) => {
  const b = $("modeBanner");
  if (h.mode === "live" && h.keyConfigured) {
    b.textContent = "Live mode: connected to the Sign-Speak API. Free for judges through the judging period.";
  } else {
    b.classList.add("mock");
    b.textContent = "Demo mock mode: the full counter flow works, but recognition/avatar results are labelled samples until the Sign-Speak API key is connected on the server.";
  }
}).catch(() => { $("modeBanner").textContent = "Could not reach the CounterBridge server."; });

renderFlows();
renderLog();
