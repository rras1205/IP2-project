import {
  csrfInput,
  detailList,
  emptyState,
  escapeHtml,
  notice,
  page,
} from "./html.js";
import { resolutionCard } from "./components.js";
import { paginationNavigation, sortingForm } from "./pagination.js";

function resolutionFilterTabs(user, activeFilter) {
  const filters = [["published", "Published"]];
  if (user.role === "L2") filters.push(["mine", "My Submissions"]);
  if (["L3", "Manager"].includes(user.role)) {
    filters.push(
      ["awaiting", "Awaiting Review"],
      ["drafts", "Drafts"],
      ["archived", "Archived"],
    );
  }
  return `<nav class="filter-tabs" aria-label="Resolution review filters">${filters
    .map(([value, label]) => {
      const active = activeFilter === value;
      return `<a class="filter-tab${active ? " active" : ""}" href="/resolutions?review=${value}"${active ? ' aria-current="page"' : ""}>${label}</a>`;
    })
    .join("")}</nav>`;
}

export function resolutionListPage(user, rows, pagination, activeFilter) {
  const sortOptions = [
    ["created_at", "Created"],
    ["updated_at", "Last updated"],
    ["title", "Title"],
    ["root_cause", "Root cause"],
  ];
  const filters = activeFilter === "published" ? {} : { review: activeFilter };
  const content = `<section class="panel">${resolutionFilterTabs(user, activeFilter)}<div class="section-heading">${["L2", "L3"].includes(user.role) ? '<a class="button" href="/resolutions/new">Document resolution</a>' : "<span></span>"}</div>${sortingForm("/resolutions", pagination, filters, sortOptions)}</section>${rows.length ? `<div class="record-list">${rows.map((resolution) => resolutionCard(resolution, { customerFacing: user.role === "L1" })).join("")}</div>` : emptyState(activeFilter === "awaiting" ? "No resolutions are awaiting review." : activeFilter === "mine" ? "You have no drafts or resolutions awaiting review." : activeFilter === "drafts" ? "No resolution drafts need attention." : activeFilter === "archived" ? "No resolutions have been archived." : "No published resolutions have been documented.")}${paginationNavigation("/resolutions", pagination, filters)}`;
  return page(user, "Resolution repository", content);
}

export function resolutionDetailPage(user, resolution) {
  if (user.role === "L1") {
    const guidance = resolution.workaround || "No customer-ready guidance is documented yet. Search another published resolution or playbook, or escalate to L2.";
    const content = `<div class="record-meta"><span class="tag verified-solution">Verified Solution</span></div><section class="panel customer-guidance"><h2>Customer Script / Recommended Advice</h2><p>${escapeHtml(guidance).replace(/\n/g, "<br>")}</p></section><p class="muted">Published customer-support guidance · Updated ${escapeHtml(resolution.updated_at)}</p>`;
    return page(user, resolution.title, content);
  }
  const canReview =
    ["L3", "Manager"].includes(user.role) &&
    resolution.review_status === "Under Review";
  const reviewActions = canReview
    ? `<section class="panel review-actions"><h2>Quality review</h2><p>Approve this resolution for the published knowledge base or return it as a draft for revision.</p><div class="form-actions"><form method="post" action="/resolutions/${resolution.id}/review/publish">${csrfInput({ csrfToken: user.csrfToken })}<button class="button" type="submit">Approve &amp; Publish</button></form><form method="post" action="/resolutions/${resolution.id}/review/revision">${csrfInput({ csrfToken: user.csrfToken })}<button class="button secondary" type="submit">Request Revision</button></form></div></section>`
    : "";
  const statusBadge =
    resolution.review_status === "Published"
      ? '<span class="tag verified-solution">Verified Solution</span>'
      : `<span class="tag">${escapeHtml(resolution.review_status)}</span>`;
  const customerAdvicePanel = resolution.workaround
    ? `<section class="panel customer-guidance"><h2>Customer Script / Recommended Advice</h2><p>${escapeHtml(resolution.workaround).replace(/\n/g, "<br>")}</p></section>`
    : "";
  const content = `<div class="section-heading"><div class="record-meta">${statusBadge}</div>${resolution.incident_id ? `<a class="button secondary" href="/incidents/${resolution.incident_id}">View linked incident #${resolution.incident_id}</a>` : "<span></span>"}${["L2", "L3"].includes(user.role) ? `<a class="button secondary" href="/resolutions/${resolution.id}/edit">Edit resolution</a>` : ""}</div>${reviewActions}${customerAdvicePanel}${detailList([["Root cause", resolution.root_cause], ["Resolution steps", resolution.resolution_steps], ["Workaround / customer advice", resolution.workaround], ["Lessons learned", resolution.lessons_learned], ["Documented by", resolution.author], ["Created", resolution.created_at], ["Last updated", resolution.updated_at]])}`;
  return page(user, resolution.title, content);
}

export function missingResolutionPage(user) {
  return page(user, "Resolution not found", notice("The requested resolution does not exist.", "error"));
}

export function invalidResolutionPage(user, message, form = "") {
  return page(
    user,
    "Check resolution details",
    `${notice(message, "error")}${form || '<p><a href="/resolutions/new">Return to the resolution form</a></p>'}`,
  );
}

export function resolutionWorkflowErrorPage(user, resolutionId, message) {
  return page(
    user,
    "Resolution review could not be completed",
    `${notice(message, "error")}<p><a href="/resolutions/${resolutionId}">Return to the resolution</a></p>`,
  );
}
