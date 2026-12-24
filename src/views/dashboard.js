import { emptyState, escapeHtml, page } from "./html.js";
import { incidentCard } from "./components.js";

const CHART_COLORS = [
  "#126e75",
  "#3f8f83",
  "#7caf80",
  "#d5a545",
  "#c66d58",
  "#657caa",
  "#9a78a8",
  "#798891",
];

function chartCanvas(id, label, config) {
  return `<div class="chart-wrap"><canvas id="${id}" role="img" aria-label="${escapeHtml(label)}" data-chart="${escapeHtml(JSON.stringify(config))}"></canvas></div>`;
}

function dateLabel(month) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}-01T00:00:00Z`));
}

export function dashboardPage(db, user) {
  const total = db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count;
  const resolved = db.prepare("SELECT COUNT(*) AS count FROM incidents WHERE status = 'Resolved'").get().count;
  const escalated = db.prepare(`
    SELECT COUNT(*) AS count FROM incidents
    WHERE status IN ('Escalation Requested', 'Escalated') OR escalated_to <> ''
  `).get().count;
  const activeEscalations = db.prepare(`
    SELECT COUNT(*) AS count FROM incidents
    WHERE status <> 'Resolved'
      AND (status IN ('Escalation Requested', 'Escalated') OR escalated_to <> '')
  `).get().count;
  const resolutionCount = db.prepare("SELECT COUNT(*) AS count FROM resolutions").get().count;
  const categories = db.prepare(`
    SELECT category, COUNT(*) AS count FROM incidents GROUP BY category ORDER BY count DESC, category ASC
  `).all();
  const causes = db.prepare(`
    SELECT root_cause, COUNT(*) AS count FROM incidents
    WHERE trim(root_cause) <> '' GROUP BY root_cause ORDER BY count DESC, root_cause ASC LIMIT 5
  `).all();
  const monthly = db.prepare(`
    WITH RECURSIVE months(month, offset) AS (
      SELECT strftime('%Y-%m', 'now', 'start of month', '-5 months'), 0
      UNION ALL
      SELECT strftime('%Y-%m', month || '-01', '+1 month'), offset + 1
      FROM months WHERE offset < 5
    )
    SELECT months.month, COUNT(incidents.id) AS count
    FROM months
    LEFT JOIN incidents ON strftime('%Y-%m', incidents.created_at) = months.month
    GROUP BY months.month ORDER BY months.month
  `).all();
  const recent = db.prepare(`
    SELECT incidents.*, assignee.display_name AS assigned_to_name
    FROM incidents
    LEFT JOIN users AS assignee ON assignee.id = incidents.assigned_to
    ORDER BY incidents.created_at DESC
    LIMIT 5
  `).all();

  const trendConfig = {
    type: "line",
    data: {
      labels: monthly.map((item) => dateLabel(item.month)),
      datasets: [{
        label: "Incidents",
        data: monthly.map((item) => item.count),
        borderColor: CHART_COLORS[0],
        backgroundColor: "rgba(18, 110, 117, 0.14)",
        pointBackgroundColor: CHART_COLORS[0],
        pointRadius: 4,
        pointHoverRadius: 6,
        fill: true,
        tension: 0.3,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, ticks: { precision: 0 } },
      },
    },
  };
  const categoryConfig = {
    type: "doughnut",
    data: {
      labels: categories.map((item) => item.category),
      datasets: [{
        data: categories.map((item) => item.count),
        backgroundColor: categories.map((_, index) => CHART_COLORS[index % CHART_COLORS.length]),
        borderColor: "#ffffff",
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom" } },
    },
  };
  const causeConfig = {
    type: "bar",
    data: {
      labels: causes.map((item) => item.root_cause),
      datasets: [{
        label: "Incidents",
        data: causes.map((item) => item.count),
        backgroundColor: CHART_COLORS[0],
        borderRadius: 5,
      }],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { beginAtZero: true, ticks: { precision: 0 } },
        y: { ticks: {} },
      },
      plugins: { legend: { display: false } },
    },
  };
  const escalationConfig = {
    type: "doughnut",
    data: {
      labels: ["Resolved", "Escalated"],
      datasets: [{
        data: [resolved, activeEscalations],
        backgroundColor: [CHART_COLORS[1], CHART_COLORS[4]],
        borderColor: "#ffffff",
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom" } },
    },
  };

  const content = `<section class="stat-grid" aria-label="Incident summary">
      <article class="stat-card"><span>Total incidents</span><strong>${total}</strong></article>
      <article class="stat-card"><span>Resolved incidents</span><strong>${resolved}</strong></article>
      <article class="stat-card"><span>Escalated incidents</span><strong>${escalated}</strong></article>
      <article class="stat-card"><span>Documented resolutions</span><strong>${resolutionCount}</strong></article>
    </section>
    <div class="dashboard-chart-grid">
      <section class="panel chart-panel"><h2>Monthly Incident Trend</h2>${chartCanvas("incident-trend-chart", "Monthly incident counts over the last six months", trendConfig)}<p class="muted small">Incidents grouped by creation month over the latest six months.</p></section>
      <section class="panel chart-panel"><h2>Incidents by Category</h2>${chartCanvas("incident-category-chart", "Distribution of incidents by category", categoryConfig)}</section>
      <section class="panel chart-panel"><h2>Frequent Root Causes</h2>${chartCanvas("incident-causes-chart", "The five most frequent recorded incident root causes", causeConfig)}</section>
      <section class="panel chart-panel"><h2>Escalation Breakdown</h2>${chartCanvas("incident-escalation-chart", "Comparison of resolved incidents and unresolved escalations", escalationConfig)}<p class="muted small">Resolved incidents are excluded from the escalation slice.</p></section>
    </div>
    <section class="panel"><div class="section-heading"><h2>Recent incidents</h2><a href="/incidents">View all</a></div>${recent.length ? `<div class="record-list">${recent.map(incidentCard).join("")}</div>` : emptyState("No incidents have been recorded.")}</section>
    <p class="muted">Statistics are calculated from the current incident repository. Escalation rate: ${total ? Math.round((escalated / total) * 100) : 0}%.</p>`;
  return page(
    user,
    "Analytics dashboard",
    content,
    ["/vendor/chart.umd.min.js", "/dashboard.js"],
  );
}
