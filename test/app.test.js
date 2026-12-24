import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createIrisServer } from "../src/server.js";
import { openDatabase } from "../src/db.js";
import {
  createLoginThrottle,
  createSessionManager,
} from "../src/middleware/authentication.js";

let server;
let db;
let baseUrl;

before(async () => {
  db = openDatabase(":memory:");
  ({ server } = createIrisServer({ db }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  db.close();
});

async function login(username) {
  const loginPage = await fetch(`${baseUrl}/login`, { redirect: "manual" });
  let cookie = loginPage.headers.get("set-cookie").split(";")[0];
  const loginHtml = await loginPage.text();
  const token = loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(token, "login form includes a CSRF token");

  const response = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: token,
      username,
      password: "IrisDemo!2026",
    }),
  });
  assert.equal(response.status, 303);
  assert.equal(
    response.headers.get("location"),
    username === "support.manager" ? "/dashboard" : "/incidents",
  );
  cookie = response.headers.get("set-cookie").split(";")[0];

  const page = await fetch(`${baseUrl}/incidents`, { headers: { Cookie: cookie } });
  const html = await page.text();
  const csrfToken = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken, "authenticated page includes logout CSRF token");
  return { cookie, csrfToken };
}

test("L2 can record and search an incident; user content is escaped", async () => {
  const { cookie, csrfToken } = await login("l2.engineer");
  const title = '<img src=x onerror="alert(1)">';
  const create = await fetch(`${baseUrl}/incidents`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      ticket_reference: "=1+1",
      title,
      category: "Cards & Transaction Limits",
      severity: "Low",
      status: "Open",
      description: "Test incident content",
      investigation_notes: "",
      root_cause: "",
      resolution: "",
      workaround: "",
      lessons_learned: "",
    }),
  });
  assert.equal(create.status, 303);
  const detail = await fetch(`${baseUrl}${create.headers.get("location")}`, {
    headers: { Cookie: cookie },
  });
  const detailHtml = await detail.text();
  assert.match(detailHtml, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.doesNotMatch(detailHtml, /<img src=x onerror=/);

  const search = await fetch(`${baseUrl}/search?q=Test+incident`, {
    headers: { Cookie: cookie },
  });
  assert.equal(search.status, 200);
  assert.match(await search.text(), /Test incident content/);
});

test("roles restrict playbook authoring and manager reporting", async () => {
  const l2 = await login("l2.engineer");
  const denied = await fetch(`${baseUrl}/playbooks/new`, {
    headers: { Cookie: l2.cookie },
  });
  assert.equal(denied.status, 403);

  const manager = await login("support.manager");
  const dashboard = await fetch(`${baseUrl}/dashboard`, {
    headers: { Cookie: manager.cookie },
  });
  assert.equal(dashboard.status, 200);
  const dashboardHtml = await dashboard.text();
  assert.match(dashboardHtml, /Monthly Incident Trend/);
  assert.match(dashboardHtml, /Incidents by Category/);
  assert.match(dashboardHtml, /Frequent Root Causes/);
  assert.match(dashboardHtml, /Escalation Breakdown/);
  assert.match(dashboardHtml, /Total incidents/);
  assert.match(dashboardHtml, /Resolved incidents/);
  assert.match(dashboardHtml, /Escalated incidents/);
  assert.match(dashboardHtml, /Documented resolutions/);
  assert.match(dashboardHtml, /src="\/vendor\/chart\.umd\.min\.js"/);
  assert.match(dashboardHtml, /src="\/dashboard\.js"/);
  assert.match(dashboardHtml, /&quot;type&quot;:&quot;line&quot;/);
  assert.match(dashboardHtml, /&quot;type&quot;:&quot;bar&quot;/);
  assert.match(dashboardHtml, /&quot;type&quot;:&quot;doughnut&quot;/);
  assert.match(dashboardHtml, /last six months/);
  const chartConfigs = [...dashboardHtml.matchAll(
    /<canvas id="([^"]+)"[^>]*data-chart="([^"]+)"/g,
  )].map(([, id, attribute]) => {
    const json = attribute
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
    return [id, JSON.parse(json)];
  });
  assert.equal(chartConfigs.length, 4);
  const charts = new Map(chartConfigs);
  assert.equal(charts.get("incident-trend-chart").data.labels.length, 6);
  assert.equal(charts.get("incident-causes-chart").options.indexAxis, "y");
  assert.deepEqual(
    charts.get("incident-escalation-chart").data.labels,
    ["Resolved", "Escalated"],
  );
  assert.match(
    dashboard.headers.get("content-security-policy"),
    /script-src 'self'/,
  );
  assert.doesNotMatch(
    dashboard.headers.get("content-security-policy"),
    /script-src[^;]*unsafe-inline/,
  );

  const chartAsset = await fetch(`${baseUrl}/vendor/chart.umd.min.js`);
  assert.equal(chartAsset.status, 200);
  assert.match(chartAsset.headers.get("content-type"), /javascript/);
  assert.ok((await chartAsset.arrayBuffer()).byteLength > 100_000);

  const report = await fetch(`${baseUrl}/reports/incidents.csv`, {
    headers: { Cookie: manager.cookie },
  });
  assert.equal(report.status, 200);
  assert.match(report.headers.get("content-type"), /text\/csv/);
  assert.match(report.headers.get("content-disposition"), /iris-incidents\.csv/);
  const csv = await report.text();
  assert.match(csv, /SIM-1001/);
  assert.match(csv, /"'=1\+1"/);
});

test("L3 can maintain playbooks and resolutions and view similar incidents", async () => {
  const { cookie, csrfToken } = await login("l3.engineer");
  const similar = await fetch(`${baseUrl}/incidents/1`, { headers: { Cookie: cookie } });
  assert.match(await similar.text(), /SIM-1002/);

  const playbook = await fetch(`${baseUrl}/playbooks`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      title: "Test authentication playbook",
      category: "Authentication & Device Binding",
      investigation_steps: "Check the session token.",
      common_root_causes: "Expired token",
      escalation_guidance: "Escalate repeated failures.",
    }),
  });
  assert.equal(playbook.status, 303);
  const playbookPage = await fetch(`${baseUrl}${playbook.headers.get("location")}`, {
    headers: { Cookie: cookie },
  });
  assert.match(await playbookPage.text(), /Check the session token/);

  const resolution = await fetch(`${baseUrl}/resolutions`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      incident_id: "1",
      title: "Test session recovery",
      root_cause: "The test session expired.",
      resolution_steps: "Create a fresh session.",
      workaround: "Sign in again.",
      lessons_learned: "Check session freshness.",
    }),
  });
  assert.equal(resolution.status, 303);
  const resolutionPath = resolution.headers.get("location");
  const editPage = await fetch(`${baseUrl}${resolutionPath}/edit`, {
    headers: { Cookie: cookie },
  });
  assert.equal(editPage.status, 200);
  const save = await fetch(`${baseUrl}${resolutionPath}/update`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      incident_id: "1",
      title: "Updated test session recovery",
      root_cause: "The test session expired.",
      resolution_steps: "Create a fresh session.",
      workaround: "Sign in again.",
      lessons_learned: "Check session freshness.",
    }),
  });
  assert.equal(save.status, 303);
  const updated = await fetch(`${baseUrl}${resolutionPath}`, {
    headers: { Cookie: cookie },
  });
  assert.match(await updated.text(), /Updated test session recovery/);
});

test("requests without a valid CSRF token cannot create records", async () => {
  const { cookie } = await login("l3.engineer");
  const response = await fetch(`${baseUrl}/playbooks`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      title: "Invalid form",
      category: "Authentication & Device Binding",
      investigation_steps: "No token",
    }),
  });
  assert.equal(response.status, 403);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM playbooks WHERE title = 'Invalid form'").get().count,
    0,
  );
});

test("form routes reject unsupported content types and oversized bodies", async () => {
  const { cookie } = await login("l2.engineer");
  const unsupported = await fetch(`${baseUrl}/incidents`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ title: "Not a form submission" }),
  });
  assert.equal(unsupported.status, 415);

  const oversized = await fetch(`${baseUrl}/incidents`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "x".repeat(64 * 1024 + 1),
  });
  assert.equal(oversized.status, 413);
});

test("incident, playbook and resolution forms reject invalid values", async () => {
  const { cookie, csrfToken } = await login("l3.engineer");
  const incidentCount = db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count;
  const resolutionCount = db.prepare("SELECT COUNT(*) AS count FROM resolutions").get().count;
  const incident = await fetch(`${baseUrl}/incidents`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      title: "x",
      category: "Authentication & Device Binding",
      severity: "Low",
      status: "Open",
      description: "short",
    }),
  });
  assert.equal(incident.status, 400);
  const incidentHtml = await incident.text();
  assert.match(incidentHtml, /Title must be at least 3 characters/);
  assert.match(incidentHtml, /aria-describedby="title-error"/);
  assert.match(incidentHtml, /id="title-error"/);
  assert.match(incidentHtml, /role="alert"/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count, incidentCount);

  const playbook = await fetch(`${baseUrl}/playbooks`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      title: "AB",
      category: "Authentication & Device Binding",
      investigation_steps: "short",
    }),
  });
  assert.equal(playbook.status, 400);
  const playbookHtml = await playbook.text();
  assert.match(playbookHtml, /Investigation steps must be at least 10 characters/);
  assert.match(playbookHtml, /aria-describedby="investigation_steps-error"/);
  assert.match(playbookHtml, /id="investigation_steps-error"/);

  const resolution = await fetch(`${baseUrl}/resolutions`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      incident_id: "not-an-id",
      title: "OK",
      root_cause: "x",
      resolution_steps: "short",
    }),
  });
  assert.equal(resolution.status, 400);
  const resolutionHtml = await resolution.text();
  assert.match(resolutionHtml, /Select a valid incident/);
  assert.match(resolutionHtml, /aria-describedby="incident_id-error"/);
  assert.match(resolutionHtml, /id="incident_id-error"/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM resolutions").get().count, resolutionCount);
});

test("sessions persist between managers, slide on activity, and expire automatically", () => {
  let now = Date.now();
  const firstManager = createSessionManager(db, {
    ttlMs: 1000,
    now: () => now,
  });
  const response = {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
  };
  const anonymous = firstManager.get({ headers: {} }, response, true);
  const authenticated = firstManager.authenticate(
    response,
    anonymous.id,
    {
      id: 1,
      username: "l2.engineer",
      display_name: "Ari L2",
      role: "L2",
    },
    false,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE session_id = ?").get(authenticated.id).count,
    1,
  );

  const restartedManager = createSessionManager(db, {
    ttlMs: 1000,
    now: () => now,
  });
  now += 500;
  const renewed = restartedManager.get(
    { headers: { cookie: `iris_session=${authenticated.id}` } },
    response,
  );
  assert.equal(renewed.session.user.username, "l2.engineer");
  assert.equal(
    renewed.session.expiresAt,
    new Date(now + 1000).toISOString(),
  );
  assert.match(response.headers["Set-Cookie"], /Max-Age=1800/);

  now += 1001;
  const expired = restartedManager.get(
    { headers: { cookie: `iris_session=${authenticated.id}` } },
    response,
  );
  assert.equal(expired.session, null);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE session_id = ?").get(authenticated.id).count,
    0,
  );
  assert.match(response.headers["Set-Cookie"], /Max-Age=0/);
});

test("login throttling persists attempts and uses a rolling time window", () => {
  let now = 0;
  const throttle = createLoginThrottle(db, {
    windowMs: 1000,
    limit: 2,
    now: () => now,
  });
  const ip = "test-sliding-window";

  assert.equal(throttle.isLimited(ip), false);
  throttle.failed(ip);
  assert.equal(throttle.isLimited(ip), false);
  throttle.failed(ip);
  const restartedThrottle = createLoginThrottle(db, {
    windowMs: 1000,
    limit: 2,
    now: () => now,
  });
  assert.equal(restartedThrottle.isLimited(ip), true);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM login_attempts WHERE ip_address = ?").get(ip).count,
    2,
  );

  now = 1001;
  assert.equal(restartedThrottle.isLimited(ip), false);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM login_attempts WHERE ip_address = ?").get(ip).count,
    0,
  );
  restartedThrottle.failed(ip);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM login_attempts WHERE ip_address = ?").get(ip).count,
    1,
  );
});

test("repository lists paginate and sort incidents, resolutions, and playbooks", async () => {
  const { cookie } = await login("l2.engineer");
  const repositories = [
    { path: "/incidents", table: "incidents", idPath: "incidents" },
    { path: "/resolutions", table: "resolutions", idPath: "resolutions" },
    { path: "/playbooks", table: "playbooks", idPath: "playbooks" },
  ];

  for (const repository of repositories) {
    const expected = db
      .prepare(`SELECT id, title FROM ${repository.table} ORDER BY title ASC LIMIT 1 OFFSET 1`)
      .get();
    assert.ok(expected, `${repository.table} has at least two records`);

    const response = await fetch(
      `${baseUrl}${repository.path}?page=2&limit=1&sort=title&order=asc`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, new RegExp(`href="/${repository.idPath}/${expected.id}"`));
    assert.match(html, new RegExp(`Page 2 of \\d+ · \\d+ records`));
    assert.match(
      html,
      new RegExp(
        `href="${repository.path}\\?${repository.path === "/incidents" ? "assignment=all&amp;" : ""}page=1&amp;limit=1&amp;sort=title&amp;order=asc"`,
      ),
    );
  }
});

test("filtered incident pagination preserves its query and clamps invalid pagination inputs", async () => {
  const { cookie } = await login("l2.engineer");
  const filtered = await fetch(
    `${baseUrl}/incidents?q=authentication&page=2&limit=1&sort=title&order=asc`,
    { headers: { Cookie: cookie } },
  );
  assert.equal(filtered.status, 200);
  const filteredHtml = await filtered.text();
  assert.match(filteredHtml, /name="q" value="authentication"/);
  assert.match(
    filteredHtml,
    /href="\/incidents\?q=authentication&amp;assignment=all&amp;page=1&amp;limit=1&amp;sort=title&amp;order=asc"/,
  );

  const invalid = await fetch(
    `${baseUrl}/playbooks?page=999&limit=1000&sort=title%20DESC%3B--&order=asc%3B--`,
    { headers: { Cookie: cookie } },
  );
  assert.equal(invalid.status, 200);
  const invalidHtml = await invalid.text();
  assert.match(invalidHtml, /Page 1 of 1 · \d+ records/);
  assert.match(invalidHtml, /<option value="created_at" selected>Created<\/option>/);
});
