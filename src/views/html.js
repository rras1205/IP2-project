export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    const replacements = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return replacements[character];
  });
}

export function page(user, title, content, scripts = []) {
  const nav = user
    ? `<header class="topbar"><a class="brand" href="/">IRIS</a><nav aria-label="Main navigation">
        <a href="/incidents">${user.role === "L1" ? "My customer issues" : "Incidents"}</a><a href="/playbooks">Playbooks</a>
        <a href="/triage/call">Call triage</a>
        ${["L2", "L3"].includes(user.role) ? '<a href="/tools/log-analyzer">Log analyzer</a>' : ""}
        <a href="/resolutions">Resolutions</a><a href="/search">Knowledge search</a>
        ${user.role === "Manager" ? '<a href="/dashboard">Analytics</a><details class="nav-dropdown"><summary>Reports</summary><div class="nav-dropdown-menu"><a href="/reports/summary">Executive summary</a><a href="/reports/incidents.csv">Incident export (CSV)</a><a href="/reports/escalations.csv">Escalation export (CSV)</a><a href="/reports/root-causes.csv">Root-cause export (CSV)</a></div></details>' : ""}
      </nav><div class="user-menu"><span>${escapeHtml(user.display_name)} · ${escapeHtml(roleLabel(user.role))}</span>
        <form method="post" action="/logout" class="inline-form"><input type="hidden" name="_csrf" value="${escapeHtml(user.csrfToken)}"><button class="link-button" type="submit">Log out</button></form>
      </div></header>`
    : "";
  const scriptTags = scripts
    .map((source) => `<script src="${escapeHtml(source)}" defer></script>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="IRIS incident knowledge management"><title>${escapeHtml(title)} · IRIS</title><link rel="stylesheet" href="/style.css">${scriptTags}</head><body>${nav}<main class="${user ? "container" : "auth-container"}"><div class="page-heading"><div><p class="eyebrow">Incident Resolution and Intelligence System</p><h1>${escapeHtml(title)}</h1></div></div>${content}</main><footer><span>IRIS · Simulated project data only</span></footer></body></html>`;
}

function roleLabel(role) {
  return (
    { L1: "Customer Support Agent (L1)", L2: "L2 Support Engineer", L3: "L3 Support Engineer", Manager: "Support Manager" }[
      role
    ] || role
  );
}

export function notice(message, kind = "info") {
  const role = kind === "error" ? "alert" : "status";
  const live = kind === "error" ? "assertive" : "polite";
  return message
    ? `<p class="notice ${kind}" role="${role}" aria-live="${live}">${escapeHtml(message)}</p>`
    : "";
}

export function emptyState(message) {
  return `<div class="empty-state"><p>${escapeHtml(message)}</p></div>`;
}

export function field(name, label, value = "", options = {}) {
  const required = options.required ? " required" : "";
  const maxLength = options.maxLength || 2000;
  const id = options.id || name;
  const errorId = `${id}-error`;
  const error = options.error
    ? `<span class="field-error" id="${escapeHtml(errorId)}">${escapeHtml(options.error)}</span>`
    : "";
  const accessibility = options.error
    ? ` aria-invalid="true" aria-describedby="${escapeHtml(errorId)}"`
    : "";
  if (options.select) {
    const choices = options.select
      .map(
        (choice) =>
          `<option value="${escapeHtml(choice)}"${choice === value ? " selected" : ""}>${escapeHtml(choice)}</option>`,
      )
      .join("");
    return `<div class="field"><label for="${escapeHtml(id)}">${escapeHtml(label)}</label><select id="${escapeHtml(id)}" name="${escapeHtml(name)}"${required}${accessibility}>${choices}</select>${error}</div>`;
  }
  if (options.textarea) {
    return `<div class="field"><label for="${escapeHtml(id)}">${escapeHtml(label)}</label><textarea id="${escapeHtml(id)}" name="${escapeHtml(name)}" rows="${options.rows || 4}" maxlength="${maxLength}"${required}${accessibility}>${escapeHtml(value)}</textarea>${error}</div>`;
  }
  return `<div class="field"><label for="${escapeHtml(id)}">${escapeHtml(label)}</label><input id="${escapeHtml(id)}" name="${escapeHtml(name)}" value="${escapeHtml(value)}" maxlength="${maxLength}"${required}${accessibility}>${error}</div>`;
}

export function csrfInput(session) {
  return `<input type="hidden" name="_csrf" value="${escapeHtml(session.csrfToken)}">`;
}

export function detailList(items) {
  return `<dl class="details">${items.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value || "—").replace(/\n/g, "<br>")}</dd></div>`).join("")}</dl>`;
}

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'self'",
};

export function send(response, status, body, contentType = "text/html; charset=utf-8", headers = {}) {
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": contentType,
    ...headers,
  });
  response.end(body);
}

export function sendHtml(response, status, body) {
  send(response, status, body);
}

export function redirect(response, location) {
  response.writeHead(303, { Location: location, "Cache-Control": "no-store" });
  response.end();
}

export function sendError(response, error) {
  const status = Number.isInteger(error.status) ? error.status : 500;
  if (status >= 500) console.error("IRIS request failed:", error);
  const message =
    status >= 500
      ? "The request could not be completed. Check the server log for details."
      : error.message;
  sendHtml(
    response,
    status,
    page(
      null,
      status === 500 ? "Server error" : "Request error",
      `${notice(message, "error")}<p><a class="button" href="/">Return to IRIS</a></p>`,
    ),
  );
}
