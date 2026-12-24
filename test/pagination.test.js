import assert from "node:assert/strict";
import { test } from "node:test";
import {
  orderByClause,
  paginationForTotal,
  readPagination,
} from "../src/services/pagination.js";

const SORT_COLUMNS = Object.freeze({
  created_at: "created_at",
  title: "title",
});

test("pagination validates page size, sort columns, and direction", () => {
  const pagination = readPagination(
    new URLSearchParams(
      "page=3&limit=1000&sort=title%20DESC%3B%20DROP%20TABLE%20incidents&order=asc%3B--",
    ),
    SORT_COLUMNS,
    "created_at",
  );

  assert.deepEqual(pagination, {
    page: 3,
    limit: 100,
    sort: "created_at",
    order: "desc",
  });
  assert.equal(orderByClause(pagination, SORT_COLUMNS, "created_at"), "created_at DESC");
});

test("pagination clamps page to available results and calculates offset", () => {
  const pagination = paginationForTotal(
    { page: 4, limit: 2, sort: "title", order: "asc" },
    5,
  );

  assert.deepEqual(pagination, {
    page: 3,
    limit: 2,
    sort: "title",
    order: "asc",
    offset: 4,
    total: 5,
    totalPages: 3,
    hasPrevious: true,
    hasNext: false,
  });
});
