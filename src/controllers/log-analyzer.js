import { requireRole } from "../middleware/authentication.js";
import { validCsrfToken } from "../middleware/csrf.js";
import { readForm } from "../middleware/forms.js";
import { parseLogInput, searchLogKnowledge } from "../services/log-analyzer.js";
import { logAnalyzerPage } from "../views/log-analyzer.js";
import { notice, page, sendHtml } from "../views/html.js";

const MAX_LOG_LENGTH = 60_000;
const ENGINEER_ROLES = ["L2", "L3"];

function canAnalyze(context) {
  return requireRole(context, ENGINEER_ROLES);
}

export function show(context) {
  if (!canAnalyze(context)) return;
  sendHtml(
    context.response,
    200,
    logAnalyzerPage(context.user),
  );
}

export async function analyze(context) {
  if (!canAnalyze(context)) return;
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    sendHtml(
      context.response,
      403,
      page(context.user, "Form expired", notice("This form could not be verified. Reload the page and try again.", "error")),
    );
    return;
  }
  const rawLog = String(form.logs || "");
  const trimmedLog = rawLog.trim();
  if (trimmedLog.length < 10 || trimmedLog.length > MAX_LOG_LENGTH) {
    const message = trimmedLog.length > MAX_LOG_LENGTH
      ? `Logs must be ${MAX_LOG_LENGTH.toLocaleString()} characters or fewer.`
      : "Paste at least 10 characters of logs or a stack trace.";
    sendHtml(context.response, 400, logAnalyzerPage(context.user, rawLog, null, message));
    return;
  }

  const diagnostics = parseLogInput(trimmedLog);
  const matches = searchLogKnowledge(context.db, diagnostics.searchTerms);
  sendHtml(
    context.response,
    200,
    logAnalyzerPage(context.user, rawLog, { diagnostics, matches }),
  );
}
