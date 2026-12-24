import { requireRole } from "../middleware/authentication.js";
import { readForm } from "../middleware/forms.js";
import {
  INCIDENT_SEARCH_SORT_COLUMNS,
  recommendedPlaybooks,
  searchIncidentPage,
  searchResults,
  similarIncidents,
} from "../services/knowledge.js";
import {
  orderByClause,
  paginationForTotal,
  readPagination,
} from "../services/pagination.js";
import {
  incidentAssignmentCondition,
  normalizeIncidentAssignmentFilter,
} from "../services/incident-filters.js";
import { INCIDENT_NOTE_TYPES } from "../services/incident-notes.js";
import { rejectInvalidCsrf, validCsrfToken } from "../middleware/csrf.js";
import { incidentForm } from "../views/forms.js";
import {
  incidentDetailPage,
  incidentListPage,
  escalationWorkflowErrorPage,
  invalidIncidentNotePage,
  invalidAssignmentPage,
  invalidIncidentPage,
  missingIncidentPage,
  incidentRelationshipErrorPage,
  incidentPlaybookErrorPage,
} from "../views/incidents.js";
import { redirect, sendHtml } from "../views/html.js";
import { validate } from "../validator.js";

const CATEGORIES = [
  "eKYC & Onboarding",
  "Authentication & Device Binding",
  "DuitNow & Fund Transfers",
  "Account & Core Banking Sync",
  "Cards & Transaction Limits",
  "Other / Unknown",
];
const SEVERITIES = ["Low", "Medium", "High", "Critical"];
const STATUSES = [
  "Open",
  "Investigating",
  "Escalation Requested",
  "Escalated",
  "Resolved",
];
const EDITABLE_STATUSES = ["Open", "Investigating", "Resolved"];
const ESCALATION_REQUESTED = "Escalation Requested";
const WRITERS = ["L2", "L3"];
const CREATORS = ["L1", "L2", "L3"];
const INCIDENT_SORT_COLUMNS = Object.freeze({
  created_at: "incidents.created_at",
  updated_at: "incidents.updated_at",
  title: "incidents.title",
  category: "incidents.category",
  severity: "incidents.severity",
  status: "incidents.status",
  ticket_reference: "incidents.ticket_reference",
});
const INCIDENT_SORT_OPTIONS = [
  ["created_at", "Created"],
  ["updated_at", "Last updated"],
  ["title", "Title"],
  ["category", "Category"],
  ["severity", "Severity"],
  ["status", "Status"],
  ["ticket_reference", "Ticket reference"],
];
const CLEAN_TEXT = ["stripControlCharacters"];
const INCIDENT_NOTE_FIELDS = {
  note_type: {
    label: "Note type",
    required: true,
    maxLength: 40,
    enum: INCIDENT_NOTE_TYPES,
    sanitize: CLEAN_TEXT,
  },
  content: {
    label: "Note",
    required: true,
    maxLength: 4000,
    sanitize: CLEAN_TEXT,
  },
};
const INCIDENT_FIELDS = {
  ticket_reference: { label: "Ticket reference", maxLength: 80, sanitize: CLEAN_TEXT },
  title: { label: "Title", required: true, minLength: 3, maxLength: 160, sanitize: CLEAN_TEXT },
  category: { label: "Category", required: true, maxLength: 60, enum: CATEGORIES, sanitize: CLEAN_TEXT },
  severity: { label: "Severity", required: true, maxLength: 20, enum: SEVERITIES, sanitize: CLEAN_TEXT },
  status: { label: "Status", required: true, maxLength: 20, enum: STATUSES, sanitize: CLEAN_TEXT },
  description: { label: "Description", required: true, minLength: 10, maxLength: 4000, sanitize: CLEAN_TEXT },
  investigation_notes: { label: "Investigation findings", maxLength: 6000, sanitize: CLEAN_TEXT },
  root_cause: { label: "Root cause", maxLength: 3000, sanitize: CLEAN_TEXT },
  resolution: { label: "Resolution", maxLength: 3000, sanitize: CLEAN_TEXT },
  workaround: { label: "Workaround", maxLength: 2000, sanitize: CLEAN_TEXT },
  customer_advice: { label: "Customer-facing advice / script", maxLength: 2000, sanitize: CLEAN_TEXT },
  lessons_learned: { label: "Lessons learned", maxLength: 2000, sanitize: CLEAN_TEXT },
};
const L1_INCIDENT_FIELDS = {
  ticket_reference: INCIDENT_FIELDS.ticket_reference,
  title: INCIDENT_FIELDS.title,
  category: INCIDENT_FIELDS.category,
  severity: INCIDENT_FIELDS.severity,
  description: INCIDENT_FIELDS.description,
};
const ESCALATION_REQUEST_FIELDS = {
  reason: {
    label: "Escalation reason",
    required: true,
    minLength: 3,
    maxLength: 2000,
    sanitize: CLEAN_TEXT,
  },
  steps_attempted: {
    label: "Steps already attempted",
    required: true,
    minLength: 3,
    maxLength: 4000,
    sanitize: CLEAN_TEXT,
  },
  target_l3_id: {
    label: "Target L3 specialist",
    maxLength: 20,
    sanitize: CLEAN_TEXT,
  },
};
const ESCALATION_FEEDBACK_FIELDS = {
  feedback: {
    label: "Feedback explanation",
    required: true,
    minLength: 10,
    maxLength: 2000,
    sanitize: CLEAN_TEXT,
  },
};
const L1_ESCALATION_FIELDS = {
  reason: {
    label: "Reason for L2 support",
    required: true,
    minLength: 3,
    maxLength: 2000,
    sanitize: CLEAN_TEXT,
  },
  steps_attempted: {
    label: "Customer-safe checks already completed",
    required: true,
    minLength: 3,
    maxLength: 2000,
    sanitize: CLEAN_TEXT,
  },
};

function statusOptionsFor(incident) {
  if (incident.status === ESCALATION_REQUESTED) return [ESCALATION_REQUESTED];
  return incident.status === "Escalated"
    ? [...EDITABLE_STATUSES, "Escalated"]
    : EDITABLE_STATUSES;
}

function withTransaction(db, callback) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = callback();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function canWrite(context) {
  return requireRole(context, WRITERS);
}

function canCreate(context) {
  return requireRole(context, CREATORS);
}

function formSession(context) {
  return { user: context.user, csrfToken: context.session.csrfToken };
}

function majorParentCandidates(db, incidentId) {
  return db.prepare(`
    WITH RECURSIVE descendants(id) AS (
      SELECT id FROM incidents WHERE parent_incident_id = ?
      UNION
      SELECT incidents.id
      FROM incidents JOIN descendants ON incidents.parent_incident_id = descendants.id
    )
    SELECT id, title, ticket_reference
    FROM incidents
    WHERE is_major_incident = 1
      AND id <> ?
      AND id NOT IN (SELECT id FROM descendants)
    ORDER BY title, id
  `).all(incidentId, incidentId);
}

export function list(context) {
  const query = (
    context.url.searchParams.get("q") || ""
  ).trim().slice(0, 120);
  let assignmentFilter = context.user.role === "L1"
    ? "all"
    : normalizeIncidentAssignmentFilter(context.url.searchParams.get("assignment"));
  if (assignmentFilter === "pending" && context.user.role !== "L3") {
    assignmentFilter = "all";
  }
  const filter = incidentAssignmentCondition(
    assignmentFilter,
    context.user.id,
  );
  const sortColumns = query
    ? INCIDENT_SEARCH_SORT_COLUMNS
    : INCIDENT_SORT_COLUMNS;
  const options = readPagination(
    context.url.searchParams,
    sortColumns,
    query ? "relevance" : "created_at",
  );
  let rows;
  let pagination;
  if (query) {
    ({ rows, pagination } = searchIncidentPage(
      context.db,
      query,
      options,
      assignmentFilter,
      context.user.id,
      context.user.role === "L1" ? context.user.id : null,
    ));
  } else {
    const conditions = filter.sql ? [filter.sql] : [];
    const params = [...filter.params];
    if (context.user.role === "L1") {
      conditions.push("incidents.created_by = ?");
      params.push(context.user.id);
    }
    const total = context.db
      .prepare(
        `SELECT COUNT(*) AS count FROM incidents${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""}`,
      )
      .get(...params).count;
    pagination = paginationForTotal(options, total);
    const orderBy = orderByClause(
      pagination,
      INCIDENT_SORT_COLUMNS,
      "created_at",
    );
    rows = context.db
      .prepare(`
        SELECT incidents.*, assignee.display_name AS assigned_to_name
        FROM incidents
        LEFT JOIN users AS assignee ON assignee.id = incidents.assigned_to
        ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?
      `)
      .all(...params, pagination.limit, pagination.offset);
  }
  const sortOptions = query
    ? [["relevance", "Relevance"], ...INCIDENT_SORT_OPTIONS]
    : INCIDENT_SORT_OPTIONS;
  sendHtml(
    context.response,
    200,
    incidentListPage(
      context.user,
      query,
      rows,
      pagination,
      sortOptions,
      assignmentFilter,
    ),
  );
}

export function newForm(context) {
  if (!canCreate(context)) return;
  const triageId = Number(context.url.searchParams.get("triage_call_id"));
  let incident = {};
  if (Number.isSafeInteger(triageId) && triageId > 0) {
    const triage = context.db.prepare(`
      SELECT title, category, summary, reproduction_steps
      FROM support_call_triages
      WHERE id = ? AND created_by = ?
    `).get(triageId, context.user.id);
    if (!triage) {
      sendHtml(context.response, 404, missingIncidentPage(context.user));
      return;
    }
    incident = {
      title: triage.title,
      category: triage.category,
      severity: "Medium",
      description: `Call summary:\n${triage.summary}\n\nReported reproduction steps:\n${triage.reproduction_steps}`,
    };
  }
  sendHtml(
    context.response,
    200,
    incidentForm(
      formSession(context),
      incident,
      CATEGORIES,
      SEVERITIES,
      EDITABLE_STATUSES,
    ),
  );
}

export function detail(context) {
  const incident = context.db
    .prepare(
      `SELECT i.*, u.display_name AS author, assignee.display_name AS assigned_to_name
       FROM incidents i
       JOIN users u ON u.id = i.created_by
       LEFT JOIN users AS assignee ON assignee.id = i.assigned_to
       WHERE i.id = ?`,
    )
    .get(Number(context.params.id));
  if (!incident) {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  if (context.user.role === "L1" && incident.created_by !== context.user.id) {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  if (context.params.action === "edit") {
    if (!canWrite(context)) return;
    sendHtml(
      context.response,
      200,
      incidentForm(
        formSession(context),
        incident,
        CATEGORIES,
        SEVERITIES,
        statusOptionsFor(incident),
      ),
    );
    return;
  }
  const parent = incident.parent_incident_id
    ? context.db
        .prepare("SELECT id, title, ticket_reference FROM incidents WHERE id = ?")
        .get(incident.parent_incident_id)
    : null;
  const children = context.db
    .prepare(`
      SELECT incidents.*, assignee.display_name AS assigned_to_name
      FROM incidents
      LEFT JOIN users AS assignee ON assignee.id = incidents.assigned_to
      WHERE incidents.parent_incident_id = ?
      ORDER BY incidents.created_at, incidents.id
    `)
    .all(incident.id);
  const parentCandidates = ["L2", "L3"].includes(context.user.role)
    ? majorParentCandidates(context.db, incident.id)
    : [];
  const linkedPlaybooks = context.db.prepare(`
    SELECT playbooks.*, incident_playbooks.linked_at,
      users.display_name AS linked_by_name
    FROM incident_playbooks
    JOIN playbooks ON playbooks.id = incident_playbooks.playbook_id
    JOIN users ON users.id = incident_playbooks.linked_by
    WHERE incident_playbooks.incident_id = ?
    ORDER BY incident_playbooks.linked_at, playbooks.title
  `).all(incident.id);
  const playbookRecommendations = recommendedPlaybooks(context.db, incident);
  const similar = similarIncidents(context.db, incident);
  const resolutions = context.db
    .prepare("SELECT * FROM resolutions WHERE incident_id = ? AND review_status = 'Published' ORDER BY created_at DESC")
    .all(incident.id);
  const notes = context.db
    .prepare(`
      SELECT incident_notes.*, users.display_name AS author
      FROM incident_notes
      JOIN users ON users.id = incident_notes.author_id
      WHERE incident_notes.incident_id = ?
      ORDER BY incident_notes.created_at ASC, incident_notes.id ASC
    `)
    .all(incident.id);
  const engineers = ["L2", "L3"].includes(context.user.role)
    ? context.db
        .prepare(
          "SELECT id, display_name FROM users WHERE role IN ('L2', 'L3') ORDER BY display_name",
        )
        .all()
    : [];
  const l3Specialists = context.user.role === "L2"
    ? context.db
        .prepare("SELECT id, display_name FROM users WHERE role = 'L3' ORDER BY display_name")
        .all()
    : [];
  const escalations = context.db
    .prepare(`
      SELECT incident_escalations.*,
        requester.display_name AS requester_name,
        target.display_name AS target_name,
        responder.display_name AS responder_name
      FROM incident_escalations
      JOIN users AS requester ON requester.id = incident_escalations.requested_by
      LEFT JOIN users AS target ON target.id = incident_escalations.target_l3_id
      LEFT JOIN users AS responder ON responder.id = incident_escalations.responded_by
      WHERE incident_escalations.incident_id = ?
      ORDER BY incident_escalations.requested_at ASC, incident_escalations.id ASC
    `)
    .all(incident.id);
  sendHtml(
    context.response,
    200,
    incidentDetailPage(
      context.user,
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
    ),
  );
}

export async function markMajorIncident(context) {
  if (!requireRole(context, ["L3", "Manager"])) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const incidentId = Number(context.params.id);
  const updated = context.db
    .prepare(`
      UPDATE incidents
      SET is_major_incident = 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `)
    .run(incidentId);
  if (updated.changes === 0) {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  redirect(context.response, `/incidents/${incidentId}`);
}

export async function linkParentIncident(context) {
  if (!canWrite(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const incidentId = Number(context.params.id);
  const parentIdText = form.parent_incident_id || "";
  const parentId = Number(parentIdText);
  if (
    !/^\d+$/.test(parentIdText) ||
    !Number.isSafeInteger(parentId) ||
    parentId < 1
  ) {
    sendHtml(
      context.response,
      400,
      incidentRelationshipErrorPage(
        context.user,
        incidentId,
        "Select a valid major incident.",
      ),
    );
    return;
  }

  const result = withTransaction(context.db, () => {
    const incident = context.db
      .prepare("SELECT id FROM incidents WHERE id = ?")
      .get(incidentId);
    if (!incident) return "missing-incident";
    if (parentId === incidentId) return "self-parent";

    const parent = context.db
      .prepare("SELECT id, is_major_incident FROM incidents WHERE id = ?")
      .get(parentId);
    if (!parent) return "missing-parent";
    if (!parent.is_major_incident) return "not-major";

    const cycle = context.db.prepare(`
      WITH RECURSIVE descendants(id) AS (
        SELECT id FROM incidents WHERE parent_incident_id = ?
        UNION
        SELECT incidents.id
        FROM incidents JOIN descendants ON incidents.parent_incident_id = descendants.id
      )
      SELECT id FROM descendants WHERE id = ?
    `).get(incidentId, parentId);
    if (cycle) return "cycle";

    context.db
      .prepare(`
        UPDATE incidents
        SET parent_incident_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `)
      .run(parentId, incidentId);
    return "linked";
  });

  if (result === "missing-incident" || result === "missing-parent") {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  if (result !== "linked") {
    const message = {
      "self-parent": "An incident cannot be its own parent.",
      "not-major": "The selected parent must be marked as a major incident.",
      cycle: "Linking these incidents would create a parent-child cycle.",
    }[result];
    sendHtml(
      context.response,
      400,
      incidentRelationshipErrorPage(context.user, incidentId, message),
    );
    return;
  }
  redirect(context.response, `/incidents/${incidentId}`);
}

export async function linkPlaybook(context) {
  if (!canWrite(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const incidentId = Number(context.params.id);
  const playbookId = Number(context.params.playbookId);
  const incident = context.db
    .prepare("SELECT id, category, title FROM incidents WHERE id = ?")
    .get(incidentId);
  if (!incident) {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  if (!context.db.prepare("SELECT id FROM playbooks WHERE id = ?").get(playbookId)) {
    sendHtml(
      context.response,
      404,
      incidentPlaybookErrorPage(
        context.user,
        incidentId,
        "The selected playbook no longer exists.",
      ),
    );
    return;
  }
  if (
    context.db
      .prepare(`
        SELECT 1 FROM incident_playbooks
        WHERE incident_id = ? AND playbook_id = ?
      `)
      .get(incidentId, playbookId)
  ) {
    redirect(context.response, `/incidents/${incidentId}`);
    return;
  }
  const recommendation = recommendedPlaybooks(context.db, incident).some(
    (playbook) => playbook.id === playbookId,
  );
  if (!recommendation) {
    sendHtml(
      context.response,
      400,
      incidentPlaybookErrorPage(
        context.user,
        incidentId,
        "This playbook is not currently recommended for the incident.",
      ),
    );
    return;
  }

  context.db
    .prepare(`
      INSERT OR IGNORE INTO incident_playbooks (incident_id, playbook_id, linked_by)
      VALUES (?, ?, ?)
    `)
    .run(incidentId, playbookId, context.user.id);
  redirect(context.response, `/incidents/${incidentId}`);
}

export async function addNote(context) {
  if (!canWrite(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }

  const incidentId = Number(context.params.id);
  if (!context.db.prepare("SELECT id FROM incidents WHERE id = ?").get(incidentId)) {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }

  const { values, errors } = validate(form, INCIDENT_NOTE_FIELDS);
  if (errors.length) {
    sendHtml(
      context.response,
      400,
      invalidIncidentNotePage(context.user, incidentId, errors.join(" ")),
    );
    return;
  }

  context.db
    .prepare(
      "INSERT INTO incident_notes (incident_id, author_id, note_type, content) VALUES (?, ?, ?, ?)",
    )
    .run(incidentId, context.user.id, values.note_type, values.content);
  redirect(context.response, `/incidents/${incidentId}`);
}

function sendEscalationError(context, incidentId, status, message) {
  sendHtml(
    context.response,
    status,
    escalationWorkflowErrorPage(context.user, incidentId, message),
  );
}

export async function requestEscalation(context) {
  if (!requireRole(context, ["L2"])) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }

  const incidentId = Number(context.params.id);
  const { values, errors } = validate(form, ESCALATION_REQUEST_FIELDS);
  if (errors.length) {
    sendEscalationError(context, incidentId, 400, errors.join(" "));
    return;
  }

  let targetL3Id = null;
  if (values.target_l3_id) {
    const requestedId = Number(values.target_l3_id);
    if (
      !/^\d+$/.test(values.target_l3_id) ||
      !Number.isSafeInteger(requestedId) ||
      requestedId < 1
    ) {
      sendEscalationError(context, incidentId, 400, "Select a valid L3 specialist.");
      return;
    }
    const specialist = context.db
      .prepare("SELECT id FROM users WHERE id = ? AND role = 'L3'")
      .get(requestedId);
    if (!specialist) {
      sendEscalationError(context, incidentId, 400, "Select a valid L3 specialist.");
      return;
    }
    targetL3Id = specialist.id;
  }

  const outcome = withTransaction(context.db, () => {
    const incident = context.db
      .prepare("SELECT status FROM incidents WHERE id = ?")
      .get(incidentId);
    if (!incident) return "missing";
    if (!["Open", "Investigating"].includes(incident.status)) return "invalid-state";

    context.db
      .prepare(`
        INSERT INTO incident_escalations (
          incident_id, requested_by, target_l3_id, reason, steps_attempted, status
        ) VALUES (?, ?, ?, ?, ?, 'Requested')
      `)
      .run(
        incidentId,
        context.user.id,
        targetL3Id,
        values.reason,
        values.steps_attempted,
      );
    context.db
      .prepare(
        "UPDATE incidents SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      )
      .run(ESCALATION_REQUESTED, incidentId);
    return "ok";
  });

  if (outcome === "missing") {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  if (outcome === "invalid-state") {
    sendEscalationError(
      context,
      incidentId,
      409,
      "Only open or investigating incidents can be escalated.",
    );
    return;
  }
  redirect(context.response, `/incidents/${incidentId}`);
}

export async function escalateToL2(context) {
  if (!requireRole(context, ["L1"])) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const incidentId = Number(context.params.id);
  const { values, errors } = validate(form, L1_ESCALATION_FIELDS);
  if (errors.length) {
    sendEscalationError(context, incidentId, 400, errors.join(" "));
    return;
  }

  const outcome = withTransaction(context.db, () => {
    const incident = context.db
      .prepare("SELECT id, created_by, status, escalated_to FROM incidents WHERE id = ?")
      .get(incidentId);
    if (!incident || incident.created_by !== context.user.id) return "missing";
    if (!["Open", "Investigating"].includes(incident.status)) return "invalid-state";
    if (incident.escalated_to === "L2 Support") return "already-escalated";

    const assignee = context.db.prepare(`
      SELECT users.id
      FROM users
      LEFT JOIN incidents
        ON incidents.assigned_to = users.id AND incidents.status <> 'Resolved'
      WHERE users.role = 'L2'
      GROUP BY users.id
      ORDER BY COUNT(incidents.id), users.id
      LIMIT 1
    `).get();
    if (!assignee) throw new Error("Cannot escalate a customer issue: no L2 engineer is configured.");

    context.db.prepare(`
      UPDATE incidents
      SET assigned_to = ?, escalated_to = 'L2 Support', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(assignee.id, incidentId);
    context.db.prepare(`
      INSERT INTO incident_notes (incident_id, author_id, note_type, content)
      VALUES (?, ?, 'Escalation Note', ?)
    `).run(
      incidentId,
      context.user.id,
      `Escalated to L2. Reason: ${values.reason}\nCustomer-safe checks completed: ${values.steps_attempted}`,
    );
    return "ok";
  });

  if (outcome === "missing") {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  if (outcome === "invalid-state" || outcome === "already-escalated") {
    sendEscalationError(
      context,
      incidentId,
      409,
      outcome === "already-escalated"
        ? "This customer issue has already been escalated to L2."
        : "Only open or investigating customer issues can be escalated to L2.",
    );
    return;
  }
  redirect(context.response, `/incidents/${incidentId}`);
}

export async function acceptEscalation(context) {
  if (!requireRole(context, ["L3"])) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }

  const incidentId = Number(context.params.id);
  const outcome = withTransaction(context.db, () => {
    const incident = context.db
      .prepare("SELECT status FROM incidents WHERE id = ?")
      .get(incidentId);
    if (!incident) return "missing";
    if (incident.status !== ESCALATION_REQUESTED) return "invalid-state";

    const escalation = context.db
      .prepare(`
        SELECT id, target_l3_id FROM incident_escalations
        WHERE incident_id = ? AND status = 'Requested'
        ORDER BY requested_at DESC, id DESC
        LIMIT 1
      `)
      .get(incidentId);
    if (!escalation) return "invalid-state";
    if (escalation.target_l3_id && escalation.target_l3_id !== context.user.id) {
      return "forbidden";
    }

    context.db
      .prepare(`
        UPDATE incident_escalations
        SET status = 'Accepted', responded_by = ?, responded_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'Requested'
      `)
      .run(context.user.id, escalation.id);
    context.db
      .prepare(`
        UPDATE incidents SET status = 'Escalated', assigned_to = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `)
      .run(context.user.id, incidentId);
    return "ok";
  });

  if (outcome === "missing") {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  if (outcome === "forbidden") {
    sendEscalationError(context, incidentId, 403, "This escalation is assigned to another L3 specialist.");
    return;
  }
  if (outcome === "invalid-state") {
    sendEscalationError(context, incidentId, 409, "There is no pending escalation to accept.");
    return;
  }
  redirect(context.response, `/incidents/${incidentId}`);
}

export async function rejectEscalation(context) {
  if (!requireRole(context, ["L3"])) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const { values, errors } = validate(form, ESCALATION_FEEDBACK_FIELDS);
  const incidentId = Number(context.params.id);
  if (errors.length) {
    sendEscalationError(context, incidentId, 400, errors.join(" "));
    return;
  }

  const outcome = withTransaction(context.db, () => {
    const incident = context.db
      .prepare("SELECT status FROM incidents WHERE id = ?")
      .get(incidentId);
    if (!incident) return "missing";
    if (incident.status !== ESCALATION_REQUESTED) return "invalid-state";

    const escalation = context.db
      .prepare(`
        SELECT id, requested_by, target_l3_id FROM incident_escalations
        WHERE incident_id = ? AND status = 'Requested'
        ORDER BY requested_at DESC, id DESC
        LIMIT 1
      `)
      .get(incidentId);
    if (!escalation) return "invalid-state";
    if (escalation.target_l3_id && escalation.target_l3_id !== context.user.id) {
      return "forbidden";
    }

    context.db
      .prepare(`
        UPDATE incident_escalations
        SET status = 'Rejected', feedback = ?, responded_by = ?,
          responded_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'Requested'
      `)
      .run(values.feedback, context.user.id, escalation.id);
    context.db
      .prepare(`
        UPDATE incidents SET status = 'Investigating', assigned_to = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `)
      .run(escalation.requested_by, incidentId);
    return "ok";
  });

  if (outcome === "missing") {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  if (outcome === "forbidden") {
    sendEscalationError(context, incidentId, 403, "This escalation is assigned to another L3 specialist.");
    return;
  }
  if (outcome === "invalid-state") {
    sendEscalationError(context, incidentId, 409, "There is no pending escalation to reject.");
    return;
  }
  redirect(context.response, `/incidents/${incidentId}`);
}

export async function assign(context) {
  if (!canWrite(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }

  const incidentId = Number(context.params.id);
  if (!context.db.prepare("SELECT id FROM incidents WHERE id = ?").get(incidentId)) {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }

  let assignedTo = null;
  const requestedAssignee = form.assigned_to;
  if (typeof requestedAssignee !== "string") {
    sendHtml(
      context.response,
      400,
      invalidAssignmentPage(context.user, incidentId, "Select a valid engineer."),
    );
    return;
  }
  if (requestedAssignee !== "") {
    const userId = Number(requestedAssignee);
    if (!/^\d+$/.test(requestedAssignee) || !Number.isSafeInteger(userId) || userId < 1) {
      sendHtml(
        context.response,
        400,
        invalidAssignmentPage(context.user, incidentId, "Select a valid engineer."),
      );
      return;
    }
    const engineer = context.db
      .prepare("SELECT id FROM users WHERE id = ? AND role IN ('L2', 'L3')")
      .get(userId);
    if (!engineer) {
      sendHtml(
        context.response,
        400,
        invalidAssignmentPage(context.user, incidentId, "Select a valid engineer."),
      );
      return;
    }
    assignedTo = engineer.id;
  }

  context.db
    .prepare(
      "UPDATE incidents SET assigned_to = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .run(assignedTo, incidentId);
  redirect(context.response, `/incidents/${incidentId}`);
}

export async function create(context) {
  if (!canCreate(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const isL1 = context.user.role === "L1";
  const { values, errors, fieldErrors } = validate(
    form,
    isL1 ? L1_INCIDENT_FIELDS : INCIDENT_FIELDS,
  );
  if (!isL1 && !EDITABLE_STATUSES.includes(values.status)) {
    const message = "Escalation statuses are managed by the escalation workflow.";
    errors.push(message);
    fieldErrors.status = message;
  }
  if (errors.length) {
    sendHtml(
      context.response,
      400,
      invalidIncidentPage(
        context.user,
        errors,
        null,
        incidentForm(
          formSession(context),
          values,
          CATEGORIES,
          SEVERITIES,
          EDITABLE_STATUSES,
          fieldErrors,
        ),
      ),
    );
    return;
  }
  const result = context.db
    .prepare(`
      INSERT INTO incidents (
        ticket_reference, title, category, severity, status, description,
        investigation_notes, root_cause, resolution, workaround, customer_advice,
        lessons_learned, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      values.ticket_reference,
      values.title,
      values.category,
      values.severity,
      isL1 ? "Open" : values.status,
      values.description,
      values.investigation_notes || "",
      values.root_cause || "",
      values.resolution || "",
      values.workaround || "",
      values.customer_advice || "",
      values.lessons_learned || "",
      context.user.id,
    );
  redirect(context.response, `/incidents/${Number(result.lastInsertRowid)}`);
}

export async function update(context) {
  if (!canWrite(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const incidentId = Number(context.params.id);
  const existing = context.db
    .prepare("SELECT status FROM incidents WHERE id = ?")
    .get(incidentId);
  if (!existing) {
    sendHtml(context.response, 404, missingIncidentPage(context.user));
    return;
  }
  const { values, errors, fieldErrors } = validate(form, INCIDENT_FIELDS);
  if (errors.length) {
    sendHtml(
      context.response,
      400,
      invalidIncidentPage(
        context.user,
        errors,
        incidentId,
        incidentForm(
          formSession(context),
          { ...values, id: incidentId },
          CATEGORIES,
          SEVERITIES,
          statusOptionsFor(existing),
          fieldErrors,
        ),
      ),
    );
    return;
  }
  if (
    (existing.status === ESCALATION_REQUESTED &&
      values.status !== ESCALATION_REQUESTED) ||
    (values.status === ESCALATION_REQUESTED &&
      existing.status !== ESCALATION_REQUESTED) ||
    (values.status === "Escalated" && existing.status !== "Escalated")
  ) {
    const message = "Escalation statuses can only be changed through the escalation workflow.";
    fieldErrors.status = message;
    sendHtml(
      context.response,
      400,
      invalidIncidentPage(
        context.user,
        [message],
        incidentId,
        incidentForm(
          formSession(context),
          { ...values, id: incidentId },
          CATEGORIES,
          SEVERITIES,
          statusOptionsFor(existing),
          fieldErrors,
        ),
      ),
    );
    return;
  }
  const updated = withTransaction(context.db, () => {
    const result = context.db
      .prepare(`
        UPDATE incidents SET ticket_reference=?, title=?, category=?, severity=?,
          status=?, description=?, investigation_notes=?, root_cause=?, resolution=?,
          workaround=?, customer_advice=?, lessons_learned=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status=?
      `)
      .run(
        values.ticket_reference,
        values.title,
        values.category,
        values.severity,
        values.status,
        values.description,
        values.investigation_notes,
        values.root_cause,
        values.resolution,
        values.workaround,
        values.customer_advice,
        values.lessons_learned,
        incidentId,
        existing.status,
      );
    if (result.changes === 0) return false;
    if (existing.status !== "Resolved" && values.status === "Resolved") {
      context.db
        .prepare(`
          UPDATE incidents
          SET status = 'Resolved', resolution = ?, updated_at = CURRENT_TIMESTAMP
          WHERE parent_incident_id = ?
        `)
        .run(values.resolution, incidentId);
    }
    return true;
  });
  if (!updated) {
    const message = "The incident status changed while you were editing. Reload and try again.";
    fieldErrors.status = message;
    sendHtml(
      context.response,
      409,
      invalidIncidentPage(
        context.user,
        [message],
        incidentId,
        incidentForm(
          formSession(context),
          { ...values, id: incidentId },
          CATEGORIES,
          SEVERITIES,
          statusOptionsFor(existing),
          fieldErrors,
        ),
      ),
    );
    return;
  }
  redirect(context.response, `/incidents/${incidentId}`);
}
