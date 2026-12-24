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
  const incidentsHtml = await incidents.text();
  const csrfToken = incidentsHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken);
  return { cookie: sessionCookie, csrfToken };
}

test("authenticated users can rate playbooks and see updated helpfulness counts", async () => {
  const user = await signInAs("l2.engineer");
  const playbookId = db
    .prepare("SELECT id FROM playbooks WHERE title = ?")
    .get("Investigating authentication failures").id;
  const initialDetail = await fetch(`${baseUrl}/playbooks/${playbookId}`, {
    headers: { Cookie: user.cookie },
  });
  const initialHtml = await initialDetail.text();
  assert.match(initialHtml, /Was this playbook helpful for your investigation\?/);
  assert.match(initialHtml, /👍 Helpful/);
  assert.match(initialHtml, /👎 Needs Improvement/);
  assert.match(initialHtml, /Helpful: <strong>0<\/strong>/);
  assert.match(initialHtml, /Needs Improvement: <strong>0<\/strong>/);

  const vote = (token, value) =>
    fetch(`${baseUrl}/playbooks/${playbookId}/feedback`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: user.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: token, vote: value }),
    });

  const unauthenticated = await fetch(
    `${baseUrl}/playbooks/${playbookId}/feedback`,
    {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ _csrf: user.csrfToken, vote: "upvote" }),
    },
  );
  assert.equal(unauthenticated.status, 303);
  assert.equal(unauthenticated.headers.get("location"), "/login");
  assert.equal(
    db.prepare("SELECT upvotes FROM playbooks WHERE id = ?").get(playbookId).upvotes,
    0,
  );

  const invalidCsrf = await vote("invalid", "upvote");
  assert.equal(invalidCsrf.status, 403);
  const invalidVote = await vote(user.csrfToken, "increase");
  assert.equal(invalidVote.status, 400);
  assert.equal(
    db.prepare("SELECT upvotes, downvotes FROM playbooks WHERE id = ?").get(playbookId)
      .upvotes,
    0,
  );

  const helpful = await vote(user.csrfToken, "upvote");
  assert.equal(helpful.status, 303);
  assert.equal(
    helpful.headers.get("location"),
    `/playbooks/${playbookId}?feedback=thanks`,
  );
  const firstResult = await fetch(`${baseUrl}${helpful.headers.get("location")}`, {
    headers: { Cookie: user.cookie },
  });
  const firstHtml = await firstResult.text();
  assert.match(firstHtml, /Thank you for your feedback/);
  assert.match(firstHtml, /Helpful: <strong>1<\/strong>/);
  assert.match(firstHtml, /Needs Improvement: <strong>0<\/strong>/);

  const needsImprovement = await vote(user.csrfToken, "downvote");
  assert.equal(needsImprovement.status, 303);
  const finalDetail = await fetch(`${baseUrl}/playbooks/${playbookId}`, {
    headers: { Cookie: user.cookie },
  });
  const finalHtml = await finalDetail.text();
  assert.match(finalHtml, /Helpful: <strong>1<\/strong>/);
  assert.match(finalHtml, /Needs Improvement: <strong>1<\/strong>/);
});

test("playbook feedback migration preserves existing records and defaults counters to zero", () => {
  const directory = mkdtempSync(join(tmpdir(), "iris-playbook-feedback-"));
  const path = join(directory, "legacy.db");
  let migrationDb = openDatabase(path);
  const playbook = migrationDb
    .prepare("SELECT id FROM playbooks WHERE title = ?")
    .get("Investigating authentication failures");
  migrationDb.exec(`
    ALTER TABLE playbooks DROP COLUMN upvotes;
    ALTER TABLE playbooks DROP COLUMN downvotes;
    DELETE FROM schema_migrations WHERE name = 'playbook_feedback_counters_v1';
  `);
  migrationDb.close();

  try {
    migrationDb = openDatabase(path);
    const migrated = migrationDb
      .prepare("SELECT upvotes, downvotes FROM playbooks WHERE id = ?")
      .get(playbook.id);
    assert.equal(migrated.upvotes, 0);
    assert.equal(migrated.downvotes, 0);
    assert.throws(() =>
      migrationDb
        .prepare("UPDATE playbooks SET upvotes = -1 WHERE id = ?")
        .run(playbook.id),
    );
    assert.equal(
      migrationDb
        .prepare("SELECT title FROM playbooks WHERE id = ?")
        .get(playbook.id).title,
      "Investigating authentication failures",
    );
  } finally {
    migrationDb.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
