import { csrfInput, emptyState, page } from "./html.js";

export function supportCallTriagePage(user) {
  const content = `
    <section class="triage-intro panel">
      <h2>Turn a support call into actionable guidance</h2>
      <p>Upload an MP3/WAV recording or paste a transcript. IRIS extracts symptoms, error messages, and sentiment, then checks the available playbooks and published resolutions.</p>
      <p class="notice warning">Use simulated or appropriately approved recordings only. Do not include customer names, account/card numbers, passwords, PINs, OTPs, or other sensitive personal data. Audio and full transcripts are not retained; extracted findings and summaries are stored to support incident creation. A configured speech-to-text provider receives the audio file.</p>
    </section>
    <section class="panel form-panel">
      <form id="call-triage-form" action="/triage/call" method="post" enctype="multipart/form-data">
        ${csrfInput({ csrfToken: user.csrfToken })}
        <label for="call-audio">Call recording <span class="muted small">MP3 or WAV · maximum 12 MB</span>
          <input id="call-audio" name="audio" type="file" accept=".mp3,.wav,audio/mpeg,audio/wav">
        </label>
        <p class="triage-or muted">Or enter a transcript instead</p>
        <label for="call-transcript">Call transcript
          <textarea id="call-transcript" name="transcript" rows="8" maxlength="8000" placeholder="Paste the caller's reported symptoms, any error message, and steps already attempted."></textarea>
        </label>
        <p class="muted small">Without a configured speech-to-text provider, audio uses a clearly labeled academic mock transcript. Set <code>IRIS_WHISPER_URL</code> for a local OpenAI-compatible Whisper server, or <code>OPENAI_API_KEY</code> for the OpenAI Whisper API.</p>
        <div class="form-actions"><button class="button" type="submit">Analyze support call</button><span id="triage-status" class="muted" role="status" aria-live="polite"></span></div>
      </form>
    </section>
    <section id="triage-result" class="triage-result" aria-live="polite" hidden></section>
    <noscript>${emptyState("Enable JavaScript to submit and display call triage results.")}</noscript>`;
  return page(user, "Support call audio triage", content, ["/support-call-triage.js"]);
}