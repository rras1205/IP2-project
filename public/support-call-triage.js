const form = document.querySelector("#call-triage-form");
const status = document.querySelector("#triage-status");
const resultRegion = document.querySelector("#triage-result");

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function listOrMessage(items, emptyMessage) {
  if (!items.length) return element("p", emptyMessage);
  const list = element("ul");
  for (const item of items) list.append(element("li", item));
  return list;
}

function addSection(parent, heading, content) {
  const section = element("section");
  section.append(element("h3", heading), content);
  parent.append(section);
}

function renderResult(result) {
  resultRegion.replaceChildren();
  const article = element(
    "article",
    undefined,
    `panel triage-card ${result.recommendation.type === "l1" ? "triage-l1" : "triage-l2"}`,
  );
  const recommendation = element("div", undefined, "triage-recommendation");
  recommendation.append(
    element("p", "Triage recommendation", "eyebrow"),
    element("h2", result.recommendation.label),
    element("p", result.recommendation.reason),
  );
  article.append(
    recommendation,
    element(
      "p",
      `Transcript source: ${result.transcriptSource} · Category: ${result.category}`,
      "muted small",
    ),
  );
  const transcriptDetails = element("details", undefined, "triage-transcript");
  transcriptDetails.append(
    element(
      "summary",
      result.transcriptSource === "Academic demo mock (not a real transcription)"
        ? "View demo transcript (not transcribed from this audio)"
        : "Review recognized transcript",
    ),
    element("p", result.transcript, "triage-pre"),
  );
  article.append(transcriptDetails);

  const findings = element("div", undefined, "two-column");
  addSection(findings, "Symptoms", listOrMessage(result.symptoms, "No specific symptoms were detected."));
  addSection(findings, "Error messages", listOrMessage(result.errors, "No explicit error codes were detected."));
  article.append(findings);
  article.append(element("p", `Customer sentiment: ${result.sentiment.label}`));
  article.append(element("h3", "Call summary"), element("p", result.summary));

  const details = element("details");
  details.append(element("summary", "Reported reproduction steps"));
  details.append(element("p", result.reproductionSteps, "triage-pre"));
  article.append(details);

  const matches = element("div", undefined, "two-column triage-matches");
  const playbook = result.playbook
    ? element("a", `Playbook #${result.playbook.id}: ${result.playbook.title}`)
    : null;
  if (playbook) playbook.href = `/playbooks/${result.playbook.id}`;
  addSection(
    matches,
    "Playbook match",
    playbook || element("p", "No confident playbook match was found."),
  );
  const resolution = result.relatedResolution
    ? element("a", `Published resolution: ${result.relatedResolution.title}`)
    : null;
  if (resolution) resolution.href = `/resolutions/${result.relatedResolution.id}`;
  addSection(
    matches,
    "Resolution match",
    resolution || element("p", "No closely matched published resolution was found."),
  );
  article.append(matches);
  if (result.recommendation.type === "l2") {
    const action = element("a", "Create Incident from Call", "button");
    action.href = result.createIncidentUrl;
    article.append(action);
  }
  resultRegion.append(article);
  resultRegion.hidden = false;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const audio = form.elements.audio.files[0];
  if (audio && audio.size > 12 * 1024 * 1024) {
    status.textContent = "The audio file exceeds the 12 MB upload limit.";
    return;
  }

  status.textContent = "Analyzing call…";
  form.setAttribute("aria-busy", "true");
  form.querySelector('button[type="submit"]').disabled = true;
  resultRegion.hidden = true;
  try {
    const response = await fetch(form.action, {
      method: "POST",
      body: new FormData(form),
      headers: { Accept: "application/json" },
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Call analysis failed.");
    renderResult(result);
    status.textContent = "Call analysis complete.";
  } catch (error) {
    status.textContent = error.message || "Call analysis failed. Please try again.";
  } finally {
    form.removeAttribute("aria-busy");
    form.querySelector('button[type="submit"]').disabled = false;
  }
});
