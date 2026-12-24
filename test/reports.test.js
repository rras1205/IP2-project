import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openDatabase } from "../src/db.js";
import { createIrisServer } from "../src/server.js";

let server;
let db;
let baseUrl;

before(async () => {
  db = openDatabase(":memory:");
  ({ server } = createIrisServer({ db }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const l2Id = db.prepare("SELECT id FROM users WHERE username = 'l2.engineer'").get().id;
  const l3Id = db.prepare("SELECT id FROM users WHERE username = 'l3.engineer'").get().id;
  const incidentIds = [];
  const insertIncident = db.prepare(`
    INSERT INTO incidents (
      ticket_reference, title, category, severity, status, description,
      investigation_notes, root_cause, escalated_to, assigned_to, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  incidentIds.push(Number(insertIncident.run(
    "ROOT-CRITICAL",
    "Critical authentication outage",
    "Authentication",
    "Critical",
    "Open",
    "Management reporting fixture for a critical authentication failure.",
    "Reviewed service health and recent deployment activity.",
    "Repeated token signing configuration drift",
    "",
    null,
    l2Id,
  ).lastInsertRowid));
  incidentIds.push(Number(insertIncident.run(
    "=ROOT-ESCALATED",
    "Escalated access failure",
    "Access",
    "High",
    "Escalated",
    "Management reporting fixture for an escalated access failure.",
    "Checked role mappings and captured the affected request trace.",
    "Repeated token signing configuration drift",
    "",
    l3Id,
    l2Id,
  ).lastInsertRowid));
  const resolutionId = Number(db.prepare(`
    INSERT INTO resolutions (
      incident_id, title, root_cause, resolution_steps, lessons_learned,
      review_status, created_by
    ) VALUES (?, ?, ?, ?, ?, 'Published', ?)
  `).run(
    incidentIds[1],
    "Stabilize token signing configuration",
    "Repeated token signing configuration drift",
    "Restore the approved signing configuration and verify new tokens.",
    "Add configuration-drift checks to deployment validation.",
    l3Id,
  ).lastInsertRowid);
  assert.ok(resolutionId);
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  db.close();
});

async function signInAs(username) {
  const loginPage = await fetch(`${baseUrl}/login`, { redirect: "manual" });
  const cookie = loginPage.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const loginHtml = await loginPage.text();
  const csrf = loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrf);

  const login = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrf,
      username,
      password: "IrisDemo!2026",
    }),
  });
  assert.equal(login.status, 303);
  const sessionCookie = login.headers.get("set-cookie")?.split(";")[0] || cookie;
  return sessionCookie;
}

test("manager CSV exports include escalation details and aggregated root-cause knowledge", async () => {
  const managerCookie = await signInAs("support.manager");
  const escalations = await fetch(`${baseUrl}/reports/escalations.csv`, {
    headers: { Cookie: managerCookie },
  });
  assert.equal(escalations.status, 200);
  assert.match(escalations.headers.get("content-disposition"), /iris-escalations\.csv/);
  const escalationCsv = await escalations.text();
  assert.match(
    escalationCsv,
    /^ticket_reference,title,category,severity,escalated_to,investigation_findings/m,
  );
  assert.match(escalationCsv, /SIM-1003/);
  assert.match(escalationCsv, /BANK-SIM-2003/);
  assert.match(escalationCsv, /L3 Support/);
  assert.match(escalationCsv, /Reviewed the simulated record metadata and validation path/);
  assert.match(escalationCsv, /"'=ROOT-ESCALATED"/);
  assert.equal(escalationCsv.trim().split(/\r?\n/).length, 4);

  const rootCauses = await fetch(`${baseUrl}/reports/root-causes.csv`, {
    headers: { Cookie: managerCookie },
  });
  assert.equal(rootCauses.status, 200);
  assert.match(rootCauses.headers.get("content-disposition"), /iris-root-causes\.csv/);
  const rootCauseCsv = await rootCauses.text();
  assert.match(
    rootCauseCsv,
    /^root_cause,recurrence_count,categories,documented_resolutions,preventative_actions/m,
  );
  assert.match(
    rootCauseCsv,
    /"Repeated token signing configuration drift","2","Access,Authentication","Stabilize token signing configuration","Add configuration-drift checks to deployment validation\."/,
  );
});

test("executive summary reports metrics and management tables, and is printable", async () => {
  const managerCookie = await signInAs("support.manager");
  const response = await fetch(`${baseUrl}/reports/summary`, {
    headers: { Cookie: managerCookie },
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Executive Overview/);
  assert.match(html, /Total incident volume/);
  assert.match(html, /Resolution rate/);
  assert.match(html, /Escalation percentage/);
  assert.match(html, /High &amp; Critical Incident Breakdown/);
  assert.match(html, /Critical authentication outage/);
  assert.match(html, /Top 5 Recurring Root Causes/);
  assert.match(html, /2<\/td>/);
  assert.match(html, /Access,Authentication/);
  assert.match(html, /Stabilize token signing configuration/);
  assert.match(html, /Add configuration-drift checks to deployment validation/);
  assert.match(html, /Six-month Incident Trend/);
  assert.match(html, /<button[^>]+id="print-report"[^>]*>Print Report<\/button>/);
  assert.match(html, /src="\/reports\.js"/);
  assert.doesNotMatch(html, /onclick=/i);
  assert.match(response.headers.get("content-security-policy"), /script-src 'self'/);

  const printScript = await fetch(`${baseUrl}/reports.js`);
  assert.equal(printScript.status, 200);
  assert.match(await printScript.text(), /window\.print\(\)/);

  const reportLinks = await fetch(`${baseUrl}/reports/summary`, {
    headers: { Cookie: managerCookie },
  });
  const reportHtml = await reportLinks.text();
  assert.match(reportHtml, /Executive summary/);
  assert.match(reportHtml, /Incident export \(CSV\)/);
  assert.match(reportHtml, /Escalation export \(CSV\)/);
  assert.match(reportHtml, /Root-cause export \(CSV\)/);
});

test("all management reports are restricted to the Support Manager", async () => {
  for (const username of ["l2.engineer", "l3.engineer"]) {
    const cookie = await signInAs(username);
    for (const path of [
      "/reports/incidents.csv",
      "/reports/escalations.csv",
      "/reports/root-causes.csv",
      "/reports/summary",
    ]) {
      const response = await fetch(`${baseUrl}${path}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(response.status, 403, `${username} should not access ${path}`);
    }

    const incidents = await fetch(`${baseUrl}/incidents`, {
      headers: { Cookie: cookie },
    });
    assert.doesNotMatch(await incidents.text(), /Reports/);
  }
});

test("dashboard and management summary handle an empty incident repository", async () => {
  const managerCookie = await signInAs("support.manager");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("DELETE FROM incidents");

    const dashboard = await fetch(`${baseUrl}/dashboard`, {
      headers: { Cookie: managerCookie },
    });
    assert.equal(dashboard.status, 200);
    const dashboardHtml = await dashboard.text();
    assert.match(dashboardHtml, /Total incidents<\/span><strong>0<\/strong>/);
    assert.doesNotMatch(dashboardHtml, /NaN|Infinity/);

    const summary = await fetch(`${baseUrl}/reports/summary`, {
      headers: { Cookie: managerCookie },
    });
    assert.equal(summary.status, 200);
    const summaryHtml = await summary.text();
    assert.match(summaryHtml, /Total incident volume<\/span><strong>0<\/strong>/);
    assert.match(summaryHtml, /Resolution rate<\/span><strong>0\.0%<\/strong>/);
    assert.match(summaryHtml, /Escalation percentage<\/span><strong>0\.0%<\/strong>/);
    assert.doesNotMatch(summaryHtml, /NaN|Infinity/);
  } finally {
    db.exec("ROLLBACK");
  }
});

test("dashboard escalation doughnut keeps resolved and active incidents exclusive", async () => {
  const managerCookie = await signInAs("support.manager");
  const l2Id = db.prepare("SELECT id FROM users WHERE username = 'l2.engineer'").get().id;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("DELETE FROM incidents");
    const insertIncident = db.prepare(`
      INSERT INTO incidents (
        title, category, severity, status, description, escalated_to, created_by
      ) VALUES (?, ?, 'High', ?, ?, ?, ?)
    `);
    insertIncident.run(
      "Resolved after escalation",
      "Authentication",
      "Resolved",
      "A previously escalated incident.",
      "L3 Support",
      l2Id,
    );
    insertIncident.run(
      "Active L1 escalation",
      "Authentication",
      "Open",
      "An unresolved customer-support handoff.",
      "L2 Support",
      l2Id,
    );

    const dashboard = await fetch(`${baseUrl}/dashboard`, {
      headers: { Cookie: managerCookie },
    });
    const html = await dashboard.text();
    const chartData = [...html.matchAll(/data-chart="([^"]+)"/g)]
      .map(([, value]) => JSON.parse(value.replaceAll("&quot;", '"')))
      .find((config) => config.data.labels.includes("Escalated"));

    assert.ok(chartData);
    assert.deepEqual(chartData.data.datasets[0].data, [1, 1]);
  } finally {
    db.exec("ROLLBACK");
  }
});
