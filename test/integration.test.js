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
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  db.close();
});

async function submitLogin(username, password) {
  const loginPage = await fetch(`${baseUrl}/login`, { redirect: "manual" });
  const cookie = loginPage.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "login page creates an anonymous session");

  const html = await loginPage.text();
  const csrfToken = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken, "login form includes a CSRF token");

  const response = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ _csrf: csrfToken, username, password }),
  });

  return {
    response,
    cookie: response.headers.get("set-cookie")?.split(";")[0] || cookie,
  };
}

async function signInAs(username) {
  const { response, cookie } = await submitLogin(username, "IrisDemo!2026");
  assert.equal(response.status, 303, "valid credentials redirect after sign-in");
  assert.equal(
    response.headers.get("location"),
    username === "support.manager" ? "/dashboard" : "/incidents",
  );

  const page = await fetch(`${baseUrl}/incidents`, { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  const csrfToken = (await page.text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken, "authenticated pages include a CSRF token");

  return { cookie, csrfToken };
}

test("sign-in accepts valid credentials and rejects invalid credentials", async () => {
  const valid = await submitLogin("l2.engineer", "IrisDemo!2026");
  assert.equal(valid.response.status, 303);
  assert.equal(valid.response.headers.get("location"), "/incidents");

  const invalid = await submitLogin("l2.engineer", "incorrect-password");
  assert.equal(invalid.response.status, 303);
  assert.equal(invalid.response.headers.get("location"), "/login?error=1");
});

test("POST requests with an invalid CSRF token are rejected", async () => {
  const { cookie } = await signInAs("l2.engineer");
  const beforeCount = db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count;

  const response = await fetch(`${baseUrl}/incidents`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ _csrf: "invalid-token" }),
  });

  assert.equal(response.status, 403);
  assert.match(await response.text(), /could not be verified/i);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count,
    beforeCount,
  );
});

test("L2 users cannot access the manager dashboard or create playbooks", async () => {
  const { cookie, csrfToken } = await signInAs("l2.engineer");

  const dashboard = await fetch(`${baseUrl}/dashboard`, {
    headers: { Cookie: cookie },
  });
  assert.equal(dashboard.status, 403);

  const playbookForm = await fetch(`${baseUrl}/playbooks/new`, {
    headers: { Cookie: cookie },
  });
  assert.equal(playbookForm.status, 403);

  const beforeCount = db.prepare("SELECT COUNT(*) AS count FROM playbooks").get().count;
  const createPlaybook = await fetch(`${baseUrl}/playbooks`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      title: "L2 should not create this playbook",
      category: "Authentication & Device Binding",
      investigation_steps: "This request must be rejected by role authorization.",
    }),
  });

  assert.equal(createPlaybook.status, 403);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM playbooks").get().count,
    beforeCount,
  );
});

test("an L2 user can create an incident and retrieve it by ID", async () => {
  const { cookie, csrfToken } = await signInAs("l2.engineer");
  const title = "Integration test incident retrieval";
  const create = await fetch(`${baseUrl}/incidents`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      ticket_reference: "TEST-IRIS-001",
      title,
      category: "Cards & Transaction Limits",
      severity: "Low",
      status: "Open",
      description: "Created by the integration test suite.",
      investigation_notes: "",
      root_cause: "",
      resolution: "",
      workaround: "",
      lessons_learned: "",
    }),
  });

  assert.equal(create.status, 303);
  const location = create.headers.get("location");
  assert.match(location, /^\/incidents\/\d+$/);

  const detail = await fetch(`${baseUrl}${location}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(detail.status, 200);
  const html = await detail.text();
  assert.match(html, new RegExp(title));
  assert.match(html, /Created by the integration test suite\./);
});

test("L2 escalation requests transition through L3 acceptance or rejection", async () => {
  const l2 = await signInAs("l2.engineer");
  const l3 = await signInAs("l3.engineer");
  const incidentId = db
    .prepare("SELECT id FROM incidents WHERE ticket_reference = 'TEST-IRIS-001'")
    .get().id;
  const returnIncidentId = 2;
  const l2Id = db
    .prepare("SELECT id FROM users WHERE username = 'l2.engineer'")
    .get().id;
  const l3Id = db
    .prepare("SELECT id FROM users WHERE username = 'l3.engineer'")
    .get().id;
  const managerId = db
    .prepare("SELECT id FROM users WHERE username = 'support.manager'")
    .get().id;

  const request = (id, fields) =>
    fetch(`${baseUrl}/incidents/${id}/escalate`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: l2.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: l2.csrfToken, ...fields }),
    });
  const validRequest = {
    reason: "The issue persists after the initial checks.",
    steps_attempted: "Refreshed the session and reviewed application logs.",
  };

  const detail = await fetch(`${baseUrl}/incidents/${incidentId}`, {
    headers: { Cookie: l2.cookie },
  });
  const detailHtml = await detail.text();
  assert.match(detailHtml, /Escalate to L3/);
  assert.match(detailHtml, /Escalation Reason/);
  assert.match(detailHtml, /Steps Already Attempted/);
  assert.match(detailHtml, /Target L3 Specialist \(optional\)/);

  const missingDetails = await request(incidentId, {
    reason: "",
    steps_attempted: "",
    target_l3_id: "",
  });
  assert.equal(missingDetails.status, 400);
  assert.equal(
    db.prepare("SELECT status FROM incidents WHERE id = ?").get(incidentId).status,
    "Open",
  );
  const l3Request = await fetch(`${baseUrl}/incidents/${incidentId}/escalate`, {
    method: "POST",
    headers: {
      Cookie: l3.cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: l3.csrfToken,
      ...validRequest,
    }),
  });
  assert.equal(l3Request.status, 403);

  const invalidTarget = await request(incidentId, {
    ...validRequest,
    target_l3_id: String(managerId),
  });
  assert.equal(invalidTarget.status, 400);
  assert.equal(
    db.prepare("SELECT status FROM incidents WHERE id = ?").get(incidentId).status,
    "Open",
  );

  const requested = await request(incidentId, {
    ...validRequest,
    target_l3_id: String(l3Id),
  });
  assert.equal(requested.status, 303);
  assert.equal(
    db.prepare("SELECT status FROM incidents WHERE id = ?").get(incidentId).status,
    "Escalation Requested",
  );
  const pending = await fetch(`${baseUrl}/incidents?assignment=pending`, {
    headers: { Cookie: l3.cookie },
  });
  const pendingHtml = await pending.text();
  assert.match(pendingHtml, /Pending Escalations/);
  assert.match(pendingHtml, /TEST-IRIS-001/);

  const acceptAsL2 = await fetch(
    `${baseUrl}/incidents/${incidentId}/escalation/accept`,
    {
      method: "POST",
      headers: {
        Cookie: l2.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: l2.csrfToken }),
    },
  );
  assert.equal(acceptAsL2.status, 403);

  const l3Incident = await fetch(`${baseUrl}/incidents/${incidentId}`, {
    headers: { Cookie: l3.cookie },
  });
  const l3Html = await l3Incident.text();
  assert.match(l3Html, /Accept Escalation/);
  assert.match(l3Html, /Reject \/ Send Back to L2/);
  assert.match(l3Html, /Feedback explanation/);
  const accepted = await fetch(
    `${baseUrl}/incidents/${incidentId}/escalation/accept`,
    {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: l3.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: l3.csrfToken }),
    },
  );
  assert.equal(accepted.status, 303);
  const acceptedIncident = db
    .prepare("SELECT status, assigned_to FROM incidents WHERE id = ?")
    .get(incidentId);
  assert.equal(acceptedIncident.status, "Escalated");
  assert.equal(acceptedIncident.assigned_to, l3Id);
  const requestRecord = db
    .prepare("SELECT status, responded_by FROM incident_escalations WHERE incident_id = ?")
    .get(incidentId);
  assert.equal(requestRecord.status, "Accepted");
  assert.equal(requestRecord.responded_by, l3Id);

  const pendingAgain = await fetch(`${baseUrl}/incidents?assignment=pending`, {
    headers: { Cookie: l3.cookie },
  });
  assert.doesNotMatch(await pendingAgain.text(), /TEST-IRIS-001/);

  const rejectedRequest = await request(returnIncidentId, {
    ...validRequest,
    target_l3_id: "",
  });
  assert.equal(rejectedRequest.status, 303);
  const shortFeedback = await fetch(
    `${baseUrl}/incidents/${returnIncidentId}/escalation/reject`,
    {
      method: "POST",
      headers: {
        Cookie: l3.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: l3.csrfToken, feedback: "No" }),
    },
  );
  assert.equal(shortFeedback.status, 400);
  assert.equal(
    db.prepare("SELECT status FROM incidents WHERE id = ?").get(returnIncidentId).status,
    "Escalation Requested",
  );

  const feedback = "Please collect a fresh trace and confirm the reported time.";
  const rejected = await fetch(
    `${baseUrl}/incidents/${returnIncidentId}/escalation/reject`,
    {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: l3.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: l3.csrfToken, feedback }),
    },
  );
  assert.equal(rejected.status, 303);
  const rejectedIncident = db
    .prepare("SELECT status, assigned_to FROM incidents WHERE id = ?")
    .get(returnIncidentId);
  assert.equal(rejectedIncident.status, "Investigating");
  assert.equal(rejectedIncident.assigned_to, l2Id);
  const rejectionRecord = db
    .prepare("SELECT status, feedback, responded_by FROM incident_escalations WHERE incident_id = ?")
    .get(returnIncidentId);
  assert.equal(rejectionRecord.status, "Rejected");
  assert.equal(rejectionRecord.feedback, feedback);
  assert.equal(rejectionRecord.responded_by, l3Id);

  const currentIncident = db
    .prepare("SELECT * FROM incidents WHERE id = ?")
    .get(returnIncidentId);
  const bypass = await fetch(
    `${baseUrl}/incidents/${returnIncidentId}/update`,
    {
      method: "POST",
      headers: {
        Cookie: l2.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        _csrf: l2.csrfToken,
        ticket_reference: currentIncident.ticket_reference,
        title: currentIncident.title,
        category: currentIncident.category,
        severity: currentIncident.severity,
        status: "Escalation Requested",
        description: currentIncident.description,
        investigation_notes: currentIncident.investigation_notes,
        root_cause: currentIncident.root_cause,
        resolution: currentIncident.resolution,
        workaround: currentIncident.workaround,
        lessons_learned: currentIncident.lessons_learned,
      }),
    },
  );
  assert.equal(bypass.status, 400);
  assert.equal(
    db.prepare("SELECT status FROM incidents WHERE id = ?").get(returnIncidentId).status,
    "Investigating",
  );
});

test("engineers can assign and transfer incidents and filter their workload", async () => {
  const l2 = await signInAs("l2.engineer");
  const incidentId = 1;
  const l2Id = db
    .prepare("SELECT id FROM users WHERE username = 'l2.engineer'")
    .get().id;
  const l3Id = db
    .prepare("SELECT id FROM users WHERE username = 'l3.engineer'")
    .get().id;
  const managerId = db
    .prepare("SELECT id FROM users WHERE username = 'support.manager'")
    .get().id;

  const incidentPage = await fetch(`${baseUrl}/incidents/${incidentId}`, {
    headers: { Cookie: l2.cookie },
  });
  const incidentHtml = await incidentPage.text();
  assert.match(incidentHtml, /Assign to Me/);
  assert.match(incidentHtml, /Transfer ownership/);
  assert.match(incidentHtml, /Sam L3/);
  const listPage = await fetch(`${baseUrl}/incidents`, {
    headers: { Cookie: l2.cookie },
  });
  const listHtml = await listPage.text();
  assert.match(listHtml, /Assigned to Me/);
  assert.match(listHtml, /Unassigned/);
  assert.match(listHtml, /All Open Incidents/);

  const assignTo = (cookie, csrfToken, assignedTo) =>
    fetch(`${baseUrl}/incidents/${incidentId}/assign`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        _csrf: csrfToken,
        assigned_to: String(assignedTo),
      }),
    });

  const selfAssignment = await assignTo(l2.cookie, l2.csrfToken, l2Id);
  assert.equal(selfAssignment.status, 303);
  assert.equal(
    db.prepare("SELECT assigned_to FROM incidents WHERE id = ?").get(incidentId)
      .assigned_to,
    l2Id,
  );
  const ownWork = await fetch(`${baseUrl}/incidents?assignment=mine`, {
    headers: { Cookie: l2.cookie },
  });
  const ownWorkHtml = await ownWork.text();
  assert.match(ownWorkHtml, /SIM-1001/);
  assert.match(ownWorkHtml, /class="avatar" aria-hidden="true">AL<\/span>/);

  const transfer = await assignTo(l2.cookie, l2.csrfToken, l3Id);
  assert.equal(transfer.status, 303);
  assert.equal(
    db.prepare("SELECT assigned_to FROM incidents WHERE id = ?").get(incidentId)
      .assigned_to,
    l3Id,
  );
  const invalidTransfer = await assignTo(l2.cookie, l2.csrfToken, managerId);
  assert.equal(invalidTransfer.status, 400);
  assert.equal(
    db.prepare("SELECT assigned_to FROM incidents WHERE id = ?").get(incidentId)
      .assigned_to,
    l3Id,
  );

  const l3 = await signInAs("l3.engineer");
  const l3Work = await fetch(`${baseUrl}/incidents?assignment=mine`, {
    headers: { Cookie: l3.cookie },
  });
  const l3WorkHtml = await l3Work.text();
  assert.match(l3WorkHtml, /SIM-1001/);
  assert.match(l3WorkHtml, /Assigned to Sam L3/);
  const noLongerL2Work = await fetch(`${baseUrl}/incidents?assignment=mine`, {
    headers: { Cookie: l2.cookie },
  });
  assert.doesNotMatch(await noLongerL2Work.text(), /SIM-1001/);

  const unassignedWork = await fetch(`${baseUrl}/incidents?assignment=unassigned`, {
    headers: { Cookie: l3.cookie },
  });
  assert.doesNotMatch(await unassignedWork.text(), /SIM-1001/);

  const openWork = await fetch(`${baseUrl}/incidents?assignment=open`, {
    headers: { Cookie: l3.cookie },
  });
  const openWorkHtml = await openWork.text();
  assert.match(openWorkHtml, /SIM-1002/);
  assert.doesNotMatch(openWorkHtml, /SIM-1001/);

  const filteredSearch = await fetch(
    `${baseUrl}/incidents?q=session&assignment=mine`,
    { headers: { Cookie: l3.cookie } },
  );
  assert.match(await filteredSearch.text(), /SIM-1001/);
});

test("L2/L3 users can post chronological incident notes; managers can only view them", async () => {
  const l2 = await signInAs("l2.engineer");
  const incidentId = 1;
  const firstContent = "Shift handover details.\n<img src=x onerror=alert(1)>";
  const initialCount = db
    .prepare("SELECT COUNT(*) AS count FROM incident_notes WHERE incident_id = ?")
    .get(incidentId).count;

  const addNote = (cookie, csrfToken, noteType, content) =>
    fetch(`${baseUrl}/incidents/${incidentId}/notes`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        _csrf: csrfToken,
        note_type: noteType,
        content,
      }),
    });

  const first = await addNote(
    l2.cookie,
    l2.csrfToken,
    "Shift Handover",
    firstContent,
  );
  assert.equal(first.status, 303);
  const second = await addNote(
    l2.cookie,
    l2.csrfToken,
    "Escalation Note",
    "Escalated to L3 for follow-up.",
  );
  assert.equal(second.status, 303);

  const storedNotes = db
    .prepare(`
      SELECT incident_notes.*, users.display_name AS author
      FROM incident_notes
      JOIN users ON users.id = incident_notes.author_id
      WHERE incident_notes.incident_id = ?
      ORDER BY incident_notes.created_at ASC, incident_notes.id ASC
    `)
    .all(incidentId);
  assert.equal(storedNotes.length, initialCount + 2);
  assert.equal(storedNotes[0].author, "Ari L2");
  assert.equal(storedNotes[0].note_type, "Shift Handover");
  assert.equal(storedNotes[1].note_type, "Escalation Note");

  const detail = await fetch(`${baseUrl}/incidents/${incidentId}`, {
    headers: { Cookie: l2.cookie },
  });
  const detailHtml = await detail.text();
  assert.match(detailHtml, /Add Note/);
  assert.match(detailHtml, /Investigation Update/);
  assert.match(detailHtml, /Shift Handover/);
  assert.match(detailHtml, /Escalation Note/);
  assert.match(detailHtml, /Ari L2/);
  assert.match(detailHtml, new RegExp(storedNotes[0].created_at));
  assert.match(detailHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(detailHtml, /<img src=x onerror=/);
  const activityFeed = detailHtml.slice(
    detailHtml.indexOf('<ol class="activity-feed"'),
  );
  assert.ok(
    activityFeed.indexOf("Shift handover details.") <
      activityFeed.indexOf("Escalated to L3 for follow-up."),
  );

  const invalid = await addNote(
    l2.cookie,
    l2.csrfToken,
    "Unknown note",
    "This note type is not allowed.",
  );
  assert.equal(invalid.status, 400);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS count FROM incident_notes WHERE incident_id = ?")
      .get(incidentId).count,
    initialCount + 2,
  );

  const manager = await signInAs("support.manager");
  const managerDetail = await fetch(`${baseUrl}/incidents/${incidentId}`, {
    headers: { Cookie: manager.cookie },
  });
  const managerHtml = await managerDetail.text();
  assert.match(managerHtml, /Shift handover details/);
  assert.doesNotMatch(managerHtml, /action="\/incidents\/1\/notes"/);
  const denied = await addNote(
    manager.cookie,
    manager.csrfToken,
    "Investigation Update",
    "Managers cannot post work notes.",
  );
  assert.equal(denied.status, 403);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS count FROM incident_notes WHERE incident_id = ?")
      .get(incidentId).count,
    initialCount + 2,
  );
});
