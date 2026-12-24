import { validCsrfToken } from "../middleware/csrf.js";
import { readTriageRequest } from "../middleware/forms.js";
import { analyzeCall, transcribeAudio } from "../services/support-call-triage.js";
import { send } from "../views/html.js";
import { supportCallTriagePage } from "../views/support-call-triage.js";

const MAX_TRANSCRIPT_LENGTH = 8000;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const ALLOWED_AUDIO_TYPES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "application/octet-stream",
]);
function sendJson(response, status, result) {
  send(response, status, JSON.stringify(result), "application/json; charset=utf-8");
}

function invalidRequest(response, message) {
  sendJson(response, 400, { error: message });
}

function validateAudio(file) {
  const extension = file.filename.toLocaleLowerCase().split(".").at(-1);
  if (!["mp3", "wav"].includes(extension)) {
    return { error: "Audio uploads must be an .mp3 or .wav file.", status: 415 };
  }
  if (!ALLOWED_AUDIO_TYPES.has(file.contentType.toLocaleLowerCase())) {
    return { error: "The uploaded file must be MP3 or WAV audio.", status: 415 };
  }
  if (!file.buffer.length) {
    return { error: "The uploaded audio file is empty.", status: 400 };
  }
  if (file.buffer.length > MAX_AUDIO_BYTES) {
    return { error: "Audio uploads must be 12 MB or smaller.", status: 413 };
  }
  return { extension };
}

function saveTriage(db, userId, analysis) {
  const result = db.prepare(`
    INSERT INTO support_call_triages (
      title, category, summary, reproduction_steps, symptoms, error_messages,
      sentiment, recommendation, playbook_id, resolution_id, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    analysis.title,
    analysis.category,
    analysis.summary,
    analysis.reproductionSteps,
    analysis.symptoms.join("\n"),
    analysis.errors.join("\n"),
    analysis.sentiment.label,
    analysis.recommendation.label,
    analysis.playbook?.id || null,
    analysis.relatedResolution?.id || null,
    userId,
  );
  return Number(result.lastInsertRowid);
}

export async function analyze(context) {
  const request = await readTriageRequest(context.request);
  if (typeof request._csrf !== "string" || !validCsrfToken(request, context.session)) {
    sendJson(context.response, 403, { error: "This form could not be verified. Reload the page and try again." });
    return;
  }

  const uploadedFile = request.audio;
  if (uploadedFile && typeof uploadedFile !== "object") {
    invalidRequest(context.response, "The audio upload is invalid.");
    return;
  }
  const file = uploadedFile?.filename ? uploadedFile : null;
  const fileValidation = file ? validateAudio(file) : null;
  if (fileValidation?.error) {
    sendJson(context.response, fileValidation.status, { error: fileValidation.error });
    return;
  }

  let transcript = typeof request.transcript === "string" ? request.transcript.trim() : "";
  let transcriptSource = "Provided transcript";
  if (transcript && file) {
    transcriptSource = "Provided transcript (audio not sent for transcription)";
  } else if (file) {
    let transcription;
    try {
      transcription = await transcribeAudio({
        ...file,
        contentType: file.contentType === "application/octet-stream"
          ? fileValidation.extension === "mp3" ? "audio/mpeg" : "audio/wav"
          : file.contentType,
      });
    } catch (error) {
      console.error("IRIS call transcription failed:", error);
      sendJson(context.response, 502, { error: "Speech-to-text failed. Check the configured provider and try again." });
      return;
    }
    transcript = transcription.transcript;
    transcriptSource = transcription.source;
  }

  if (!transcript) {
    invalidRequest(context.response, "Enter a call transcript or upload an MP3/WAV audio file.");
    return;
  }
  if (transcript.length > MAX_TRANSCRIPT_LENGTH) {
    invalidRequest(context.response, `Transcripts must be ${MAX_TRANSCRIPT_LENGTH.toLocaleString()} characters or fewer.`);
    return;
  }
  if (transcript.length < 10) {
    invalidRequest(context.response, "The transcript is too short to analyze.");
    return;
  }

  const analysis = analyzeCall(context.db, transcript);
  const triageId = saveTriage(context.db, context.user.id, analysis);
  sendJson(context.response, 200, {
    ...analysis,
    transcript,
    transcriptSource,
    createIncidentUrl: `/incidents/new?triage_call_id=${triageId}`,
  });
}

export function show(context) {
  send(context.response, 200, supportCallTriagePage(context.user));
}