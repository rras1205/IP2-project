import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hashPassword } from "./security.js";

function incidentTableSql(tableName, ifNotExists = false) {
  return `
    CREATE TABLE ${ifNotExists ? "IF NOT EXISTS " : ""}${tableName} (
      id INTEGER PRIMARY KEY,
      ticket_reference TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('Low', 'Medium', 'High', 'Critical')),
      status TEXT NOT NULL CHECK (status IN (
        'Open', 'Investigating', 'Escalation Requested', 'Escalated', 'Resolved'
      )),
      description TEXT NOT NULL,
      investigation_notes TEXT NOT NULL DEFAULT '',
      root_cause TEXT NOT NULL DEFAULT '',
      resolution TEXT NOT NULL DEFAULT '',
      workaround TEXT NOT NULL DEFAULT '',
      lessons_learned TEXT NOT NULL DEFAULT '',
      escalated_to TEXT NOT NULL DEFAULT '',
      assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
      parent_incident_id INTEGER REFERENCES incidents(id) ON DELETE SET NULL,
      is_major_incident BOOLEAN NOT NULL DEFAULT 0 CHECK (is_major_incident IN (0, 1)),
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `;
}

const schema = `
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('L2', 'L3', 'Manager')),
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY,
    ip_address TEXT NOT NULL,
    attempted_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  ${incidentTableSql("incidents", true)}

  CREATE TABLE IF NOT EXISTS incident_notes (
    id INTEGER PRIMARY KEY,
    incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    author_id INTEGER NOT NULL REFERENCES users(id),
    note_type TEXT NOT NULL CHECK (note_type IN (
      'Investigation Update',
      'Shift Handover',
      'Escalation Note'
    )),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS incident_escalations (
    id INTEGER PRIMARY KEY,
    incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    requested_by INTEGER NOT NULL REFERENCES users(id),
    target_l3_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reason TEXT NOT NULL,
    steps_attempted TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('Requested', 'Accepted', 'Rejected')),
    feedback TEXT NOT NULL DEFAULT '',
    responded_by INTEGER REFERENCES users(id),
    requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    responded_at TEXT
  );

  CREATE TABLE IF NOT EXISTS playbooks (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    investigation_steps TEXT NOT NULL,
    common_root_causes TEXT NOT NULL DEFAULT '',
    escalation_guidance TEXT NOT NULL DEFAULT '',
    upvotes INTEGER NOT NULL DEFAULT 0 CHECK (upvotes >= 0),
    downvotes INTEGER NOT NULL DEFAULT 0 CHECK (downvotes >= 0),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS incident_playbooks (
    incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    playbook_id INTEGER NOT NULL REFERENCES playbooks(id) ON DELETE CASCADE,
    linked_by INTEGER NOT NULL REFERENCES users(id),
    linked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (incident_id, playbook_id)
  );
  CREATE INDEX IF NOT EXISTS incident_playbooks_playbook_idx
    ON incident_playbooks(playbook_id);

  CREATE TABLE IF NOT EXISTS resolutions (
    id INTEGER PRIMARY KEY,
    incident_id INTEGER REFERENCES incidents(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    root_cause TEXT NOT NULL,
    resolution_steps TEXT NOT NULL,
    workaround TEXT NOT NULL DEFAULT '',
    lessons_learned TEXT NOT NULL DEFAULT '',
    review_status TEXT NOT NULL DEFAULT 'Published' CHECK (review_status IN (
      'Draft', 'Under Review', 'Published', 'Archived'
    )),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS incidents_category_idx ON incidents(category);
  CREATE INDEX IF NOT EXISTS incidents_status_idx ON incidents(status);
  CREATE INDEX IF NOT EXISTS incident_notes_activity_idx
    ON incident_notes(incident_id, created_at, id);
  CREATE INDEX IF NOT EXISTS incident_escalations_pending_idx
    ON incident_escalations(status, target_l3_id, incident_id);
  CREATE UNIQUE INDEX IF NOT EXISTS incident_escalations_one_pending_idx
    ON incident_escalations(incident_id) WHERE status = 'Requested';
  CREATE INDEX IF NOT EXISTS resolutions_incident_idx ON resolutions(incident_id);
  CREATE INDEX IF NOT EXISTS sessions_expiration_idx ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS login_attempts_ip_time_idx ON login_attempts(ip_address, attempted_at);
`;

const FTS_MIGRATION = "fts5_knowledge_search_v1";
const INCIDENT_ASSIGNMENT_MIGRATION = "incident_assignment_v1";
const INCIDENT_ESCALATION_MIGRATION = "incident_escalation_workflow_v1";
const INCIDENT_PARENT_CHILD_MIGRATION = "incident_parent_child_v1";
const RESOLUTION_REVIEW_MIGRATION = "resolution_review_lifecycle_v1";
const PLAYBOOK_FEEDBACK_MIGRATION = "playbook_feedback_counters_v1";
const ftsSchema = `
  CREATE VIRTUAL TABLE IF NOT EXISTS incidents_fts USING fts5(
    title, category, description, investigation_notes, root_cause, resolution,
    content='incidents', content_rowid='id', tokenize='unicode61'
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS resolutions_fts USING fts5(
    title, root_cause, resolution_steps, workaround, lessons_learned,
    content='resolutions', content_rowid='id', tokenize='unicode61'
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS playbooks_fts USING fts5(
    title, category, investigation_steps, common_root_causes, escalation_guidance,
    content='playbooks', content_rowid='id', tokenize='unicode61'
  );

  CREATE TRIGGER IF NOT EXISTS incidents_fts_insert AFTER INSERT ON incidents BEGIN
    INSERT INTO incidents_fts (rowid, title, category, description, investigation_notes, root_cause, resolution)
    VALUES (new.id, new.title, new.category, new.description, new.investigation_notes, new.root_cause, new.resolution);
  END;
  CREATE TRIGGER IF NOT EXISTS incidents_fts_delete AFTER DELETE ON incidents BEGIN
    INSERT INTO incidents_fts (incidents_fts, rowid, title, category, description, investigation_notes, root_cause, resolution)
    VALUES ('delete', old.id, old.title, old.category, old.description, old.investigation_notes, old.root_cause, old.resolution);
  END;
  CREATE TRIGGER IF NOT EXISTS incidents_fts_update AFTER UPDATE ON incidents BEGIN
    INSERT INTO incidents_fts (incidents_fts, rowid, title, category, description, investigation_notes, root_cause, resolution)
    VALUES ('delete', old.id, old.title, old.category, old.description, old.investigation_notes, old.root_cause, old.resolution);
    INSERT INTO incidents_fts (rowid, title, category, description, investigation_notes, root_cause, resolution)
    VALUES (new.id, new.title, new.category, new.description, new.investigation_notes, new.root_cause, new.resolution);
  END;

  CREATE TRIGGER IF NOT EXISTS resolutions_fts_insert AFTER INSERT ON resolutions BEGIN
    INSERT INTO resolutions_fts (rowid, title, root_cause, resolution_steps, workaround, lessons_learned)
    VALUES (new.id, new.title, new.root_cause, new.resolution_steps, new.workaround, new.lessons_learned);
  END;
  CREATE TRIGGER IF NOT EXISTS resolutions_fts_delete AFTER DELETE ON resolutions BEGIN
    INSERT INTO resolutions_fts (resolutions_fts, rowid, title, root_cause, resolution_steps, workaround, lessons_learned)
    VALUES ('delete', old.id, old.title, old.root_cause, old.resolution_steps, old.workaround, old.lessons_learned);
  END;
  CREATE TRIGGER IF NOT EXISTS resolutions_fts_update AFTER UPDATE ON resolutions BEGIN
    INSERT INTO resolutions_fts (resolutions_fts, rowid, title, root_cause, resolution_steps, workaround, lessons_learned)
    VALUES ('delete', old.id, old.title, old.root_cause, old.resolution_steps, old.workaround, old.lessons_learned);
    INSERT INTO resolutions_fts (rowid, title, root_cause, resolution_steps, workaround, lessons_learned)
    VALUES (new.id, new.title, new.root_cause, new.resolution_steps, new.workaround, new.lessons_learned);
  END;

  CREATE TRIGGER IF NOT EXISTS playbooks_fts_insert AFTER INSERT ON playbooks BEGIN
    INSERT INTO playbooks_fts (rowid, title, category, investigation_steps, common_root_causes, escalation_guidance)
    VALUES (new.id, new.title, new.category, new.investigation_steps, new.common_root_causes, new.escalation_guidance);
  END;
  CREATE TRIGGER IF NOT EXISTS playbooks_fts_delete AFTER DELETE ON playbooks BEGIN
    INSERT INTO playbooks_fts (playbooks_fts, rowid, title, category, investigation_steps, common_root_causes, escalation_guidance)
    VALUES ('delete', old.id, old.title, old.category, old.investigation_steps, old.common_root_causes, old.escalation_guidance);
  END;
  CREATE TRIGGER IF NOT EXISTS playbooks_fts_update AFTER UPDATE ON playbooks BEGIN
    INSERT INTO playbooks_fts (playbooks_fts, rowid, title, category, investigation_steps, common_root_causes, escalation_guidance)
    VALUES ('delete', old.id, old.title, old.category, old.investigation_steps, old.common_root_causes, old.escalation_guidance);
    INSERT INTO playbooks_fts (rowid, title, category, investigation_steps, common_root_causes, escalation_guidance)
    VALUES (new.id, new.title, new.category, new.investigation_steps, new.common_root_causes, new.escalation_guidance);
  END;
`;
const ftsRebuild = `
  INSERT INTO incidents_fts (incidents_fts) VALUES ('rebuild');
  INSERT INTO resolutions_fts (resolutions_fts) VALUES ('rebuild');
  INSERT INTO playbooks_fts (playbooks_fts) VALUES ('rebuild');
`;

const demoPassword = process.env.IRIS_DEMO_PASSWORD || "IrisDemo!2026";

export function openDatabase(path = process.env.IRIS_DB || "data/iris.db") {
  if (path !== ":memory:") {
    const absolutePath = resolve(path);
    mkdirSync(dirname(absolutePath), { recursive: true });
    path = absolutePath;
  }

  const db = new DatabaseSync(path);
  db.exec(schema);
  migrateIncidentAssignment(db);
  migrateIncidentEscalationStatus(db);
  migrateIncidentParentChild(db);
  migrateResolutionReviewStatus(db);
  migratePlaybookFeedback(db);
  migrateFtsSearch(db);
  seedDatabase(db);
  return db;
}

function migrateIncidentEscalationStatus(db) {
  const migration = db
    .prepare("SELECT name FROM schema_migrations WHERE name = ?")
    .get(INCIDENT_ESCALATION_MIGRATION);
  if (migration) return;

  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'incidents'")
    .get();
  if (table.sql.includes("'Escalation Requested'")) {
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(
      INCIDENT_ESCALATION_MIGRATION,
    );
    return;
  }

  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(incidentTableSql("incidents_new"));
    const columns = `
      id, ticket_reference, title, category, severity, status, description,
      investigation_notes, root_cause, resolution, workaround, lessons_learned,
      escalated_to, assigned_to, created_by, created_at, updated_at
    `;
    db.exec(`
      INSERT INTO incidents_new (${columns})
      SELECT ${columns} FROM incidents;
      DROP TABLE incidents;
      ALTER TABLE incidents_new RENAME TO incidents;
      CREATE INDEX incidents_category_idx ON incidents(category);
      CREATE INDEX incidents_status_idx ON incidents(status);
      CREATE INDEX incidents_assigned_to_idx ON incidents(assigned_to);
    `);
    db.exec(ftsSchema);
    db.exec("INSERT INTO incidents_fts (incidents_fts) VALUES ('rebuild')");
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(
      INCIDENT_ESCALATION_MIGRATION,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

function migrateIncidentAssignment(db) {
  const migration = db
    .prepare("SELECT name FROM schema_migrations WHERE name = ?")
    .get(INCIDENT_ASSIGNMENT_MIGRATION);
  if (migration) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(incidents)").all();
    if (!columns.some((column) => column.name === "assigned_to")) {
      db.exec(
        "ALTER TABLE incidents ADD COLUMN assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL",
      );
    }
    db.exec(
      "CREATE INDEX IF NOT EXISTS incidents_assigned_to_idx ON incidents(assigned_to)",
    );
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(
      INCIDENT_ASSIGNMENT_MIGRATION,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function migrateIncidentParentChild(db) {
  const migration = db
    .prepare("SELECT name FROM schema_migrations WHERE name = ?")
    .get(INCIDENT_PARENT_CHILD_MIGRATION);
  if (migration) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(incidents)").all();
    if (!columns.some((column) => column.name === "parent_incident_id")) {
      db.exec(`
        ALTER TABLE incidents
        ADD COLUMN parent_incident_id INTEGER
        REFERENCES incidents(id) ON DELETE SET NULL
      `);
    }
    if (!columns.some((column) => column.name === "is_major_incident")) {
      db.exec(`
        ALTER TABLE incidents
        ADD COLUMN is_major_incident BOOLEAN NOT NULL DEFAULT 0
        CHECK (is_major_incident IN (0, 1))
      `);
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS incidents_parent_incident_idx
      ON incidents(parent_incident_id)
    `);
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(
      INCIDENT_PARENT_CHILD_MIGRATION,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function migrateResolutionReviewStatus(db) {
  const migration = db
    .prepare("SELECT name FROM schema_migrations WHERE name = ?")
    .get(RESOLUTION_REVIEW_MIGRATION);
  if (migration) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(resolutions)").all();
    if (!columns.some((column) => column.name === "review_status")) {
      db.exec(`
        ALTER TABLE resolutions
        ADD COLUMN review_status TEXT NOT NULL DEFAULT 'Published'
        CHECK (review_status IN ('Draft', 'Under Review', 'Published', 'Archived'))
      `);
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS resolutions_review_status_idx
      ON resolutions(review_status, created_at)
    `);
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(
      RESOLUTION_REVIEW_MIGRATION,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function migratePlaybookFeedback(db) {
  const migration = db
    .prepare("SELECT name FROM schema_migrations WHERE name = ?")
    .get(PLAYBOOK_FEEDBACK_MIGRATION);
  if (migration) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(playbooks)").all();
    if (!columns.some((column) => column.name === "upvotes")) {
      db.exec(`
        ALTER TABLE playbooks
        ADD COLUMN upvotes INTEGER NOT NULL DEFAULT 0 CHECK (upvotes >= 0)
      `);
    }
    if (!columns.some((column) => column.name === "downvotes")) {
      db.exec(`
        ALTER TABLE playbooks
        ADD COLUMN downvotes INTEGER NOT NULL DEFAULT 0 CHECK (downvotes >= 0)
      `);
    }
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(
      PLAYBOOK_FEEDBACK_MIGRATION,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function migrateFtsSearch(db) {
  const migration = db
    .prepare("SELECT name FROM schema_migrations WHERE name = ?")
    .get(FTS_MIGRATION);
  if (migration) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(ftsSchema);
    db.exec(ftsRebuild);
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(FTS_MIGRATION);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function seedDatabase(db) {
  const userCount = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
  if (userCount > 0) return;

  const insertUser = db.prepare(
    "INSERT INTO users (username, display_name, role, password_hash) VALUES (?, ?, ?, ?)",
  );
  const users = [
    ["l2.engineer", "Ari L2", "L2"],
    ["l3.engineer", "Sam L3", "L3"],
    ["support.manager", "Morgan Manager", "Manager"],
  ];

  const userIds = new Map();
  for (const [username, displayName, role] of users) {
    const result = insertUser.run(
      username,
      displayName,
      role,
      hashPassword(demoPassword),
    );
    userIds.set(username, Number(result.lastInsertRowid));
  }

  const insertIncident = db.prepare(`
    INSERT INTO incidents (
      ticket_reference, title, category, severity, status, description,
      investigation_notes, root_cause, resolution, workaround, lessons_learned,
      escalated_to, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const incidentIds = [];
  const incidents = [
    [
      "SIM-1001",
      "Repeated sign-in timeout after password reset",
      "Authentication",
      "High",
      "Resolved",
      "Users saw a timeout after resetting their password and immediately signing in.",
      "Compared token timestamps and reproduced with a stale browser session.",
      "The browser retained an expired session token after the password reset.",
      "Cleared the stale session and required a fresh sign-in.",
      "Ask the user to close and reopen the browser while the session fix is deployed.",
      "Document session invalidation behavior in the authentication playbook.",
      "",
      userIds.get("l2.engineer"),
    ],
    [
      "SIM-1002",
      "Sign-in fails with an expired session token",
      "Authentication",
      "Medium",
      "Investigating",
      "A simulated user received an expired-token message during application sign-in.",
      "Checked the reported time and compared it with token expiry settings.",
      "The saved session token had expired before the next request.",
      "Issue a new session token and retry sign-in.",
      "Have the user sign out and authenticate again.",
      "Check token expiry before investigating account access.",
      "",
      userIds.get("l3.engineer"),
    ],
    [
      "SIM-1003",
      "Onboarding document verification mismatch",
      "Onboarding",
      "Medium",
      "Escalated",
      "A sample onboarding record did not match the expected document type.",
      "Reviewed the simulated record metadata and validation path.",
      "The sample record used an unsupported document-type value.",
      "Correct the mapping and reprocess the sample record.",
      "Confirm the supported type with the onboarding team.",
      "Validate document-type mappings when onboarding rules change.",
      "L3 Support",
      userIds.get("l2.engineer"),
    ],
    [
      "SIM-1004",
      "Delayed update in the data synchronisation queue",
      "Data Synchronisation",
      "Low",
      "Resolved",
      "A sample update appeared in the source system but not in the destination view.",
      "Checked the queue health indicator and retried the simulated job.",
      "The synchronisation job was waiting in a transient backlog.",
      "The job completed after the queue recovered.",
      "Retry the job and verify the destination record.",
      "Check queue health before repeating data-entry steps.",
      "",
      userIds.get("l3.engineer"),
    ],
  ];
  for (const incident of incidents) {
    const result = insertIncident.run(...incident);
    incidentIds.push(Number(result.lastInsertRowid));
  }

  const insertPlaybook = db.prepare(`
    INSERT INTO playbooks (
      title, category, investigation_steps, common_root_causes,
      escalation_guidance, created_by
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertPlaybook.run(
    "Investigating authentication failures",
    "Authentication",
    "1. Confirm the reported time and error message.\n2. Check whether the session token is current.\n3. Reproduce with a fresh session.\n4. Record the outcome and resolution.",
    "Expired or stale session token; incorrect token expiry configuration.",
    "Escalate to L3 when a fresh session still fails or token validation is inconsistent.",
    userIds.get("l3.engineer"),
  );
  insertPlaybook.run(
    "Investigating delayed synchronisation",
    "Data Synchronisation",
    "1. Confirm the source and destination record identifiers.\n2. Check queue health.\n3. Verify whether the job is delayed or failed.\n4. Retry only after confirming the safe retry procedure.",
    "Transient queue backlog; rejected record mapping.",
    "Escalate to L3 if the job fails repeatedly or data integrity is uncertain.",
    userIds.get("l3.engineer"),
  );

  const insertResolution = db.prepare(`
    INSERT INTO resolutions (
      incident_id, title, root_cause, resolution_steps, workaround,
      lessons_learned, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertResolution.run(
    incidentIds[0],
    "Refresh an expired sign-in session",
    "A stale browser session retained an expired token.",
    "Invalidate the old session and require the user to sign in again.",
    "Close and reopen the browser, then retry sign-in.",
    "Check session freshness before investigating account permissions.",
    userIds.get("l3.engineer"),
  );
  insertResolution.run(
    incidentIds[3],
    "Recover a delayed synchronisation job",
    "A transient queue backlog delayed the sample update.",
    "Verify the queue has recovered, retry the job, and confirm the destination record.",
    "Review the queue status while the job is pending.",
    "Verify the destination before submitting a duplicate update.",
    userIds.get("l3.engineer"),
  );
}
