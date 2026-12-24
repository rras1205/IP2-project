import { orderByClause, paginationForTotal } from "./pagination.js";
import { incidentAssignmentCondition } from "./incident-filters.js";

export const INCIDENT_SEARCH_SORT_COLUMNS = Object.freeze({
  relevance: "relevance",
  created_at: "incidents.created_at",
  updated_at: "incidents.updated_at",
  title: "incidents.title",
  category: "incidents.category",
  severity: "incidents.severity",
  status: "incidents.status",
  ticket_reference: "incidents.ticket_reference",
});

const SIMILARITY_LIMIT = 50;
const SIMILARITY_RESULT_LIMIT = 5;
const SIMILARITY_SCORE_RATIO = 0.75;
const MAX_QUERY_TERMS = 24;
const STOP_WORDS = new Set([
  "a",
  "about",
  "after",
  "again",
  "all",
  "also",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "being",
  "between",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "during",
  "each",
  "for",
  "from",
  "had",
  "has",
  "have",
  "he",
  "her",
  "here",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "may",
  "me",
  "more",
  "most",
  "my",
  "no",
  "not",
  "of",
  "on",
  "or",
  "our",
  "out",
  "over",
  "she",
  "so",
  "some",
  "such",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "too",
  "under",
  "until",
  "up",
  "us",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "will",
  "with",
  "would",
  "you",
  "your",
]);

function meaningfulTokens(value) {
  return (value.match(/[\p{L}\p{N}]+/gu) || [])
    .map((token) => token.toLowerCase())
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function uniqueTokensInPriorityOrder(fields) {
  const seen = new Set();
  const tokens = [];
  for (const field of fields) {
    for (const token of meaningfulTokens(field || "")) {
      if (seen.has(token)) continue;
      seen.add(token);
      tokens.push(token);
      if (tokens.length === MAX_QUERY_TERMS) return tokens;
    }
  }
  return tokens;
}

export function searchResults(db, query) {
  const term = query.trim().slice(0, 120);
  if (!term) return { term, incidents: [], resolutions: [], playbooks: [] };
  const tokens = term.match(/[\p{L}\p{N}]+/gu) || [];
  if (tokens.length === 0) {
    return { term, incidents: [], resolutions: [], playbooks: [] };
  }
  const matchExpression = tokens
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(" AND ");
  const incidents = db.prepare(`
    SELECT incidents.*, assignee.display_name AS assigned_to_name
    FROM incidents_fts
    JOIN incidents ON incidents.id = incidents_fts.rowid
    LEFT JOIN users AS assignee ON assignee.id = incidents.assigned_to
    WHERE incidents_fts MATCH ?
    ORDER BY bm25(incidents_fts, 6.0, 3.0, 1.0, 1.0, 2.0, 2.0),
      incidents.updated_at DESC
    LIMIT 50
  `).all(matchExpression);
  const resolutions = db.prepare(`
    SELECT resolutions.*
    FROM resolutions_fts
    JOIN resolutions ON resolutions.id = resolutions_fts.rowid
    WHERE resolutions_fts MATCH ?
      AND resolutions.review_status = 'Published'
    ORDER BY bm25(resolutions_fts, 5.0, 3.0, 2.0, 1.0, 1.0),
      resolutions.updated_at DESC
    LIMIT 50
  `).all(matchExpression);
  const playbooks = db.prepare(`
    SELECT playbooks.*
    FROM playbooks_fts
    JOIN playbooks ON playbooks.id = playbooks_fts.rowid
    WHERE playbooks_fts MATCH ?
    ORDER BY bm25(playbooks_fts, 5.0, 2.0, 3.0, 2.0, 1.0),
      playbooks.updated_at DESC
    LIMIT 50
  `).all(matchExpression);
  return { term, incidents, resolutions, playbooks };
}

export function recommendedPlaybooks(db, incident) {
  const tokens = uniqueTokensInPriorityOrder([
    incident.category,
    incident.title,
  ]);
  if (tokens.length === 0) return [];

  const matchExpression = tokens
    .map((token) => {
      const quoted = `"${token.replace(/"/g, '""')}"`;
      return `title : ${quoted} OR category : ${quoted}`;
    })
    .join(" OR ");
  return db.prepare(`
    SELECT playbooks.*,
      -bm25(playbooks_fts, 6.0, 4.0, 0.0, 0.0, 0.0) AS relevance
    FROM playbooks_fts
    JOIN playbooks ON playbooks.id = playbooks_fts.rowid
    WHERE playbooks_fts MATCH ?
      AND NOT EXISTS (
        SELECT 1 FROM incident_playbooks
        WHERE incident_playbooks.incident_id = ?
          AND incident_playbooks.playbook_id = playbooks.id
      )
    ORDER BY
      (lower(playbooks.category) = lower(?)) DESC,
      relevance DESC,
      playbooks.updated_at DESC,
      playbooks.id DESC
    LIMIT 6
  `).all(matchExpression, incident.id, incident.category);
}

export function searchIncidentPage(
  db,
  query,
  options,
  assignmentFilter = "all",
  userId = null,
  ownerId = null,
) {
  const term = query.trim().slice(0, 120);
  const tokens = term.match(/[\p{L}\p{N}]+/gu) || [];
  if (tokens.length === 0) {
    return { rows: [], pagination: paginationForTotal(options, 0) };
  }
  const matchExpression = tokens
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(" AND ");
  const filter = incidentAssignmentCondition(assignmentFilter, userId);
  const conditions = ["incidents_fts MATCH ?", filter.sql].filter(Boolean);
  const params = [matchExpression, ...filter.params];
  if (ownerId !== null) {
    conditions.push("incidents.created_by = ?");
    params.push(ownerId);
  }
  const total = db
    .prepare(`
      SELECT COUNT(*) AS count
      FROM incidents_fts
      JOIN incidents ON incidents.id = incidents_fts.rowid
      WHERE ${conditions.join(" AND ")}
    `)
    .get(...params).count;
  const pagination = paginationForTotal(options, total);
  const orderBy = orderByClause(
    pagination,
    INCIDENT_SEARCH_SORT_COLUMNS,
    "relevance",
  );
  const rows = db.prepare(`
    SELECT incidents.*, assignee.display_name AS assigned_to_name,
      -bm25(incidents_fts, 6.0, 3.0, 1.0, 1.0, 2.0, 2.0) AS relevance
    FROM incidents_fts
    JOIN incidents ON incidents.id = incidents_fts.rowid
    LEFT JOIN users AS assignee ON assignee.id = incidents.assigned_to
    WHERE ${conditions.join(" AND ")}
    ORDER BY ${orderBy}, incidents.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset)
    .map(({ relevance, ...incident }) => incident);
  return { rows, pagination };
}

export function similarIncidents(db, current) {
  const tokens = uniqueTokensInPriorityOrder([
    current.title,
    current.root_cause,
    current.category,
    current.description,
  ]);
  if (tokens.length === 0) return [];

  const matchExpression = tokens
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(" OR ");
  const candidates = db.prepare(`
    SELECT incidents.*, assignee.display_name AS assigned_to_name,
      bm25(incidents_fts, 6.0, 2.0, 1.0, 1.0, 4.0, 1.0) AS relevance
    FROM incidents_fts
    JOIN incidents ON incidents.id = incidents_fts.rowid
    LEFT JOIN users AS assignee ON assignee.id = incidents.assigned_to
    WHERE incidents_fts MATCH ? AND incidents.id <> ?
    ORDER BY relevance ASC, incidents.updated_at DESC
    LIMIT ?
  `).all(matchExpression, current.id, SIMILARITY_LIMIT);

  const queryTokens = new Set(tokens);
  const ranked = candidates
    .map((candidate) => {
      const candidateTokens = new Set(
        meaningfulTokens(
          [
            candidate.title,
            candidate.root_cause,
            candidate.category,
            candidate.description,
            candidate.investigation_notes,
            candidate.resolution,
          ].join(" "),
        ),
      );
      const matchingTerms = tokens.reduce(
        (count, token) => count + Number(candidateTokens.has(token)),
        0,
      );
      return {
        candidate,
        score: -candidate.relevance,
        matchingTerms,
      };
    })
    .filter(({ matchingTerms }) => matchingTerms >= Math.min(2, queryTokens.size));

  if (ranked.length === 0 || ranked[0].score <= 0) return [];
  const minimumScore = ranked[0].score * SIMILARITY_SCORE_RATIO;

  return ranked
    .filter(({ score }) => score >= minimumScore)
    .slice(0, SIMILARITY_RESULT_LIMIT)
    .map(({ candidate }) => {
      const { relevance, ...incident } = candidate;
      return incident;
    });
}

