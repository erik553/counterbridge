# CounterBridge

Two-way sign communication for everyday service counters — pharmacy, clinic
check-in, library, campus desk — where a qualified interpreter is rarely
booked for a two-minute transaction, so Deaf customers are left to lip-read,
type on a phone, or bring a hearing companion.

- **Customer signs →** IRIS 5 recognition returns timed English segments with
  confidence. Low-confidence segments are flagged, and nothing is spoken aloud
  until the customer confirms (or edits) the text. The customer stays in
  control of their own words.
- **Staff speak/type →** captions plus a signing avatar, always together,
  never audio-only. Common counter phrases are one tap away.
- **Both sides** get a written conversation summary to download — dosage
  instructions, appointment times, renewal dates — instead of relying on memory.
- **Escalation is built in:** "Request a qualified interpreter" is a first-class
  button, and the product states plainly that it is for short everyday
  transactions, not medical decisions, legal matters, or emergencies.

Accessibility: large-text toggle, high-contrast mode, reduced-motion mode,
keyboard-focus outlines, aria-live result regions, visual-only cues throughout.

## Run it (judges)

No dependencies. Node ≥ 18:

```bash
node server.mjs          # http://localhost:8787
node test.mjs            # smoke tests
```

Without an API key the app runs in clearly labelled **demo mock mode**: the
full counter flow works with sample recognition/avatar results, so the UX can
be evaluated end-to-end. With a key (below) the same UI runs live IRIS 5.

## Connect the Sign-Speak API (the swap point)

The API key lives **only on the server**; the browser never sees it.

```bash
SIGN_SPEAK_MODE=live \
SIGN_SPEAK_API_KEY=<v1 Secret key from client.sign-speak.com> \
node server.mjs
```

- `v1` (default; models/speech verified live 2026-12-21, generation + translation roundtrip 2026-12-26): Bearer auth,
  `POST /v1/sign/translations` with `{model, input:{url}, sign_language:"ase", language:"en"}`,
  `POST /v1/sign/generations` with `{model:"slg.3.md", input:{text}, ...}`,
  `POST /v1/audio/speech` with `{input}` returning MP3 (live-tested).
  Translation/generation are background jobs (202 `queued`, then poll
  `GET /v1/sign/{translations,generations}/<id>` until `completed`; the server
  does this for you). Translation input is exactly one of `{url}`, `{file_id}`,
  or `{data, mime_type}` (base64 upload). Live roundtrip 2026-12-26: an
  avatar-generated clip fed back into `iris.5.view` returned both sentences
  exactly, timed segments, overall confidence 0.944.
- Locally the key can stay in a credential vault: set
  `SIGN_SPEAK_CONNECTOR_HELPER` to a helper that attaches the credential
  server-side, so no raw key sits in code, files, or environment.
- If a live call fails, the app returns clearly labelled mock results with
  `fallback:true` and the live error, never a silent fake.

## Cost per transaction (official list rates)

Recognition View $0.20/min post-production, avatar $0.40/min batch,
speech-to-text $0.01/min, text-to-speech $0.03/min
(client.sign-speak.com/portal/pricing). A typical 3-minute counter exchange
(≈1 min signing, ≈1 min avatar) costs roughly **$0.60** — cheap enough for a
library or pharmacy to offer at every counter, which is the point. Demo guard
rails: 25 MB / ~1-minute upload cap, 280-character staff messages.

## Honest limitations

- Automatic sign recognition is not an interpreter. CounterBridge says so in
  the UI and routes anything consequential to a qualified interpreter.
- Recognition works best on conversational ASL at normal speed, landscape
  video, waist-up framing (per Sign-Speak guidance); the upload label says so.
- Personal sign names are recognized poorly today; the confirm-and-edit step
  exists exactly for names and numbers.
- Mock mode results are samples, labelled as such everywhere they appear.
