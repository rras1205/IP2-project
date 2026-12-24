import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openDatabase } from "../src/db.js";
import { searchResults } from "../src/services/knowledge.js";

const temporaryDirectories = [];

after(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("incident assignment migration adds a nullable user reference to existing databases", () => {
  const directory = mkdtempSync(join(tmpdir(), "iris-assignment-migration-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "legacy.db");
  let db = openDatabase(path);
  const existingCount = db
    .prepare("SELECT COUNT(*) AS count FROM incidents")
    .get().count;

  db.exec(`
    DROP INDEX incidents_assigned_to_idx;
    ALTER TABLE incidents DROP COLUMN assigned_to;
    DELETE FROM schema_migrations WHERE name = 'incident_assignment_v1';
  `);
  db.close();

  db = openDatabase(path);
  try {
    const columns = db.prepare("PRAGMA table_info(incidents)").all();
    assert.ok(columns.some((column) => column.name === "assigned_to" && column.notnull === 0));
    const foreignKey = db
      .prepare("PRAGMA foreign_key_list(incidents)")
      .all()
      .find((key) => key.from === "assigned_to");
    assert.equal(foreignKey.table, "users");
    assert.equal(foreignKey.on_delete, "SET NULL");
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count,
      existingCount,
    );
    assert.ok(
      db
        .prepare("SELECT name FROM schema_migrations WHERE name = ?")
        .get("incident_assignment_v1"),
    );
  } finally {
    db.close();
  }
});

test("escalation status migration preserves incidents, references, and the FTS index", () => {
  const directory = mkdtempSync(join(tmpdir(), "iris-escalation-migration-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "legacy-status.db");
  let db = openDatabase(path);
  const incidentCount = db
    .prepare("SELECT COUNT(*) AS count FROM incidents")
    .get().count;

  db.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN;
    CREATE TABLE incidents_legacy (
      id INTEGER PRIMARY KEY,
      ticket_reference TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('Low', 'Medium', 'High', 'Critical')),
      status TEXT NOT NULL CHECK (status IN ('Open', 'Investigating', 'Resolved', 'Escalated')),
      description TEXT NOT NULL,
      investigation_notes TEXT NOT NULL DEFAULT '',
      root_cause TEXT NOT NULL DEFAULT '',
      resolution TEXT NOT NULL DEFAULT '',
      workaround TEXT NOT NULL DEFAULT '',
      lessons_learned TEXT NOT NULL DEFAULT '',
      escalated_to TEXT NOT NULL DEFAULT '',
      assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO incidents_legacy (
      id, ticket_reference, title, category, severity, status, description,
      investigation_notes, root_cause, resolution, workaround, lessons_learned,
      escalated_to, assigned_to, created_by, created_at, updated_at
    )
    SELECT
      id, ticket_reference, title, category, severity, status, description,
      investigation_notes, root_cause, resolution, workaround, lessons_learned,
      escalated_to, assigned_to, created_by, created_at, updated_at
    FROM incidents;
    DROP TABLE incidents;
    ALTER TABLE incidents_legacy RENAME TO incidents;
    DELETE FROM schema_migrations WHERE name = 'incident_escalation_workflow_v1';
    COMMIT;
    PRAGMA foreign_keys = ON;
  `);
  db.close();

  db = openDatabase(path);
  try {
    const incident = db
      .prepare("SELECT id, status FROM incidents WHERE id = 1")
      .get();
    assert.equal(incident.status, "Resolved");
    db.prepare("UPDATE incidents SET status = ? WHERE id = ?").run(
      "Escalation Requested",
      incident.id,
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count,
      incidentCount,
    );
    assert.equal(searchResults(db, "sign-in").incidents.length > 0, true);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
