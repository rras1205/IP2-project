import { escapeHtml } from "./html.js";

export function sortingForm(path, pagination, filters, sortOptions) {
  const hiddenFilters = Object.entries(filters)
    .filter(([, value]) => value !== "")
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    )
    .join("");
  const sortChoices = sortOptions
    .map(
      ([value, label]) =>
        `<option value="${escapeHtml(value)}"${pagination.sort === value ? " selected" : ""}>${escapeHtml(label)}</option>`,
    )
    .join("");
  const pageSizes = [...new Set([10, 20, 50, 100, pagination.limit])]
    .sort((left, right) => left - right)
    .map(
      (limit) =>
        `<option value="${limit}"${pagination.limit === limit ? " selected" : ""}>${limit}</option>`,
    )
    .join("");

  return `<form method="get" action="${escapeHtml(path)}" class="list-controls">${hiddenFilters}<label>Sort by<select name="sort">${sortChoices}</select></label><label>Order<select name="order"><option value="desc"${pagination.order === "desc" ? " selected" : ""}>Descending</option><option value="asc"${pagination.order === "asc" ? " selected" : ""}>Ascending</option></select></label><label>Per page<select name="limit">${pageSizes}</select></label><button class="button secondary" type="submit">Apply</button></form>`;
}

export function paginationNavigation(path, pagination, filters = {}) {
  const linkTo = (page) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(filters)) {
      if (value !== "") params.set(name, value);
    }
    params.set("page", String(page));
    params.set("limit", String(pagination.limit));
    params.set("sort", pagination.sort);
    params.set("order", pagination.order);
    return `${path}?${params.toString()}`;
  };
  const previous = pagination.hasPrevious
    ? `<a class="page-link" href="${escapeHtml(linkTo(pagination.page - 1))}" rel="prev">Previous</a>`
    : '<span class="page-link disabled" aria-disabled="true">Previous</span>';
  const next = pagination.hasNext
    ? `<a class="page-link" href="${escapeHtml(linkTo(pagination.page + 1))}" rel="next">Next</a>`
    : '<span class="page-link disabled" aria-disabled="true">Next</span>';

  return `<nav class="pagination" aria-label="Pagination"><span>Page ${pagination.page} of ${pagination.totalPages} · ${pagination.total} records</span><div class="pagination-links">${previous}${next}</div></nav>`;
}
