import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openDatabase } from "../src/db.js";
import { createIrisServer } from "../src/server.js";

let server;
let db;
let baseUrl;
let cookie;
let csrfToken;

before(async () => {
  db = openDatabase(":memory:");
  ({ server } = createIrisServer({ db }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const loginPage = await fetch(`${baseUrl}/login`, { redirect: "manual" });
  const loginCookie = loginPage.headers.get("set-cookie").split(";")[0];
  const loginHtml = await loginPage.text();
  const loginCsrf = loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const login = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: loginCookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: loginCsrf,
      username: "support.agent",
      password: "IrisDemo!2026",
    }),
  });
  cookie = login.headers.get("set-cookie").split(";")[0];
  const triagePage = await fetch(`${baseUrl}/triage/call`, {
    headers: { Cookie: cookie },
  });
  const html = await triagePage.text();
  csrfToken = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.equal(triagePage.status, 200);
  assert.ok(csrfToken);
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  db.close();
});

function postTranscript(transcript) {
  return fetch(`${baseUrl}/triage/call`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      "Content-Type": "text/plain",
      "X-CSRF-Token": csrfToken,
    },
    body: transcript,
  });
}

test("transcript triage extracts findings and recommends an existing L1 playbook", async () => {
  const response = await postTranscript(
    'The customer reports face verification fails during onboarding with error message: "Face match threshold not met" and error ERR-eKYC-402. The face scan does not complete.',
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.category, "eKYC & Onboarding");
  assert.ok(result.errors.includes("ERR-eKYC-402"));
  assert.ok(result.errors.includes("Face match threshold not met"));
  assert.match(result.recommendation.label, /^Resolved at L1 via Playbook #\d+$/);
  assert.ok(result.playbook);
  assert.ok(result.relatedResolution);
  assert.equal(result.transcriptSource, "Provided transcript");
  assert.match(result.transcript, /Face match threshold not met/);
  assert.match(result.createIncidentUrl, /^\/incidents\/new\?triage_call_id=\d+$/);

  const triage = db.prepare("SELECT * FROM support_call_triages ORDER BY id DESC").get();
  assert.equal(triage.playbook_id, result.playbook.id);
  assert.equal(triage.error_messages, "ERR-eKYC-402\nFace match threshold not met");
  assert.equal(
    db.prepare("PRAGMA table_info(support_call_triages)").all()
      .some((column) => column.name === "transcript"),
    false,
  );
});

test("unknown call can be escalated and its extracted details prefill a new incident", async () => {
  const response = await postTranscript(
    "The customer is frustrated because the application crashes immediately after opening the settings panel with error ERR-XYZ-999.",
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.recommendation.type, "l2");
  assert.equal(result.category, "Other / Unknown");
  assert.equal(result.sentiment.label, "Frustrated / negative");
  assert.equal(result.errors[0], "ERR-XYZ-999");

  const incidentPage = await fetch(`${baseUrl}${result.createIncidentUrl}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(incidentPage.status, 200);
  const html = await incidentPage.text();
  assert.match(html, /Support call:/);
  assert.match(html, /Other \/ Unknown/);
  assert.match(html, /Call summary:/);
  assert.match(html, /Reported reproduction steps:/);
});

test("MP3/WAV uploads use the labeled zero-dependency mock when no provider is configured", async () => {
  const previousWhisperUrl = process.env.IRIS_WHISPER_URL;
  const previousApiKey = process.env.OPENAI_API_KEY;
  process.env.IRIS_WHISPER_URL = "";
  process.env.OPENAI_API_KEY = "";
  try {
    const form = new FormData();
    form.set("_csrf", csrfToken);
    form.set("audio", new Blob(["academic mock audio"], { type: "audio/wav" }), "login.wav");
    const response = await fetch(`${baseUrl}/triage/call`, {
      method: "POST",
      headers: { Cookie: cookie },
      body: form,
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.transcriptSource, "Academic demo mock (not a real transcription)");
    assert.equal(result.category, "Authentication & Device Binding");
  } finally {
    if (previousWhisperUrl === undefined) delete process.env.IRIS_WHISPER_URL;
    else process.env.IRIS_WHISPER_URL = previousWhisperUrl;
    if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousApiKey;
  }
});

test("triage rejects missing CSRF tokens and unsupported audio extensions", async () => {
  const missingCsrf = await fetch(`${baseUrl}/triage/call`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "text/plain" },
    body: "A customer reports an application error.",
  });
  assert.equal(missingCsrf.status, 403);

  const form = new FormData();
  form.set("_csrf", csrfToken);
  form.set("audio", new Blob(["not audio"], { type: "audio/wav" }), "call.txt");
  const unsupported = await fetch(`${baseUrl}/triage/call`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: form,
  });
  assert.equal(unsupported.status, 415);
  assert.match((await unsupported.json()).error, /\.mp3 or \.wav/);
});

test("audio upload limit applies to the file, not multipart encoding overhead", async () => {
  const form = new FormData();
  form.set("_csrf", csrfToken);
  form.set(
    "audio",
    new Blob([new Uint8Array(12 * 1024 * 1024)], { type: "audio/wav" }),
    "call.wav",
  );
  const accepted = await fetch(`${baseUrl}/triage/call`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: form,
  });
  assert.equal(accepted.status, 200);

  const oversized = new FormData();
  oversized.set("_csrf", csrfToken);
  oversized.set(
    "audio",
    new Blob([new Uint8Array(12 * 1024 * 1024 + 1)], { type: "audio/wav" }),
    "call.wav",
  );
  const rejected = await fetch(`${baseUrl}/triage/call`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: oversized,
  });
  assert.equal(rejected.status, 413);
  assert.match((await rejected.json()).error, /12 MB or smaller/);
});
