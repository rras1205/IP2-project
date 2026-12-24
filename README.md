# IRIS

IRIS (Incident Resolution and Intelligence System) is a local web application for
capturing and reusing simulated application-support investigation knowledge.

## Requirements

- Node.js 22.13 or later (uses the built-in `node:sqlite` module)
- No external packages or database server are required

## Run locally

```sh
npm start
```

Open <http://localhost:3000>. The SQLite database is created at `data/iris.db`
on first start. The application binds to `127.0.0.1` by default.

Set `PORT`, `HOST`, or `IRIS_DB` to change the port, bind address, or database
file. Set `NODE_ENV=production` when running behind HTTPS to enable the Secure
session-cookie attribute. Use only simulated data in this project build.

## Demo accounts

All demo accounts use `IrisDemo!2026` unless `IRIS_DEMO_PASSWORD` is set before
the database is first created:

| Username | Role | Capabilities |
| --- | --- | --- |
| `l2.engineer` | L2 Support Engineer | Search and view knowledge; create and update incidents and resolutions |
| `l3.engineer` | L3 Support Engineer | L2 capabilities; create and update playbooks |
| `support.manager` | Support Manager | View knowledge, analytics dashboard and management reports |

These are development-only credentials. Change them before any non-local use.
Demo accounts and example records are seeded only when the database is empty.

## Implemented modules

- Login/logout with SQLite-backed sessions, password hashing, CSRF protection
  and persistent sliding-window sign-in throttling
- Role-based access for L2, L3 and Support Manager
- Incident repository with categories, severity, status, investigation notes,
  root cause, resolution, workaround, lessons learned, engineer assignment,
  workload filters, major-incident flags and parent/duplicate relationships
- Resolving a major incident atomically resolves its linked children and copies
  the parent resolution steps to them
- L2-to-L3 escalation handshake with reason/attempt history, optional specialist
  targeting, L3 acceptance, and feedback-required rejection back to L2
- Incident discussion threads for investigation updates, shift handovers and
  escalation notes, with chronological author-attributed activity
- Contextual playbook recommendations on incident details, with persistent
  links and inline investigation steps, root causes and escalation guidance
- Playbook repository with investigation steps, common root causes and escalation
  guidance, plus helpfulness feedback counters
- Resolution repository, optionally linked to an incident
- Resolution publishing lifecycle: L2 submissions enter review, L3s and Managers
  can publish or return them as drafts, and only published solutions appear in
  knowledge search and linked incident cards
- FTS5 full-text search across incidents, resolutions and playbooks, ranked with
  BM25; migration backfills existing records and triggers keep indexes in sync
- Similar incident references use FTS5 BM25 with stop-word filtering, weighted
  title/root-cause/description fields and a relevance threshold
- Incident workload views use `?assignment=mine`, `?assignment=unassigned`,
  `?assignment=open` or `?assignment=all`; L3 engineers also get
  `?assignment=pending` for targeted or unassigned escalation requests
- Incident, resolution and playbook lists support `?page=1&limit=20` and
  allowlisted column sorting such as `?sort=created_at&order=desc` (page size
  is capped at 100)
- Manager analytics dashboard with locally served Chart.js trend, category,
  root-cause and escalation charts; manager-only incident, escalation and
  recurring-root-cause CSV exports; printable executive management summary
- Responsive server-rendered interface with simulated starter records

Similar-incident matching is a simple, explainable category/keyword comparison;
it is not machine learning or automated root-cause detection. IRIS complements
ticketing systems and does not create or manage operational tickets.

## Source layout

- `src/server.js` creates the native `node:http` server and request error boundary.
- `src/routes.js` dispatches method and path matches to controllers.
- `src/controllers/` contains auth, incident, playbook, resolution, search and
  analytics request handlers.
- `src/middleware/` contains session/role checks, CSRF validation and form
  parsing/validation.
- `src/validator.js` provides reusable, dependency-free form rules and
  sanitizers.
- `src/views/` contains HTML layout, form and page templates.
- `public/vendor/chart.umd.min.js` is the locally served Chart.js 4.5.1 bundle;
  its license is included alongside the asset.
- `src/views/reports.js` renders the printable management summary; report CSV
  generation and aggregation are handled by `src/controllers/analytics.js`.
- `src/services/pagination.js` provides bounded pagination and allowlisted
  sorting for repository lists.
- `src/services/incident-filters.js` builds the allowlisted assignment filters
  used by incident list and FTS pagination queries.
- `src/services/incident-notes.js` defines the supported incident note types.
- `src/db.js` owns the SQLite schema, incident-assignment, escalation-status,
  parent-child incident, resolution-review and playbook-feedback migrations,
  FTS5 triggers and sample-data initialization.
- `src/services/knowledge.js` contains shared search and similar-incident logic.

## Tests

```sh
npm test
```

The test suite uses Node's built-in test runner and an in-memory SQLite database.

## Current implementation choices

The IP1 proposal considered PHP/Laravel/MySQL, but this repository was empty and
the available development environment provides Node.js and SQLite rather than
PHP, Composer or MySQL. This implementation therefore uses Node's built-in HTTP
server and SQLite module, with no downloaded runtime dependencies. Update the
final report to describe this implemented stack and its architecture rather
than presenting the IP1 proposal as the implementation.
