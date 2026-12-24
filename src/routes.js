import * as analytics from "./controllers/analytics.js";
import * as auth from "./controllers/auth.js";
import * as incidents from "./controllers/incidents.js";
import * as knowledge from "./controllers/knowledge.js";
import * as logAnalyzer from "./controllers/log-analyzer.js";
import * as playbooks from "./controllers/playbooks.js";
import * as resolutions from "./controllers/resolutions.js";
import * as supportCallTriage from "./controllers/support-call-triage.js";
import { requireAuthenticated } from "./middleware/authentication.js";
import {
  notice,
  page,
  redirect,
  send,
  sendHtml,
} from "./views/html.js";

const routeMap = [
  { method: "GET", pattern: /^\/style\.css$/, public: true, asset: "style" },
  { method: "GET", pattern: /^\/vendor\/chart\.umd\.min\.js$/, public: true, asset: "chart" },
  { method: "GET", pattern: /^\/dashboard\.js$/, public: true, asset: "dashboard" },
  { method: "GET", pattern: /^\/reports\.js$/, public: true, asset: "reports" },
  { method: "GET", pattern: /^\/support-call-triage\.js$/, public: true, asset: "supportCallTriage" },
  { method: "GET", pattern: /^\/login$/, public: true, createSession: true, handler: auth.showLogin },
  { method: "POST", pattern: /^\/login$/, public: true, handler: auth.login },
  { method: "POST", pattern: /^\/logout$/, handler: auth.logout },
  { method: "GET", pattern: /^\/$/, handler: (context) => redirect(context.response, context.user.role === "Manager" ? "/dashboard" : "/incidents") },
  { method: "GET", pattern: /^\/dashboard$/, handler: analytics.dashboard },
  { method: "GET", pattern: /^\/reports\/incidents\.csv$/, handler: analytics.incidentReport },
  { method: "GET", pattern: /^\/reports\/escalations\.csv$/, handler: analytics.escalationReport },
  { method: "GET", pattern: /^\/reports\/root-causes\.csv$/, handler: analytics.rootCauseReportCsv },
  { method: "GET", pattern: /^\/reports\/summary$/, handler: analytics.managementSummary },
  { method: "GET", pattern: /^\/search$/, handler: knowledge.search },
  { method: "GET", pattern: /^\/triage\/call$/, handler: supportCallTriage.show },
  { method: "POST", pattern: /^\/triage\/call$/, handler: supportCallTriage.analyze },
  { method: "GET", pattern: /^\/tools\/log-analyzer$/, handler: logAnalyzer.show },
  { method: "POST", pattern: /^\/tools\/log-analyzer$/, handler: logAnalyzer.analyze },
  { method: "GET", pattern: /^\/incidents$/, handler: incidents.list },
  { method: "GET", pattern: /^\/incidents\/new$/, handler: incidents.newForm },
  { method: "GET", pattern: /^\/incidents\/(?<id>\d+)(?:\/(?<action>edit|update))?$/, handler: incidents.detail },
  { method: "POST", pattern: /^\/incidents$/, handler: incidents.create },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/notes$/, handler: incidents.addNote },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/assign$/, handler: incidents.assign },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/major$/, handler: incidents.markMajorIncident },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/parent$/, handler: incidents.linkParentIncident },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/playbooks\/(?<playbookId>\d+)$/, handler: incidents.linkPlaybook },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/escalate$/, handler: incidents.requestEscalation },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/escalate-l2$/, handler: incidents.escalateToL2 },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/escalation\/accept$/, handler: incidents.acceptEscalation },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/escalation\/reject$/, handler: incidents.rejectEscalation },
  { method: "POST", pattern: /^\/incidents\/(?<id>\d+)\/update$/, handler: incidents.update },
  { method: "GET", pattern: /^\/playbooks$/, handler: playbooks.list },
  { method: "GET", pattern: /^\/playbooks\/new$/, handler: playbooks.newForm },
  { method: "GET", pattern: /^\/playbooks\/(?<id>\d+)(?:\/(?<action>edit|update))?$/, handler: playbooks.detail },
  { method: "POST", pattern: /^\/playbooks$/, handler: playbooks.create },
  { method: "POST", pattern: /^\/playbooks\/(?<id>\d+)\/feedback$/, handler: playbooks.feedback },
  { method: "POST", pattern: /^\/playbooks\/(?<id>\d+)\/update$/, handler: playbooks.update },
  { method: "GET", pattern: /^\/resolutions$/, handler: resolutions.list },
  { method: "GET", pattern: /^\/resolutions\/new$/, handler: resolutions.newForm },
  { method: "GET", pattern: /^\/resolutions\/(?<id>\d+)(?:\/(?<action>edit|update))?$/, handler: resolutions.detail },
  { method: "POST", pattern: /^\/resolutions$/, handler: resolutions.create },
  { method: "POST", pattern: /^\/resolutions\/(?<id>\d+)\/update$/, handler: resolutions.update },
  { method: "POST", pattern: /^\/resolutions\/(?<id>\d+)\/review\/publish$/, handler: resolutions.approveAndPublish },
  { method: "POST", pattern: /^\/resolutions\/(?<id>\d+)\/review\/revision$/, handler: resolutions.requestRevision },
];

function routeMatch(route, pathname) {
  return route.pattern.exec(pathname);
}

function methodNotAllowed(context, routes) {
  const methods = [...new Set(routes.map((route) => route.method))].join(", ");
  context.response.setHeader("Allow", methods);
  sendHtml(
    context.response,
    405,
    page(
      context.user,
      "Method not allowed",
      notice("This request method is not supported.", "error"),
    ),
  );
}

function notFound(context) {
  sendHtml(
    context.response,
    404,
    page(
      context.user,
      "Page not found",
      `${notice("The page you requested could not be found.", "error")}<p><a class="button" href="/">Return to IRIS</a></p>`,
    ),
  );
}

export function createRouter({ db, secureCookies, assets, sessionManager, loginThrottle }) {
  return async function dispatch(request, response) {
    const url = new URL(request.url, "http://localhost");
    const pathname = url.pathname;
    const matchingRoutes = routeMap.filter((route) => routeMatch(route, pathname));
    const route = matchingRoutes.find((candidate) => candidate.method === request.method);
    const publicRoute = (route || matchingRoutes[0])?.public === true;
    const sessionInfo = sessionManager.get(
      request,
      response,
      route?.createSession === true,
      secureCookies,
    );
    const context = {
      request,
      response,
      url,
      db,
      secureCookies,
      sessionManager,
      loginThrottle,
      sessionId: sessionInfo.id,
      session: sessionInfo.session,
      user: sessionInfo.session?.user
        ? {
            ...sessionInfo.session.user,
            csrfToken: sessionInfo.session.csrfToken,
          }
        : null,
      params: route ? routeMatch(route, pathname)?.groups || {} : {},
    };

    if (!publicRoute && !requireAuthenticated(context)) return;
    if (!route) {
      if (matchingRoutes.length) {
        methodNotAllowed(context, matchingRoutes);
      } else {
        notFound(context);
      }
      return;
    }

    if (route.asset) {
      const asset = assets[route.asset];
      send(response, 200, asset.body, asset.contentType);
      return;
    }
    await route.handler(context);
  };
}
