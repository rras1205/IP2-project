import { newCsrfToken, newSessionId } from "../security.js";
import { notice, page, redirect, sendHtml } from "../views/html.js";

const SESSION_TTL_MS = 30 * 60 * 1000;

function sessionCookie(response, id, secure) {
  response.setHeader(
    "Set-Cookie",
    `iris_session=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secure ? "; Secure" : ""}`,
  );
}

export function createSessionManager(db, { ttlMs = SESSION_TTL_MS, now = Date.now } = {}) {
  function get(request, response, create = false, secureCookies = false) {
    const nowMs = now();
    const nowIso = new Date(nowMs).toISOString();
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(nowIso);

    const cookieHeader = request.headers.cookie || "";
    const cookie = cookieHeader
      .split(";")
      .map((item) => item.trim())
      .find((item) => item.startsWith("iris_session="));
    const id = cookie ? cookie.slice("iris_session=".length) : "";
    if (id && /^[a-f0-9]{64}$/.test(id)) {
      const existing = db
        .prepare(`
          SELECT s.session_id, s.csrf_token, u.id AS user_id, u.username,
            u.display_name, u.role
          FROM sessions s
          LEFT JOIN users u ON u.id = s.user_id
          WHERE s.session_id = ? AND s.expires_at > ?
        `)
        .get(id, nowIso);
      if (existing) {
        const expiresAt = new Date(nowMs + ttlMs).toISOString();
        db.prepare(
          "UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE session_id = ?",
        ).run(nowIso, expiresAt, id);
        sessionCookie(response, id, secureCookies);
        return {
          id,
          session: {
            user: existing.user_id
              ? {
                  id: existing.user_id,
                  username: existing.username,
                  display_name: existing.display_name,
                  role: existing.role,
                }
              : null,
            csrfToken: existing.csrf_token,
            expiresAt,
          },
        };
      }
    }

    if (cookie) clearSessionCookie(response, secureCookies);
    if (!create) return { id: "", session: null };

    return insertSession(db, response, null, null, secureCookies, nowMs, ttlMs);
  }

  function authenticate(response, previousId, user, secureCookies) {
    const nowMs = now();
    const nowIso = new Date(nowMs).toISOString();
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(nowIso);
    if (previousId) {
      db.prepare("DELETE FROM sessions WHERE session_id = ?").run(previousId);
    }
    return insertSession(db, response, user.id, user, secureCookies, nowMs, ttlMs);
  }

  function destroy(response, id, secureCookies) {
    if (id) db.prepare("DELETE FROM sessions WHERE session_id = ?").run(id);
    clearSessionCookie(response, secureCookies);
  }

  return { get, authenticate, destroy };
}

function insertSession(db, response, userId, user, secureCookies, nowMs, ttlMs) {
  const id = newSessionId();
  const csrfToken = newCsrfToken();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  db.prepare(`
    INSERT INTO sessions (session_id, user_id, csrf_token, created_at, last_seen_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, userId, csrfToken, createdAt, createdAt, expiresAt);
  sessionCookie(response, id, secureCookies);
  return {
    id,
    session: { user, csrfToken, expiresAt },
  };
}

function clearSessionCookie(response, secure) {
  response.setHeader(
    "Set-Cookie",
    `iris_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`,
  );
}

export function createLoginThrottle(
  db,
  { windowMs = 60_000, limit = 10, now = Date.now } = {},
) {
  function prune(nowMs) {
    const cutoff = new Date(nowMs - windowMs).toISOString();
    db.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?").run(cutoff);
    return cutoff;
  }

  return {
    isLimited(key) {
      const cutoff = prune(now());
      const result = db
        .prepare(
          "SELECT COUNT(*) AS count FROM login_attempts WHERE ip_address = ? AND attempted_at > ?",
        )
        .get(key, cutoff);
      return result.count >= limit;
    },
    failed(key) {
      const nowMs = now();
      prune(nowMs);
      db.prepare(
        "INSERT INTO login_attempts (ip_address, attempted_at) VALUES (?, ?)",
      ).run(key, new Date(nowMs).toISOString());
    },
    succeeded(key) {
      prune(now());
      db.prepare("DELETE FROM login_attempts WHERE ip_address = ?").run(key);
    },
  };
}

export function requireAuthenticated(context) {
  if (context.user) return true;
  redirect(context.response, "/login");
  return false;
}

export function requireRole(context, roles) {
  if (roles.includes(context.user.role)) return true;
  sendHtml(
    context.response,
    403,
    page(
      context.user,
      "Access denied",
      `${notice("Your role does not have permission to perform this action.", "error")}<p><a class="button" href="/">Return to IRIS</a></p>`,
    ),
  );
  return false;
}
