import { csrfInput, escapeHtml, field, page } from "./html.js";

export function incidentForm(session, incident = {}, categories, severities, statuses) {
  const isEdit = Boolean(incident.id);
  const statusField =
    incident.status === "Escalation Requested"
      ? `<label>Status<input value="${escapeHtml(incident.status)}" disabled><input type="hidden" name="status" value="${escapeHtml(incident.status)}"></label>`
      : field("status", "Status", incident.status || "Open", { select: statuses, required: true });
  const fields = [
    field("ticket_reference", "Existing ticket reference (optional)", incident.ticket_reference || "", { maxLength: 80 }),
    field("title", "Incident title", incident.title || "", { required: true, maxLength: 160 }),
    field("category", "Category", incident.category || categories[0], { select: categories, required: true }),
    field("severity", "Severity", incident.severity || "Medium", { select: severities, required: true }),
    statusField,
    field("description", "Incident description", incident.description || "", { textarea: true, required: true, maxLength: 4000 }),
    field("investigation_notes", "Investigation findings", incident.investigation_notes || "", { textarea: true, maxLength: 6000 }),
    field("root_cause", "Root cause (if known)", incident.root_cause || "", { textarea: true, maxLength: 3000 }),
    field("resolution", "Resolution", incident.resolution || "", { textarea: true, maxLength: 3000 }),
    field("workaround", "Workaround", incident.workaround || "", { textarea: true, maxLength: 2000 }),
    field("lessons_learned", "Lessons learned", incident.lessons_learned || "", { textarea: true, maxLength: 2000 }),
  ].join("");
  const action = isEdit ? `/incidents/${incident.id}/update` : "/incidents";
  return page(
    session.user,
    isEdit ? "Edit incident" : "Record an incident",
    `<section class="panel form-panel"><form method="post" action="${action}">${csrfInput(session)}<div class="form-grid">${fields}</div><div class="form-actions"><button class="button" type="submit">${isEdit ? "Save changes" : "Save incident"}</button><a class="button secondary" href="${isEdit ? `/incidents/${incident.id}` : "/incidents"}">Cancel</a></div></form></section>`,
  );
}

export function playbookForm(session, playbook = {}, categories) {
  const isEdit = Boolean(playbook.id);
  const fields = [
    field("title", "Playbook title", playbook.title || "", { required: true, maxLength: 160 }),
    field("category", "Issue category", playbook.category || categories[0], { select: categories, required: true }),
    field("investigation_steps", "Investigation steps", playbook.investigation_steps || "", { textarea: true, rows: 7, required: true, maxLength: 6000 }),
    field("common_root_causes", "Common root causes", playbook.common_root_causes || "", { textarea: true, maxLength: 3000 }),
    field("escalation_guidance", "Escalation guidance", playbook.escalation_guidance || "", { textarea: true, maxLength: 2000 }),
  ].join("");
  const action = isEdit ? `/playbooks/${playbook.id}/update` : "/playbooks";
  return page(
    session.user,
    isEdit ? "Edit playbook" : "Create a playbook",
    `<section class="panel form-panel"><form method="post" action="${action}">${csrfInput(session)}<div class="form-grid">${fields}</div><div class="form-actions"><button class="button" type="submit">${isEdit ? "Save changes" : "Save playbook"}</button><a class="button secondary" href="${isEdit ? `/playbooks/${playbook.id}` : "/playbooks"}">Cancel</a></div></form></section>`,
  );
}

export function resolutionForm(db, session, resolution = {}) {
  const isEdit = Boolean(resolution.id);
  const incidents = db.prepare("SELECT id, title FROM incidents ORDER BY id DESC").all();
  const selectedIncident = resolution.incident_id ? String(resolution.incident_id) : "";
  const incidentSelect = `<label>Link to incident (optional)<select name="incident_id"><option value="">No linked incident</option>${incidents.map((incident) => `<option value="${incident.id}"${String(incident.id) === selectedIncident ? " selected" : ""}>#${incident.id} — ${escapeHtml(incident.title)}</option>`).join("")}</select></label>`;
  const fields = [
    incidentSelect,
    field("title", "Resolution title", resolution.title || "", { required: true, maxLength: 160 }),
    field("root_cause", "Root cause", resolution.root_cause || "", { textarea: true, required: true, maxLength: 3000 }),
    field("resolution_steps", "Resolution steps", resolution.resolution_steps || "", { textarea: true, required: true, maxLength: 4000 }),
    field("workaround", "Workaround", resolution.workaround || "", { textarea: true, maxLength: 2000 }),
    field("lessons_learned", "Lessons learned", resolution.lessons_learned || "", { textarea: true, maxLength: 2000 }),
  ].join("");
  const action = isEdit ? `/resolutions/${resolution.id}/update` : "/resolutions";
  return page(
    session.user,
    isEdit ? "Edit resolution" : "Document a resolution",
    `<section class="panel form-panel"><form method="post" action="${action}">${csrfInput(session)}<div class="form-grid">${fields}</div><div class="form-actions"><button class="button" type="submit">${isEdit ? "Save changes" : "Save resolution"}</button><a class="button secondary" href="${isEdit ? `/resolutions/${resolution.id}` : "/resolutions"}">Cancel</a></div></form></section>`,
  );
}
