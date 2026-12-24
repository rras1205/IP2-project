import { requireRole } from "../middleware/authentication.js";
import { rejectInvalidCsrf, validCsrfToken } from "../middleware/csrf.js";
import { readForm } from "../middleware/forms.js";
import { playbookForm } from "../views/forms.js";
import {
  invalidPlaybookPage,
  playbookFeedbackErrorPage,
  missingPlaybookPage,
  playbookDetailPage,
  playbookListPage,
} from "../views/playbooks.js";
import { redirect, sendHtml } from "../views/html.js";
import { validate } from "../validator.js";
import {
  orderByClause,
  paginationForTotal,
  readPagination,
} from "../services/pagination.js";

const PLAYBOOK_SORT_COLUMNS = Object.freeze({
  created_at: "created_at",
  updated_at: "updated_at",
  title: "title",
  category: "category",
});
const PLAYBOOK_SORT_OPTIONS = [
  ["created_at", "Created"],
  ["updated_at", "Last updated"],
  ["title", "Title"],
  ["category", "Category"],
];

const CATEGORIES = [
  "eKYC & Onboarding",
  "Authentication & Device Binding",
  "DuitNow & Fund Transfers",
  "Account & Core Banking Sync",
  "Cards & Transaction Limits",
  "Other / Unknown",
];
const CLEAN_TEXT = ["stripControlCharacters"];
const PLAYBOOK_FIELDS = {
  title: { label: "Title", required: true, minLength: 3, maxLength: 160, sanitize: CLEAN_TEXT },
  category: { label: "Category", required: true, maxLength: 60, enum: CATEGORIES, sanitize: CLEAN_TEXT },
  investigation_steps: { label: "Investigation steps", required: true, minLength: 10, maxLength: 6000, sanitize: CLEAN_TEXT },
  common_root_causes: { label: "Common root causes", maxLength: 3000, sanitize: CLEAN_TEXT },
  escalation_guidance: { label: "Escalation guidance", maxLength: 2000, sanitize: CLEAN_TEXT },
};

function canManage(context) {
  return requireRole(context, ["L3"]);
}

function formSession(context) {
  return { user: context.user, csrfToken: context.session.csrfToken };
}

export function list(context) {
  const options = readPagination(
    context.url.searchParams,
    PLAYBOOK_SORT_COLUMNS,
    "created_at",
  );
  const total = context.db
    .prepare("SELECT COUNT(*) AS count FROM playbooks")
    .get().count;
  const pagination = paginationForTotal(options, total);
  const orderBy = orderByClause(
    pagination,
    PLAYBOOK_SORT_COLUMNS,
    "created_at",
  );
  const rows = context.db
    .prepare(`SELECT * FROM playbooks ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
    .all(pagination.limit, pagination.offset);
  sendHtml(
    context.response,
    200,
    playbookListPage(context.user, rows, pagination),
  );
}

export function newForm(context) {
  if (!canManage(context)) return;
  sendHtml(
    context.response,
    200,
    playbookForm(formSession(context), {}, CATEGORIES),
  );
}

export function detail(context) {
  const playbook = context.db
    .prepare(
      "SELECT p.*, u.display_name AS author FROM playbooks p JOIN users u ON u.id = p.created_by WHERE p.id = ?",
    )
    .get(Number(context.params.id));
  if (!playbook) {
    sendHtml(context.response, 404, missingPlaybookPage(context.user));
    return;
  }
  if (context.params.action === "edit") {
    if (!canManage(context)) return;
    sendHtml(
      context.response,
      200,
      playbookForm(formSession(context), playbook, CATEGORIES),
    );
    return;
  }
  sendHtml(
    context.response,
    200,
    playbookDetailPage(
      context.user,
      playbook,
      context.url.searchParams.get("feedback") === "thanks",
    ),
  );
}

export async function feedback(context) {
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const playbookId = Number(context.params.id);
  if (!context.db.prepare("SELECT id FROM playbooks WHERE id=?").get(playbookId)) {
    sendHtml(context.response, 404, missingPlaybookPage(context.user));
    return;
  }

  const { values, errors } = validate(form, {
    vote: {
      label: "Feedback",
      required: true,
      enum: ["upvote", "downvote"],
    },
  });
  if (errors.length) {
    sendHtml(
      context.response,
      400,
      playbookFeedbackErrorPage(context.user, playbookId, errors.join(" ")),
    );
    return;
  }

  const counterColumn = {
    upvote: "upvotes",
    downvote: "downvotes",
  }[values.vote];
  context.db
    .prepare(`UPDATE playbooks SET ${counterColumn} = ${counterColumn} + 1 WHERE id = ?`)
    .run(playbookId);
  redirect(context.response, `/playbooks/${playbookId}?feedback=thanks`);
}

export async function create(context) {
  if (!canManage(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const { values, errors, fieldErrors } = validate(form, PLAYBOOK_FIELDS);
  if (errors.length) {
    sendHtml(
      context.response,
      400,
      invalidPlaybookPage(
        context.user,
        errors,
        null,
        playbookForm(formSession(context), values, CATEGORIES, fieldErrors),
      ),
    );
    return;
  }
  const result = context.db
    .prepare(
      "INSERT INTO playbooks (title, category, investigation_steps, common_root_causes, escalation_guidance, created_by) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      values.title,
      values.category,
      values.investigation_steps,
      values.common_root_causes,
      values.escalation_guidance,
      context.user.id,
    );
  redirect(context.response, `/playbooks/${Number(result.lastInsertRowid)}`);
}

export async function update(context) {
  if (!canManage(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  const playbookId = Number(context.params.id);
  if (!context.db.prepare("SELECT id FROM playbooks WHERE id=?").get(playbookId)) {
    sendHtml(context.response, 404, missingPlaybookPage(context.user));
    return;
  }
  const { values, errors, fieldErrors } = validate(form, PLAYBOOK_FIELDS);
  if (errors.length) {
    sendHtml(
      context.response,
      400,
      invalidPlaybookPage(
        context.user,
        errors,
        playbookId,
        playbookForm(
          formSession(context),
          { ...values, id: playbookId },
          CATEGORIES,
          fieldErrors,
        ),
      ),
    );
    return;
  }
  context.db
    .prepare(
      "UPDATE playbooks SET title=?, category=?, investigation_steps=?, common_root_causes=?, escalation_guidance=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
    )
    .run(
      values.title,
      values.category,
      values.investigation_steps,
      values.common_root_causes,
      values.escalation_guidance,
      playbookId,
    );
  redirect(context.response, `/playbooks/${playbookId}`);
}
