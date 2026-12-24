import { escapeHtml } from "./html.js";

function assigneeBadge(incident) {
  if (!incident.assigned_to_name) {
    return '<span class="assignee unassigned">Unassigned</span>';
  }
  const initials = incident.assigned_to_name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0] || "")
    .join("")
    .toUpperCase();
  return `<span class="assignee"><span class="avatar" aria-hidden="true">${escapeHtml(initials)}</span><span>Assigned to ${escapeHtml(incident.assigned_to_name)}</span></span>`;
}

export function incidentCard(incident, { customerFacing = false } = {}) {
  const hierarchyTags = `${incident.is_major_incident ? '<span class="tag major-incident">Major Incident</span>' : ""}${incident.parent_incident_id ? `<span class="tag">Duplicate of #${incident.parent_incident_id}</span>` : ""}`;
  const escalationTag = customerFacing && incident.escalated_to && incident.escalated_to !== "L2 Support"
    ? `<span class="tag">${escapeHtml(incident.escalated_to)}</span>`
    : "";
  const status = customerFacing && incident.escalated_to === "L2 Support"
    ? "Escalated to L2"
    : incident.status;
  const incidentMeta = `<div class="record-meta"><span class="tag">${escapeHtml(incident.category)}</span><span class="tag severity-${escapeHtml(incident.severity.toLowerCase())}">${escapeHtml(incident.severity)}</span><span class="tag">${escapeHtml(status)}</span>${customerFacing ? escalationTag : hierarchyTags}</div>`;
  const footer = customerFacing
    ? `<p class="muted">${escapeHtml(incident.ticket_reference || `Issue #${incident.id}`)} · ${escapeHtml(incident.created_at)}</p>`
    : `<div class="incident-card-footer">${assigneeBadge(incident)}<p class="muted">${escapeHtml(incident.ticket_reference || `Incident #${incident.id}`)} · ${escapeHtml(incident.created_at)}</p></div>`;
  return `<article class="record-card">${incidentMeta}<h3><a href="/incidents/${incident.id}">${escapeHtml(incident.title)}</a></h3><p>${escapeHtml(incident.description)}</p>${footer}</article>`;
}

export function resolutionCard(resolution, { customerFacing = false } = {}) {
  const statusBadge =
    resolution.review_status === "Published"
      ? '<span class="tag verified-solution">Verified Solution</span>'
      : resolution.review_status
        ? `<span class="tag">${escapeHtml(resolution.review_status)}</span>`
        : "";
  const summary = customerFacing
    ? resolution.workaround || "No customer-ready guidance is documented yet."
    : resolution.root_cause;
  const incidentLink = customerFacing || !resolution.incident_id
    ? ""
    : `<a class="tag" href="/incidents/${resolution.incident_id}">Incident #${resolution.incident_id}</a>`;
  return `<article class="record-card"><div class="record-meta"><span class="tag">Resolution</span>${statusBadge}${incidentLink}</div><h3><a href="/resolutions/${resolution.id}">${escapeHtml(resolution.title)}</a></h3><p>${escapeHtml(summary)}</p><p class="muted">${escapeHtml(resolution.created_at)}</p></article>`;
}

export function playbookCard(playbook) {
  return `<article class="record-card"><div class="record-meta"><span class="tag">${escapeHtml(playbook.category)}</span></div><h3><a href="/playbooks/${playbook.id}">${escapeHtml(playbook.title)}</a></h3><p>${escapeHtml(playbook.investigation_steps.slice(0, 180))}${playbook.investigation_steps.length > 180 ? "…" : ""}</p><p class="muted">Updated ${escapeHtml(playbook.updated_at)}</p></article>`;
}
