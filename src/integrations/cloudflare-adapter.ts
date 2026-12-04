import type { NormalizedResource, ProviderAdapter, ProviderConnectionContext } from "./contracts";
import type { ProviderDefinition } from "./contracts";

const API = "https://api.cloudflare.com/client/v4";
const PAGE_SIZE = 50;

interface CloudflareEnvelope<T> {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: T;
  result_info?: { page?: number; per_page?: number; total_pages?: number; count?: number; total_count?: number };
}
export interface CloudflareAccount {
  id: string;
  name: string;
}
export interface CloudflareVerification {
  tokenId: string;
  accounts: CloudflareAccount[];
}

const safeJson = async <T>(response: Response): Promise<CloudflareEnvelope<T>> => {
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "cloudflare_authorization_failed" : "cloudflare_request_failed");
  const body = await response.json() as CloudflareEnvelope<T>;
  if (body.success !== true || body.result === undefined) {
    const code = body.errors?.[0]?.code;
    throw new Error(code === 10000 ? "cloudflare_authorization_failed" : "cloudflare_response_invalid");
  }
  return body;
};

const request = async <T>(token: string, path: string): Promise<CloudflareEnvelope<T>> => {
  const response = await fetch(API + path, {
    method: "GET",
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  return safeJson<T>(response);
};

export async function verifyCloudflareToken(tokenValue: unknown): Promise<CloudflareVerification> {
  const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
  if (token.length < 20 || token.length > 4096 || /\s/.test(token)) {
    throw new Error("cloudflare_token_invalid");
  }
  const verification = await request<{ id: string; status: string }>(token, "/user/tokens/verify");
  if (verification.result?.status !== "active" || !verification.result.id) {
    throw new Error("cloudflare_token_inactive");
  }
  const accounts = await request<CloudflareAccount[]>(token, "/accounts?per_page=50&page=1");
  const normalized = (Array.isArray(accounts.result) ? accounts.result : [])
    .filter((account) => typeof account?.id === "string" && typeof account?.name === "string")
    .slice(0, 50)
    .map((account) => ({ id: account.id.slice(0, 128), name: account.name.slice(0, 120) }));
  return { tokenId: verification.result.id.slice(0, 128), accounts: normalized };
}

export async function discoverCloudflareResources(
  tokenValue: unknown,
  accountId: string,
  resourceType: string,
  cursor: string | null
): Promise<{ resources: NormalizedResource[]; nextCursor: string | null; complete: boolean }> {
  const token = typeof tokenValue === "string" ? tokenValue : "";
  if (!token || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) throw new Error("cloudflare_connection_invalid");
  if (cursor !== null && !/^\d{1,6}$/.test(cursor)) throw new Error("cloudflare_cursor_invalid");
  const page = cursor === null ? 1 : Number(cursor);
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new Error("cloudflare_cursor_invalid");

  let path: string;
  if (resourceType === "worker") path = `/accounts/${encodeURIComponent(accountId)}/workers/scripts?page=${page}&per_page=${PAGE_SIZE}`;
  else if (resourceType === "d1_database") path = `/accounts/${encodeURIComponent(accountId)}/d1/database?page=${page}&per_page=${PAGE_SIZE}`;
  else throw new Error("cloudflare_resource_type_unsupported");

  const envelope = await request<Array<Record<string, unknown>>>(token, path);
  const rows = Array.isArray(envelope.result) ? envelope.result : [];
  const resources: NormalizedResource[] = rows.slice(0, PAGE_SIZE).flatMap((row): NormalizedResource[] => {
    if (resourceType === "worker") {
      const name = typeof row.id === "string" ? row.id.slice(0, 160) : "";
      if (!name) return [];
      return [{
        providerKey: "cloudflare",
        resourceType: "worker",
        externalResourceId: name,
        displayName: name,
        description: "Cloudflare Worker script",
        canonicalUrl: null,
        environment: "production",
        status: "unknown",
        capabilities: ["read", "inspect"],
        metadata: {
          ...(typeof row.created_on === "string" ? { created_on: row.created_on.slice(0, 40) } : {}),
          ...(typeof row.modified_on === "string" ? { modified_on: row.modified_on.slice(0, 40) } : {}),
          ...(typeof row.usage_model === "string" ? { usage_model: row.usage_model.slice(0, 40) } : {})
        }
      }];
    }
    const id = typeof row.uuid === "string" ? row.uuid.slice(0, 160) : "";
    const name = typeof row.name === "string" ? row.name.slice(0, 160) : "";
    if (!id || !name) return [];
    return [{
      providerKey: "cloudflare",
      resourceType: "d1_database",
      externalResourceId: id,
      displayName: name,
      description: "Cloudflare D1 database",
      canonicalUrl: null,
      environment: "production",
      status: "unknown",
      capabilities: ["read", "inspect"],
      metadata: {
        ...(typeof row.version === "string" ? { version: row.version.slice(0, 40) } : {}),
        ...(typeof row.created_at === "string" ? { created_at: row.created_at.slice(0, 40) } : {}),
        ...(typeof row.num_tables === "number" && Number.isFinite(row.num_tables) ? { num_tables: row.num_tables } : {})
      }
    }];
  });
  const totalPages = Number(envelope.result_info?.total_pages ?? page);
  const hasMore = Number.isFinite(totalPages) && totalPages > page;
  return { resources, nextCursor: hasMore ? String(page + 1) : null, complete: !hasMore };
}


export function createCloudflareAdapter(
  resolveToken: (context: ProviderConnectionContext) => Promise<string | null>,
  definition: ProviderDefinition
): ProviderAdapter {
  if (definition.key !== "cloudflare") throw new Error("Cloudflare provider definition is invalid.");
  return {
    definition,
    async checkHealth(context) {
      const checkedAt = new Date().toISOString();
      try {
        const token = await resolveToken(context);
        if (!token) return { status: "needs_reauthorization", checkedAt, messageCode: "credential_unavailable" };
        await verifyCloudflareToken(token);
        return { status: "connected", checkedAt };
      } catch {
        return { status: "needs_reauthorization", checkedAt, messageCode: "provider_verification_failed" };
      }
    },
    async discoverResources(context, resourceType, cursor) {
      const token = await resolveToken(context);
      if (!token) throw new Error("cloudflare_credential_unavailable");
      const page = await discoverCloudflareResources(token, context.externalAccountId, resourceType, cursor);
      return { resources: page.resources, nextCursor: page.nextCursor, complete: page.complete };
    }
  };
}
