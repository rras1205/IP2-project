import { csrfInput, emptyState, escapeHtml, page } from "./html.js";

function logLevelClass(level) {
  return `log-level-${String(level || "unknown").toLowerCase()}`;
}

function diagnosticValue(value) {
  return value ? escapeHtml(value) : '<span class="muted">Not detected</span>';
}

function incidentMatches(matches) {
  if (!matches.length) return emptyState("No historical incidents matched the extracted exception or error patterns.");
  return `<div class="record-list">${matches.map((incident) => `
    <article class="record-card log-match">
      <div class="record-meta"><span class="tag">${escapeHtml(incident.category)}</span><span class="tag">${escapeHtml(incident.severity)}</span><span class="tag">${escapeHtml(incident.status)}</span></div>
      <h3>${escapeHtml(incident.title)}</h3>
      <p>${escapeHtml((incident.root_cause || incident.description).slice(0, 300))}</p>
      <p class="muted small">Matched: ${escapeHtml(incident.matchedTerms.join(", "))}</p>
      <a class="button secondary" href="/incidents/${incident.id}">Link to Incident</a>
    </article>`).join("")}</div>`;
}

function resolutionMatches(matches) {
  if (!matches.length) return emptyState("No published resolution matched the extracted exception or error patterns.");
  return `<div class="record-list">${matches.map((resolution) => `
    <article class="record-card log-match">
      <div class="record-meta"><span class="tag verified-solution">Published resolution</span>${resolution.incident_id ? `<a class="tag" href="/incidents/${resolution.incident_id}">Incident #${resolution.incident_id}</a>` : ""}</div>
      <h3><a href="/resolutions/${resolution.id}">${escapeHtml(resolution.title)}</a></h3>
      <p><strong>Fix:</strong> ${escapeHtml(resolution.resolution_steps.slice(0, 300))}</p>
      ${resolution.workaround ? `<p><strong>Workaround:</strong> ${escapeHtml(resolution.workaround.slice(0, 240))}</p>` : ""}
      <p class="muted small">Matched: ${escapeHtml(resolution.matchedTerms.join(", "))}</p>
      ${resolution.incident_id ? `<a class="button secondary" href="/incidents/${resolution.incident_id}">Link to Incident</a>` : ""}
    </article>`).join("")}</div>`;
}

function diagnosticsPanel(diagnostics) {
  const location = diagnostics.rootLocation
    ? `${diagnostics.rootLocation.file}:${diagnostics.rootLocation.line} · ${diagnostics.rootLocation.source}`
    : null;
  const errors = diagnostics.errorPatterns.length
    ? `<ul>${diagnostics.errorPatterns.map((error) => `<li><code>${escapeHtml(error)}</code></li>`).join("")}</ul>`
    : '<p class="muted">No recognizable error patterns.</p>';
  return `<section class="panel log-diagnostics">
    <p class="eyebrow">Parsed diagnostics</p>
    <h2>Log details</h2>
    <dl class="details">
      <div><dt>Timestamp</dt><dd>${diagnosticValue(diagnostics.timestamp)}</dd></div>
      <div><dt>Log level</dt><dd><span class="tag ${logLevelClass(diagnostics.logLevel)}">${escapeHtml(diagnostics.logLevel)}</span></dd></div>
      <div><dt>Exception</dt><dd>${diagnosticValue(diagnostics.exceptionName)}</dd></div>
      <div><dt>Root file / line</dt><dd>${diagnosticValue(location)}</dd></div>
    </dl>
    <h3>Error patterns</h3>${errors}
    <p class="muted small">Search terms: ${diagnostics.searchTerms.length ? diagnostics.searchTerms.map(escapeHtml).join(", ") : "None"}</p>
  </section>`;
}

export function logAnalyzerPage(user, rawLog = "", result = null, error = "") {
  const diagnostics = result
    ? diagnosticsPanel(result.diagnostics)
    : `<section class="panel log-diagnostics"><p class="eyebrow">Parsed diagnostics</p><h2>Log details</h2><p class="muted">Submit logs to extract timestamps, severity, exception details, and the likely crash location.</p></section>`;
  const suggestions = result
    ? `<section class="panel log-suggestions"><p class="eyebrow">Historical knowledge</p><h2>Suggested fixes and workarounds</h2>
        <h3>Incident matches</h3>${incidentMatches(result.matches.incidents)}
        <h3>Resolution matches</h3>${resolutionMatches(result.matches.resolutions)}
      </section>`
    : `<section class="panel log-suggestions"><p class="eyebrow">Historical knowledge</p><h2>Suggested fixes and workarounds</h2><p class="muted">Matching incidents and published resolutions will appear here after analysis.</p></section>`;
  const content = `
    <section class="panel log-analyzer-intro">
      <h2>Investigate application errors with existing IRIS knowledge</h2>
      <p>Paste raw server logs, JSON logs, or Java, Node.js, and Python stack traces. Analysis runs locally against the IRIS SQLite knowledge base.</p>
      <p class="notice warning">Remove credentials, tokens, customer identifiers, and other sensitive values before submitting logs. Submitted text is not retained.</p>
    </section>
    <section class="panel form-panel log-input-panel">
      <form method="post" action="/tools/log-analyzer">
        ${csrfInput({ csrfToken: user.csrfToken })}
        <label for="analyzer-logs">Raw logs or stack trace<textarea id="analyzer-logs" name="logs" rows="12" maxlength="60000" required placeholder="Paste server logs, a JSON log record, or a full stack trace">${escapeHtml(rawLog)}</textarea></label>
        ${error ? `<p class="notice error" role="alert">${escapeHtml(error)}</p>` : ""}
        <div class="form-actions"><button class="button" type="submit">Analyze logs</button></div>
      </form>
    </section>
    <section class="log-analysis-grid" aria-label="Log diagnostics and historical matches">
      ${diagnostics}
      ${suggestions}
    </section>`;
  return page(user, "Log & Stack Trace Analyzer", content);
}
