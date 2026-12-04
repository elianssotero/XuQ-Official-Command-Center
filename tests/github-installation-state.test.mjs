import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../migrations/0007_github_installation_state.sql", import.meta.url), "utf8");

test("GitHub installation state is owner-bound, hashed, expiring, and single-use", () => {
  assert.match(sql, /CREATE TABLE IF NOT EXISTS github_installation_states/);
  assert.match(sql, /state_hash TEXT PRIMARY KEY CHECK\(length\(state_hash\) = 64\)/);
  assert.match(sql, /owner_id TEXT NOT NULL/);
  assert.match(sql, /expires_at TEXT NOT NULL/);
  assert.match(sql, /consumed_at TEXT/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_github_installation_states_expiry/);
  assert.match(sql, /github_installation_states_immutable/);
});


test("GitHub installation callback is authenticated, owner-bound, single-use, and encrypts installation references", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const index = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /authenticate\(request, env\)/);
  assert.match(index, /handleApi\(request, env, identity\.sub\)/);
  assert.match(api, /POST" && path === "\/api\/github\/installations\/start"/);
  assert.match(api, /isSameOriginJson\(request, url\)/);
  assert.match(api, /github_installation_states WHERE state_hash = \? AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP/);
  assert.match(api, /stateRecord\.owner_id !== ownerId/);
  assert.match(api, /fetchGitHubInstallation\(env, installationId\)/);
  assert.match(api, /UPDATE github_installation_states SET consumed_at = CURRENT_TIMESTAMP/);
  assert.match(api, /storeProviderCredential\(env, ownerId, connectionId, JSON\.stringify\(\{ installationId: installation\.id \}\)\)/);
  assert.match(api, /createGitHubInstallationToken\(env, installationId\)/);
  assert.doesNotMatch(api, /return json\(\{[^\n]*installationId/);
});
