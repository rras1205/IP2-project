const EXCEPTION_PATTERN =
  /\b[A-Za-z_$][\w$]*(?:Exception|Error|Fault|Failure|Refused|Timeout|NotFound)\b/g;
const ERROR_PATTERN =
  /\b(?:ERR(?:OR)?[-_ ]?[A-Z0-9][A-Z0-9_-]{1,}|ECONN[A-Z]+|EHOSTUNREACH|ETIMEDOUT|EAI_AGAIN|SQLSTATE[-_ ]?[A-Z0-9]+|ORA-\d{4,}|HTTP\s*[45]\d\d|0x[0-9a-f]{4,})\b/gi;
const ERROR_PHRASE_PATTERN =
  /\b(?:connection refused|connection timed out|timed out|socket hang up|out of memory|permission denied|deadlock detected)\b/gi;
const TIMESTAMP_PATTERN =
  /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/;
const ALTERNATE_TIMESTAMP_PATTERNS = [
  /\[\d{1,2}\/[A-Za-z]{3}\/\d{4}:\d{2}:\d{2}:\d{2}\s+[+-]\d{4}\]/,
  /\b[A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+GMT\b/,
  /\b[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\b/,
  /\b[A-Za-z]{3}\s+\d{1,2},\s+\d{4}\s+\d{1,2}:\d{2}:\d{2}\s+(?:AM|PM)\b/i,
];
const LOG_LEVEL_PATTERN = /\b(FATAL|ERROR|WARN(?:ING)?)\b/;
const CONTEXTUAL_LOG_LEVEL_PATTERN =
  /\[(FATAL|ERROR|WARN(?:ING)?)\]|\blevel\s*["']?\s*[:=]\s*["']?(FATAL|ERROR|WARN(?:ING)?)\b/i;
const JAVA_FRAME_PATTERN = /^\s*at\s+.+?\(([^():]+):(\d+)\)\s*$/;
const NODE_FRAME_PATTERN =
  /^\s*at\s+(?:.+?\s+\()?((?:file:\/\/|[A-Za-z]:)?[^():\s]+):(\d+)(?::\d+)?\)?\s*$/;
const PYTHON_FRAME_PATTERN = /^\s*File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?/;

function collectJsonFields(value, fields = [], depth = 0) {
  if (depth > 12 || value === null || typeof value !== "object") return fields;
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === "string" || typeof child === "number") {
      fields.push({ key: key.toLowerCase(), value: String(child) });
    } else if (child && typeof child === "object") {
      collectJsonFields(child, fields, depth + 1);
    }
  }
  return fields;
}

function parseJsonRecords(rawLog) {
  try {
    const parsed = JSON.parse(rawLog);
    return [parsed];
  } catch {
    const records = [];
    for (const line of rawLog.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      try {
        records.push(JSON.parse(trimmed));
      } catch {
        continue;
      }
    }
    return records;
  }
}

function timestampFromJson(fields) {
  const field = fields.find(({ key }) =>
    ["timestamp", "@timestamp", "time", "datetime", "date"].includes(key),
  );
  if (!field) return null;
  if (/^\d{10,13}$/.test(field.value)) {
    const numeric = Number(field.value);
    const date = new Date(field.value.length === 10 ? numeric * 1000 : numeric);
    return Number.isNaN(date.valueOf()) ? field.value : date.toISOString();
  }
  return field.value;
}

function logLevelFromJson(fields) {
  const field = fields.find(({ key }) =>
    ["level", "severity", "loglevel", "log_level"].includes(key),
  );
  return normalizeLogLevel(field?.value, true);
}

function normalizeLogLevel(value, allowBare = false) {
  const normalized = String(value || "");
  const match =
    (allowBare && normalized.match(/^\s*(FATAL|ERROR|WARN(?:ING)?)\s*$/i)) ||
    normalized.match(LOG_LEVEL_PATTERN) ||
    normalized.match(CONTEXTUAL_LOG_LEVEL_PATTERN);
  if (!match) return null;
  const level = match.slice(1).find(Boolean);
  return level.toUpperCase().startsWith("WARN") ? "WARN" : level.toUpperCase();
}

function stackFrames(lines) {
  const python = [];
  const java = [];
  const nodeFrames = [];
  for (const line of lines) {
    const py = line.match(PYTHON_FRAME_PATTERN);
    if (py) {
      python.push({
        file: py[1],
        line: Number(py[2]),
        frame: py[3] ? `in ${py[3]}` : "Python stack frame",
        source: "Python",
      });
      continue;
    }
    const javaMatch = line.match(JAVA_FRAME_PATTERN);
    if (javaMatch) {
      java.push({
        file: javaMatch[1],
        line: Number(javaMatch[2]),
        frame: line.trim(),
        source: "Java",
      });
      continue;
    }
    const nodeMatch = line.match(NODE_FRAME_PATTERN);
    if (nodeMatch) {
      nodeFrames.push({
        file: nodeMatch[1],
        line: Number(nodeMatch[2]),
        frame: line.trim(),
        source: "Node.js",
      });
    }
  }
  const pythonApplicationFrame = [...python].reverse().find(({ file }) =>
    !/(?:\/site-packages\/|\/dist-packages\/|\/lib\/python\d*(?:\.\d+)?\/)/i.test(file),
  );
  const javaApplicationFrame = java.find(({ file }) =>
    !/^(?:java|javax|jdk|sun|com\.sun)\./i.test(file),
  );
  const nodeApplicationFrame = nodeFrames.find(({ file }) =>
    !/^(?:node:|internal\/)/i.test(file) && !/\/node_modules\//i.test(file),
  );
  return pythonApplicationFrame || python.at(-1) ||
    javaApplicationFrame || java[0] ||
  nodeApplicationFrame || nodeFrames[0] ||
    null;
}

export function parseLogInput(rawLog) {
  const text = String(rawLog || "").slice(0, 64 * 1024);
  const jsonFields = parseJsonRecords(text).flatMap((record) => collectJsonFields(record));
  const lines = text.split(/\r?\n/);
  const searchableText = [
    text,
    ...jsonFields.map(({ value }) => value),
  ].join("\n");
  const explicitException = jsonFields.find(({ key }) =>
    ["exception", "exceptiontype", "exception_type", "errorname"].includes(key),
  )?.value;
  const exceptionName =
    explicitException?.match(EXCEPTION_PATTERN)?.[0] ||
    searchableText.match(EXCEPTION_PATTERN)?.[0] ||
    null;
  const jsonFile = jsonFields.find(({ key }) =>
    ["file", "filename", "filepath", "path"].includes(key),
  )?.value;
  const jsonLine = jsonFields.find(({ key }) =>
    ["line", "lineno", "line_number"].includes(key),
  )?.value;
  const stackLines = [
    ...lines,
    ...jsonFields.flatMap(({ value }) => value.split(/\r?\n/)),
  ];
  const rootLocation = stackFrames(stackLines) || (
    jsonFile && /^\d+$/.test(jsonLine || "")
      ? { file: jsonFile, line: Number(jsonLine), frame: "JSON log location", source: "JSON" }
      : null
  );
  const errorPatterns = [
    ...new Set([
      ...(searchableText.match(ERROR_PATTERN) || []),
      ...(searchableText.match(ERROR_PHRASE_PATTERN) || []),
    ]),
  ].slice(0, 10);
  const timestamp =
    timestampFromJson(jsonFields) ||
    searchableText.match(TIMESTAMP_PATTERN)?.[0] ||
    ALTERNATE_TIMESTAMP_PATTERNS
      .map((pattern) => searchableText.match(pattern)?.[0])
      .find(Boolean) ||
    null;
  const rawLogLevel =
    logLevelFromJson(jsonFields) ||
    searchableText.match(CONTEXTUAL_LOG_LEVEL_PATTERN)?.slice(1).find(Boolean) ||
    searchableText.match(LOG_LEVEL_PATTERN)?.[1];
  const logLevel = normalizeLogLevel(rawLogLevel) || "UNKNOWN";

  return {
    timestamp,
    logLevel,
    exceptionName,
    rootLocation,
    errorPatterns,
    searchTerms: [...new Set([exceptionName, ...errorPatterns].filter(Boolean))].slice(0, 10),
  };
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, "\\$&");
}

function rankRows(rows, fields, terms) {
  return rows
    .map((row) => {
      const corpus = fields.map((field) => row[field] || "").join(" ").toLowerCase();
      const matches = terms.filter((term) => corpus.includes(term.toLowerCase()));
      return { ...row, matchScore: matches.length, matchedTerms: matches };
    })
    .sort((left, right) => right.matchScore - left.matchScore || right.id - left.id)
    .slice(0, 5);
}

function findMatches(db, table, fields, terms, extraCondition = "") {
  if (!terms.length) return [];
  const fieldConditions = terms
    .map(() => `(${fields.map((field) => `${field} LIKE ? ESCAPE '\\'`).join(" OR ")})`)
    .join(" OR ");
  const rows = db.prepare(`
    SELECT * FROM ${table}
    WHERE (${fieldConditions}) ${extraCondition}
    ORDER BY id DESC
    LIMIT 50
  `).all(...terms.flatMap((term) => fields.map(() => `%${escapeLike(term)}%`)));
  return rankRows(rows, fields, terms);
}

export function searchLogKnowledge(db, searchTerms) {
  const terms = [...new Set(searchTerms)]
    .filter((term) => typeof term === "string" && term.trim().length >= 3)
    .slice(0, 10);
  const incidents = findMatches(
    db,
    "incidents",
    ["title", "category", "description", "investigation_notes", "root_cause", "resolution", "workaround"],
    terms,
  );
  const resolutions = findMatches(
    db,
    "resolutions",
    ["title", "root_cause", "resolution_steps", "workaround", "lessons_learned"],
    terms,
    "AND review_status = 'Published'",
  );
  return { incidents, resolutions };
}
