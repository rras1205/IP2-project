import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openDatabase } from "../src/db.js";
import {
  searchResults,
  similarIncidents,
} from "../src/services/knowledge.js";

const temporaryDirectories = [];

after(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("FTS migration backfills legacy rows and triggers synchronize all knowledge tables", () => {
  const directory = mkdtempSync(join(tmpdir(), "iris-fts-migration-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "legacy.db");
  let db = openDatabase(path);

  db.exec(`
    DROP TRIGGER incidents_fts_insert;
    DROP TRIGGER incidents_fts_update;
    DROP TRIGGER incidents_fts_delete;
    DROP TRIGGER resolutions_fts_insert;
    DROP TRIGGER resolutions_fts_update;
    DROP TRIGGER resolutions_fts_delete;
    DROP TRIGGER playbooks_fts_insert;
    DROP TRIGGER playbooks_fts_update;
    DROP TRIGGER playbooks_fts_delete;
    DROP TABLE incidents_fts;
    DROP TABLE resolutions_fts;
    DROP TABLE playbooks_fts;
    DELETE FROM schema_migrations WHERE name = 'fts5_knowledge_search_v1';
  `);

  const incidentId = Number(
    db.prepare(`
      INSERT INTO incidents (title, category, severity, status, description, created_by)
      VALUES ('legacyincidentword', 'Other', 'Low', 'Open', 'Imported incident', 1)
    `).run().lastInsertRowid,
  );
  const resolutionId = Number(
    db.prepare(`
      INSERT INTO resolutions (title, root_cause, resolution_steps, created_by)
      VALUES ('legacyresolutionword', 'Legacy cause', 'Legacy resolution steps', 1)
    `).run().lastInsertRowid,
  );
  const playbookId = Number(
    db.prepare(`
      INSERT INTO playbooks (title, category, investigation_steps, created_by)
      VALUES ('legacyplaybookword', 'Other', 'Legacy investigation steps', 1)
    `).run().lastInsertRowid,
  );
  db.close();

  db = openDatabase(path);
  try {
    assert.equal(searchResults(db, "legacyincidentword").incidents[0].id, incidentId);
    assert.equal(searchResults(db, "legacyresolutionword").resolutions[0].id, resolutionId);
    assert.equal(searchResults(db, "legacyplaybookword").playbooks[0].id, playbookId);

    db.prepare("UPDATE incidents SET title = 'updatedincidentword' WHERE id = ?").run(incidentId);
    db.prepare("UPDATE resolutions SET title = 'updatedresolutionword' WHERE id = ?").run(resolutionId);
    db.prepare("UPDATE playbooks SET title = 'updatedplaybookword' WHERE id = ?").run(playbookId);
    assert.equal(searchResults(db, "legacyincidentword").incidents.length, 0);
    assert.equal(searchResults(db, "legacyresolutionword").resolutions.length, 0);
    assert.equal(searchResults(db, "legacyplaybookword").playbooks.length, 0);

    db.prepare("DELETE FROM incidents WHERE id = ?").run(incidentId);
    db.prepare("DELETE FROM resolutions WHERE id = ?").run(resolutionId);
    db.prepare("DELETE FROM playbooks WHERE id = ?").run(playbookId);
    assert.equal(searchResults(db, "updatedincidentword").incidents.length, 0);
    assert.equal(searchResults(db, "updatedresolutionword").resolutions.length, 0);
    assert.equal(searchResults(db, "updatedplaybookword").playbooks.length, 0);
  } finally {
    db.close();
  }
});

test("FTS results use BM25 field weights before recency", () => {
  const db = openDatabase(":memory:");
  try {
    const insert = db.prepare(`
      INSERT INTO incidents (
        title, category, severity, status, description, created_by, updated_at
      ) VALUES (?, 'Other', 'Low', 'Open', ?, 1, ?)
    `);
    const titleMatch = Number(
      insert.run("bm25needle", "Short context", "2000-01-01 00:00:00").lastInsertRowid,
    );
    insert.run("Another incident", "bm25needle", "2099-01-01 00:00:00");

    const results = searchResults(db, "bm25needle").incidents;
    assert.equal(results.length, 2);
    assert.equal(results[0].id, titleMatch);
  } finally {
    db.close();
  }
});

test("similar incidents remove stop words, weight title over root cause and threshold weak matches", () => {
  const db = openDatabase(":memory:");
  try {
    const insert = db.prepare(`
      INSERT INTO incidents (
        title, category, severity, status, description, root_cause, created_by
      ) VALUES (?, 'Other', 'Low', 'Open', ?, ?, 1)
    `);
    const currentId = Number(
      insert.run("xylophone", "the and of descriptionterm", "quantum").lastInsertRowid,
    );
    const titleMatchId = Number(
      insert.run("xylophone", "neutral context", "baseline cause").lastInsertRowid,
    );
    const rootCauseMatchId = Number(
      insert.run("baseline title", "neutral context", "quantum").lastInsertRowid,
    );
    const weakMatchId = Number(
      insert.run("baseline title", "descriptionterm", "baseline cause").lastInsertRowid,
    );
    db.prepare("UPDATE incidents SET category = 'Unrelated test category' WHERE id = ?")
      .run(weakMatchId);
    insert.run("the and of", "is it a", "with the");

    const current = db.prepare("SELECT * FROM incidents WHERE id = ?").get(currentId);
    const similar = similarIncidents(db, current);
    assert.deepEqual(
      similar.map((incident) => incident.id),
      [titleMatchId, rootCauseMatchId],
    );
  } finally {
    db.close();
  }
});
