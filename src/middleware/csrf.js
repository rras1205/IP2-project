import { timingSafeEqual } from "node:crypto";
import { notice, page, sendHtml } from "../views/html.js";

export function validCsrfToken(form, session) {
  const supplied = Buffer.from(form._csrf || "");
  const expected = Buffer.from(session?.csrfToken || "");
  return (
    supplied.length === expected.length &&
    supplied.length > 0 &&
    timingSafeEqual(supplied, expected)
  );
}

export function rejectInvalidCsrf(response) {
  sendHtml(
    response,
    403,
    page(
      null,
      "Form expired",
      `${notice("This form could not be verified. Reload the page and try again.", "error")}<p><a class="button" href="/login">Continue</a></p>`,
    ),
  );
}
