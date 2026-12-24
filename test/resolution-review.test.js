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
  const repository = await fetch(`${baseUrl}/resolutions`, {
    headers: { Cookie: sessionCookie },
  });
  const repositoryHtml = await repository.text();
  const csrfToken = repositoryHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken);
  return { cookie: sessionCookie, csrfToken };
}

test("resolution review lifecycle protects unpublished content and publishes verified solutions", async () => {
  const l2 = await signInAs("l2.engineer");
  const l3 = await signInAs("l3.engineer");
  const manager = await signInAs("support.manager");
  const title = "irisreviewlifecycle worker recovery";
  const fields = {
    incident_id: "1",
    title,
    root_cause: "The irisreviewlifecycle worker stopped unexpectedly.",
    resolution_steps:
      "Restart the worker, then verify the irisreviewlifecycle queue is processing.",
    workaround: "Retry the affected job after the worker restarts.",
    lessons_learned: "Monitor worker health during queue recovery.",
  };

  const created = await fetch(`${baseUrl}/resolutions`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: l2.cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ _csrf: l2.csrfToken, ...fields }),
  });
  assert.equal(created.status, 303);
  const location = created.headers.get("location");
  const resolutionId = Number(location.split("/").at(-1));
  assert.equal(
    db.prepare("SELECT review_status FROM resolutions WHERE id = ?").get(resolutionId)
      .review_status,
    "Under Review",
  );

  const pendingSearch = await fetch(
    `${baseUrl}/search?q=irisreviewlifecycle`,
    { headers: { Cookie: l2.cookie } },
  );
  assert.doesNotMatch(await pendingSearch.text(), new RegExp(title));
  const pendingIncident = await fetch(`${baseUrl}/incidents/1`, {
    headers: { Cookie: l2.cookie },
  });
  assert.doesNotMatch(await pendingIncident.text(), new RegExp(title));

  const l2Detail = await fetch(`${baseUrl}${location}`, {
    headers: { Cookie: l2.cookie },
  });
  const l2DetailHtml = await l2Detail.text();
  assert.match(l2DetailHtml, /Under Review/);
  assert.doesNotMatch(l2DetailHtml, /Approve &amp; Publish/);
  const mine = await fetch(`${baseUrl}/resolutions?review=mine`, {
    headers: { Cookie: l2.cookie },
  });
  assert.match(await mine.text(), new RegExp(title));

  const awaiting = await fetch(`${baseUrl}/resolutions?review=awaiting`, {
    headers: { Cookie: l3.cookie },
  });
  const awaitingHtml = await awaiting.text();
  assert.match(awaitingHtml, /Awaiting Review/);
  assert.match(awaitingHtml, new RegExp(title));
  const reviewerDetail = await fetch(`${baseUrl}${location}`, {
    headers: { Cookie: l3.cookie },
  });
  const reviewerHtml = await reviewerDetail.text();
  assert.match(reviewerHtml, /Approve &amp; Publish/);
  assert.match(reviewerHtml, /Request Revision/);

  const deniedReview = await fetch(
    `${baseUrl}/resolutions/${resolutionId}/review/publish`,
    {
      method: "POST",
      headers: {
        Cookie: l2.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: l2.csrfToken }),
    },
  );
  assert.equal(deniedReview.status, 403);

  const requestRevision = await fetch(
    `${baseUrl}/resolutions/${resolutionId}/review/revision`,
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
  assert.equal(requestRevision.status, 303);
  assert.equal(
    db.prepare("SELECT review_status FROM resolutions WHERE id = ?").get(resolutionId)
      .review_status,
    "Draft",
  );

  const draftEdit = await fetch(`${baseUrl}${location}/edit`, {
    headers: { Cookie: l2.cookie },
  });
  assert.equal(draftEdit.status, 200);
  const resubmitted = await fetch(`${baseUrl}${location}/update`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: l2.cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      _csrf: l2.csrfToken,
      ...fields,
      lessons_learned: "Monitor worker health, then resubmit for review.",
    }),
  });
  assert.equal(resubmitted.status, 303);
  assert.equal(
    db.prepare("SELECT review_status FROM resolutions WHERE id = ?").get(resolutionId)
      .review_status,
    "Under Review",
  );

  const invalidCsrf = await fetch(
    `${baseUrl}/resolutions/${resolutionId}/review/publish`,
    {
      method: "POST",
      headers: {
        Cookie: manager.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: "invalid" }),
    },
  );
  assert.equal(invalidCsrf.status, 403);
  assert.equal(
    db.prepare("SELECT review_status FROM resolutions WHERE id = ?").get(resolutionId)
      .review_status,
    "Under Review",
  );

  const published = await fetch(
    `${baseUrl}/resolutions/${resolutionId}/review/publish`,
    {
      method: "POST",
      redirect: "manual",
      headers: {
        Cookie: manager.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ _csrf: manager.csrfToken }),
    },
  );
  assert.equal(published.status, 303);
  assert.equal(
    db.prepare("SELECT review_status FROM resolutions WHERE id = ?").get(resolutionId)
      .review_status,
    "Published",
  );
  const search = await fetch(`${baseUrl}/search?q=irisreviewlifecycle`, {
    headers: { Cookie: l2.cookie },
  });
  const searchHtml = await search.text();
  assert.match(searchHtml, new RegExp(title));
  assert.match(searchHtml, /Verified Solution/);
  const incident = await fetch(`${baseUrl}/incidents/1`, {
    headers: { Cookie: l2.cookie },
  });
  assert.match(await incident.text(), new RegExp(title));
});

test("resolution review migration marks existing knowledge as published and constrains statuses", () => {
  const directory = mkdtempSync(join(tmpdir(), "iris-resolution-review-"));
  const path = join(directory, "legacy.db");
  let migrationDb = openDatabase(path);
  const resolutionId = Number(
    migrationDb
      .prepare(`
        INSERT INTO resolutions (title, root_cause, resolution_steps, created_by)
        VALUES ('Legacy resolution', 'Legacy cause', 'Legacy resolution steps', 1)
      `)
      .run().lastInsertRowid,
  );
  migrationDb.exec(`
    DROP INDEX resolutions_review_status_idx;
    ALTER TABLE resolutions DROP COLUMN review_status;
    DELETE FROM schema_migrations WHERE name = 'resolution_review_lifecycle_v1';
  `);
  migrationDb.close();

  try {
    migrationDb = openDatabase(path);
    assert.equal(
      migrationDb
        .prepare("SELECT review_status FROM resolutions WHERE id = ?")
        .get(resolutionId).review_status,
      "Published",
    );
    assert.throws(() =>
      migrationDb
        .prepare("UPDATE resolutions SET review_status = 'Unreviewed' WHERE id = ?")
        .run(resolutionId),
    );
  } finally {
    migrationDb.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
