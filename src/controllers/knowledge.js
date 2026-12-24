import { searchResults } from "../services/knowledge.js";
import { searchPage } from "../views/search.js";
import { sendHtml } from "../views/html.js";

export function search(context) {
  const results = searchResults(context.db, context.url.searchParams.get("q") || "");
  if (context.user.role === "L1") results.incidents = [];
  sendHtml(context.response, 200, searchPage(context.user, results));
}
