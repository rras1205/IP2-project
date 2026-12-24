import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { openDatabase } from "../src/db.js";
import { createIrisServer } from "../src/server.js";

let server;
let db;
let baseUrl;

before(async () => {
  db = openDatabase(":memory:");
  ({ server } = createIrisServer({ db }));
  await new Promise(( resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  db.close();
});

async function signInAsCustomerSupport() {
  const loginPage = await fetch(`${baseUrl}/login`, { redirect: "manual" });
  const cookie = loginPage.headers.get("set-cookie").split(";")[0];
  const loginHtml = await loginPage.text();
  const csrfToken = loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken);

  const response = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      username: "support.agent",
      password: "IrisDemo!2026",
    }),
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/incidents");
  const authenticatedCookie = response.headers.get("set-cookie").split(";")[0];
  const incidentPage = await fetch(`${baseUrl}/incidents`, {
    headers: { Cookie: authenticatedCookie },
  });
  const authenticatedHtml = await incidentPage.text();
  const authenticatedCsrf = authenticatedHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(authenticatedCsrf);
  return {
    cookie: authenticatedCookie,
    csrfToken: authenticatedCsrf,
  };
}

test("L1 sees customer-safe guidance and can escalate only their own issues to L2", async () => {
  const { cookie, csrfToken } = await signInAsCustomerSupport();
  const ekyc = db
    .prepare("SELECT id FROM incidents WHERE ticket_reference = 'BANK-SIM-2001'")
    .get();
  const detail = await fetch(`${baseUrl}/incidents/${ekyc.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(detail.status, 200);
  const detailHtml = await detail.text();
  assert.match(detailHtml, /Customer Script \/ Recommended Advice/);
  assert.match(detailHtml, /well-lit area with a neutral background/);
  assert.doesNotMatch(detailHtml, /vendor SDK timeout/);
  assert.doesNotMatch(detailHtml, /Investigation findings|Root cause|Resolution steps/);

  const internalIncident = db
    .prepare("SELECT id FROM incidents WHERE ticket_reference = 'SIM-1001'")
    .get();
  const privateIncident = await fetch(`${baseUrl}/incidents/${internalIncident.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(privateIncident.status, 404);

  const create = await fetch(`${baseUrl}/incidents`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      ticket_reference: "CASE-SIM-9001",
      title: "Customer cannot view card transaction limits",
      category: "Cards & Transaction Limits",
      severity: "Medium",
      status: "Resolved",
      description: "The simulated customer cannot view the card transaction limit.",
      investigation_notes: "This L1 field must be ignored.",
      root_cause: "This L1 field must be ignored.",
    }),
  });
  assert.equal(create.status, 303);
  const incidentId = Number(create.headers.get("location").split("/").at(-1));
  const createdIncident = db
    .prepare("SELECT status, investigation_notes, root_cause FROM incidents WHERE id = ?")
    .get(incidentId);
  assert.equal(createdIncident.status, "Open");
  assert.equal(createdIncident.investigation_notes, "");
  assert.equal(createdIncident.root_cause, "");

  const escalation = await fetch(`${baseUrl}/incidents/${incidentId}/escalate-l2`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      reason: "The customer-safe checks did not resolve the issue.",
      steps_attempted: "Confirmed the app version and reproduced the display problem.",
    }),
  });
  assert.equal(escalation.status, 303);
  const assigned = db.prepare(`
    SELECT incidents.escalated_to, users.role
    FROM incidents JOIN users ON users.id = incidents.assigned_to
    WHERE incidents.id = ?
  `).get(incidentId);
  assert.equal(assigned.escalated_to, "L2 Support");
  assert.equal(assigned.role, "L2");
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM incident_notes WHERE incident_id = ? AND note_type = 'Escalation Note'")
      .get(incidentId).count,
    1,
  );

  const customerDetail = await fetch(`${baseUrl}/incidents/${incidentId}`, {
    headers: { Cookie: cookie },
  });
  assert.match(await customerDetail.text(), /Escalated to L2/);
});

test("L1 can search published customer guidance but cannot access internal workflows", async () => {
  const { cookie } = await signInAsCustomerSupport();
  const resolution = db.prepare(`
    SELECT id FROM resolutions WHERE title = 'Customer guidance for eKYC face-scan failures'
  `).get();
  const resolutionPage = await fetch(`${baseUrl}/resolutions/${resolution.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(resolutionPage.status, 200);
  const resolutionHtml = await resolutionPage.text();
  assert.match(resolutionHtml, /Customer Script \/ Recommended Advice/);
  assert.match(resolutionHtml, /well-lit area with a neutral background/);
  assert.doesNotMatch(resolutionHtml, /vendor SDK timeout/);

  const l3Id = db.prepare("SELECT id FROM users WHERE role = 'L3'").get().id;
  const draftId = Number(db.prepare(`
    INSERT INTO resolutions (
      title, root_cause, resolution_steps, review_status, created_by
    ) VALUES ('Internal draft', 'Internal root cause', 'Internal steps', 'Draft', ?)
  `).run(l3Id).lastInsertRowid);
  const hiddenDraft = await fetch(`${baseUrl}/resolutions/${draftId}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(hiddenDraft.status, 404);

  const playbook = db.prepare(`
    SELECT id FROM playbooks
    WHERE title = 'Playbook: Investigating eKYC and Face Verification Failures'
  `).get();
  const playbookPage = await fetch(`${baseUrl}/playbooks/${playbook.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(playbookPage.status, 200);

  const search = await fetch(`${baseUrl}/search?q=face`, {
    headers: { Cookie: cookie },
  });
  const searchHtml = await search.text();
  assert.equal(search.status, 200);
  assert.doesNotMatch(searchHtml, /<h2>Incidents \(\d+\)<\/h2>/);

  const dashboard = await fetch(`${baseUrl}/dashboard`, {
    headers: { Cookie: cookie },
  });
  assert.equal(dashboard.status, 403);
  const playbookEdit = await fetch(`${baseUrl}/playbooks/new`, {
    headers: { Cookie: cookie },
  });
  assert.equal(playbookEdit.status, 403);
});

test("existing databases migrate the user role constraint without losing foreign-key references", () => {
  const directory = mkdtempSync(join(tmpdir(), "iris-l1-role-migration-"));
  const path = join(directory, "iris.sqlite");
  let initial = openDatabase(path);
  const l2Id = initial
    .prepare("SELECT id FROM users WHERE username = 'l2.engineer'")
    .get().id;
  initial.close();

  const legacy = new DatabaseSync(path);
  legacy.exec("PRAGMA foreign_keys = OFF");
  legacy.exec(`
    DELETE FROM resolutions WHERE title = 'Customer guidance for eKYC face-scan failures';
    DELETE FROM incident_escalations
      WHERE incident_id IN (SELECT id FROM incidents WHERE ticket_reference LIKE 'BANK-SIM-%');
    DELETE FROM incidents WHERE ticket_reference LIKE 'BANK-SIM-%';
    DELETE FROM playbooks WHERE title LIKE 'Playbook: Investigating %';
    DELETE FROM users WHERE username = 'support.agent';
    DELETE FROM schema_migrations WHERE name = 'digital_banking_demo_seed_v1';
    DELETE FROM schema_migrations WHERE name = 'customer_support_l1_role_v1';
    UPDATE incidents SET category = 'Authentication' WHERE ticket_reference = 'SIM-1001';
    DELETE FROM schema_migrations WHERE name = 'digital_banking_categories_v1';
    ALTER TABLE incidents DROP COLUMN customer_advice;
    DELETE FROM schema_migrations WHERE name = 'incident_customer_advice_v1';
    CREATE TABLE users_legacy (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('L2', 'L3', 'Manager')),
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO users_legacy (id, username, display_name, role, password_hash, created_at)
    SELECT id, username, display_name, role, password_hash, created_at FROM users;
    DROP TABLE users;
    ALTER TABLE users_legacy RENAME TO users;
  `);
  legacy.prepare(`
    INSERT INTO sessions (session_id, user_id, csrf_token, created_at, last_seen_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    "a".repeat(64),
    l2Id,
    "migration-test-csrf-token",
    "2026-01-01T00:00:00.000Z",
    "2026-01-01T00:00:00.000Z",
    "2099-01-01T00:00:00.000Z",
  );
  legacy.close();

  try {
    const migrated = openDatabase(path);
    try {
      assert.equal(
        migrated.prepare("SELECT role FROM users WHERE username = 'support.agent'").get().role,
        "L1",
      );
      assert.equal(
        migrated.prepare("SELECT user_id FROM sessions WHERE session_id = ?")
          .get("a".repeat(64)).user_id,
        l2Id,
      );
      assert.equal(
        migrated.prepare("SELECT category FROM incidents WHERE ticket_reference = 'SIM-1001'")
          .get().category,
        "Authentication & Device Binding",
      );
      assert.ok(
        migrated.prepare("PRAGMA table_info(incidents)").all()
          .some((column) => column.name === "customer_advice"),
      );
      assert.deepEqual(migrated.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
