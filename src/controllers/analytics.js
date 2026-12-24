import { requireRole } from "../middleware/authentication.js";
import { dashboardPage } from "../views/dashboard.js";
import { executiveSummaryPage } from "../views/reports.js";
import { send, sendHtml } from "../views/html.js";

function csvCell(value) {
  const text = String(value ?? "");
  const safeText = /^[\t\r ]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

function csvResponse(context, filename, columns, rows) {
  const csv = [
    columns.join(","),
    ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(",")),
  ].join("\r\n");
  send(context.response, 200, csv, "text/csv; charset=utf-8", {
    "Content-Disposition": `attachment; filename="iris-${filename}.csv"`,
  });
}

function rootCauseReport(db, limit = -1) {
  const rows = db.prepare(`
    SELECT incidents.root_cause,
      COUNT(*) AS recurrence_count,
      COALESCE((
        SELECT group_concat(DISTINCT related.category)
        FROM incidents AS related
        WHERE related.root_cause = incidents.root_cause
      ), '') AS categories,
      COALESCE((
        SELECT group_concat(DISTINCT resolutions.title)
        FROM resolutions
        JOIN incidents AS related ON related.id = resolutions.incident_id
        WHERE related.root_cause = incidents.root_cause
          AND resolutions.review_status = 'Published'
      ), '') AS documented_resolutions,
      COALESCE((
        SELECT group_concat(DISTINCT NULLIF(trim(resolutions.lessons_learned), ''))
        FROM resolutions
        JOIN incidents AS related ON related.id = resolutions.incident_id
        WHERE related.root_cause = incidents.root_cause
          AND resolutions.review_status = 'Published'
      ), '') AS preventative_actions
    FROM incidents
    WHERE trim(incidents.root_cause) <> ''
    GROUP BY incidents.root_cause
    ORDER BY recurrence_count DESC, incidents.root_cause ASC
    LIMIT ?
  `).all(limit);
  return rows.map((row) => ({
    ...row,
    documented_resolutions: row.documented_resolutions || "None documented",
    preventative_actions:
      row.preventative_actions ||
      `Review controls and runbook steps that prevent recurrence of: ${row.root_cause}`,
  }));
}

function reportMonthLabel(month) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}-01T00:00:00Z`));
}

function monthlyIncidentSummary(db) {
  return db.prepare(`
    WITH RECURSIVE months(month, offset) AS (
      SELECT strftime('%Y-%m', 'now', 'start of month', '-5 months'), 0
      UNION ALL
      SELECT strftime('%Y-%m', month || '-01', '+1 month'), offset + 1
      FROM months WHERE offset < 5
    )
    SELECT months.month, COUNT(incidents.id) AS count
    FROM months
    LEFT JOIN incidents ON strftime('%Y-%m', incidents.created_at) = months.month
    GROUP BY months.month
    ORDER BY months.month
  `).all().map((row) => ({ ...row, label: reportMonthLabel(row.month) }));
}

export function dashboard(context) {
  if (!requireRole(context, ["Manager"])) return;
  sendHtml(context.response, 200, dashboardPage(context.db, context.user));
}

export function incidentReport(context) {
  if (!requireRole(context, ["Manager"])) return;
  const rows = context.db
    .prepare(
      "SELECT id, ticket_reference, title, category, severity, status, description, root_cause, resolution, created_at FROM incidents ORDER BY id",
    )
    .all();
  csvResponse(context, "incidents", [
    "id",
    "ticket_reference",
    "title",
    "category",
    "severity",
    "status",
    "description",
    "root_cause",
    "resolution",
    "created_at",
  ], rows);
}

export function escalationReport(context) {
  if (!requireRole(context, ["Manager"])) return;
  const rows = context.db.prepare(`
    SELECT incidents.ticket_reference, incidents.title, incidents.category,
      incidents.severity,
      COALESCE(
        target.display_name,
        responder.display_name,
        assignee.display_name,
        NULLIF(incidents.escalated_to, ''),
        ''
      ) AS escalated_to,
      incidents.investigation_notes AS investigation_findings
    FROM incidents
    LEFT JOIN (
      SELECT incident_id, MAX(id) AS escalation_id
      FROM incident_escalations
      GROUP BY incident_id
    ) AS latest_escalation ON latest_escalation.incident_id = incidents.id
    LEFT JOIN incident_escalations AS escalation
      ON escalation.id = latest_escalation.escalation_id
    LEFT JOIN users AS target ON target.id = escalation.target_l3_id
    LEFT JOIN users AS responder ON responder.id = escalation.responded_by
    LEFT JOIN users AS assignee ON assignee.id = incidents.assigned_to
    WHERE incidents.status IN ('Escalation Requested', 'Escalated')
      OR incidents.escalated_to <> ''
    ORDER BY incidents.updated_at DESC, incidents.id DESC
  `).all();
  csvResponse(
    context,
    "escalations",
    [
      "ticket_reference",
      "title",
      "category",
      "severity",
      "escalated_to",
      "investigation_findings",
    ],
    rows,
  );
}

export function rootCauseReportCsv(context) {
  if (!requireRole(context, ["Manager"])) return;
  const rows = rootCauseReport(context.db);
  csvResponse(
    context,
    "root-causes",
    [
      "root_cause",
      "recurrence_count",
      "categories",
      "documented_resolutions",
      "preventative_actions",
    ],
    rows,
  );
}

export function managementSummary(context) {
  if (!requireRole(context, ["Manager"])) return;
  const counts = context.db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'Resolved' THEN 1 ELSE 0 END) AS resolved,
      SUM(CASE
        WHEN status IN ('Escalation Requested', 'Escalated') OR escalated_to <> ''
        THEN 1 ELSE 0
      END) AS escalated
    FROM incidents
  `).get();
  const total = counts.total;
  const report = {
    overview: {
      total,
      resolved: counts.resolved || 0,
      escalated: counts.escalated || 0,
      resolutionRate: total ? ((counts.resolved || 0) / total) * 100 : 0,
      escalationPercentage: total ? ((counts.escalated || 0) / total) * 100 : 0,
    },
    highCritical: context.db.prepare(`
      SELECT ticket_reference, title, severity, category, status
      FROM incidents
      WHERE severity IN ('High', 'Critical')
      ORDER BY CASE severity WHEN 'Critical' THEN 0 ELSE 1 END,
        category, title, id
    `).all(),
    rootCauses: rootCauseReport(context.db, 5),
    monthly: monthlyIncidentSummary(context.db),
  };
  sendHtml(context.response, 200, executiveSummaryPage(context.user, report));
}
