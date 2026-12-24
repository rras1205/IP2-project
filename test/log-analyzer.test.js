import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openDatabase } from "../src/db.js";
import { createIrisServer } from "../src/server.js";
import { parseLogInput } from "../src/services/log-analyzer.js";

let server;
let db;
let baseUrl;
let cookie;
let csrfToken;

before(async () => {
  db = openDatabase(":memory:");
  ({ server } = createIrisServer({ db }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const loginPage = await fetch(`${baseUrl}/login`, { redirect: "manual" });
  const loginCookie = loginPage.headers.get("set-cookie").split(";")[0];
  const loginHtml = await loginPage.text();
  const loginCsrf = loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const login = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: loginCookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: loginCsrf,
      username: "l2.engineer",
      password: "IrisDemo!2026",
    }),
  });
  cookie = login.headers.get("set-cookie").split(";")[0];
  const analyzer = await fetch(`${baseUrl}/tools/log-analyzer`, {
    headers: { Cookie: cookie },
  });
  const analyzerHtml = await analyzer.text();
  csrfToken = analyzerHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.equal(analyzer.status, 200);
  assert.ok(csrfToken);

  const authorId = db.prepare("SELECT id FROM users WHERE username = 'l2.engineer'").get().id;
  const incident = db.prepare(`
    INSERT INTO incidents (
      ticket_reference, title, category, severity, status, description,
      root_cause, resolution, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "LOG-ANALYZER-TEST",
    "Database connection timeout during account sync",
    "Account & Core Banking Sync",
    "High",
    "Investigating",
    "Account sync failed with java.net.SocketTimeoutException and ECONNREFUSED.",
    "SocketTimeoutException caused by the stalled account database connection.",
    "Restarted the affected database connection pool and retried the safe sync.",
    authorId,
  );
  db.prepare(`
    INSERT INTO resolutions (
      incident_id, title, root_cause, resolution_steps, workaround, review_status, created_by
    ) VALUES (?, ?, ?, ?, ?, 'Published', ?)
  `).run(
    Number(incident.lastInsertRowid),
    "Workaround for SocketTimeoutException during account synchronization",
    "SocketTimeoutException caused by a stale connection pool.",
    "Restart the affected connection pool and retry the safe synchronization job.",
    "Confirm queue health before retrying the affected synchronization job.",
    authorId,
  );
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  db.close();
});

test("parser extracts Java diagnostics and the crashing frame", () => {
  const parsed = parseLogInput(
    "2026-12-23T12:15:21.331Z ERROR java.net.SocketTimeoutException: database timed out\n" +
      "\tat app.db.Client.fetch(Client.java:87)\n" +
      "\tat app.jobs.SyncJob.run(SyncJob.java:42)",
  );
  assert.equal(parsed.timestamp, "2026-12-23T12:15:21.331Z");
  assert.equal(parsed.logLevel, "ERROR");
  assert.equal(parsed.exceptionName, "SocketTimeoutException");
  assert.deepEqual(
    { file: parsed.rootLocation.file, line: parsed.rootLocation.line, source: parsed.rootLocation.source },
    { file: "Client.java", line: 87, source: "Java" },
  );
  assert.ok(parsed.errorPatterns.includes("timed out"));
});

test("parser handles JSON Node logs and Python traceback root frames", () => {
  const json = JSON.stringify({
    timestamp: "2026-12-23T09:10:11.000Z",
    level: "warning",
    exception: "ConnectionRefused",
    stack: "ConnectionRefused: service unavailable\n    at connect (/srv/app/client.js:22:6)",
  });
  const nodeLog = parseLogInput(json);
  assert.equal(nodeLog.timestamp, "2026-12-23T09:10:11.000Z");
  assert.equal(nodeLog.logLevel, "WARN");
  assert.equal(nodeLog.exceptionName, "ConnectionRefused");
  assert.deepEqual(
    { file: nodeLog.rootLocation.file, line: nodeLog.rootLocation.line, source: nodeLog.rootLocation.source },
    { file: "/srv/app/client.js", line: 22, source: "Node.js" },
  );

  const nodeWithInternalFrame = parseLogInput(
    "ERROR Error: socket hang up\n    at processTicksAndRejections (node:internal/process/task_queues:95:5)\n    at connect (/srv/app/client.js:22:6)",
  );
  assert.equal(nodeWithInternalFrame.rootLocation.file, "/srv/app/client.js");
  assert.equal(nodeWithInternalFrame.rootLocation.line, 22);

  const python = parseLogInput([
    "2026-12-23 09:11:12,123 FATAL TimeoutError: database timed out",
    "Traceback (most recent call last):",
    '  File "/srv/worker.py", line 14, in run',
    '  File "/srv/database.py", line 29, in fetch',
  ].join("\n"));
  assert.equal(python.logLevel, "FATAL");
  assert.equal(python.exceptionName, "TimeoutError");
  assert.deepEqual(
    { file: python.rootLocation.file, line: python.rootLocation.line, source: python.rootLocation.source },
    { file: "/srv/database.py", line: 29, source: "Python" },
  );
});

test("parser finds common non-ISO timestamps and JSON-embedded Java frames", () => {
  const apache = parseLogInput("[23/Dec/2026:09:10:11 +0800] WARN upstream timed out");
  assert.equal(apache.timestamp, "[23/Dec/2026:09:10:11 +0800]");
  assert.equal(apache.logLevel, "WARN");

  const json = parseLogInput(JSON.stringify({
    level: "ERROR",
    error: "java.net.ConnectException: connection refused",
    stack_trace: "java.net.ConnectException\n\tat app.Client.open(Client.java:44)",
  }));
  assert.equal(json.exceptionName, "ConnectException");
  assert.equal(json.rootLocation.file, "Client.java");
  assert.equal(json.rootLocation.line, 44);
});

test("log analyzer searches matching incidents and fixes and links to the incident", async () => {
  const response = await fetch(`${baseUrl}/tools/log-analyzer`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      logs: "2026-12-23T12:15:21.331Z ERROR java.net.SocketTimeoutException: database timed out\n\tat app.db.Client.fetch(Client.java:87)",
    }),
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /SocketTimeoutException/);
  assert.match(html, /Client\.java:87/);
  assert.match(html, /Workaround for SocketTimeoutException/);
  assert.match(html, /Restart the affected connection pool/);
  assert.match(html, /Link to Incident/);
  assert.match(html, /href="\/incidents\/\d+"/);
  assert.match(html, /log-analysis-grid/);
});

test("log analyzer protects the form with CSRF and limits access to engineers", async () => {
  const noCsrf = await fetch(`${baseUrl}/tools/log-analyzer`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ logs: "ERROR TimeoutException: timeout" }),
  });
  assert.equal(noCsrf.status, 403);

  const loginPage = await fetch(`${baseUrl}/login`, { redirect: "manual" });
  const loginCookie = loginPage.headers.get("set-cookie").split(";")[0];
  const loginHtml = await loginPage.text();
  const loginCsrf = loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const l1 = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: loginCookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: loginCsrf,
      username: "support.agent",
      password: "IrisDemo!2026",
    }),
  });
  const denied = await fetch(`${baseUrl}/tools/log-analyzer`, {
    headers: { Cookie: l1.headers.get("set-cookie").split(";")[0] },
  });
  assert.equal(denied.status, 403);
});
