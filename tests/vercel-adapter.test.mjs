import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const loadAdapter = async () => {
  const source = await readFile(new URL("../src/integrations/vercel-adapter.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};
const response = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" }
});

test("Vercel token verification returns bounded personal and team account metadata only", async () => {
  const adapter = await loadAdapter();
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith("/v2/user")) return response({ user: { id: "user-id-123456", username: "owner", name: "Owner", email: "private@example.com" } });
    return response({ teams: [{ id: "team_123456789", slug: "xuq-team", name: "XûQ Team", apiToken: "must-not-leak" }] });
  };
  const result = await adapter.verifyVercelToken("V".repeat(32), fetcher);
  assert.deepEqual(result.accounts, [
    { id: "user:user-id-123456", name: "Owner", slug: "owner", account_type: "personal" },
    { id: "team_123456789", name: "XûQ Team", slug: "xuq-team", account_type: "team" }
  ]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.options.headers.Authorization === "Bearer " + "V".repeat(32)));
  assert.doesNotMatch(JSON.stringify(result), /private@example.com|must-not-leak/);
});

test("Vercel token verification rejects invalid tokens and malformed user responses", async () => {
  const adapter = await loadAdapter();
  let calls = 0;
  const fetcher = async () => { calls++; return response({ user: {} }); };
  await assert.rejects(() => adapter.verifyVercelToken("short", fetcher), /vercel_token_invalid/);
  assert.equal(calls, 0);
  await assert.rejects(() => adapter.verifyVercelToken("V".repeat(32), fetcher), /vercel_response_invalid/);
  assert.equal(calls, 1);
});

test("Vercel project discovery uses the selected team scope and safe normalized metadata", async () => {
  const adapter = await loadAdapter();
  let requested = "";
  const fetcher = async (url) => {
    requested = String(url);
    return response({
      projects: [{
        id: "prj_123456789",
        name: "command-center",
        framework: "nextjs",
        nodeVersion: "22.x",
        createdAt: 1760000000000,
        latestDeployments: [{ state: "READY", target: "production", apiToken: "must-not-leak" }],
        env: [{ key: "SECRET", value: "must-not-leak" }]
      }],
      pagination: { next: 1760000000001 }
    });
  };
  const adapterInstance = adapter.createVercelAdapter(async () => "V".repeat(32), {
    key: "vercel", name: "Vercel", description: "Read-only Vercel adapter",
    resourceTypes: ["team", "user", "project"], connectionMode: "api_token", implementationStatus: "read_only"
  }, fetcher);
  const context = {
    ownerId: "owner-1", connectionId: "connection-1", providerKey: "vercel",
    externalAccountId: "team_123456789", grantedScopes: [], credentialRef: "opaque-ref"
  };
  const page = await adapterInstance.discoverResources(context, "project", null);
  assert.equal(page.resources.length, 1);
  assert.equal(page.resources[0].externalResourceId, "prj_123456789");
  assert.equal(page.resources[0].status, "healthy");
  assert.equal(page.resources[0].metadata.framework, "nextjs");
  assert.equal(page.nextCursor, "1760000000001");
  assert.equal(page.complete, false);
  assert.match(requested, /\/v10\/projects\?/);
  assert.match(requested, /teamId=team_123456789/);
  assert.doesNotMatch(JSON.stringify(page), /must-not-leak|SECRET|apiToken/);
});

test("Vercel personal project discovery omits team scope and supports bounded pagination", async () => {
  const adapter = await loadAdapter();
  let requested = "";
  const fetcher = async (url) => {
    requested = String(url);
    return response({ projects: [{ id: "prj_123456789", name: "personal-project" }], pagination: {} });
  };
  const instance = adapter.createVercelAdapter(async () => "V".repeat(32), {
    key: "vercel", name: "Vercel", description: "Read-only Vercel adapter",
    resourceTypes: ["team", "user", "project"], connectionMode: "api_token", implementationStatus: "read_only"
  }, fetcher);
  const context = {
    ownerId: "owner-1", connectionId: "connection-1", providerKey: "vercel",
    externalAccountId: "user:user-id-123456", grantedScopes: [], credentialRef: "opaque-ref"
  };
  const page = await instance.discoverResources(context, "project", null);
  assert.equal(page.resources[0].displayName, "personal-project");
  assert.equal(page.complete, true);
  assert.doesNotMatch(requested, /teamId=/);
  await assert.rejects(() => instance.discoverResources(context, "project", "../2"), /vercel_cursor_invalid/);
  await assert.rejects(() => instance.discoverResources(context, "deployment", null), /vercel_resource_type_unsupported/);
});

test("Vercel adapter health checks validate the selected team or personal account", async () => {
  const adapter = await loadAdapter();
  const fetcher = async (url) => {
    if (String(url).endsWith("/v2/user")) return response({ user: { id: "user-id-123456", username: "owner" } });
    return response({ id: "team_123456789", name: "XûQ Team" });
  };
  const instance = adapter.createVercelAdapter(async () => "V".repeat(32), {
    key: "vercel", name: "Vercel", description: "Read-only Vercel adapter",
    resourceTypes: ["team", "user", "project"], connectionMode: "api_token", implementationStatus: "read_only"
  }, fetcher);
  const context = {
    ownerId: "owner-1", connectionId: "connection-1", providerKey: "vercel",
    externalAccountId: "team_123456789", grantedScopes: [], credentialRef: "opaque-ref"
  };
  assert.equal((await instance.checkHealth(context)).status, "connected");
  assert.equal((await instance.checkHealth({ ...context, externalAccountId: "team_invalid" })).status, "degraded");
});


test("Vercel integration is wired as encrypted read-only provider access", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const registry = await readFile(new URL("../src/integrations/registry.ts", import.meta.url), "utf8");
  assert.match(api, /verifyVercelToken\(body\.token\)/);
  assert.match(api, /createVercelAdapter/);
  assert.match(api, /storeProviderCredential\(env, ownerId, connectionId/);
  assert.match(api, /loadProviderCredential\(env, ownerId, ctx\.connectionId\)/);
  assert.match(api, /connection\.provider_key === "vercel"/);
  assert.match(api, /\["team", "user", "project"\]/);
  assert.match(registry, /key: "vercel",[\s\S]*?connectionMode: "api_token",[\s\S]*?implementationStatus: "read_only"/);
  assert.match(app, /data-connect-provider="vercel"/);
  assert.match(app, /data-discover="project"/);
  assert.match(html, /provider-connect-dialog/);
  assert.doesNotMatch(app, /localStorage\.setItem\([^\n]*token/i);
});
