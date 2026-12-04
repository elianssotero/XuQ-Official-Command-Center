import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const loadAdapter = async () => {
  const source = await readFile(new URL("../src/integrations/cloudflare-adapter.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};

const response = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json" }
});

test("Cloudflare token verification checks active status and returns only bounded account metadata", async () => {
  const adapter = await loadAdapter();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith("/user/tokens/verify")) {
      return response({ success: true, result: { id: "token-id", status: "active" } });
    }
    return response({ success: true, result: [
      { id: "account-1", name: "Primary", secret: "must-not-leak" },
      { id: "account-2", name: "Secondary" }
    ] });
  };
  try {
    const result = await adapter.verifyCloudflareToken("A".repeat(32));
    assert.equal(result.tokenId, "token-id");
    assert.deepEqual(result.accounts, [
      { id: "account-1", name: "Primary" },
      { id: "account-2", name: "Secondary" }
    ]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.headers.Authorization, "Bearer " + "A".repeat(32));
    assert.ok(calls.every((call) => call.url.startsWith("https://api.cloudflare.com/client/v4/")));
  } finally { globalThis.fetch = originalFetch; }
});

test("Cloudflare token verification rejects invalid or inactive credentials", async () => {
  const adapter = await loadAdapter();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return response({ success: true, result: { id: "token-id", status: "inactive" } });
  };
  try {
    await assert.rejects(() => adapter.verifyCloudflareToken("short"), /cloudflare_token_invalid/);
    assert.equal(calls, 0);
    await assert.rejects(() => adapter.verifyCloudflareToken("B".repeat(32)), /cloudflare_token_inactive/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("Cloudflare Workers discovery normalizes safe fields and returns a bounded page cursor", async () => {
  const adapter = await loadAdapter();
  const originalFetch = globalThis.fetch;
  let requested = "";
  globalThis.fetch = async (url) => {
    requested = String(url);
    return response({
      success: true,
      result: [{ id: "worker-one", created_on: "2026-12-01T00:00:00Z", modified_on: "2026-12-02T00:00:00Z", secret_token: "must-not-leak" }],
      result_info: { page: 1, total_pages: 3 }
    });
  };
  try {
    const result = await adapter.discoverCloudflareResources("C".repeat(32), "account_123", "worker", null);
    assert.equal(result.resources.length, 1);
    assert.equal(result.resources[0].providerKey, "cloudflare");
    assert.equal(result.resources[0].externalResourceId, "worker-one");
    assert.equal(result.nextCursor, "2");
    assert.equal(result.complete, false);
    assert.doesNotMatch(JSON.stringify(result), /must-not-leak|secret_token/);
    assert.match(requested, /workers\/scripts\?page=1&per_page=50/);
  } finally { globalThis.fetch = originalFetch; }
});

test("Cloudflare discovery rejects malformed, zero, and out-of-range cursors before making provider requests", async () => {
  const adapter = await loadAdapter();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return response({ success: true, result: [], result_info: { page: 1, total_pages: 1 } });
  };
  try {
    for (const cursor of ["abc", "../2", "0", "10001", "1.5", "-1"]) {
      await assert.rejects(
        () => adapter.discoverCloudflareResources("C".repeat(32), "account_123", "worker", cursor),
        /cloudflare_cursor_invalid/
      );
    }
    assert.equal(calls, 0);
    const first = await adapter.discoverCloudflareResources("C".repeat(32), "account_123", "worker", null);
    assert.equal(first.complete, true);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("Cloudflare D1 discovery normalizes database metadata and rejects unsupported resource types", async () => {
  const adapter = await loadAdapter();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return response({
      success: true,
      result: [{ uuid: "db-uuid", name: "workspace-db", version: "production", num_tables: 12, api_token: "must-not-leak" }],
      result_info: { page: 1, total_pages: 1 }
    });
  };
  try {
    const result = await adapter.discoverCloudflareResources("D".repeat(32), "account_123", "d1_database", null);
    assert.equal(result.resources[0].resourceType, "d1_database");
    assert.equal(result.resources[0].displayName, "workspace-db");
    assert.equal(result.resources[0].metadata.num_tables, 12);
    assert.equal(result.complete, true);
    assert.doesNotMatch(JSON.stringify(result), /must-not-leak|api_token/);
    await assert.rejects(() => adapter.discoverCloudflareResources("D".repeat(32), "account_123", "r2_bucket", null), /cloudflare_resource_type_unsupported/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("Cloudflare integration routes require same-origin JSON and never expose provider tokens", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const guard = await readFile(new URL("../src/security/request-guards.ts", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(guard, /origin === url\.origin/);
  assert.match(api, /isSameOriginJson\(request, url\)/);
  assert.match(api, /Content-Length/);
  assert.match(api, /\/api\/provider-connections\/verify/);
  assert.match(api, /storeProviderCredential\(env, ownerId, connectionId/);
  assert.match(api, /loadProviderCredential\(env, ownerId, (?:context|ctx)\.connectionId\)/);
  assert.match(api, /provider\.resource\.discover/);
  assert.match(api, /provider\.connection\.disconnect/);
  assert.match(api, /upstream_token_revoked: false/);
  assert.match(api, /deleteProviderCredential\(env, ownerId, connection\.id\)/);
  assert.match(app, /data-disconnect-connection/);
  assert.match(app, /does NOT revoke the token at the provider/);
  assert.match(html, /type="password"/);
  assert.match(app, /state\.pendingProviderToken/);
  assert.doesNotMatch(app, /localStorage\.setItem\([^\n]*token/i);
  assert.match(html, /id="provider-connect-dialog"/);
});


test("Cloudflare adapter implements provider-neutral health and discovery contracts", async () => {
  const adapterModule = await loadAdapter();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/user/tokens/verify")) return response({ success: true, result: { id: "token-id", status: "active" } });
    return response({ success: true, result: [{ id: "worker-contract" }], result_info: { page: 1, total_pages: 1 } });
  };
  try {
    const adapter = adapterModule.createCloudflareAdapter(async () => "E".repeat(32), { key: "cloudflare", name: "Cloudflare", description: "Read-only Cloudflare adapter", resourceTypes: ["worker", "d1_database"], connectionMode: "api_token", implementationStatus: "read_only" });
    const context = {
      ownerId: "owner-1",
      connectionId: "connection-1",
      providerKey: "cloudflare",
      externalAccountId: "account_123",
      grantedScopes: [],
      credentialRef: "opaque-ref"
    };
    assert.equal(adapter.definition.key, "cloudflare");
    assert.equal(adapter.definition.implementationStatus, "read_only");
    assert.equal((await adapter.checkHealth(context)).status, "connected");
    const page = await adapter.discoverResources(context, "worker", null);
    assert.equal(page.resources[0].externalResourceId, "worker-contract");
    assert.equal(page.complete, true);
  } finally { globalThis.fetch = originalFetch; }
});


test("Cloudflare disconnect is owner-scoped and removes only local credentials", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const vault = await readFile(new URL("../src/integrations/credential-vault.ts", import.meta.url), "utf8");
  const start = api.indexOf("const disconnectMatch");
  const end = api.indexOf("const checkConnectionMatch", start);
  const route = api.slice(start, end);
  assert.match(route, /WHERE id = \? AND owner_id = \?/);
  assert.match(route, /deleteProviderCredential\(env, ownerId, connection\.id\)/);
  assert.match(route, /status = 'disconnected'/);
  assert.match(route, /upstream_token_revoked: false/);
  assert.match(vault, /DELETE FROM provider_credentials WHERE owner_id = \? AND connection_id = \?/);
  assert.doesNotMatch(route, /api\.cloudflare\.com[\s\S]*DELETE/);
});
