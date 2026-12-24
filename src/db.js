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
      customer_advice TEXT NOT NULL DEFAULT '',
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
    role TEXT NOT NULL CHECK (role IN ('L1', 'L2', 'L3', 'Manager')),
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

  CREATE TABLE IF NOT EXISTS support_call_triages (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    summary TEXT NOT NULL,
    reproduction_steps TEXT NOT NULL,
    symptoms TEXT NOT NULL,
    error_messages TEXT NOT NULL,
    sentiment TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    playbook_id INTEGER REFERENCES playbooks(id) ON DELETE SET NULL,
    resolution_id INTEGER REFERENCES resolutions(id) ON DELETE SET NULL,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
  CREATE INDEX IF NOT EXISTS support_call_triages_creator_idx
    ON support_call_triages(created_by, created_at);
  CREATE INDEX IF NOT EXISTS sessions_expiration_idx ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS login_attempts_ip_time_idx ON login_attempts(ip_address, attempted_at);
`;

const FTS_MIGRATION = "fts5_knowledge_search_v1";
const USER_ROLE_MIGRATION = "customer_support_l1_role_v1";
const INCIDENT_ADVICE_MIGRATION = "incident_customer_advice_v1";
const INCIDENT_CATEGORY_MIGRATION = "digital_banking_categories_v1";
const INCIDENT_ASSIGNMENT_MIGRATION = "incident_assignment_v1";
const INCIDENT_ESCALATION_MIGRATION = "incident_escalation_workflow_v1";
const INCIDENT_PARENT_CHILD_MIGRATION = "incident_parent_child_v1";
const RESOLUTION_REVIEW_MIGRATION = "resolution_review_lifecycle_v1";
const PLAYBOOK_FEEDBACK_MIGRATION = "playbook_feedback_counters_v1";
const BANKING_DEMO_SEED_MIGRATION = "digital_banking_demo_seed_v1";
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
  migrateUserRoles(db);
  migrateIncidentAssignment(db);
  migrateIncidentEscalationStatus(db);
  migrateIncidentCustomerAdvice(db);
  migrateIncidentCategories(db);
  migrateIncidentParentChild(db);
  migrateResolutionReviewStatus(db);
  migratePlaybookFeedback(db);
  migrateFtsSearch(db);
  seedDatabase(db);
  seedBankingDemoData(db);
  return db;
}

function migrationApplied(db, name) {
  return db.prepare("SELECT name FROM schema_migrations WHERE name = ?").get(name);
}

function migrateUserRoles(db) {
  if (migrationApplied(db, USER_ROLE_MIGRATION)) return;
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (table.sql.includes("'L1'")) {
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(USER_ROLE_MIGRATION);
    return;
  }

  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('L1', 'L2', 'L3', 'Manager')),
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO users_new (id, username, display_name, role, password_hash, created_at)
      SELECT id, username, display_name, role, password_hash, created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(USER_ROLE_MIGRATION);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

function migrateIncidentCustomerAdvice(db) {
  if (migrationApplied(db, INCIDENT_ADVICE_MIGRATION)) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(incidents)").all();
    if (!columns.some((column) => column.name === "customer_advice")) {
      db.exec(`
        ALTER TABLE incidents
        ADD COLUMN customer_advice TEXT NOT NULL DEFAULT ''
      `);
    }
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(
      INCIDENT_ADVICE_MIGRATION,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function migrateIncidentCategories(db) {
  if (migrationApplied(db, INCIDENT_CATEGORY_MIGRATION)) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const categoryMap = `
      CASE category
        WHEN 'Authentication' THEN 'Authentication & Device Binding'
        WHEN 'Onboarding' THEN 'eKYC & Onboarding'
        WHEN 'Data Synchronisation' THEN 'Account & Core Banking Sync'
        WHEN 'Access' THEN 'Authentication & Device Binding'
        ELSE category
      END
    `;
    db.exec(`
      UPDATE incidents SET category = ${categoryMap}
      WHERE category IN ('Authentication', 'Onboarding', 'Data Synchronisation', 'Access');
      UPDATE playbooks SET category = ${categoryMap}
      WHERE category IN ('Authentication', 'Onboarding', 'Data Synchronisation', 'Access');
    `);
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(
      INCIDENT_CATEGORY_MIGRATION,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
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
      "Authentication & Device Binding",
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
      "Authentication & Device Binding",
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
      "eKYC & Onboarding",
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
      "Account & Core Banking Sync",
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
    "Authentication & Device Binding",
    "1. Confirm the reported time and error message.\n2. Check whether the session token is current.\n3. Reproduce with a fresh session.\n4. Record the outcome and resolution.",
    "Expired or stale session token; incorrect token expiry configuration.",
    "Escalate to L3 when a fresh session still fails or token validation is inconsistent.",
    userIds.get("l3.engineer"),
  );
  insertPlaybook.run(
    "Investigating delayed synchronisation",
    "Account & Core Banking Sync",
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

function seedBankingDemoData(db) {
  if (migrationApplied(db, BANKING_DEMO_SEED_MIGRATION)) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    if (migrationApplied(db, BANKING_DEMO_SEED_MIGRATION)) {
      db.exec("COMMIT");
      return;
    }

    const demoTeamCount = db.prepare(`
      SELECT COUNT(*) AS count FROM users
      WHERE username IN ('l2.engineer', 'l3.engineer', 'support.manager')
    `).get().count;
    if (demoTeamCount !== 3) {
      db.exec("COMMIT");
      return;
    }

    seedBankingDemoRecords(db);
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)")
      .run(BANKING_DEMO_SEED_MIGRATION);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function seedBankingDemoRecords(db) {
  db.prepare(`
    INSERT OR IGNORE INTO users (username, display_name, role, password_hash)
    VALUES ('support.agent', 'Casey Support Agent', 'L1', ?)
  `).run(hashPassword(demoPassword));
  const users = new Map(
    db.prepare("SELECT id, username FROM users")
      .all()
      .map((user) => [user.username, user.id]),
  );
  const agentId = users.get("support.agent");
  const l2Id = users.get("l2.engineer");
  const l3Id = users.get("l3.engineer");

  const bankingIncidents = [
    {
      reference: "BANK-SIM-2001",
      title: "Biometric Liveness Verification Fails on National ID Onboarding",
      category: "eKYC & Onboarding",
      severity: "High",
      status: "Resolved",
      description: 'Simulated customers fail face scan during registration; the app displays "Face match threshold not met (ERR-eKYC-402)".',
      investigation: "Simulated third-party facial-recognition API latency caused timeouts. Camera contrast checks also failed under low-light ambient conditions.",
      rootCause: "The vendor SDK timeout was too short during elevated API latency, and the mobile lighting threshold was overly strict.",
      resolution: "Adjusted the vendor SDK timeout from 3 seconds to 8 seconds and lowered the lighting threshold in simulated mobile build v2.4.",
      workaround: "Ask the customer to retry in a well-lit area after checking camera permissions.",
      advice: "Please move to a well-lit area with a neutral background, allow camera access, and try the face scan again. If it still fails, we can raise this for review.",
      assignedTo: null,
    },
    {
      reference: "BANK-SIM-2002",
      title: "User Unable to Log In Despite Correct Password (Silent Cooling-Off Lock)",
      category: "Authentication & Device Binding",
      severity: "Medium",
      status: "Investigating",
      description: "A simulated customer enters valid credentials, but login returns to the password screen without a useful error message.",
      investigation: "The customer completed a self-service password reset earlier today. The simulated 12-hour security cooling-off lock was active, but the mobile UI did not display its countdown banner.",
      rootCause: "The app did not render the active cooling-off state after a successful password reset.",
      resolution: "",
      workaround: "Explain the security cooling-off period and confirm the expected time when sign-in will be available.",
      advice: "After verifying the customer through the approved identity-verification process, explain that a 12-hour security cooling-off period applies after a password reset and confirm the expected sign-in time. Do not record identity-document details in IRIS.",
      assignedTo: null,
    },
    {
      reference: "BANK-SIM-2003",
      title: "DuitNow Instant Transfer Debited but Beneficiary Account Uncredited",
      category: "DuitNow & Fund Transfers",
      severity: "Critical",
      status: "Escalated",
      description: 'A simulated RM 500 DuitNow transfer was debited, but the recipient bank has not credited it. The app shows "Processing".',
      investigation: "The simulated PayNet switch had intermittent gateway timeouts; the reversal job was queued in a retry backlog. L3 reconciliation is required.",
      rootCause: "A gateway timeout left the simulated transfer pending while the reversal job waited in a retry backlog.",
      resolution: "",
      workaround: "Advise the customer not to submit a duplicate transfer while the transaction is being reconciled.",
      advice: "The transfer is still being checked. Please do not send it again, as this could create a duplicate payment. We have escalated the transaction for reconciliation and will provide an update through the approved support channel.",
      assignedTo: l3Id,
      escalatedTo: "L3 Support",
    },
    {
      reference: "BANK-SIM-2004",
      title: "App Crash on Biometric Login After Mobile OS Upgrade",
      category: "Authentication & Device Binding",
      severity: "High",
      status: "Open",
      description: "Simulated customers using iOS 18 experience an immediate app crash when the Face ID prompt is triggered.",
      investigation: "Initial review found a deprecated Keychain biometric access-control flag in the legacy authentication module.",
      rootCause: "The legacy authentication module uses a deprecated biometric Keychain access-control flag.",
      resolution: "",
      workaround: "Use an alternative sign-in method only if offered by the official app; do not remove or rebind the device as a workaround.",
      advice: "Please use another sign-in option only if the official app offers one, and keep the app updated. Do not remove or rebind your device to work around this issue; we are investigating the crash.",
      assignedTo: null,
    },
  ];
  const insertIncident = db.prepare(`
    INSERT INTO incidents (
      ticket_reference, title, category, severity, status, description,
      investigation_notes, root_cause, resolution, workaround, customer_advice,
      escalated_to, assigned_to, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const incident of bankingIncidents) {
    if (db.prepare("SELECT id FROM incidents WHERE ticket_reference = ?").get(incident.reference)) {
      continue;
    }
    insertIncident.run(
      incident.reference,
      incident.title,
      incident.category,
      incident.severity,
      incident.status,
      incident.description,
      incident.investigation,
      incident.rootCause,
      incident.resolution,
      incident.workaround,
      incident.advice,
      incident.escalatedTo || "",
      incident.assignedTo,
      agentId,
    );
  }
  const transferIncident = db.prepare(`
    SELECT id FROM incidents WHERE ticket_reference = 'BANK-SIM-2003'
  `).get();
  if (
    transferIncident &&
    !db.prepare("SELECT id FROM incident_escalations WHERE incident_id = ?")
      .get(transferIncident.id)
  ) {
    db.prepare(`
      INSERT INTO incident_escalations (
        incident_id, requested_by, target_l3_id, reason, steps_attempted,
        status, responded_by, responded_at
      ) VALUES (?, ?, ?, ?, ?, 'Accepted', ?, CURRENT_TIMESTAMP)
    `).run(
      transferIncident.id,
      l2Id,
      l3Id,
      "Requires L3 ledger reconciliation and an authorised, controlled reversal if reconciliation confirms it.",
      "Reviewed the simulated PayNet timeout and retry backlog; confirmed that no duplicate transfer should be initiated.",
      l3Id,
    );
  }

  const playbooks = [
    [
      "Playbook: Investigating eKYC and Face Verification Failures",
      "eKYC & Onboarding",
      "1. Confirm the application version, device OS, timestamp, and customer-visible error using the approved case reference only.\n2. Check OCR quality and document-capture results in the authorised support view; do not copy identity-document images or numbers into IRIS.\n3. Check the approved third-party vendor status dashboard for latency or service advisories; do not alter vendor submissions outside the documented procedure.\n4. If authorised, review whether a screening result is pending or requires Compliance review. Escalate possible false positives to the authorised Compliance team; never disclose screening-list details or bypass a screening control.\n5. For customer guidance, suggest adequate lighting, a neutral background, and checking camera permission.\n6. Escalate repeated failures, suspected screening mismatches, vendor incidents, or possible identity-data integrity issues to L2; L2 engages L3 or Compliance as appropriate.",
      "Vendor API latency; poor lighting or OCR capture quality; unsupported document mapping; screening cases requiring authorised Compliance review.",
      "Do not request or store identity-document numbers, images, OTPs, or biometric data in IRIS. Do not override AML/CFT screening. Escalate suspected false positives through the approved Compliance process.",
      l3Id,
    ],
    [
      "Playbook: Investigating Uncredited DuitNow / Instant Transfers",
      "DuitNow & Fund Transfers",
      "1. Verify the customer-reported transaction using the approved support workflow and transaction reference (RRN); never ask for or record a PIN, password, or OTP.\n2. Check the transaction state and debit result in the authorised read-only support view; do not query or change production databases directly.\n3. Check the approved PayNet/switch status dashboard and timeout/retry queue metrics for an active service incident.\n4. If the debit is confirmed but beneficiary credit is uncertain, prevent duplicate-payment advice and escalate immediately to L2; L2 requests L3 ledger reconciliation.\n5. L3 performs reconciliation under the bank's authorised maker-checker and incident procedures. Any reversal must use the approved controlled workflow; never issue a manual database update.\n6. Tell the customer the transaction is being reconciled, advise them not to resend it, and provide updates only through the approved support channel and reconciliation window.",
      "Intermittent payment-switch timeout; delayed beneficiary-bank acknowledgement; retry or reversal backlog.",
      "Do not promise a settlement time outside approved service guidance. No support agent should trigger a reversal or modify a ledger directly; L3 follows the approved maker-checker process.",
      l3Id,
    ],
  ];
  const insertPlaybook = db.prepare(`
    INSERT INTO playbooks (
      title, category, investigation_steps, common_root_causes,
      escalation_guidance, created_by
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const playbook of playbooks) {
    if (db.prepare("SELECT id FROM playbooks WHERE title = ?").get(playbook[0])) {
      continue;
    }
    insertPlaybook.run(...playbook);
  }

  const resolutionTitle = "Customer guidance for eKYC face-scan failures";
  if (!db.prepare("SELECT id FROM resolutions WHERE title = ?").get(resolutionTitle)) {
    const incident = db.prepare(`
      SELECT id, customer_advice FROM incidents WHERE ticket_reference = 'BANK-SIM-2001'
    `).get();
    db.prepare(`
      INSERT INTO resolutions (
        incident_id, title, root_cause, resolution_steps, workaround,
        lessons_learned, review_status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, 'Published', ?)
    `).run(
      incident.id,
      resolutionTitle,
      "The simulated vendor SDK timeout and mobile lighting threshold caused legitimate onboarding attempts to fail.",
      "Increase the vendor SDK timeout to the approved value and ship the verified lighting-threshold adjustment through the normal release process.",
      incident.customer_advice,
      "Do not ask customers to share identity-document images or biometric data through support channels.",
      l3Id,
    );
  }
}
