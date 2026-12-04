import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const loadAdapter = async () => {
  const source = await readFile(new URL("../src/integrations/supabase-adapter.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};
const response = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" }
});
const definition = {
  key: "supabase", name: "Supabase", description: "Read-only Supabase Management API adapter",
  resourceTypes: ["organization", "project"], connectionMode: "api_token", implementationStatus: "read_only"
};
const context = {
  ownerId: "owner-1", connectionId: "connection-1", providerKey: "supabase",
  externalAccountId: "xuq-org", grantedScopes: ["organizations_read", "organization_projects_read"],
  credentialRef: "opaque-ref"
};

test("Supabase PAT verification returns bounded organization metadata and never echoes the token", async () => {
  const mod = await loadAdapter();
  const token = "sbp_" + "A".repeat(40);
  let request;
  const result = await mod.verifySupabaseToken(token, async (url, init) => {
    request = { url: String(url), init };
    return response([
      { id: "org-1", slug: "xuq-org", name: "XûQ", secret: "must-not-leak" },
      { id: "org-2", slug: "xuq-labs", name: "XûQ Labs" }
    ]);
  });
  assert.equal(request.url, "https://api.supabase.com/v1/organizations");
  assert.equal(request.init.headers.Authorization, "Bearer " + token);
  assert.deepEqual(result.organizations, [
    { id: "org-1", slug: "xuq-org", name: "XûQ" },
    { id: "org-2", slug: "xuq-labs", name: "XûQ Labs" }
  ]);
  assert.equal(JSON.stringify(result).includes(token), false);
});

test("Supabase token validation rejects malformed credentials before network access", async () => {
  const mod = await loadAdapter();
  let calls = 0;
  await assert.rejects(() => mod.verifySupabaseToken("bad token", async () => { calls++; return response([]); }), /supabase_token_invalid/);
  assert.equal(calls, 0);
});

test("Supabase adapter checks organization health and normalizes paginated project inventory", async () => {
  const mod = await loadAdapter();
  const calls = [];
  const adapter = mod.createSupabaseAdapter(async () => "server-side-token", definition, async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/organizations/xuq-org")) return response({ id: "org-1", slug: "xuq-org", name: "XûQ" });
    return response(Array.from({ length: 50 }, (_, i) => ({
      ref: ("abcdefghijklmnopqrst"),
      name: "Project " + i, organization_slug: "xuq-org", region: "ap-southeast-1",
      status: "ACTIVE_HEALTHY", database: { version: "17.6", postgres_engine: "postgres" },
      service_role_key: "must-not-leak"
    })));
  });
  assert.equal((await adapter.checkHealth(context)).status, "connected");
  const page = await adapter.discoverResources(context, "project", null);
  assert.equal(page.resources.length, 50);
  assert.equal(page.resources[0].resourceType, "project");
  assert.equal(page.resources[0].status, "healthy");
  assert.deepEqual(page.resources[0].capabilities, ["read", "inspect"]);
  assert.equal(page.resources[0].metadata.region, "ap-southeast-1");
  assert.equal(JSON.stringify(page.resources).includes("must-not-leak"), false);
  assert.equal(page.nextCursor, "50");
  assert.equal(page.complete, false);
  assert.ok(calls.every((call) => call.init.method === "GET"));
  assert.ok(calls.every((call) => call.url.startsWith("https://api.supabase.com/v1/")));
});

test("Supabase adapter rejects invalid cursors and unsupported resource types", async () => {
  const mod = await loadAdapter();
  let calls = 0;
  const adapter = mod.createSupabaseAdapter(async () => "token", definition, async () => { calls++; return response([]); });
  await assert.rejects(() => adapter.discoverResources(context, "project", "-1"), /supabase_cursor_invalid/);
  await assert.rejects(() => adapter.discoverResources(context, "database", null), /supabase_resource_type_unsupported/);
  assert.equal(calls, 0);
});

test("Supabase adapter maps authorization failures to reauthorization state", async () => {
  const mod = await loadAdapter();
  const adapter = mod.createSupabaseAdapter(async () => "token", definition, async () => response({ message: "denied" }, 401));
  const health = await adapter.checkHealth(context);
  assert.equal(health.status, "needs_reauthorization");
  assert.equal(health.messageCode, "supabase_authorization_failed");
});
