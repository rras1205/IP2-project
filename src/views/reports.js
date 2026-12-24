import { emptyState, escapeHtml, page } from "./html.js";

function percentage(value) {
  return `${Number(value).toFixed(1)}%`;
}

function table(headers, rows, emptyMessage) {
  if (!rows.length) return emptyState(emptyMessage);
  return `<div class="report-table-wrap"><table class="report-table"><thead><tr>${headers
    .map(([label]) => `<th scope="col">${escapeHtml(label)}</th>`)
    .join("")}</tr></thead><tbody>${rows
    .map(
      (row) =>
        `<tr>${headers
          .map(([, key]) => `<td>${escapeHtml(row[key] ?? "—").replace(/\n/g, "<br>")}</td>`)
          .join("")}</tr>`,
    )
    .join("")}</tbody></table></div>`;
}

export function executiveSummaryPage(user, report) {
  const overview = `<section class="executive-metrics" aria-label="Executive overview metrics">
      <article class="stat-card"><span>Total incident volume</span><strong>${report.overview.total}</strong></article>
      <article class="stat-card"><span>Resolution rate</span><strong>${percentage(report.overview.resolutionRate)}</strong><span>${report.overview.resolved} resolved incidents</span></article>
      <article class="stat-card"><span>Escalation percentage</span><strong>${percentage(report.overview.escalationPercentage)}</strong><span>${report.overview.escalated} escalated incidents</span></article>
    </section>`;
  const highCritical = table(
    [
      ["Ticket reference", "ticket_reference"],
      ["Incident", "title"],
      ["Severity", "severity"],
      ["Category", "category"],
      ["Status", "status"],
    ],
    report.highCritical,
    "No High or Critical incidents are recorded.",
  );
  const recurringCauses = table(
    [
      ["Root cause", "root_cause"],
      ["Recurrences", "recurrence_count"],
      ["Associated categories", "categories"],
      ["Documented resolutions", "documented_resolutions"],
      ["Recommended preventative actions", "preventative_actions"],
    ],
    report.rootCauses,
    "No root causes have been documented.",
  );
  const monthlyTrend = table(
    [
      ["Month", "label"],
      ["Incident count", "count"],
    ],
    report.monthly,
    "No monthly incident data is available.",
  );
  const content = `<div class="report-toolbar"><p class="muted">Consolidated incident management overview for the latest six months.</p><button class="button print-button" id="print-report" type="button">Print Report</button></div>
    <section class="panel executive-overview"><h2>Executive Overview</h2>${overview}</section>
    <section class="panel"><h2>High &amp; Critical Incident Breakdown</h2>${highCritical}</section>
    <section class="panel"><h2>Top 5 Recurring Root Causes</h2>${recurringCauses}</section>
    <section class="panel"><h2>Six-month Incident Trend</h2>${monthlyTrend}</section>
    <p class="muted small">Resolution rate is resolved incidents divided by total incidents. Escalation percentage counts incidents with a current escalation request or status, or a recorded escalation destination, divided by total incidents. Preventative actions use lessons learned from published linked resolutions where available.</p>`;
  return page(user, "Executive Management Summary", content, ["/reports.js"]);
}
