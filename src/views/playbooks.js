import {
  csrfInput,
  detailList,
  emptyState,
  escapeHtml,
  notice,
  page,
} from "./html.js";
import { playbookCard } from "./components.js";
import { paginationNavigation, sortingForm } from "./pagination.js";

export function playbookListPage(user, rows, pagination) {
  const sortOptions = [
    ["created_at", "Created"],
    ["updated_at", "Last updated"],
    ["title", "Title"],
    ["category", "Category"],
  ];
  const content = `<section class="panel"><div class="section-heading">${user.role === "L3" ? '<a class="button" href="/playbooks/new">Create playbook</a>' : "<span></span>"}</div>${sortingForm("/playbooks", pagination, {}, sortOptions)}</section>${rows.length ? `<div class="record-list">${rows.map(playbookCard).join("")}</div>` : emptyState("No playbooks have been documented.")}${paginationNavigation("/playbooks", pagination)}`;
  return page(user, "Investigation playbooks", content);
}

export function playbookDetailPage(user, playbook, feedbackReceived = false) {
  const feedbackNotice = feedbackReceived
    ? notice("Thank you for your feedback")
    : "";
  const feedbackCard = `<section class="panel playbook-feedback"><h2>Was this playbook helpful for your investigation?</h2><p class="feedback-counts"><span>👍 Helpful: <strong>${playbook.upvotes}</strong></span><span>👎 Needs Improvement: <strong>${playbook.downvotes}</strong></span></p><form method="post" action="/playbooks/${playbook.id}/feedback">${csrfInput({ csrfToken: user.csrfToken })}<div class="feedback-actions"><button class="button" type="submit" name="vote" value="upvote">👍 Helpful</button><button class="button secondary" type="submit" name="vote" value="downvote">👎 Needs Improvement</button></div></form></section>`;
  const content = `${feedbackNotice}<div class="section-heading"><span class="tag">${escapeHtml(playbook.category)}</span>${user.role === "L3" ? `<a class="button secondary" href="/playbooks/${playbook.id}/edit">Edit playbook</a>` : ""}</div>${detailList([["Investigation steps", playbook.investigation_steps], ["Common root causes", playbook.common_root_causes], ["Escalation guidance", playbook.escalation_guidance], ["Documented by", playbook.author], ["Last updated", playbook.updated_at]])}${feedbackCard}`;
  return page(user, playbook.title, content);
}

export function missingPlaybookPage(user) {
  return page(user, "Playbook not found", notice("The requested playbook does not exist.", "error"));
}

export function invalidPlaybookPage(user, errors, playbookId, form = "") {
  const returnPath = playbookId ? `/playbooks/${playbookId}/edit` : "/playbooks/new";
  return page(
    user,
    "Check playbook details",
    `${notice(errors.join(" "), "error")}${form || `<p><a href="${returnPath}">Return to the playbook form</a></p>`}`,
  );
}

export function playbookFeedbackErrorPage(user, playbookId, message) {
  return page(
    user,
    "Unable to record playbook feedback",
    `${notice(message, "error")}<p><a href="/playbooks/${playbookId}">Return to the playbook</a></p>`,
  );
}
