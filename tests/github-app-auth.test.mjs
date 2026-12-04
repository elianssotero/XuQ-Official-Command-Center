import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const loadAuth = async () => {
  const source = await readFile(new URL("../src/integrations/github-app-auth.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};

const b64urlJson = (value) => JSON.parse(Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));

const makeKeys = async () => {
  const pair = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: Uint8Array.of(1, 0, 1),
    hash: "SHA-256"
  }, true, ["sign", "verify"]);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const base64 = Buffer.from(pkcs8).toString("base64");
  const pkcs8Pem = "-----BEGIN PRIVATE KEY-----\n" + base64.match(/.{1,64}/g).join("\n") + "\n-----END PRIVATE KEY-----";
  const pkcs1Pem = createPrivateKey({ key: Buffer.from(pkcs8), format: "der", type: "pkcs8" })
    .export({ format: "pem", type: "pkcs1" }).toString();
  return { pair, pkcs8Pem, pkcs1Pem };
};

test("GitHub App JWT uses RS256 and a bounded, correctly skewed lifetime", async () => {
  const { createGitHubAppJwt } = await loadAuth();
  const { pair, pkcs8Pem } = await makeKeys();
  const now = 1_800_000_000_000;
  const jwt = await createGitHubAppJwt({ GITHUB_APP_ID: "123456", GITHUB_APP_PRIVATE_KEY: pkcs8Pem }, now);
  const [headerPart, payloadPart, signaturePart] = jwt.split(".");
  const header = b64urlJson(headerPart);
  const payload = b64urlJson(payloadPart);
  assert.deepEqual(header, { alg: "RS256", typ: "JWT" });
  assert.deepEqual(payload, { iat: Math.floor(now / 1000) - 60, exp: Math.floor(now / 1000) + 540, iss: "123456" });
  const signature = Buffer.from(signaturePart.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  assert.equal(await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" }, pair.publicKey,
    signature, new TextEncoder().encode(headerPart + "." + payloadPart)
  ), true);
});

test("GitHub App JWT accepts GitHub's PKCS#1 private-key PEM format", async () => {
  const { createGitHubAppJwt } = await loadAuth();
  const { pkcs1Pem } = await makeKeys();
  const jwt = await createGitHubAppJwt({ GITHUB_APP_ID: "123456", GITHUB_APP_PRIVATE_KEY: pkcs1Pem }, 1_800_000_000_000);
  assert.equal(jwt.split(".").length, 3);
});

test("GitHub App JWT rejects missing or malformed app credentials", async () => {
  const { createGitHubAppJwt } = await loadAuth();
  await assert.rejects(() => createGitHubAppJwt({}, 1_800_000_000_000), /github_app_not_configured/);
  await assert.rejects(() => createGitHubAppJwt({ GITHUB_APP_ID: "not-an-id", GITHUB_APP_PRIVATE_KEY: "key" }, 1_800_000_000_000), /github_app_not_configured/);
});

test("installation token minting sends a short-lived App JWT and returns token only to server caller", async () => {
  const { createGitHubInstallationToken } = await loadAuth();
  const { pair, pkcs8Pem } = await makeKeys();
  const now = 1_800_000_000_000;
  let request;
  const result = await createGitHubInstallationToken({
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: pkcs8Pem
  }, "987654", async (url, init) => {
    request = { url: String(url), init };
    return new Response(JSON.stringify({ token: "ghs_" + "x".repeat(32), expires_at: new Date(now + 3_600_000).toISOString() }), {
      status: 201, headers: { "Content-Type": "application/json" }
    });
  }, now);
  assert.equal(request.url, "https://api.github.com/app/installations/987654/access_tokens");
  assert.equal(request.init.method, "POST");
  assert.match(request.init.headers.Authorization, /^Bearer /);
  assert.equal(request.init.headers["X-GitHub-Api-Version"], "2022-11-28");
  assert.equal(result.token, "ghs_" + "x".repeat(32));
  assert.equal(result.expiresAt, new Date(now + 3_600_000).toISOString());
  const jwt = request.init.headers.Authorization.slice(7);
  const [h, p, s] = jwt.split(".");
  assert.equal(await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" }, pair.publicKey,
    Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
    new TextEncoder().encode(h + "." + p)
  ), true);
});

test("installation token minting rejects invalid IDs, provider failures, and malformed responses", async () => {
  const { createGitHubInstallationToken } = await loadAuth();
  const { pkcs8Pem } = await makeKeys();
  const env = { GITHUB_APP_ID: "123456", GITHUB_APP_PRIVATE_KEY: pkcs8Pem };
  await assert.rejects(() => createGitHubInstallationToken(env, "../1", async () => new Response()), /github_installation_id_invalid/);
  await assert.rejects(() => createGitHubInstallationToken(env, "123", async () => new Response("{}", { status: 403 }), 1_800_000_000_000), /github_installation_authorization_failed/);
  await assert.rejects(() => createGitHubInstallationToken(env, "123", async () => new Response(JSON.stringify({ token: "x", expires_at: "invalid" }), { status: 201 }), 1_800_000_000_000), /github_installation_response_invalid/);
});


test("GitHub installation verification confirms App identity and organization account", async () => {
  const { fetchGitHubInstallation } = await loadAuth();
  const { pair, pkcs8Pem } = await makeKeys();
  const env = { GITHUB_APP_ID: "123456", GITHUB_APP_PRIVATE_KEY: pkcs8Pem };
  let request;
  const result = await fetchGitHubInstallation(env, "987654", async (url, init) => {
    request = { url: String(url), init };
    return new Response(JSON.stringify({
      id: 987654, app_id: 123456,
      account: { id: 7654321, login: "XUQ-Official-Organization", type: "Organization" }
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  assert.equal(request.url, "https://api.github.com/app/installations/987654");
  assert.equal(request.init.method, "GET");
  assert.match(request.init.headers.Authorization, /^Bearer /);
  assert.deepEqual(result, {
    id: "987654", appId: "123456", accountId: "7654321",
    accountLogin: "XUQ-Official-Organization", accountType: "Organization"
  });
  const jwt = request.init.headers.Authorization.slice(7);
  const [header, payload, signature] = jwt.split(".");
  assert.equal(await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" }, pair.publicKey,
    Buffer.from(signature.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
    new TextEncoder().encode(header + "." + payload)
  ), true);
});

test("GitHub installation verification rejects another App and personal-account installations", async () => {
  const { fetchGitHubInstallation } = await loadAuth();
  const { pkcs8Pem } = await makeKeys();
  const env = { GITHUB_APP_ID: "123456", GITHUB_APP_PRIVATE_KEY: pkcs8Pem };
  await assert.rejects(() => fetchGitHubInstallation(env, "987654", async () =>
    new Response(JSON.stringify({
      id: 987654, app_id: 999999,
      account: { id: 7654321, login: "XUQ-Official-Organization", type: "Organization" }
    }), { status: 200 })
  ), /github_installation_response_invalid/);
  await assert.rejects(() => fetchGitHubInstallation(env, "987654", async () =>
    new Response(JSON.stringify({
      id: 987654, app_id: 123456,
      account: { id: 7654321, login: "some-user", type: "User" }
    }), { status: 200 })
  ), /github_installation_response_invalid/);
});
