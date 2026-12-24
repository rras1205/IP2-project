import { csrfInput, notice, page } from "./html.js";

export function loginPage(session, showError) {
  return page(
    null,
    "Sign in",
    `<section class="panel auth-panel"><p>Sign in to search, document and reuse simulated incident investigation knowledge.</p>${showError ? notice("Username or password is incorrect.", "error") : ""}<form method="post" action="/login">${csrfInput(session)}<label>Username<input name="username" autocomplete="username" maxlength="80" required autofocus></label><label>Password<input type="password" name="password" autocomplete="current-password" maxlength="256" required></label><button class="button full-width" type="submit">Sign in</button></form><p class="muted small">Local demonstration uses simulated project data.</p></section>`,
  );
}
