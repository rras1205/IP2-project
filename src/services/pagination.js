const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function parsePositiveInteger(value, fallback) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function readPagination(searchParams, sortColumns, defaultSort, defaultOrder = "desc") {
  const limit = Math.min(
    parsePositiveInteger(searchParams.get("limit"), DEFAULT_PAGE_SIZE),
    MAX_PAGE_SIZE,
  );
  const maxPage = Math.floor(Number.MAX_SAFE_INTEGER / limit);
  const page = Math.min(
    parsePositiveInteger(searchParams.get("page"), 1),
    maxPage,
  );
  const requestedSort = searchParams.get("sort");
  const sort = Object.hasOwn(sortColumns, requestedSort)
    ? requestedSort
    : defaultSort;
  const requestedOrder = (searchParams.get("order") || "").toLowerCase();
  const order = ["asc", "desc"].includes(requestedOrder)
    ? requestedOrder
    : defaultOrder;

  return { page, limit, sort, order };
}

export function paginationForTotal(options, total) {
  const totalItems = Number(total);
  const totalPages = Math.max(1, Math.ceil(totalItems / options.limit));
  const page = Math.min(options.page, totalPages);
  return {
    ...options,
    page,
    offset: (page - 1) * options.limit,
    total: totalItems,
    totalPages,
    hasPrevious: page > 1,
    hasNext: page < totalPages,
  };
}

export function orderByClause(options, sortColumns, defaultSort) {
  const sort = Object.hasOwn(sortColumns, options.sort)
    ? options.sort
    : defaultSort;
  const column = sortColumns[sort];
  const direction = options.order === "asc" ? "ASC" : "DESC";
  return `${column} ${direction}`;
}
