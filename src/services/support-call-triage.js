const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "are", "because", "been", "before",
  "being", "but", "can", "cant", "could", "customer", "does", "during", "for",
  "from", "get", "had", "has", "have", "help", "her", "him", "his", "how",
  "into", "issue", "its", "just", "like", "may", "might", "more", "most",
  "need", "not", "our", "out", "please", "said", "she", "should", "some",
  "such", "than", "that", "the", "their", "them", "then", "there", "they",
  "this", "through", "time", "too", "unable", "under", "use", "was", "were",
  "what", "when", "where", "which", "who", "will", "with", "would", "you",
  "your",
]);

const CATEGORY_RULES = [
  ["eKYC & Onboarding", /\b(ekyc|onboard|face scan|biometric|identity|national id|verification)\b/i],
  ["Authentication & Device Binding", /\b(login|log in|sign in|password|session|token|authentication|device binding|otp)\b/i],
  ["DuitNow & Fund Transfers", /\b(duitnow|transfer|fund transfer|payment|payee|beneficiar)\b/i],
  ["Account & Core Banking Sync", /\b(sync|synchroni[sz]|account|balance|queue|core banking)\b/i],
  ["Cards & Transaction Limits", /\b(card|transaction limit|spending limit|debit|credit)\b/i],
];

const SYMPTOM_TERMS = /\b(fail(?:s|ed|ure)?|error|unable|cannot|can't|won't|doesn't|does not|stuck|slow|timeout|timed out|missing|incorrect|declined|blocked|not working|not loading|crash(?:es|ed)?|issue|problem)\b/i;
const ERROR_PATTERN = /\b(?:ERR(?:[-_ ]+[A-Z0-9-]{2,}|\d{2,})|HTTP\s*[45]\d\d|(?:error|code)\s+(?:is|number)\s+([A-Z0-9][A-Z0-9_-]{2,}))\b/gi;
const NEGATIVE_SENTIMENT = /\b(frustrat(?:ed|ing)|angry|upset|annoyed|disappointed|urgent|unacceptable|worried|concerned|cannot|can't|failed|failure|broken|not working)\b/gi;
const POSITIVE_SENTIMENT = /\b(thank(?:s| you)?|great|good|helpful|resolved|working now|appreciate)\b/gi;

function words(value) {
  return new Set(
    String(value || "")
      .toLocaleLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu)
      ?.filter((word) => !STOP_WORDS.has(word)) || [],
  );
}

function matchedTerms(text, corpus) {
  const queryWords = words(text);
  const corpusWords = words(corpus);
  return [...queryWords].filter((word) => corpusWords.has(word));
}

function findCategory(text) {
  return CATEGORY_RULES.find(([, pattern]) => pattern.test(text))?.[0] || "Other / Unknown";
}

function extractSentences(transcript) {
  return transcript
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function inferSentiment(transcript) {
  const negative = transcript.match(NEGATIVE_SENTIMENT)?.length || 0;
  const positive = transcript.match(POSITIVE_SENTIMENT)?.length || 0;
  if (negative > positive) return { label: "Frustrated / negative", score: negative - positive };
  if (positive > negative) return { label: "Positive", score: positive - negative };
  return { label: "Neutral", score: 0 };
}

function extractErrors(transcript) {
  const codes = transcript.match(ERROR_PATTERN) || [];
  const messages = [
    ...transcript.matchAll(
      /\b(?:error(?:\s+message)?|message)\s*(?:is|:)\s*(?:"([^"\n]{3,160})"|“([^”\n]{3,160})”|([^.!?\n]{3,160}))/gi,
    ),
  ].map((match) => (match[1] || match[2] || match[3]).trim());
  return [...new Set([...codes, ...messages])].slice(0, 8);
}

function rankMatches(transcript, items, searchableFields, inferredCategory) {
  return items
    .map((item) => {
      const corpus = searchableFields.map((field) => item[field] || "").join(" ");
      const terms = matchedTerms(transcript, corpus);
      const categoryMatch = item.category === inferredCategory && inferredCategory !== "Other / Unknown";
      const score = terms.length + (categoryMatch ? 2 : 0);
      return { item, score, terms, categoryMatch };
    })
    .sort((left, right) => right.score - left.score || left.item.id - right.item.id);
}

export function analyzeCall(db, transcript) {
  const sentences = extractSentences(transcript);
  const symptoms = sentences.filter((sentence) => SYMPTOM_TERMS.test(sentence));
  const selectedSymptoms = (symptoms.length ? symptoms : sentences).slice(0, 5);
  const errors = extractErrors(transcript);
  const category = findCategory(transcript);
  const sentiment = inferSentiment(transcript);
  const playbooks = db.prepare("SELECT * FROM playbooks").all();
  const resolutions = db
    .prepare("SELECT * FROM resolutions WHERE review_status = 'Published'")
    .all();
  const playbookMatches = rankMatches(
    transcript,
    playbooks,
    ["title", "category", "investigation_steps", "common_root_causes", "escalation_guidance"],
    category,
  );
  const resolutionMatches = rankMatches(
    transcript,
    resolutions,
    ["title", "root_cause", "resolution_steps", "workaround", "lessons_learned"],
    category,
  );
  const bestPlaybook = playbookMatches[0]?.score > 0 ? playbookMatches[0] : null;
  const bestResolution = resolutionMatches[0]?.score > 0 ? resolutionMatches[0] : null;
  const confidentPlaybook = bestPlaybook &&
    (bestPlaybook.terms.length >= 3 || (bestPlaybook.categoryMatch && bestPlaybook.terms.length >= 1))
    ? bestPlaybook
    : null;
  const confidentResolution = bestResolution &&
    (bestResolution.terms.length >= 3 || (bestResolution.categoryMatch && bestResolution.terms.length >= 1))
    ? bestResolution
    : null;
  const firstSymptom = selectedSymptoms[0] || "Customer reports an issue and requests support.";
  const title = `Support call: ${firstSymptom}`
    .replace(/\s+/g, " ")
    .slice(0, 160)
    .replace(/[.!?]+$/, "");
  const summary = [
    `Customer sentiment: ${sentiment.label}.`,
    `Reported symptoms: ${selectedSymptoms.join(" ") || "No specific symptom was identified."}`,
    errors.length ? `Error messages: ${errors.join(", ")}.` : "",
  ].filter(Boolean).join(" ").slice(0, 1200);
  const reproductionSteps = (selectedSymptoms.length
    ? selectedSymptoms.map((symptom, index) => `${index + 1}. ${symptom}`).join("\n")
    : "The call did not include clear reproduction steps.").slice(0, 1200);
  const recommendation = confidentPlaybook
    ? {
        type: "l1",
        label: `Resolved at L1 via Playbook #${confidentPlaybook.item.id}`,
        reason: "The call matches multiple symptoms or category-specific guidance in an existing playbook.",
      }
    : {
        type: "l2",
        label: "Escalate to L2: High Complexity/Unknown Root Cause",
        reason: "No sufficiently specific playbook match was found for the reported symptoms.",
      };

  return {
    title,
    category,
    summary,
    reproductionSteps,
    symptoms: selectedSymptoms,
    errors,
    sentiment,
    recommendation,
    playbook: confidentPlaybook?.item
      ? { id: confidentPlaybook.item.id, title: confidentPlaybook.item.title, score: confidentPlaybook.score }
      : null,
    relatedResolution: confidentResolution
      ? { id: confidentResolution.item.id, title: confidentResolution.item.title, score: confidentResolution.score }
      : null,
  };
}

export async function transcribeAudio(file) {
  const localWhisperUrl = process.env.IRIS_WHISPER_URL;
  const apiKey = process.env.OPENAI_API_KEY;
  const endpoint = localWhisperUrl || (apiKey ? "https://api.openai.com/v1/audio/transcriptions" : "");

  if (!endpoint) {
    const name = file.filename.toLocaleLowerCase();
    let transcript = "The customer reports an unexpected application error and cannot complete their request. No error code was supplied.";
    if (/login|auth|password|session/.test(name)) {
      transcript = "The customer cannot log in after a password reset. The app displays an expired session token error.";
    } else if (/ekyc|onboard|face|biometric/.test(name)) {
      transcript = 'The customer reports that face verification fails with error ERR-eKYC-402 during onboarding.';
    } else if (/sync|account|balance/.test(name)) {
      transcript = "The customer reports that their account balance is not synchronizing and the displayed balance is missing.";
    }
    return { transcript, source: "Academic demo mock (not a real transcription)" };
  }

  const form = new FormData();
  form.append("file", new Blob([file.buffer], { type: file.contentType }), file.filename);
  if (!localWhisperUrl) form.append("model", "whisper-1");
  form.append("response_format", "json");
  form.append("temperature", "0");
  const headers = apiKey && !localWhisperUrl ? { Authorization: `Bearer ${apiKey}` } : {};
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: form,
    signal: AbortSignal.timeout(5 * 60_000),
  });
  if (!response.ok) {
    throw new Error(`Speech-to-text service returned HTTP ${response.status}.`);
  }
  const result = await response.json();
  if (typeof result.text !== "string" || !result.text.trim()) {
    throw new Error("Speech-to-text service returned no transcript.");
  }
  return { transcript: result.text.trim(), source: localWhisperUrl ? "Local Whisper" : "OpenAI Whisper API" };
}