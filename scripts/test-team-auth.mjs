/**
 * Local check of who may use the team's own /api functions (team-auth.js).
 *
 * Starts server.js and api-server.js in an empty folder against a stand-in login on this
 * machine. Nothing is sent anywhere: a request that gets past the door is stopped by its
 * missing fields.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PEOPLE = {
  "token-stranger": { id: "stranger", permissions: null, admin: false },
  "token-tasks": { id: "tasks", permissions: ["team-tasks"], admin: false },
  "token-all": { id: "all", permissions: ["applicant-tracker", "content-portal", "pto-calendar", "team-tasks"], admin: false },
  "token-admin": { id: "admin", permissions: null, admin: true },
};
// Method, path, the page's permission, and the answer once inside (empty body).
const DOORS = [
  ["GET", "/api/applicants", "applicant-tracker", 200],
  ["PATCH", "/api/applicants/none/status", "applicant-tracker", 400],
  ["DELETE", "/api/applicants/none", "applicant-tracker", 404],
  ["GET", "/api/script/knowledge", "content-portal", 200],
  ["POST", "/api/script/training", "content-portal", 400],
  ["DELETE", "/api/script/training/none", "content-portal", 200],
  ["POST", "/api/script/approve", "content-portal", 400],
  ["POST", "/api/script/generate", "content-portal", 500],
  ["POST", "/api/pto/notify", "pto-calendar", 400],
  ["GET", "/api/pto/reminders", "pto-calendar", 200],
  ["POST", "/api/editor/notify", "content-portal", 400],
  ["POST", "/api/team-tasks/notify", "team-tasks", 400],
];

let checks = 0;
function same(actual, wanted, what) {
  checks += 1;
  if (actual !== wanted) throw new Error(`${what}: got ${actual}, wanted ${wanted}`);
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}

function startLogin() {
  const login = { broken: false };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://login");
    const person = PEOPLE[(req.headers.authorization || "").replace("Bearer ", "")];
    const answer = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (login.broken) return answer(502, {});
    if (url.pathname === "/auth/v1/user") return person ? answer(200, { id: person.id }) : answer(403, { error_code: "bad_jwt" });
    if (url.pathname === "/rest/v1/rpc/is_admin") return answer(200, Boolean(person?.admin));
    if (url.pathname === "/rest/v1/team_portal_members") {
      const asked = url.searchParams.get("user_id");
      return answer(200, person?.permissions && asked === `eq.${person.id}` ? [{ permissions: person.permissions }] : []);
    }
    return answer(200, []);
  });
  return listen(server).then((port) => Object.assign(login, { server, port }));
}

async function startApp(file, loginPort) {
  // The development server always uses 3001.
  let port = 3001;
  if (file === "server.js") {
    const spare = http.createServer();
    port = await listen(spare);
    await new Promise((resolve) => spare.close(resolve));
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "rmh-team-"));
  const child = spawn(process.execPath, [path.join(ROOT, file)], {
    cwd: folder,
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      SUPABASE_URL: `http://127.0.0.1:${loginPort}`,
      SUPABASE_ANON_KEY: "public-key",
      // The OpenAI client is made at import. It points at a closed local port.
      AI_INTEGRATIONS_OPENAI_API_KEY: "test",
      AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9/v1",
      OPENAI_API_KEY: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const app = { log: "", url: `http://127.0.0.1:${port}` };
  child.stdout.on("data", (chunk) => { app.log += chunk; });
  child.stderr.on("data", (chunk) => { app.log += chunk; });
  app.stop = () => { child.kill(); fs.rmSync(folder, { recursive: true, force: true }); };
  for (let i = 0; i < 100; i += 1) {
    if (await fetch(`${app.url}/api/applicants`).then(() => true, () => false)) return app;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  app.stop();
  throw new Error(`${file} did not start: ${app.log.slice(0, 500)}`);
}

async function call(app, method, route, token) {
  const headers = { "Content-Type": "application/json", ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) };
  const response = await fetch(app.url + route, { method, headers, body: method === "GET" ? undefined : "{}" });
  await response.arrayBuffer();
  return response.status;
}

// A page must look at the answer, or it shows a refused change as done.
for (const page of ["ApplicantTracker", "ContentPortal", "PTOCalendar"]) {
  const source = fs.readFileSync(path.join(ROOT, "src/pages", `${page}.tsx`), "utf8");
  same(source.match(/^\s*await fetch\([`'"]\/api\/.*/m)?.[0].trim(), undefined, `${page} ignores an answer`);
}

const login = await startLogin();
try {
  for (const file of ["server.js", "api-server.js"]) {
    const app = await startApp(file, login.port);
    try {
      for (const [method, route, permission, inside] of DOORS) {
        const door = `${file} ${method} ${route}`;
        same(await call(app, method, route), 401, `${door} without a sign-in`);
        same(await call(app, method, route, ""), 401, `${door} with an empty sign-in`);
        same(await call(app, method, route, "anything"), 401, `${door} with a made-up sign-in`);
        same(await call(app, method, route, "token-stranger"), 403, `${door} as a login outside the team`);
        same(await call(app, method, route, "token-tasks"), permission === "team-tasks" ? inside : 403, `${door} as a member without the permission`);
        same(await call(app, method, route, "token-all"), inside, `${door} as a member with the permission`);
        same(await call(app, method, route, "token-admin"), inside, `${door} as the admin`);
      }
      login.broken = true;
      for (const [method, route] of DOORS) {
        same(await call(app, method, route, "token-admin"), 503, `${file} ${method} ${route} while the login is down`);
      }
      login.broken = false;
      same(/team sign-in refused: POST \/api\/pto\/notify 401 sign-in not accepted/.test(app.log), true, `${file} writes refusals to the log`);
      same(/token-|stranger/.test(app.log), false, `${file} keeps sign-ins out of the log`);
      // The public functions stay public.
      const opened = await call(app, "POST", "/api/screening/questions");
      same(opened === 401 || opened === 403, false, `${file} public screening`);
    } finally {
      app.stop();
    }
  }
  console.log(`team sign-in check: ${checks} checks passed`);
} finally {
  login.server.close();
}
