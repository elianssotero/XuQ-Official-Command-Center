import type { NormalizedResource, ProviderAdapter, ProviderConnectionContext, ProviderDefinition } from "./contracts";

const API = "https://api.supabase.com/v1";
const PAGE_SIZE = 50;

interface SupabaseOrganization {
  id?: string;
  slug: string;
  name: string;
}
interface SupabaseProject {
  id?: string;
  ref: string;
  organization_id?: string;
  organization_slug?: string;
  name: string;
  region?: string;
  created_at?: string;
  status?: string;
  database?: { version?: string; postgres_engine?: string; release_channel?: string };
}

const validSlug = (value: string): boolean => /^[A-Za-z0-9_-]{1,100}$/.test(value);
const offsetFromCursor = (cursor: string | null): number => {
  if (cursor === null) return 0;
  if (!/^\d{1,9}$/.test(cursor)) throw new Error("supabase_cursor_invalid");
  const offset = Number(cursor);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw new Error("supabase_cursor_invalid");
  return offset;
};

const request = async <T>(token: string, path: string, fetcher: typeof fetch): Promise<T> => {
  const response = await fetcher(API + path, {
    method: "GET",
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  if (response.status === 401 || response.status === 403) throw new Error("supabase_authorization_failed");
  if (response.status === 404) throw new Error("supabase_resource_not_found");
  if (response.status === 429 || response.status >= 500) throw new Error("supabase_provider_unavailable");
  if (!response.ok) throw new Error("supabase_request_failed");
  return await response.json() as T;
};

export interface SupabaseVerification {
  organizations: Array<{ id: string; slug: string; name: string }>;
}

export async function verifySupabaseToken(tokenValue: unknown, fetcher: typeof fetch = fetch): Promise<SupabaseVerification> {
  const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
  if (token.length < 20 || token.length > 4096 || /\s/.test(token)) throw new Error("supabase_token_invalid");
  const data = await request<SupabaseOrganization[]>(token, "/organizations", fetcher);
  if (!Array.isArray(data)) throw new Error("supabase_response_invalid");
  const organizations = data.flatMap((org) => {
    if (!org || typeof org.slug !== "string" || !validSlug(org.slug) || typeof org.name !== "string") return [];
    return [{ id: typeof org.id === "string" ? org.id.slice(0, 128) : org.slug, slug: org.slug, name: org.name.slice(0, 120) }];
  }).slice(0, 100);
  return { organizations };
}

export function createSupabaseAdapter(
  resolveToken: (context: ProviderConnectionContext) => Promise<string | null>,
  definition: ProviderDefinition,
  fetcher: typeof fetch = fetch
): ProviderAdapter {
  if (definition.key !== "supabase") throw new Error("Supabase provider definition is invalid.");
  return {
    definition,
    async checkHealth(context) {
      const checkedAt = new Date().toISOString();
      try {
        const token = await resolveToken(context);
        if (!token) return { status: "needs_reauthorization", checkedAt, messageCode: "credential_unavailable" };
        if (!validSlug(context.externalAccountId)) return { status: "degraded", checkedAt, messageCode: "connection_invalid" };
        const org = await request<SupabaseOrganization>(token, "/organizations/" + encodeURIComponent(context.externalAccountId), fetcher);
        if (!org?.slug || org.slug !== context.externalAccountId) return { status: "degraded", checkedAt, messageCode: "provider_response_invalid" };
        return { status: "connected", checkedAt };
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        return {
          status: code === "supabase_authorization_failed" ? "needs_reauthorization" : "degraded",
          checkedAt,
          messageCode: code === "supabase_authorization_failed" ? code : "provider_verification_failed"
        };
      }
    },
    async discoverResources(context, resourceType, cursor) {
      const token = await resolveToken(context);
      if (!token) throw new Error("supabase_credential_unavailable");
      if (!validSlug(context.externalAccountId)) throw new Error("supabase_connection_invalid");
      const offset = offsetFromCursor(cursor);
      if (resourceType === "organization") {
        if (offset !== 0) return { resources: [], nextCursor: null, complete: true };
        const org = await request<SupabaseOrganization>(token, "/organizations/" + encodeURIComponent(context.externalAccountId), fetcher);
        if (!org?.slug || org.slug !== context.externalAccountId || typeof org.name !== "string") throw new Error("supabase_response_invalid");
        const resource: NormalizedResource = {
          providerKey: "supabase",
          resourceType: "organization",
          externalResourceId: org.slug,
          displayName: org.name.slice(0, 160),
          description: "Supabase organization",
          canonicalUrl: "https://supabase.com/dashboard/org/" + encodeURIComponent(org.slug),
          environment: "administration",
          status: "healthy",
          capabilities: ["read", "inspect"],
          metadata: { slug: org.slug.slice(0, 100), ...(typeof org.id === "string" ? { id: org.id.slice(0, 128) } : {}) }
        };
        return { resources: [resource], nextCursor: null, complete: true };
      }
      if (resourceType !== "project") throw new Error("supabase_resource_type_unsupported");
      const data = await request<SupabaseProject[]>(
        token,
        "/organizations/" + encodeURIComponent(context.externalAccountId) + "/projects?limit=" + PAGE_SIZE + "&offset=" + offset,
        fetcher
      );
      if (!Array.isArray(data)) throw new Error("supabase_response_invalid");
      const resources: NormalizedResource[] = data.slice(0, PAGE_SIZE).flatMap((project): NormalizedResource[] => {
        if (!project || typeof project.ref !== "string" || !/^[a-z]{20}$/.test(project.ref) || typeof project.name !== "string") return [];
        const rawStatus = typeof project.status === "string" ? project.status : "UNKNOWN";
        const status = rawStatus === "ACTIVE_HEALTHY" ? "healthy" : rawStatus === "ACTIVE_UNHEALTHY" ? "degraded" : rawStatus === "INACTIVE" || rawStatus === "REMOVED" ? "down" : "unknown";
        return [{
          providerKey: "supabase",
          resourceType: "project",
          externalResourceId: project.ref,
          displayName: project.name.slice(0, 160),
          description: "Supabase project",
          canonicalUrl: "https://supabase.com/dashboard/project/" + project.ref,
          environment: "production",
          status,
          capabilities: ["read", "inspect"],
          metadata: {
            organization_slug: (project.organization_slug ?? context.externalAccountId).slice(0, 100),
            ...(typeof project.region === "string" ? { region: project.region.slice(0, 80) } : {}),
            ...(typeof project.created_at === "string" ? { created_at: project.created_at.slice(0, 40) } : {}),
            provider_status: rawStatus.slice(0, 40),
            ...(typeof project.database?.version === "string" ? { postgres_version: project.database.version.slice(0, 40) } : {}),
            ...(typeof project.database?.postgres_engine === "string" ? { postgres_engine: project.database.postgres_engine.slice(0, 40) } : {})
          }
        }];
      });
      const nextCursor = data.length === PAGE_SIZE ? String(offset + PAGE_SIZE) : null;
      return { resources, nextCursor, complete: nextCursor === null };
    }
  };
}
