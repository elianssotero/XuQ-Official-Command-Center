import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

test("mutation rate limiting uses distinct bounded policies for credentials, approvals, administration, MCP, and tasks", async () => {
  const source = await readFile(new URL("../src/security/rate-limit.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const module = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  assert.deepEqual(module.classifyMutationRoute("/api/ai-provider-connections/abc/credential"), { routeKey: "credential", limit: 8 });
  assert.deepEqual(module.classifyMutationRoute("/api/approvals/abc/decision"), { routeKey: "approval", limit: 20 });
  assert.deepEqual(module.classifyMutationRoute("/api/admin/preferences"), { routeKey: "administration", limit: 30 });
  assert.deepEqual(module.classifyMutationRoute("/api/mcp/servers"), { routeKey: "mcp_registry", limit: 20 });
  assert.deepEqual(module.classifyMutationRoute("/api/tasks"), { routeKey: "task", limit: 60 });
});

test("rate limit buckets are owner-scoped, atomic, minute-windowed, and periodically cleaned", async () => {
  const sql = await readFile(new URL("../migrations/0023_api_rate_limiting.sql", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/security/rate-limit.ts", import.meta.url), "utf8");
  assert.match(sql, /PRIMARY KEY\(owner_id, route_key, window_start\)/);
  assert.match(sql, /api_rate_limit_cleanup/);
  assert.match(sql, /window_start < unixepoch\(\) - 86400/);
  assert.match(service, /ON CONFLICT\(owner_id, route_key, window_start\) DO UPDATE SET request_count = request_count \+ 1/);
  assert.match(service, /Math\.floor\(now \/ 60_000\) \* 60/);
  assert.match(service, /\.bind\(ownerId, policy\.routeKey, windowStart\)/);
});

test("all state-changing API requests fail closed when the owner-scoped limiter is unavailable", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /enforceApiRateLimit\(env, ownerId, path\)/);
  assert.match(api, /if \(!decision\.allowed\)/);
  assert.match(api, /status: 429/);
  assert.match(api, /"Retry-After"/);
  assert.match(api, /rate-limit service is unavailable until migration 0023 is applied/);
  assert.match(api, /if \(!\["GET", "HEAD", "OPTIONS"\]\.includes\(request\.method\)\)/);
});


test("rate-limit service enforces the boundary independently per owner and minute", async () => {
  const source = await readFile(new URL("../src/security/rate-limit.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const module = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  const buckets = new Map();
  const env = { DB: { prepare: () => ({ bind: (owner, route, window) => ({
    first: async () => {
      const key = [owner, route, window].join(":");
      const count = (buckets.get(key) || 0) + 1;
      buckets.set(key, count);
      return { request_count: count };
    }
  }) }) } };
  const now = 1_800_000_000_000;
  let decision;
  for (let i = 0; i < 8; i++) decision = await module.enforceApiRateLimit(env, "owner-a", "/api/provider/credential", now);
  assert.equal(decision.allowed, true);
  assert.equal(decision.remaining, 0);
  decision = await module.enforceApiRateLimit(env, "owner-a", "/api/provider/credential", now);
  assert.equal(decision.allowed, false);
  assert.equal(decision.retryAfterSeconds >= 1 && decision.retryAfterSeconds <= 60, true);
  decision = await module.enforceApiRateLimit(env, "owner-b", "/api/provider/credential", now);
  assert.equal(decision.allowed, true);
  decision = await module.enforceApiRateLimit(env, "owner-a", "/api/provider/credential", now + 60_000);
  assert.equal(decision.allowed, true);
});
