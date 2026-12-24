import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/db.js";

test("banking demo incidents are not re-seeded after an intentional deletion", () => {
  const directory = mkdtempSync(join(tmpdir(), "iris-banking-seed-"));
  const path = join(directory, "iris.sqlite");

  try {
    let db = openDatabase(path);
    assert.ok(db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count > 0);
    db.exec("DELETE FROM incidents");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count, 0);
    db.close();

    db = openDatabase(path);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM incidents").get().count, 0);
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
