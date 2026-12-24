import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  const loginCsrf = loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(loginCsrf);
  const login = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: loginCsrf,
      username,
      password: "IrisDemo!2026",
    }),
  });
  assert.equal(login.status, 303);
  const sessionCookie = login.headers.get("set-cookie")?.split(";")[0] || cookie;
  const incidents = await fetch(`${baseUrl}/incidents`, {
    headers: { Cookie: sessionCookie },
  });
  const html = await incidents.text();
  const csrfToken = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken);
  return { cookie: sessionCookie, csrfToken };
}

async function createIncident(user, ticketReference, title) {
  const response = await fetch(`${baseUrl}/incidents`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: user.cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: user.csrfToken,
      ticket_reference: ticketReference,
      title,
      category: "Cards & Transaction Limits",
      severity: "High",
      status: "Open",
      description: `Details for ${title} with enough information to be valid.`,
      investigation_notes: "",
      root_cause: "",
      resolution: "",
      workaround: "",
      lessons_learned: "",
    }),
  });
  assert.equal(response.status, 303);
  return Number(response.headers.get("location").split("/").at(-1));
}

test("major incidents link children and resolve them atomically with the parent resolution", async () => {
  const l2 = await signInAs("l2.engineer");
  const l3 = await signInAs("l3.engineer");
  const manager = await signInAs("support.manager");
  const parentId = await createIncident(l3, "MAJOR-100", "Shared service outage");
  const childId = await createIncident(l2, "DUP-101", "Duplicate service outage");
  const resolvedChildId = await createIncident(l2, "DUP-103", "Previously resolved duplicate");
  const unmarkedId = await createIncident(l2, "REG-102", "Unmarked possible parent");

  const markMajor = (user, incidentId) =>
    fetch(`${baseUrl}/incidents/${incidentId}/major`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: user.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: user.csrfToken }),
    });

  const deniedMark = await markMajor(l2, parentId);
  assert.equal(deniedMark.status, 403);
  const markWithoutCsrf = await fetch(`${baseUrl}/incidents/${parentId}/major`, {
    method: "POST",
    headers: {
      Cookie: l3.cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ _csrf: "invalid" }),
  });
  assert.equal(markWithoutCsrf.status, 403);

  const markedParent = await markMajor(l3, parentId);
  assert.equal(markedParent.status, 303);
  assert.equal(
    db.prepare("SELECT is_major_incident FROM incidents WHERE id = ?").get(parentId)
      .is_major_incident,
    1,
  );

  const linkParent = (user, incidentId, parentIncidentId) =>
    fetch(`${baseUrl}/incidents/${incidentId}/parent`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: user.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        _csrf: user.csrfToken,
        parent_incident_id: String(parentIncidentId),
      }),
    });

  const invalidParent = await linkParent(l2, childId, unmarkedId);
  assert.equal(invalidParent.status, 400);
  const linked = await linkParent(l2, childId, parentId);
  assert.equal(linked.status, 303);
  const linkedResolved = await linkParent(l2, resolvedChildId, parentId);
  assert.equal(linkedResolved.status, 303);
  db.prepare(`
    UPDATE incidents SET status = 'Resolved', resolution = 'Old resolution'
    WHERE id = ?
  `).run(resolvedChildId);
  assert.equal(
    db.prepare("SELECT parent_incident_id FROM incidents WHERE id = ?").get(childId)
      .parent_incident_id,
    parentId,
  );

  const parentPage = await fetch(`${baseUrl}/incidents/${parentId}`, {
    headers: { Cookie: l3.cookie },
  });
  const parentHtml = await parentPage.text();
  assert.match(parentHtml, /Major Incident/);
  assert.match(parentHtml, /Linked child incidents/);
  assert.match(parentHtml, /Duplicate service outage/);
  assert.match(parentHtml, /Previously resolved duplicate/);
  const childPage = await fetch(`${baseUrl}/incidents/${childId}`, {
    headers: { Cookie: l2.cookie },
  });
  assert.match(await childPage.text(), /Shared service outage/);

  const managerMark = await markMajor(manager, childId);
  assert.equal(managerMark.status, 303);
  const cycle = await linkParent(l3, parentId, childId);
  assert.equal(cycle.status, 400);
  const selfParent = await linkParent(l2, childId, childId);
  assert.equal(selfParent.status, 400);

  const parent = db.prepare("SELECT * FROM incidents WHERE id = ?").get(parentId);
  const resolutionSteps =
    "Restart the shared service, validate its health checks, and confirm affected records recover.";
  const updateParent = () =>
    fetch(`${baseUrl}/incidents/${parentId}/update`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: l3.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        _csrf: l3.csrfToken,
        ticket_reference: parent.ticket_reference,
        title: parent.title,
        category: parent.category,
        severity: parent.severity,
        status: "Resolved",
        description: parent.description,
        investigation_notes: parent.investigation_notes,
        root_cause: parent.root_cause,
        resolution: resolutionSteps,
        workaround: parent.workaround,
        lessons_learned: parent.lessons_learned,
      }),
    });

  db.exec(`
    CREATE TRIGGER reject_child_resolution
    BEFORE UPDATE ON incidents
    WHEN OLD.id = ${childId} AND NEW.status = 'Resolved'
    BEGIN
      SELECT RAISE(ABORT, 'simulated child update failure');
    END
  `);
  const loggedErrors = [];
  const originalConsoleError = console.error;
  console.error = (...args) => loggedErrors.push(args);
  let failedCascade;
  try {
    failedCascade = await updateParent();
  } finally {
    console.error = originalConsoleError;
  }
  assert.equal(failedCascade.status, 500);
  assert.ok(
    loggedErrors.some((args) =>
      args.some(
        (value) =>
          value instanceof Error &&
          value.message.includes("simulated child update failure"),
      ),
    ),
  );
  assert.equal(
    db.prepare("SELECT status FROM incidents WHERE id = ?").get(parentId).status,
    "Open",
  );
  assert.equal(
    db.prepare("SELECT status FROM incidents WHERE id = ?").get(childId).status,
    "Open",
  );
  assert.equal(
    db.prepare("SELECT resolution FROM incidents WHERE id = ?").get(resolvedChildId)
      .resolution,
    "Old resolution",
  );
  db.exec("DROP TRIGGER reject_child_resolution");

  const resolved = await updateParent();
  assert.equal(resolved.status, 303);
  const resolvedParent = db
    .prepare("SELECT status, resolution FROM incidents WHERE id = ?")
    .get(parentId);
  const resolvedChild = db
    .prepare("SELECT status, resolution FROM incidents WHERE id = ?")
    .get(childId);
  const resolvedExistingChild = db
    .prepare("SELECT status, resolution FROM incidents WHERE id = ?")
    .get(resolvedChildId);
  assert.equal(resolvedParent.status, "Resolved");
  assert.equal(resolvedChild.status, "Resolved");
  assert.equal(resolvedChild.resolution, resolutionSteps);
  assert.equal(resolvedExistingChild.status, "Resolved");
  assert.equal(resolvedExistingChild.resolution, resolutionSteps);
});

test("parent-child migration adds nullable self-reference and a false major flag", () => {
  const directory = mkdtempSync(join(tmpdir(), "iris-incident-parent-"));
  const path = join(directory, "legacy.db");
  let migrationDb = openDatabase(path);
  const incidentId = Number(
    migrationDb
      .prepare(`
        INSERT INTO incidents (title, category, severity, status, description, created_by)
        VALUES ('Legacy incident', 'Other', 'Low', 'Open', 'Legacy incident details', 1)
      `)
      .run().lastInsertRowid,
  );
  migrationDb.exec(`
    DROP INDEX incidents_parent_incident_idx;
    ALTER TABLE incidents DROP COLUMN is_major_incident;
    ALTER TABLE incidents DROP COLUMN parent_incident_id;
    DELETE FROM schema_migrations WHERE name = 'incident_parent_child_v1';
  `);
  migrationDb.close();

  try {
    migrationDb = openDatabase(path);
    const migrated = migrationDb
      .prepare("SELECT parent_incident_id, is_major_incident FROM incidents WHERE id = ?")
      .get(incidentId);
    assert.equal(migrated.parent_incident_id, null);
    assert.equal(migrated.is_major_incident, 0);
    assert.throws(() =>
      migrationDb
        .prepare("UPDATE incidents SET is_major_incident = 2 WHERE id = ?")
        .run(incidentId),
    );
    assert.equal(migrationDb.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {
    migrationDb.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
