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
  const incidentPage = await fetch(`${baseUrl}/incidents`, {
    headers: { Cookie: sessionCookie },
  });
  const incidentHtml = await incidentPage.text();
  const csrfToken = incidentHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken);
  return { cookie: sessionCookie, csrfToken };
}

test("incident views recommend relevant playbooks and render linked guidance inline", async () => {
  const l2 = await signInAs("l2.engineer");
  const manager = await signInAs("support.manager");
  const playbook = db
    .prepare("SELECT id FROM playbooks WHERE title = ?")
    .get("Investigating authentication failures");
  assert.ok(playbook);

  const initialDetail = await fetch(`${baseUrl}/incidents/1`, {
    headers: { Cookie: l2.cookie },
  });
  const initialHtml = await initialDetail.text();
  assert.match(initialHtml, /Recommended Playbooks/);
  assert.match(initialHtml, /Investigating authentication failures/);
  assert.match(initialHtml, /Confirm the reported time and error message/);
  assert.match(initialHtml, /Link this Playbook/);

  const deniedLink = await fetch(
    `${baseUrl}/incidents/1/playbooks/${playbook.id}`,
    {
      method: "POST",
      headers: {
        Cookie: manager.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: manager.csrfToken }),
    },
  );
  assert.equal(deniedLink.status, 403);

  const invalidCsrf = await fetch(
    `${baseUrl}/incidents/1/playbooks/${playbook.id}`,
    {
      method: "POST",
      headers: {
        Cookie: l2.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: "invalid" }),
    },
  );
  assert.equal(invalidCsrf.status, 403);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS count FROM incident_playbooks WHERE incident_id = 1")
      .get().count,
    0,
  );

  const linked = await fetch(
    `${baseUrl}/incidents/1/playbooks/${playbook.id}`,
    {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: l2.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: l2.csrfToken }),
    },
  );
  assert.equal(linked.status, 303);
  assert.equal(
    db
      .prepare("SELECT linked_by FROM incident_playbooks WHERE incident_id = 1 AND playbook_id = ?")
      .get(playbook.id).linked_by,
    db.prepare("SELECT id FROM users WHERE username = 'l2.engineer'").get().id,
  );

  const linkedDetail = await fetch(`${baseUrl}/incidents/1`, {
    headers: { Cookie: l2.cookie },
  });
  const linkedHtml = await linkedDetail.text();
  assert.match(linkedHtml, /Linked Playbook Guidance/);
  assert.match(linkedHtml, /Investigating authentication failures/);
  assert.match(linkedHtml, /<ol class="guidance-steps">/);
  assert.match(linkedHtml, /Reproduce with a fresh session/);
  assert.match(linkedHtml, /Escalate to L3 when a fresh session still fails/);
  assert.doesNotMatch(
    linkedHtml.slice(
      linkedHtml.indexOf('<section class="panel playbook-recommendations">'),
      linkedHtml.indexOf('<section class="panel linked-playbook-guidance">'),
    ),
    /Investigating authentication failures/,
  );
});
