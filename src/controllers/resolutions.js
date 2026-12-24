import { requireRole } from "../middleware/authentication.js";
import { rejectInvalidCsrf, validCsrfToken } from "../middleware/csrf.js";
import { readForm } from "../middleware/forms.js";
import { resolutionForm } from "../views/forms.js";
import {
  invalidResolutionPage,
  missingResolutionPage,
  resolutionDetailPage,
  resolutionListPage,
  resolutionWorkflowErrorPage,
} from "../views/resolutions.js";
import { redirect, sendHtml } from "../views/html.js";
import { validate } from "../validator.js";
import {
  orderByClause,
  paginationForTotal,
  readPagination,
} from "../services/pagination.js";

const WRITERS = ["L2", "L3"];
const RESOLUTION_SORT_COLUMNS = Object.freeze({
  created_at: "created_at",
  updated_at: "updated_at",
  title: "title",
  root_cause: "root_cause",
});
const RESOLUTION_SORT_OPTIONS = [
  ["created_at", "Created"],
  ["updated_at", "Last updated"],
  ["title", "Title"],
  ["root_cause", "Root cause"],
];
const CLEAN_TEXT = ["stripControlCharacters"];
const RESOLUTION_FIELDS = {
  incident_id: {
    label: "Incident",
    maxLength: 20,
    regex: /^\d+$/,
    regexMessage: "Select a valid incident.",
    sanitize: CLEAN_TEXT,
  },
  title: { label: "Title", required: true, minLength: 3, maxLength: 160, sanitize: CLEAN_TEXT },
  root_cause: { label: "Root cause", required: true, minLength: 3, maxLength: 3000, sanitize: CLEAN_TEXT },
  resolution_steps: { label: "Resolution steps", required: true, minLength: 10, maxLength: 4000, sanitize: CLEAN_TEXT },
  workaround: { label: "Workaround", maxLength: 2000, sanitize: CLEAN_TEXT },
  lessons_learned: { label: "Lessons learned", maxLength: 2000, sanitize: CLEAN_TEXT },
};

function canWrite(context) {
  return requireRole(context, WRITERS);
}

function formSession(context) {
  return { user: context.user, csrfToken: context.session.csrfToken };
}

function resolutionListFilter(user, requestedFilter) {
  const canReview = ["L3", "Manager"].includes(user.role);
  if (requestedFilter === "awaiting" && canReview) {
    return { name: "awaiting", sql: "review_status = 'Under Review'", params: [] };
  }
  if (requestedFilter === "drafts" && canReview) {
    return { name: "drafts", sql: "review_status = 'Draft'", params: [] };
  }
  if (requestedFilter === "archived" && canReview) {
    return { name: "archived", sql: "review_status = 'Archived'", params: [] };
  }
  if (requestedFilter === "mine" && user.role === "L2") {
    return {
      name: "mine",
      sql: "created_by = ? AND review_status IN ('Draft', 'Under Review')",
      params: [user.id],
    };
  }
  return { name: "published", sql: "review_status = 'Published'", params: [] };
}

export function list(context) {
  const filter = resolutionListFilter(
    context.user,
    context.url.searchParams.get("review"),
  );
  const options = readPagination(
    context.url.searchParams,
    RESOLUTION_SORT_COLUMNS,
    "created_at",
  );
  const total = context.db
    .prepare(`SELECT COUNT(*) AS count FROM resolutions WHERE ${filter.sql}`)
    .get(...filter.params).count;
  const pagination = paginationForTotal(options, total);
  const orderBy = orderByClause(
    pagination,
    RESOLUTION_SORT_COLUMNS,
    "created_at",
  );
  const rows = context.db
    .prepare(`SELECT * FROM resolutions WHERE ${filter.sql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
    .all(...filter.params, pagination.limit, pagination.offset);
  sendHtml(
    context.response,
    200,
    resolutionListPage(context.user, rows, pagination, filter.name),
  );
}

export function newForm(context) {
  if (!canWrite(context)) return;
  const requestedId = context.url.searchParams.get("incident_id") || "";
  const incident =
    requestedId && /^\d+$/.test(requestedId)
      ? context.db
          .prepare("SELECT id FROM incidents WHERE id=?")
          .get(Number(requestedId))
      : null;
  sendHtml(
    context.response,
    200,
    resolutionForm(context.db, formSession(context), {
      incident_id: incident?.id || "",
    }),
  );
}

export function detail(context) {
  const resolution = context.db
    .prepare(
      "SELECT r.*, u.display_name AS author FROM resolutions r JOIN users u ON u.id = r.created_by WHERE r.id = ?",
    )
    .get(Number(context.params.id));
  if (!resolution) {
    sendHtml(context.response, 404, missingResolutionPage(context.user));
    return;
  }
  if (context.user.role === "L1" && resolution.review_status !== "Published") {
    sendHtml(context.response, 404, missingResolutionPage(context.user));
    return;
  }
  if (context.params.action === "edit") {
    if (!canWrite(context)) return;
    sendHtml(
      context.response,
      200,
      resolutionForm(context.db, formSession(context), resolution),
    );
    return;
  }
  sendHtml(
    context.response,
    200,
    resolutionDetailPage(context.user, resolution),
  );
}

export async function create(context) {
  await save(context, null);
}

export async function update(context) {
  await save(context, Number(context.params.id));
}

async function save(context, resolutionId) {
  if (!canWrite(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const existingResolution = resolutionId
    ? context.db
        .prepare("SELECT review_status FROM resolutions WHERE id=?")
        .get(resolutionId)
    : null;
  if (resolutionId && !existingResolution) {
    sendHtml(context.response, 404, missingResolutionPage(context.user));
    return;
  }

  const { values, errors, fieldErrors } = validate(form, RESOLUTION_FIELDS);
  if (errors.length) {
    const message = errors.join(" ");
    sendHtml(
      context.response,
      400,
      invalidResolutionPage(
        context.user,
        message,
        resolutionForm(
          context.db,
          formSession(context),
          { ...values, ...(resolutionId ? { id: resolutionId } : {}) },
          fieldErrors,
        ),
      ),
    );
    return;
  }
  const incidentId = values.incident_id ? Number(values.incident_id) : null;
  if (
    incidentId &&
    !context.db.prepare("SELECT id FROM incidents WHERE id=?").get(incidentId)
  ) {
    const message = "The selected incident does not exist.";
    fieldErrors.incident_id = message;
    sendHtml(
      context.response,
      400,
      invalidResolutionPage(
        context.user,
        message,
        resolutionForm(
          context.db,
          formSession(context),
          { ...values, ...(resolutionId ? { id: resolutionId } : {}) },
          fieldErrors,
        ),
      ),
    );
    return;
  }

  if (resolutionId) {
    const reviewStatus =
      context.user.role === "L2" &&
      existingResolution.review_status !== "Under Review"
        ? "Under Review"
        : existingResolution.review_status;
    context.db
      .prepare(
        "UPDATE resolutions SET incident_id=?, title=?, root_cause=?, resolution_steps=?, workaround=?, lessons_learned=?, review_status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
      )
      .run(
        incidentId,
        values.title,
        values.root_cause,
        values.resolution_steps,
        values.workaround,
        values.lessons_learned,
        reviewStatus,
        resolutionId,
      );
  } else {
    const reviewStatus =
      context.user.role === "L2" ? "Under Review" : "Published";
    const result = context.db
      .prepare(
        "INSERT INTO resolutions (incident_id, title, root_cause, resolution_steps, workaround, lessons_learned, review_status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        incidentId,
        values.title,
        values.root_cause,
        values.resolution_steps,
        values.workaround,
        values.lessons_learned,
        reviewStatus,
        context.user.id,
      );
    resolutionId = Number(result.lastInsertRowid);
  }
  redirect(context.response, `/resolutions/${resolutionId}`);
}

export function approveAndPublish(context) {
  return updateReviewStatus(context, "Published");
}

export function requestRevision(context) {
  return updateReviewStatus(context, "Draft");
}

async function updateReviewStatus(context, reviewStatus) {
  if (!requireRole(context, ["L3", "Manager"])) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }

  const resolutionId = Number(context.params.id);
  const result = context.db
    .prepare(`
      UPDATE resolutions
      SET review_status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND review_status = 'Under Review'
    `)
    .run(reviewStatus, resolutionId);
  if (result.changes === 0) {
    const exists = context.db
      .prepare("SELECT id FROM resolutions WHERE id = ?")
      .get(resolutionId);
    if (!exists) {
      sendHtml(context.response, 404, missingResolutionPage(context.user));
      return;
    }
    sendHtml(
      context.response,
      409,
      resolutionWorkflowErrorPage(
        context.user,
        resolutionId,
        "This resolution is no longer awaiting review. Reload the page before taking action.",
      ),
    );
    return;
  }

  redirect(context.response, `/resolutions/${resolutionId}`);
}
