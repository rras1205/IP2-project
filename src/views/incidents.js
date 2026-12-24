import {
  csrfInput,
  emptyState,
  escapeHtml,
  notice,
  page,
  detailList,
} from "./html.js";
import { incidentCard, resolutionCard } from "./components.js";
import { paginationNavigation, sortingForm } from "./pagination.js";
import { INCIDENT_NOTE_TYPES } from "../services/incident-notes.js";

function assignmentFilterTabs(user, query, pagination, selectedFilter) {
  if (user.role === "L1") return "";
  const tabs = [
    ["mine", "Assigned to Me"],
    ["unassigned", "Unassigned"],
    ["open", "All Open Incidents"],
    ["all", "All Incidents"],
  ];
  if (user.role === "L3") tabs.unshift(["pending", "Pending Escalations"]);
  return `<nav class="filter-tabs" aria-label="Incident assignment filters">${tabs
    .map(([value, label]) => {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      params.set("assignment", value);
      params.set("limit", String(pagination.limit));
      params.set("sort", pagination.sort);
      params.set("order", pagination.order);
      const active = selectedFilter === value;
      return `<a class="filter-tab${active ? " active" : ""}" href="/incidents?${escapeHtml(params.toString())}"${active ? ' aria-current="page"' : ""}>${label}</a>`;
    })
    .join("")}</nav>`;
}

export function incidentListPage(
  user,
  query,
  rows,
  pagination,
  sortOptions,
  assignmentFilter,
) {
  const canWrite = ["L1", "L2", "L3"].includes(user.role);
  const customerFacing = user.role === "L1";
  const filters = { q: query, assignment: assignmentFilter };
  const content = `<section class="panel">${assignmentFilterTabs(user, query, pagination, assignmentFilter)}<form method="get" class="search-form"><input type="hidden" name="limit" value="${pagination.limit}"><input type="hidden" name="sort" value="${escapeHtml(pagination.sort)}"><input type="hidden" name="order" value="${escapeHtml(pagination.order)}">${customerFacing ? "" : `<input type="hidden" name="assignment" value="${escapeHtml(assignmentFilter)}">`}<label for="incident-q">${customerFacing ? "Filter your reported issues" : "Filter incidents"}</label><div class="search-row"><input id="incident-q" name="q" value="${escapeHtml(query)}" placeholder="${customerFacing ? "Issue summary, category or customer-reported symptoms" : "Title, category, description or root cause"}"><button class="button" type="submit">Filter</button>${canWrite ? `<a class="button secondary" href="/incidents/new">${customerFacing ? "Log customer issue" : "New incident"}</a>` : ""}</div></form>${customerFacing ? "" : sortingForm("/incidents", pagination, filters, sortOptions)}</section>${rows.length ? `<div class="record-list">${rows.map((incident) => incidentCard(incident, { customerFacing })).join("")}</div>` : emptyState("No incidents match this filter.")}${paginationNavigation("/incidents", pagination, filters)}`;
  return page(
    user,
    customerFacing ? "My customer-reported issues" : "Incident repository",
    content,
  );
}

function assignmentControls(user, incident, engineers) {
  if (!["L2", "L3"].includes(user.role)) return "";
  const session = { csrfToken: user.csrfToken };
  const engineerOptions = engineers
    .map(
      (engineer) =>
        `<option value="${engineer.id}"${String(incident.assigned_to || "") === String(engineer.id) ? " selected" : ""}>${escapeHtml(engineer.display_name)}</option>`,
    )
    .join("");
  return `<section class="panel assignment-panel"><h2>Assignment</h2><p>${incident.assigned_to_name ? `Currently assigned to ${escapeHtml(incident.assigned_to_name)}.` : "This incident is unassigned."}</p><div class="assignment-actions"><form method="post" action="/incidents/${incident.id}/assign">${csrfInput(session)}<input type="hidden" name="assigned_to" value="${user.id}"><button class="button" type="submit">Assign to Me</button></form><form method="post" action="/incidents/${incident.id}/assign">${csrfInput(session)}<label for="incident-assignee">Transfer ownership<select id="incident-assignee" name="assigned_to" required><option value="" disabled${incident.assigned_to ? "" : " selected"}>Select an engineer</option>${engineerOptions}</select></label><button class="button secondary" type="submit">Transfer</button></form></div></section>`;
}

function incidentRelationshipPanel(
  user,
  incident,
  parent,
  children,
  parentCandidates,
) {
  const canWrite = ["L2", "L3"].includes(user.role);
  const canMarkMajor =
    ["L3", "Manager"].includes(user.role) && !incident.is_major_incident;
  const markMajor = canMarkMajor
    ? `<form method="post" action="/incidents/${incident.id}/major">${csrfInput({ csrfToken: user.csrfToken })}<button class="button" type="submit">Mark as Major Incident</button></form>`
    : "";
  const parentDetails = parent
    ? `<p>Linked to parent incident: <a href="/incidents/${parent.id}">${escapeHtml(parent.title)} (${escapeHtml(parent.ticket_reference || `Incident #${parent.id}`)})</a></p>`
    : "";
  const parentForm = canWrite
    ? parentCandidates.length
      ? `<form method="post" action="/incidents/${incident.id}/parent">${csrfInput({ csrfToken: user.csrfToken })}<label for="parent-incident-${incident.id}">Link to Parent Incident<select id="parent-incident-${incident.id}" name="parent_incident_id" required><option value="" disabled${incident.parent_incident_id ? "" : " selected"}>Select a major incident</option>${parentCandidates.map((candidate) => `<option value="${candidate.id}"${Number(incident.parent_incident_id) === candidate.id ? " selected" : ""}>${escapeHtml(candidate.ticket_reference || `Incident #${candidate.id}`)} — ${escapeHtml(candidate.title)}</option>`).join("")}</select></label><button class="button secondary" type="submit">${parent ? "Update Parent Link" : "Link to Parent Incident"}</button></form>`
      : '<p class="muted">No other major incidents are available to link as a parent.</p>'
    : "";
  const childList = children.length
    ? `<div class="record-list">${children.map(incidentCard).join("")}</div>`
    : emptyState("No child incidents are linked to this parent.");
  if (!markMajor && !parentDetails && !parentForm && !incident.is_major_incident && children.length === 0) {
    return "";
  }
  return `<section class="panel relationship-panel"><h2>Major incident relationships</h2>${incident.is_major_incident ? '<p><span class="tag major-incident">Major Incident</span></p>' : ""}${markMajor}${parentDetails}${parentForm}${incident.is_major_incident ? `<h3>Linked child incidents</h3>${childList}` : ""}</section>`;
}

function stepList(steps) {
  const items = steps
    .split(/\r?\n/)
    .map((step) => step.trim())
    .filter(Boolean);
  return `<ol class="guidance-steps">${items
    .map((step) => `<li>${escapeHtml(step.replace(/^\d+[.)]\s*/, ""))}</li>`)
    .join("")}</ol>`;
}

function playbookRecommendationPanel(user, incident, recommendations) {
  const canWrite = ["L2", "L3"].includes(user.role);
  const cards = recommendations
    .map((playbook) => {
      const preview = playbook.investigation_steps
        .replace(/\s+/g, " ")
        .slice(0, 220);
      return `<article class="record-card"><div class="record-meta"><span class="tag">${escapeHtml(playbook.category)}</span></div><h3>${escapeHtml(playbook.title)}</h3><p>${escapeHtml(preview)}${playbook.investigation_steps.length > 220 ? "…" : ""}</p>${canWrite ? `<form method="post" action="/incidents/${incident.id}/playbooks/${playbook.id}">${csrfInput({ csrfToken: user.csrfToken })}<button class="button" type="submit">Link this Playbook</button></form>` : ""}</article>`;
    })
    .join("");
  return `<section class="panel playbook-recommendations"><h2>Recommended Playbooks</h2>${cards ? `<div class="record-list">${cards}</div>` : emptyState("No playbooks match this incident yet.")}</section>`;
}

function linkedPlaybookGuidance(playbooks) {
  const entries = playbooks
    .map(
      (playbook) =>
        `<article class="linked-guidance"><div class="record-meta"><span class="tag">${escapeHtml(playbook.category)}</span><span class="muted">Linked by ${escapeHtml(playbook.linked_by_name)} · ${escapeHtml(playbook.linked_at)}</span></div><h3>${escapeHtml(playbook.title)}</h3><h4>Investigation steps</h4>${stepList(playbook.investigation_steps)}${playbook.common_root_causes ? `<h4>Common root causes</h4><p>${escapeHtml(playbook.common_root_causes).replace(/\n/g, "<br>")}</p>` : ""}${playbook.escalation_guidance ? `<h4>Escalation guidance</h4><p>${escapeHtml(playbook.escalation_guidance).replace(/\n/g, "<br>")}</p>` : ""}</article>`,
    )
    .join("");
  return `<section class="panel linked-playbook-guidance"><h2>Linked Playbook Guidance</h2>${entries || emptyState("No playbooks have been linked to this incident.")}</section>`;
}

function escalationPanel(user, incident, escalations, l3Specialists) {
  const latestPending = escalations
    .slice()
    .reverse()
    .find((escalation) => escalation.status === "Requested");
  const canRequest =
    user.role === "L2" &&
    ["Open", "Investigating"].includes(incident.status);
  const canRespond =
    user.role === "L3" &&
    incident.status === "Escalation Requested" &&
    latestPending &&
    (!latestPending.target_l3_id ||
      latestPending.target_l3_id === user.id);
  if (!canRequest && !canRespond && escalations.length === 0) return "";

  const requestForm = canRequest
    ? `<details class="escalation-request"><summary>Escalate to L3</summary><form method="post" action="/incidents/${incident.id}/escalate">${csrfInput({ csrfToken: user.csrfToken })}<label for="escalation-reason">Escalation Reason<textarea id="escalation-reason" name="reason" rows="3" maxlength="2000" required></textarea></label><label for="escalation-steps">Steps Already Attempted<textarea id="escalation-steps" name="steps_attempted" rows="4" maxlength="4000" required></textarea></label><label for="escalation-target">Target L3 Specialist (optional)<select id="escalation-target" name="target_l3_id"><option value="">Any L3 specialist</option>${l3Specialists.map((specialist) => `<option value="${specialist.id}">${escapeHtml(specialist.display_name)}</option>`).join("")}</select></label><button class="button" type="submit">Submit Escalation Request</button></form></details>`
    : "";
  const history = escalations
    .map((escalation) => {
      const requestedAt = `${escalation.requested_at.replace(" ", "T")}Z`;
      const feedback = escalation.feedback
        ? `<p class="escalation-feedback"><strong>Feedback from ${escapeHtml(escalation.responder_name || "L3")}:</strong> ${escapeHtml(escalation.feedback)}</p>`
        : "";
      const responseActions =
        canRespond && latestPending.id === escalation.id
          ? `<div class="escalation-actions"><form method="post" action="/incidents/${incident.id}/escalation/accept">${csrfInput({ csrfToken: user.csrfToken })}<button class="button" type="submit">Accept Escalation</button></form><form method="post" action="/incidents/${incident.id}/escalation/reject">${csrfInput({ csrfToken: user.csrfToken })}<label for="escalation-feedback">Feedback explanation<textarea id="escalation-feedback" name="feedback" rows="3" maxlength="2000" required></textarea></label><button class="button secondary" type="submit">Reject / Send Back to L2</button></form></div>`
          : "";
      return `<article class="escalation-record"><div class="activity-meta"><span class="note-badge">${escapeHtml(escalation.status)}</span><strong>Requested by ${escapeHtml(escalation.requester_name)}</strong><time datetime="${escapeHtml(requestedAt)}">${escapeHtml(escalation.requested_at)}</time></div><dl class="escalation-details"><dt>Reason</dt><dd>${escapeHtml(escalation.reason)}</dd><dt>Steps attempted</dt><dd>${escapeHtml(escalation.steps_attempted)}</dd>${escalation.target_name ? `<dt>Target specialist</dt><dd>${escapeHtml(escalation.target_name)}</dd>` : ""}</dl>${feedback}${responseActions}</article>`;
    })
    .join("");

  return `<section class="panel escalation-panel"><h2>Escalation handshake</h2>${requestForm}${history || emptyState("No escalation requests have been made.")}</section>`;
}

function addNoteForm(user, incident) {
  if (!["L2", "L3"].includes(user.role)) return "";
  const options = INCIDENT_NOTE_TYPES.map(
    (noteType) =>
      `<option value="${escapeHtml(noteType)}">${escapeHtml(noteType)}</option>`,
  ).join("");
  return `<form class="note-form" method="post" action="/incidents/${incident.id}/notes">${csrfInput({ csrfToken: user.csrfToken })}<label for="incident-note-type">Note type<select id="incident-note-type" name="note_type" required>${options}</select></label><label for="incident-note-content">Note<textarea id="incident-note-content" name="content" rows="5" maxlength="4000" required></textarea></label><button class="button" type="submit">Add Note</button></form>`;
}

function activityFeed(notes) {
  if (!notes.length) return emptyState("No notes have been added to this incident.");
  return `<ol class="activity-feed" aria-label="Incident notes">${notes
    .map((note) => {
      const dateTime = `${note.created_at.replace(" ", "T")}Z`;
      return `<li><article class="activity-note"><div class="activity-meta"><span class="note-badge">${escapeHtml(note.note_type)}</span><strong>${escapeHtml(note.author)}</strong><time datetime="${escapeHtml(dateTime)}">${escapeHtml(note.created_at)}</time></div><p class="activity-content">${escapeHtml(note.content)}</p></article></li>`;
    })
    .join("")}</ol>`;
}

function customerSupportIncidentDetailPage(
  user,
  incident,
  resolutions,
  playbookRecommendations,
) {
  const advice = incident.customer_advice;
  const advicePanel = `<section class="panel customer-guidance"><h2>Customer Script / Recommended Advice</h2><p>${advice ? escapeHtml(advice).replace(/\n/g, "<br>") : "No customer-ready guidance is documented yet. Search published knowledge or escalate to L2 before advising the customer."}</p></section>`;
  const alreadyEscalated = incident.escalated_to === "L2 Support";
  const canEscalate =
    !alreadyEscalated &&
    ["Open", "Investigating"].includes(incident.status);
  const escalationPanel = canEscalate
    ? `<section class="panel escalation-panel"><h2>Escalate to L2 Support</h2><p>Use this route for unresolved customer anomalies. The issue will be assigned to an L2 engineer and your reason will be recorded in the internal work notes.</p><form method="post" action="/incidents/${incident.id}/escalate-l2">${csrfInput({ csrfToken: user.csrfToken })}<label for="l2-escalation-reason">Reason for L2 support<textarea id="l2-escalation-reason" name="reason" rows="3" maxlength="2000" required></textarea></label><label for="l2-escalation-checks">Customer-safe checks already completed<textarea id="l2-escalation-checks" name="steps_attempted" rows="3" maxlength="2000" required></textarea></label><button class="button" type="submit">Escalate to L2</button></form></section>`
    : incident.escalated_to
      ? `<section class="panel"><h2>Support handoff</h2><p>This issue has been escalated to ${escapeHtml(incident.escalated_to)}.</p></section>`
      : "";
  const playbooks = playbookRecommendations.length
    ? `<section class="panel"><h2>Related support playbooks</h2><ul>${playbookRecommendations.map((playbook) => `<li><a href="/playbooks/${playbook.id}">${escapeHtml(playbook.title)}</a></li>`).join("")}</ul></section>`
    : "";
  const linkedResolutions = resolutions.length
    ? `<section class="panel"><h2>Published customer guidance</h2><div class="record-list">${resolutions.map((resolution) => resolutionCard(resolution, { customerFacing: true })).join("")}</div></section>`
    : "";
  const content = `<div class="record-meta"><span class="tag">${escapeHtml(incident.category)}</span><span class="tag severity-${escapeHtml(incident.severity.toLowerCase())}">${escapeHtml(incident.severity)}</span><span class="tag">${escapeHtml(incident.escalated_to === "L2 Support" ? "Escalated to L2" : incident.status)}</span></div>${detailList([["Support case reference", incident.ticket_reference], ["Customer-reported symptoms", incident.description], ["Reported", incident.created_at]])}${advicePanel}${escalationPanel}${playbooks}${linkedResolutions}<p class="muted">Do not record customer identity, account, card, authentication, or biometric data in IRIS.</p>`;
  return page(user, incident.title, content);
}

export function incidentDetailPage(
  user,
  incident,
  similar,
  resolutions,
  engineers,
  notes,
  escalations,
  l3Specialists,
  parent,
  children,
  parentCandidates,
  linkedPlaybooks,
  playbookRecommendations,
) {
  if (user.role === "L1") {
    return customerSupportIncidentDetailPage(
      user,
      incident,
      resolutions,
      playbookRecommendations,
    );
  }
  const canWrite = ["L2", "L3"].includes(user.role);
  const customerAdvicePanel = incident.customer_advice || incident.workaround
    ? `<section class="panel customer-guidance"><h2>Customer Script / Recommended Advice</h2><p>${escapeHtml(incident.customer_advice || incident.workaround).replace(/\n/g, "<br>")}</p></section>`
    : "";
  const content = `<div class="section-heading"><div class="record-meta"><span class="tag">${escapeHtml(incident.category)}</span><span class="tag severity-${escapeHtml(incident.severity.toLowerCase())}">${escapeHtml(incident.severity)}</span><span class="tag">${escapeHtml(incident.status)}</span>${incident.is_major_incident ? '<span class="tag major-incident">Major Incident</span>' : ""}</div>${canWrite ? `<a class="button secondary" href="/incidents/${incident.id}/edit">Edit incident</a>` : ""}</div>
    ${customerAdvicePanel}${assignmentControls(user, incident, engineers)}${incidentRelationshipPanel(user, incident, parent, children, parentCandidates)}${detailList([["Assigned to", incident.assigned_to_name || "Unassigned"], ["Ticket reference", incident.ticket_reference], ["Description", incident.description], ["Investigation findings", incident.investigation_notes], ["Root cause", incident.root_cause], ["Resolution", incident.resolution], ["Workaround", incident.workaround], ["Customer-facing advice", incident.customer_advice], ["Lessons learned", incident.lessons_learned], ["Documented by", incident.author], ["Created", incident.created_at], ["Last updated", incident.updated_at]])}
    ${playbookRecommendationPanel(user, incident, playbookRecommendations)}${linkedPlaybookGuidance(linkedPlaybooks)}
    ${escalationPanel(user, incident, escalations, l3Specialists)}
    <section class="panel activity-panel"><h2>Work notes &amp; shift handover</h2>${addNoteForm(user, incident)}${activityFeed(notes)}</section>
    <section class="panel"><div class="section-heading"><h2>Linked resolutions</h2>${canWrite ? `<a href="/resolutions/new?incident_id=${incident.id}">Add resolution</a>` : ""}</div>${resolutions.length ? `<div class="record-list">${resolutions.map(resolutionCard).join("")}</div>` : emptyState("No separate resolution record is linked to this incident.")}</section>
    <section class="panel"><h2>Similar historical incidents</h2><p class="muted">Ranked with stop-word-filtered BM25 keywords, weighting titles and root causes above descriptions. Results are references, not automated recommendations.</p>${similar.length ? `<div class="record-list">${similar.map(incidentCard).join("")}</div>` : emptyState("No similar incidents were found.")}</section>`;
  return page(user, incident.title, content);
}

export function invalidIncidentNotePage(user, incidentId, message) {
  return page(
    user,
    "Unable to add note",
    `${notice(message, "error")}<p><a href="/incidents/${incidentId}">Return to the incident</a></p>`,
  );
}

export function escalationWorkflowErrorPage(user, incidentId, message) {
  return page(
    user,
    "Escalation action unavailable",
    `${notice(message, "error")}<p><a href="/incidents/${incidentId}">Return to the incident</a></p>`,
  );
}

export function invalidAssignmentPage(user, incidentId, message) {
  return page(
    user,
    "Unable to assign incident",
    `${notice(message, "error")}<p><a href="/incidents/${incidentId}">Return to the incident</a></p>`,
  );
}

export function incidentRelationshipErrorPage(user, incidentId, message) {
  return page(
    user,
    "Unable to update incident relationship",
    `${notice(message, "error")}<p><a href="/incidents/${incidentId}">Return to the incident</a></p>`,
  );
}

export function incidentPlaybookErrorPage(user, incidentId, message) {
  return page(
    user,
    "Unable to link playbook",
    `${notice(message, "error")}<p><a href="/incidents/${incidentId}">Return to the incident</a></p>`,
  );
}

export function missingIncidentPage(user) {
  return page(user, "Incident not found", notice("The requested incident does not exist.", "error"));
}

export function invalidIncidentPage(user, errors, incidentId, form = "") {
  const returnPath = incidentId ? `/incidents/${incidentId}/edit` : "/incidents/new";
  return page(
    user,
    "Check incident details",
    `${notice(errors.join(" "), "error")}${form || `<p><a href="${returnPath}">Return to the incident form</a></p>`}`,
  );
}
