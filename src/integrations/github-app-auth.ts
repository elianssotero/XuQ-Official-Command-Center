import type { Env } from "../types";

const API = "https://api.github.com";
const ACCEPT = "application/vnd.github+json";

const encodeBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const derLength = (length: number): Uint8Array => {
  if (length < 128) return Uint8Array.of(length);
  if (length < 256) return Uint8Array.of(0x81, length);
  if (length < 65_536) return Uint8Array.of(0x82, (length >> 8) & 0xff, length & 0xff);
  throw new Error("github_app_private_key_invalid");
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
};

const RSA_ALGORITHM_IDENTIFIER = Uint8Array.from([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00
]);

const wrapPkcs1AsPkcs8 = (pkcs1: Uint8Array): Uint8Array => {
  const privateKeyOctets = concat(Uint8Array.of(0x04), derLength(pkcs1.length), pkcs1);
  const body = concat(Uint8Array.of(0x02, 0x01, 0x00), RSA_ALGORITHM_IDENTIFIER, privateKeyOctets);
  return concat(Uint8Array.of(0x30), derLength(body.length), body);
};

const decodePrivateKey = (pemValue: string): Uint8Array => {
  const pem = pemValue.trim();
  const pkcs8 = pem.match(/^-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----$/);
  const pkcs1 = pem.match(/^-----BEGIN RSA PRIVATE KEY-----([\s\S]+?)-----END RSA PRIVATE KEY-----$/);
  const match = pkcs8 ?? pkcs1;
  if (!match) throw new Error("github_app_private_key_invalid");
  const base64 = match[1]!.replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error("github_app_private_key_invalid");
  let der: Uint8Array;
  try {
    const binary = atob(base64);
    der = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new Error("github_app_private_key_invalid");
  }
  if (der.length < 128 || der.length > 16_384) throw new Error("github_app_private_key_invalid");
  return pkcs1 ? wrapPkcs1AsPkcs8(der) : der;
};

const importAppPrivateKey = async (pem: string): Promise<CryptoKey> => {
  const der = decodePrivateKey(pem);
  try {
    return await crypto.subtle.importKey(
      "pkcs8",
      der.buffer.slice(der.byteOffset, der.byteOffset + der.byteLength) as ArrayBuffer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"]
    );
  } catch {
    throw new Error("github_app_private_key_invalid");
  }
};

const appCredentials = (env: Env): { appId: string; privateKey: string } => {
  const appId = env.GITHUB_APP_ID?.trim() ?? "";
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim() ?? "";
  if (!/^\d{1,20}$/.test(appId) || !privateKey) throw new Error("github_app_not_configured");
  return { appId, privateKey };
};

/** Creates a short-lived RS256 JWT for GitHub App authentication. */
export async function createGitHubAppJwt(env: Env, nowMs = Date.now()): Promise<string> {
  const { appId, privateKey } = appCredentials(env);
  if (!Number.isFinite(nowMs)) throw new Error("github_app_clock_invalid");
  const now = Math.floor(nowMs / 1000);
  const header = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = encodeBase64Url(new TextEncoder().encode(JSON.stringify({
    iat: now - 60,
    exp: now + 540,
    iss: appId
  })));
  const signingInput = header + "." + payload;
  const key = await importAppPrivateKey(privateKey);
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    new TextEncoder().encode(signingInput)
  );
  return signingInput + "." + encodeBase64Url(new Uint8Array(signature));
}

export interface GitHubInstallationToken {
  token: string;
  expiresAt: string;
}

/**
 * Mints an in-memory installation token. Callers must not persist, log, or
 * return the token to browser code; it is intended for immediate API use.
 */
export async function createGitHubInstallationToken(
  env: Env,
  installationId: string,
  fetcher: typeof fetch = fetch,
  nowMs = Date.now()
): Promise<GitHubInstallationToken> {
  if (!/^\d{1,20}$/.test(installationId)) throw new Error("github_installation_id_invalid");
  const jwt = await createGitHubAppJwt(env, nowMs);
  let response: Response;
  try {
    response = await fetcher(API + "/app/installations/" + installationId + "/access_tokens", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + jwt,
        Accept: ACCEPT,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json"
      },
      body: "{}",
      signal: AbortSignal.timeout(12_000)
    });
  } catch {
    throw new Error("github_installation_token_unavailable");
  }
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    throw new Error("github_installation_authorization_failed");
  }
  if (response.status === 429 || response.status >= 500) {
    throw new Error("github_provider_unavailable");
  }
  if (!response.ok) throw new Error("github_installation_token_unavailable");
  let body: { token?: unknown; expires_at?: unknown };
  try {
    body = await response.json() as { token?: unknown; expires_at?: unknown };
  } catch {
    throw new Error("github_installation_response_invalid");
  }
  if (typeof body.token !== "string" || body.token.length < 20 || body.token.length > 4096 ||
      typeof body.expires_at !== "string" || !Number.isFinite(Date.parse(body.expires_at)) ||
      Date.parse(body.expires_at) <= nowMs) {
    throw new Error("github_installation_response_invalid");
  }
  return { token: body.token, expiresAt: body.expires_at };
}

export interface GitHubInstallationMetadata {
  id: string;
  appId: string;
  accountId: string;
  accountLogin: string;
  accountType: string;
}

/** Verifies an installation against the configured GitHub App using an App JWT. */
export async function fetchGitHubInstallation(
  env: Env,
  installationId: string,
  fetcher: typeof fetch = fetch
): Promise<GitHubInstallationMetadata> {
  if (!/^\d{1,20}$/.test(installationId)) throw new Error("github_installation_id_invalid");
  const jwt = await createGitHubAppJwt(env);
  let response: Response;
  try {
    response = await fetcher(API + "/app/installations/" + installationId, {
      method: "GET",
      headers: {
        Authorization: "Bearer " + jwt,
        Accept: ACCEPT,
        "X-GitHub-Api-Version": "2022-11-28"
      },
      signal: AbortSignal.timeout(12_000)
    });
  } catch {
    throw new Error("github_provider_unavailable");
  }
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    throw new Error("github_installation_authorization_failed");
  }
  if (response.status === 429 || response.status >= 500) throw new Error("github_provider_unavailable");
  if (!response.ok) throw new Error("github_installation_verification_failed");
  let body: {
    id?: unknown;
    app_id?: unknown;
    account?: { id?: unknown; login?: unknown; type?: unknown };
  };
  try { body = await response.json() as typeof body; }
  catch { throw new Error("github_installation_response_invalid"); }
  const appId = env.GITHUB_APP_ID?.trim() ?? "";
  if (
    String(body.id) !== installationId ||
    String(body.app_id) !== appId ||
    !Number.isSafeInteger(body.account?.id) ||
    typeof body.account?.login !== "string" ||
    !(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(body.account.login) && body.account.login.length <= 39) ||
    body.account.type !== "Organization"
  ) throw new Error("github_installation_response_invalid");
  return {
    id: installationId,
    appId,
    accountId: String(body.account!.id),
    accountLogin: body.account!.login,
    accountType: "Organization"
  };
}
