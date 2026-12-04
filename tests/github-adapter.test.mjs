import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const loadAdapter = async () => {
  const source = await readFile(new URL("../src/integrations/github-adapter.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText.replace(/from\s+["']\.\/contracts["']/g, 'from "data:text/javascript,export{}"');
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};

const definition = {
  key: "github", name: "GitHub", description: "Source control",
  resourceTypes: ["organization", "repository"], connectionMode: "installation",
  implementationStatus: "read_only"
};
const context = {
  ownerId: "owner-1", connectionId: "connection-1", providerKey: "github",
  externalAccountId: "xuq-official", grantedScopes: ["read:org", "repo:read"],
  credentialRef: "opaque-credential-ref"
};
const response = (body, headers = {}, status = 200) => new Response(JSON.stringify(body), { status, headers });

test("GitHub adapter verifies organization health without exposing installation tokens", async () => {
  const { createGitHubAdapter } = await loadAdapter();
  const requests = [];
  const adapter = createGitHubAdapter(async () => "short-lived-installation-token", definition, async (url, init) => {
    requests.push({ url: String(url), headers: init.headers });
    return response({ id: 123, login: "xuq-official", name: "XûQ Official", html_url: "https://github.com/xuq-official" });
  });
  const health = await adapter.checkHealth(context);
  assert.equal(health.status, "connected");
  assert.match(requests[0].url, /\/orgs\/xuq-official$/);
  assert.equal(requests[0].headers.Authorization, "Bearer short-lived-installation-token");
  assert.equal(JSON.stringify(health).includes("short-lived-installation-token"), false);
});

test("GitHub organization discovery normalizes safe organization metadata", async () => {
  const { createGitHubAdapter } = await loadAdapter();
  const adapter = createGitHubAdapter(async () => "token", definition, async () => response({
    id: 123, login: "xuq-official", name: "XûQ Official", description: "Organization",
    html_url: "https://github.com/xuq-official", public_repos: 8, updated_at: "2026-12-04T10:00:00Z"
  }));
  const result = await adapter.discoverResources(context, "organization", null);
  assert.equal(result.complete, true);
  assert.equal(result.resources.length, 1);
  assert.equal(result.resources[0].externalResourceId, "123");
  assert.equal(result.resources[0].capabilities.includes("read"), true);
  assert.equal(JSON.stringify(result).includes("token"), false);
});

test("GitHub repository discovery paginates and normalizes private and archived status safely", async () => {
  const { createGitHubAdapter } = await loadAdapter();
  const requests = [];
  const adapter = createGitHubAdapter(async () => "token", definition, async (url) => {
    requests.push(String(url));
    if (String(url).includes("page=1")) return response([{
      id: 10, name: "Central-Command-Center", full_name: "xuq-official/Central-Command-Center",
      html_url: "https://github.com/xuq-official/Central-Command-Center",
      private: true, default_branch: "main", language: "TypeScript", updated_at: "2026-12-04T10:00:00Z"
    }], { Link: '<https://api.github.com/orgs/xuq-official/repos?per_page=50&page=2>; rel="next"' });
    return response([{
      id: 11, name: "Archive", full_name: "xuq-official/Archive",
      html_url: "https://github.com/xuq-official/Archive", archived: true
    }]);
  });
  const first = await adapter.discoverResources(context, "repository", null);
  assert.equal(first.resources.length, 1);
  assert.equal(first.nextCursor, "2");
  assert.equal(first.complete, false);
  assert.equal(first.resources[0].metadata.visibility, "private");
  assert.deepEqual(first.resources[0].capabilities, ["read", "inspect"]);
  const second = await adapter.discoverResources(context, "repository", first.nextCursor);
  assert.equal(second.resources[0].status, "attention");
  assert.equal(second.complete, true);
  assert.equal(requests.length, 2);
});

test("GitHub adapter rejects invalid cursors, unsupported types and malformed owner IDs", async () => {
  const { createGitHubAdapter } = await loadAdapter();
  const adapter = createGitHubAdapter(async () => "token", definition, async () => response([]));
  await assert.rejects(() => adapter.discoverResources(context, "repository", "../1"), /github_cursor_invalid/);
  await assert.rejects(() => adapter.discoverResources(context, "workflow", null), /github_resource_type_unsupported/);
  await assert.rejects(() => adapter.discoverResources({ ...context, externalAccountId: "bad/owner" }, "repository", null), /github_connection_invalid/);
});

test("GitHub adapter maps authorization and provider failures to safe health states", async () => {
  const { createGitHubAdapter } = await loadAdapter();
  const unauthorized = createGitHubAdapter(async () => "token", definition, async () => response({}, {}, 401));
  assert.equal((await unauthorized.checkHealth(context)).status, "needs_reauthorization");
  const unavailable = createGitHubAdapter(async () => "token", definition, async () => response({}, {}, 503));
  assert.equal((await unavailable.checkHealth(context)).status, "degraded");
  const missing = createGitHubAdapter(async () => null, definition, async () => response({}));
  assert.equal((await missing.checkHealth(context)).messageCode, "credential_unavailable");
});

test("GitHub provider catalog reports read-only adapter while live owner authorization remains pending", async () => {
  const registry = await readFile(new URL("../src/integrations/registry.ts", import.meta.url), "utf8");
  assert.match(registry, /key: "github"[\s\S]*?implementationStatus: "read_only"/);
  const adapter = await readFile(new URL("../src/integrations/github-adapter.ts", import.meta.url), "utf8");
  assert.match(adapter, /createGitHubAdapter/);
  assert.match(adapter, /resolveInstallationToken/);
  assert.match(adapter, /resourceType !== "repository"/);
});
