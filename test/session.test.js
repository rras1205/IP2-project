import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "../src/db.js";
import { createSessionManager } from "../src/middleware/authentication.js";

function responseStub() {
  return {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
  };
}

test("session creation produces unique IDs and CSRF tokens", () => {
  const db = openDatabase(":memory:");
  try {
    const manager = createSessionManager(db);
    const first = manager.get({ headers: {} }, responseStub(), true);
    const second = manager.get({ headers: {} }, responseStub(), true);

    assert.notEqual(first.id, second.id);
    assert.notEqual(first.session.csrfToken, second.session.csrfToken);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM sessions").get().count,
      2,
    );
  } finally {
    db.close();
  }
});

test("sessions slide while active and are removed after expiration", () => {
  const db = openDatabase(":memory:");
  try {
    let now = Date.parse("2026-01-01T00:00:00.000Z");
    const ttlMs = 1000;
    const manager = createSessionManager(db, { ttlMs, now: () => now });
    const initialResponse = responseStub();
    const created = manager.get({ headers: {} }, initialResponse, true);

    assert.equal(
      created.session.expiresAt,
      new Date(now + ttlMs).toISOString(),
    );
    now += 500;
    const activeResponse = responseStub();
    const active = manager.get(
      { headers: { cookie: `iris_session=${created.id}` } },
      activeResponse,
    );
    assert.ok(active.session);
    assert.equal(
      active.session.expiresAt,
      new Date(now + ttlMs).toISOString(),
    );

    now += ttlMs + 1;
    const expiredResponse = responseStub();
    const expired = manager.get(
      { headers: { cookie: `iris_session=${created.id}` } },
      expiredResponse,
    );
    assert.equal(expired.session, null);
    assert.equal(expired.id, "");
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE session_id = ?")
        .get(created.id).count,
      0,
    );
    assert.match(expiredResponse.headers["Set-Cookie"], /Max-Age=0/);
  } finally {
    db.close();
  }
});
