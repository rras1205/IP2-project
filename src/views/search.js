import { emptyState, escapeHtml, page } from "./html.js";
import { incidentCard, playbookCard, resolutionCard } from "./components.js";

export function searchPage(user, result) {
  const customerFacing = user.role === "L1";
  const queryForm = `<section class="panel"><form method="get" action="/search" class="search-form"><label for="q">${customerFacing ? "Search published customer guidance and playbooks" : "Search incidents, resolutions and playbooks"}</label><div class="search-row"><input id="q" name="q" value="${escapeHtml(result.term)}" maxlength="120" placeholder="${customerFacing ? "Issue, symptom or banking category" : "Keywords, category or root cause"}"><button class="button" type="submit">Search</button></div></form></section>`;
  const incidentResults = !customerFacing
    ? `<section class="panel"><h2>Incidents (${result.incidents.length})</h2>${result.incidents.length ? `<div class="record-list">${result.incidents.map(incidentCard).join("")}</div>` : emptyState("No matching incidents.")}</section>`
    : "";
  const results = result.term
    ? `${incidentResults}
      <section class="panel"><h2>Resolutions (${result.resolutions.length})</h2>${result.resolutions.length ? `<div class="record-list">${result.resolutions.map((resolution) => resolutionCard(resolution, { customerFacing })).join("")}</div>` : emptyState("No matching resolutions.")}</section>
      <section class="panel"><h2>Playbooks (${result.playbooks.length})</h2>${result.playbooks.length ? `<div class="record-list">${result.playbooks.map(playbookCard).join("")}</div>` : emptyState("No matching playbooks.")}</section>`
    : '<p class="muted">Enter a search term to find documented support knowledge.</p>';
  return page(user, "Knowledge search", `${queryForm}${results}`);
}
