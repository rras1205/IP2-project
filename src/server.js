import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { openDatabase } from "./db.js";
import { createLoginThrottle, createSessionManager } from "./middleware/authentication.js";
import { createRouter } from "./routes.js";
import { sendError } from "./views/html.js";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, "../public");
const ASSETS = {
  style: {
    body: await readFile(join(PUBLIC, "style.css")),
    contentType: "text/css; charset=utf-8",
  },
  chart: {
    body: await readFile(join(PUBLIC, "vendor/chart.umd.min.js")),
    contentType: "text/javascript; charset=utf-8",
  },
  dashboard: {
    body: await readFile(join(PUBLIC, "dashboard.js")),
    contentType: "text/javascript; charset=utf-8",
  },
  reports: {
    body: await readFile(join(PUBLIC, "reports.js")),
    contentType: "text/javascript; charset=utf-8",
  },
  supportCallTriage: {
    body: await readFile(join(PUBLIC, "support-call-triage.js")),
    contentType: "text/javascript; charset=utf-8",
  },
};

export function createIrisServer({
  db = openDatabase(),
  secureCookies = process.env.NODE_ENV === "production",
} = {}) {
  const dispatch = createRouter({
    db,
    secureCookies,
    assets: ASSETS,
    sessionManager: createSessionManager(db),
    loginThrottle: createLoginThrottle(db),
  });
  const server = createServer((request, response) => {
    Promise.resolve(dispatch(request, response)).catch((error) => {
      if (!response.headersSent) {
        sendError(response, error);
      } else {
        console.error("IRIS response failed:", error);
        response.destroy(error);
      }
    });
  });

  return { db, server };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server } = createIrisServer();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "127.0.0.1";
  server.listen(port, host, () => {
    console.log(`IRIS is available at http://${host}:${port}`);
  });
}
