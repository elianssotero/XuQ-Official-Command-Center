import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";


test("integration read APIs expose provider catalog and owner-scoped connection metadata without credentials", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/providers"/);
  assert.match(api, /listProviderDefinitions\(\)/);
  assert.match(api, /path === "\/api\/provider-connections"/);
  assert.match(api, /FROM provider_connections WHERE owner_id = \?/);
  const publicConnectionRead = api.slice(api.indexOf('if (request.method === "GET" && path === "/api/provider-connections")'), api.indexOf('if (request.method === "POST" && path === "/api/provider-connections/verify")'));
  assert.doesNotMatch(publicConnectionRead, /credential_ref/);
  assert.doesNotMatch(api, /SELECT[^\n]*access_token|SELECT[^\n]*refresh_token/i);
});

test("resource inventory read API enforces owner scope, safe filters, and bounded pagination", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/resources"/);
  assert.match(api, /r\.owner_id = \?/);
  assert.match(api, /Math\.min\(Math\.max\(limitValue, 1\), 100\)/);
  assert.match(api, /next_offset/);
  assert.match(api, /workspace_id/);
});

test("provider sync and audit APIs are owner-scoped and do not return audit detail payloads", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/provider-sync-state"/);
  assert.match(api, /s\.owner_id = \?/);
  assert.match(api, /path === "\/api\/audit-events"/);
  assert.match(api, /FROM audit_events WHERE owner_id = \?/);
  assert.match(api, /LIMIT 50/);
  const auditRead = api.slice(api.indexOf('if (request.method === "GET" && path === "/api/audit-events")'), api.indexOf('if (request.method === "GET" && path === "/api/operations")'));
  assert.doesNotMatch(auditRead, /details_json/);
});


test("integrations view is reachable from desktop and mobile navigation", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(html, /data-view="integrations"/);
  assert.match(html, /id="integrations-section"/);
  assert.match(html, /id="provider-catalog"/);
  assert.match(html, /id="resource-inventory"/);
  assert.match(app, /api\("\/api\/providers"\)/);
  assert.match(app, /api\("\/api\/provider-connections"\)/);
  assert.match(app, /api\("\/api\/resources\?limit=50&offset=/);
  assert.match(app, /api\("\/api\/provider-sync-state"\)/);
  assert.match(app, /api\("\/api\/audit-events"\)/);
  assert.match(app, /view === "integrations"/);
});

test("integration inventory only opens validated HTTPS provider links and labels unimplemented providers honestly", async () => {
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  const css = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(app, /\^https:/);
  assert.match(app, /rel="noopener noreferrer"/);
  assert.match(app, /CATALOG ONLY/);
  assert.match(app, /Connect a supported provider to begin read-only resource discovery/);
  assert.match(app, /Connect Supabase/);
  assert.match(app, /Discover Projects/);
  assert.match(css, /grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
});


test("global search filters provider, connection, resource, sync, and audit inventory", async () => {
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(app, /const filterIntegrations = \(\) =>/);
  assert.match(app, /if \(state\.view === "integrations"\) filterIntegrations\(\)/);
  assert.match(app, /#provider-catalog/);
  assert.match(app, /#resource-inventory/);
  assert.match(html, /Search projects, providers, resources, and links/);
});


test("provider inventory omits raw metadata JSON and rejects unsafe provider URLs", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /const safeProviderUrl/);
  assert.match(api, /parsed\.protocol !== "https:"/);
  assert.match(api, /parsed\.username \|\| parsed\.password/);
  assert.match(api, /canonical_url: safeProviderUrl\(row\.canonical_url\)/);
  assert.doesNotMatch(api, /SELECT[^\n]*r\.metadata_json/);
  assert.match(api, /Math\.min\(Math\.max\(offsetValue, 0\), 10000\)/);
});


test("Supabase connection routes use same-origin checks and the encrypted credential vault", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(api, /verifySupabaseToken\(body\.token\)/);
  assert.match(api, /createSupabaseAdapter/);
  assert.match(api, /storeProviderCredential\(env, ownerId, connectionId, JSON\.stringify\(\{ apiToken: token \}\)\)/);
  assert.match(api, /\["cloudflare", "github", "supabase", "vercel"\]\.includes\(connection\.provider_key\)/);
  assert.match(app, /data-connect-provider="supabase"/);
  assert.match(app, /data-discover="project"/);
  assert.match(app, /pendingProviderToken/);
  assert.doesNotMatch(app, /localStorage\.setItem\([^\n]*pendingProviderToken/);
});

test("Supabase adapter remains read-only and excludes secret project metadata", async () => {
  const adapter = await readFile(new URL("../src/integrations/supabase-adapter.ts", import.meta.url), "utf8");
  assert.match(adapter, /method: "GET"/);
  assert.match(adapter, /capabilities: \["read", "inspect"\]/);
  assert.doesNotMatch(adapter, /method:\s*"(?:POST|PATCH|DELETE)"|service_role|api_key|password/i);
});


test("all state-changing API routes share a same-origin JSON CSRF boundary", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const guard = api.indexOf('if (!["GET", "HEAD", "OPTIONS"].includes(request.method))');
  const ownerInitialization = api.indexOf("await ensureOwnerData(env, ownerId)");
  assert.ok(guard >= 0, "global write guard must exist");
  assert.ok(ownerInitialization > guard, "guard must run before route handling and owner initialization");
  const guardSource = await readFile(new URL("../src/security/request-guards.ts", import.meta.url), "utf8");
  assert.match(api, /import \{ hasBoundedJsonBody, isSameOriginJson \} from "\.\/security\/request-guards"/);
  assert.match(guardSource, /origin === url\.origin/);
  assert.ok(guardSource.includes("application") && guardSource.includes("json"));
  for (const route of [
    'path === "/api/projects"',
    'path === "/api/shortcuts"',
    'path === "/api/import"',
    'path === "/api/provider-connections"',
    'path === "/api/approvals"'
  ]) assert.ok(api.includes(route), "expected write route " + route);
});


test("same-origin JSON guard rejects cross-origin, missing-origin, and ambiguous media types", async () => {
  const source = await readFile(new URL("../src/security/request-guards.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const { isSameOriginJson } = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  const url = new URL("https://command.example/api/projects");
  const request = (origin, contentType) => new Request(url, { method: "POST", headers: {
    ...(origin === null ? {} : { Origin: origin }),
    ...(contentType === null ? {} : { "Content-Type": contentType })
  }});
  assert.equal(isSameOriginJson(request(url.origin, "application/json"), url), true);
  assert.equal(isSameOriginJson(request(url.origin, "application/json; charset=utf-8"), url), true);
  assert.equal(isSameOriginJson(request("https://attacker.example", "application/json"), url), false);
  assert.equal(isSameOriginJson(request(null, "application/json"), url), false);
  assert.equal(isSameOriginJson(request(url.origin, "text/plain"), url), false);
  assert.equal(isSameOriginJson(request(url.origin, "application/jsonp"), url), false);
  assert.equal(isSameOriginJson(request(url.origin, "application/json-malformed"), url), false);
});


test("global request guard bounds all state-changing JSON bodies without consuming them", async () => {
  const source = await readFile(new URL("../src/security/request-guards.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const { hasBoundedJsonBody } = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  const url = "https://command.example/api/projects";
  const small = new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Workspace" }) });
  assert.equal(await hasBoundedJsonBody(small, 1024), true);
  assert.equal(await small.text(), JSON.stringify({ name: "Workspace" }));
  const oversized = new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "x".repeat(1025) });
  assert.equal(await hasBoundedJsonBody(oversized, 1024), false);
  const invalidLength = new Request(url, { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": "NaN" }, body: "{}" });
  assert.equal(await hasBoundedJsonBody(invalidLength, 1024), false);
});
