import { csrfInput, escapeHtml, field, page } from "./html.js";

function validatedField(fieldErrors, name, label, value, options = {}) {
  return field(name, label, value, {
    ...options,
    error: fieldErrors[name],
  });
}

export function incidentForm(
  session,
  incident = {},
  categories,
  severities,
  statuses,
  fieldErrors = {},
) {
  const isEdit = Boolean(incident.id);
  const isCustomerSupport = session.user.role === "L1";
  const statusField =
    incident.status === "Escalation Requested"
      ? `<label>Status<input value="${escapeHtml(incident.status)}" disabled><input type="hidden" name="status" value="${escapeHtml(incident.status)}"></label>`
      : validatedField(fieldErrors, "status", "Status", incident.status || "Open", { select: statuses, required: true });
  const fields = isCustomerSupport
    ? [
      validatedField(fieldErrors, "ticket_reference", "Approved support case reference (optional)", incident.ticket_reference || "", { maxLength: 80 }),
      validatedField(fieldErrors, "title", "Issue summary", incident.title || "", { required: true, maxLength: 160 }),
      validatedField(fieldErrors, "category", "Banking app issue category", incident.category || categories[0], { select: categories, required: true }),
      validatedField(fieldErrors, "severity", "Severity", incident.severity || "Medium", { select: severities, required: true }),
      validatedField(fieldErrors, "description", "Customer-reported symptoms", incident.description || "", { textarea: true, required: true, maxLength: 4000 }),
    ]
    : [
    validatedField(fieldErrors, "ticket_reference", "Existing ticket reference (optional)", incident.ticket_reference || "", { maxLength: 80 }),
    validatedField(fieldErrors, "title", "Incident title", incident.title || "", { required: true, maxLength: 160 }),
    validatedField(fieldErrors, "category", "Category", incident.category || categories[0], { select: categories, required: true }),
    validatedField(fieldErrors, "severity", "Severity", incident.severity || "Medium", { select: severities, required: true }),
    statusField,
    validatedField(fieldErrors, "description", "Incident description", incident.description || "", { textarea: true, required: true, maxLength: 4000 }),
    validatedField(fieldErrors, "investigation_notes", "Investigation findings", incident.investigation_notes || "", { textarea: true, maxLength: 6000 }),
    validatedField(fieldErrors, "root_cause", "Root cause (if known)", incident.root_cause || "", { textarea: true, maxLength: 3000 }),
    validatedField(fieldErrors, "resolution", "Resolution", incident.resolution || "", { textarea: true, maxLength: 3000 }),
    validatedField(fieldErrors, "workaround", "Workaround", incident.workaround || "", { textarea: true, maxLength: 2000 }),
    validatedField(fieldErrors, "customer_advice", "Customer-facing advice / script", incident.customer_advice || "", { textarea: true, maxLength: 2000 }),
    validatedField(fieldErrors, "lessons_learned", "Lessons learned", incident.lessons_learned || "", { textarea: true, maxLength: 2000 }),
  ];
  const action = isEdit ? `/incidents/${incident.id}/update` : "/incidents";
  const guidance = isCustomerSupport
    ? '<p class="notice warning">Use an approved case reference only. Never enter a customer name, National ID, phone number, account/card number, password, PIN, OTP, biometric data, or identity-document image in IRIS.</p>'
    : "";
  return page(
    session.user,
    isEdit ? "Edit incident" : isCustomerSupport ? "Log a customer-reported issue" : "Record an incident",
    `<section class="panel form-panel">${guidance}<form method="post" action="${action}">${csrfInput(session)}<div class="form-grid">${fields.join("")}</div><div class="form-actions"><button class="button" type="submit">${isEdit ? "Save changes" : isCustomerSupport ? "Log issue" : "Save incident"}</button><a class="button secondary" href="${isEdit ? `/incidents/${incident.id}` : "/incidents"}">Cancel</a></div></form></section>`,
  );
}

export function playbookForm(session, playbook = {}, categories, fieldErrors = {}) {
  const isEdit = Boolean(playbook.id);
  const fields = [
    validatedField(fieldErrors, "title", "Playbook title", playbook.title || "", { required: true, maxLength: 160 }),
    validatedField(fieldErrors, "category", "Issue category", playbook.category || categories[0], { select: categories, required: true }),
    validatedField(fieldErrors, "investigation_steps", "Investigation steps", playbook.investigation_steps || "", { textarea: true, rows: 7, required: true, maxLength: 6000 }),
    validatedField(fieldErrors, "common_root_causes", "Common root causes", playbook.common_root_causes || "", { textarea: true, maxLength: 3000 }),
    validatedField(fieldErrors, "escalation_guidance", "Escalation guidance", playbook.escalation_guidance || "", { textarea: true, maxLength: 2000 }),
  ].join("");
  const action = isEdit ? `/playbooks/${playbook.id}/update` : "/playbooks";
  return page(
    session.user,
    isEdit ? "Edit playbook" : "Create a playbook",
    `<section class="panel form-panel"><form method="post" action="${action}">${csrfInput(session)}<div class="form-grid">${fields}</div><div class="form-actions"><button class="button" type="submit">${isEdit ? "Save changes" : "Save playbook"}</button><a class="button secondary" href="${isEdit ? `/playbooks/${playbook.id}` : "/playbooks"}">Cancel</a></div></form></section>`,
  );
}

export function resolutionForm(db, session, resolution = {}, fieldErrors = {}) {
  const isEdit = Boolean(resolution.id);
  const incidents = db.prepare("SELECT id, title FROM incidents ORDER BY id DESC").all();
  const selectedIncident = resolution.incident_id ? String(resolution.incident_id) : "";
  const incidentError = fieldErrors.incident_id;
  const incidentSelect = `<div class="field"><label for="incident_id">Link to incident (optional)</label><select id="incident_id" name="incident_id"${incidentError ? ' aria-invalid="true" aria-describedby="incident_id-error"' : ""}><option value="">No linked incident</option>${incidents.map((incident) => `<option value="${incident.id}"${String(incident.id) === selectedIncident ? " selected" : ""}>#${incident.id} — ${escapeHtml(incident.title)}</option>`).join("")}</select>${incidentError ? `<span class="field-error" id="incident_id-error">${escapeHtml(incidentError)}</span>` : ""}</div>`;
  const fields = [
    incidentSelect,
    validatedField(fieldErrors, "title", "Resolution title", resolution.title || "", { required: true, maxLength: 160 }),
    validatedField(fieldErrors, "root_cause", "Root cause", resolution.root_cause || "", { textarea: true, required: true, maxLength: 3000 }),
    validatedField(fieldErrors, "resolution_steps", "Resolution steps", resolution.resolution_steps || "", { textarea: true, required: true, maxLength: 4000 }),
    validatedField(fieldErrors, "workaround", "Customer-facing workaround / advice", resolution.workaround || "", { textarea: true, maxLength: 2000 }),
    validatedField(fieldErrors, "lessons_learned", "Lessons learned", resolution.lessons_learned || "", { textarea: true, maxLength: 2000 }),
  ].join("");
  const action = isEdit ? `/resolutions/${resolution.id}/update` : "/resolutions";
  return page(
    session.user,
    isEdit ? "Edit resolution" : "Document a resolution",
    `<section class="panel form-panel"><form method="post" action="${action}">${csrfInput(session)}<div class="form-grid">${fields}</div><div class="form-actions"><button class="button" type="submit">${isEdit ? "Save changes" : "Save resolution"}</button><a class="button secondary" href="${isEdit ? `/resolutions/${resolution.id}` : "/resolutions"}">Cancel</a></div></form></section>`,
  );
}
