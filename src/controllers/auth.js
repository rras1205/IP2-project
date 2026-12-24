import { verifyPassword } from "../security.js";
import { rejectInvalidCsrf, validCsrfToken } from "../middleware/csrf.js";
import { readForm } from "../middleware/forms.js";
import { loginPage } from "../views/auth.js";
import { redirect, sendError, sendHtml } from "../views/html.js";

const dummyHash = `${"AAAAAAAAAAAAAAAAAAAAAA"}${"."}${"0".repeat(128)}`;

export function showLogin(context) {
  if (context.user) {
    redirect(
      context.response,
      context.user.role === "Manager" ? "/dashboard" : "/incidents",
    );
    return;
  }
  sendHtml(
    context.response,
    200,
    loginPage(context.session, context.url.searchParams.has("error")),
  );
}

export async function login(context) {
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }

  const ip = context.request.socket.remoteAddress || "unknown";
  if (context.loginThrottle.isLimited(ip)) {
    const error = new Error("Too many sign-in attempts. Wait one minute and try again.");
    error.status = 429;
    sendError(context.response, error);
    return;
  }

  const username =
    typeof form.username === "string" ? form.username.trim().slice(0, 80) : "";
  const password =
    typeof form.password === "string" ? form.password.slice(0, 256) : "";
  const record = context.db
    .prepare(
      "SELECT id, username, display_name, role, password_hash FROM users WHERE username = ?",
    )
    .get(username);
  const valid = verifyPassword(password, record?.password_hash || dummyHash);
  if (!record || !valid) {
    context.loginThrottle.failed(ip);
    redirect(context.response, "/login?error=1");
    return;
  }

  context.loginThrottle.succeeded(ip);
  context.sessionManager.authenticate(
    context.response,
    context.sessionId,
    {
      id: record.id,
      username: record.username,
      display_name: record.display_name,
      role: record.role,
    },
    context.secureCookies,
  );
  redirect(
    context.response,
    record.role === "Manager" ? "/dashboard" : "/incidents",
  );
}

export async function logout(context) {
  const form = await readForm(context.request);
  if (!validCsrfToken(form, context.session)) {
    rejectInvalidCsrf(context.response);
    return;
  }
  context.sessionManager.destroy(
    context.response,
    context.sessionId,
    context.secureCookies,
  );
  redirect(context.response, "/login");
}
