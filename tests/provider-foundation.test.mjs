import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("provider foundation migration stores connection references without plaintext credentials", async () => {
  const sql = await readFile(new URL("../migrations/0004_provider_resource_foundation.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS provider_connections/);
  assert.match(sql, /credential_ref TEXT/);
  assert.doesNotMatch(sql, /access_token TEXT|refresh_token TEXT|api_key TEXT/i);
  assert.match(sql, /UNIQUE\(owner_id, provider_key, external_account_id\)/);
});

test("resource inventory supports provider-neutral identities and idempotent indexes", async () => {
  const sql = await readFile(new URL("../migrations/0004_provider_resource_foundation.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS resource_inventory/);
  assert.match(sql, /external_resource_id TEXT NOT NULL/);
  assert.match(sql, /idx_resource_inventory_external_identity/);
  assert.match(sql, /idx_resource_inventory_native_identity/);
  assert.match(sql, /capabilities_json TEXT NOT NULL DEFAULT '\[\]'/);
  assert.match(sql, /metadata_json TEXT NOT NULL DEFAULT '\{\}'/);
});

test("provider sync state and append-only audit records are owner-scoped", async () => {
  const sql = await readFile(new URL("../migrations/0004_provider_resource_foundation.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS provider_sync_state/);
  assert.match(sql, /UNIQUE\(owner_id, connection_id, resource_type\)/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS audit_events/);
  assert.match(sql, /CREATE TRIGGER IF NOT EXISTS audit_events_no_update/);
  assert.match(sql, /CREATE TRIGGER IF NOT EXISTS audit_events_no_delete/);
});

test("provider adapters use a common normalized discovery contract", async () => {
  const contract = await readFile(new URL("../src/integrations/contracts.ts", import.meta.url), "utf8");
  assert.match(contract, /export interface ProviderAdapter/);
  assert.match(contract, /discoverResources/);
  assert.match(contract, /nextCursor/);
  assert.match(contract, /credentialRef: string \| null/);
  assert.match(contract, /Mutating[\s\S]*central authorization/);
});

test("provider catalog is extensible and does not claim unimplemented integrations are live", async () => {
  const registry = await readFile(new URL("../src/integrations/registry.ts", import.meta.url), "utf8");
  for (const provider of ["github", "cloudflare", "supabase", "vercel"]) assert.match(registry, new RegExp('key: "' + provider + '"'));
  assert.match(registry, /key: "github",[\s\S]*?implementationStatus: "read_only"/);
  assert.match(registry, /key: "supabase",[\s\S]*?implementationStatus: "read_only"/);
  assert.match(registry, /key: "vercel",[\s\S]*?implementationStatus: "read_only"/);
  assert.match(registry, /listProviderDefinitions/);
  assert.match(registry, /getProviderDefinition/);
});


test("provider inventory and synchronization rows enforce matching owner relationships", async () => {
  const sql = await readFile(new URL("../migrations/0004_provider_resource_foundation.sql", import.meta.url), "utf8");
  assert.match(sql, /resource_inventory_owner_insert/);
  assert.match(sql, /resource_inventory_owner_update/);
  assert.match(sql, /provider_sync_owner_insert/);
  assert.match(sql, /provider_sync_owner_update/);
  assert.match(sql, /resource inventory owner mismatch/);
  assert.match(sql, /provider sync owner mismatch/);
});


test("provider catalog lists only resource types implemented by each read-only adapter", async () => {
  const registry = await readFile(new URL("../src/integrations/registry.ts", import.meta.url), "utf8");
  const expected = {
    github: ["organization", "repository"],
    cloudflare: ["worker", "d1_database"],
    supabase: ["organization", "project"],
    vercel: ["team", "user", "project"]
  };
  for (const [provider, resourceTypes] of Object.entries(expected)) {
    const block = registry.match(new RegExp('key: "' + provider + '",[\\s\\S]*?resourceTypes: \\[(.*?)\\]'));
    assert.ok(block, provider + " provider catalog entry must exist");
    assert.deepEqual(
      [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]),
      resourceTypes,
      provider + " catalog must not advertise unsupported resource types"
    );
  }
});
