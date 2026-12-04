import type { NormalizedResource, ProviderAdapter, ProviderConnectionContext, ProviderDefinition } from "./contracts";

const API = "https://api.vercel.com";
const PAGE_SIZE = 50;

interface VercelUser { id: string; username?: string; name?: string }
interface VercelTeam { id: string; slug?: string; name: string }
interface VercelProject {
  id?: string;
  name: string;
  framework?: string | null;
  nodeVersion?: string;
  createdAt?: number;
  updatedAt?: number;
  accountId?: string;
  latestDeployments?: Array<{ state?: string; target?: string; createdAt?: number }>;
}
interface VercelPage<T> { projects?: T[]; teams?: T[]; pagination?: { next?: number | string | null } }

const validAccount = (value: string): boolean =>
  /^team_[A-Za-z0-9]{6,80}$/.test(value) || /^user:[A-Za-z0-9_-]{6,128}$/.test(value);

const readCursor = (cursor: string | null): string | null => {
  if (cursor === null) return null;
  if (!/^\d{1,16}$/.test(cursor)) throw new Error("vercel_cursor_invalid");
  const value = Number(cursor);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("vercel_cursor_invalid");
  return String(value);
};

const request = async <T>(token: string, path: string, fetcher: typeof fetch): Promise<T> => {
  const response = await fetcher(API + path, {
    method: "GET",
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  if (response.status === 401 || response.status === 403) throw new Error("vercel_authorization_failed");
  if (response.status === 404) throw new Error("vercel_resource_not_found");
  if (response.status === 429 || response.status >= 500) throw new Error("vercel_provider_unavailable");
  if (!response.ok) throw new Error("vercel_request_failed");
  return await response.json() as T;
};

export interface VercelVerification {
  accounts: Array<{ id: string; name: string; slug: string; account_type: "personal" | "team" }>;
}

export async function verifyVercelToken(tokenValue: unknown, fetcher: typeof fetch = fetch): Promise<VercelVerification> {
  const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
  if (token.length < 20 || token.length > 4096 || /\s/.test(token)) throw new Error("vercel_token_invalid");
  const userResponse = await request<{ user?: VercelUser }>(token, "/v2/user", fetcher);
  const user = userResponse?.user;
  if (!user || typeof user.id !== "string" || !/^[A-Za-z0-9_-]{6,128}$/.test(user.id)) {
    throw new Error("vercel_response_invalid");
  }
  const teamsResponse = await request<VercelPage<VercelTeam>>(token, "/v2/teams?limit=100", fetcher);
  if (!Array.isArray(teamsResponse?.teams)) throw new Error("vercel_response_invalid");
  const accounts: VercelVerification["accounts"] = [{
    id: "user:" + user.id,
    name: (user.name || user.username || "Personal account").slice(0, 120),
    slug: (user.username || user.id).slice(0, 100),
    account_type: "personal"
  }];
  for (const team of teamsResponse.teams.slice(0, 100)) {
    if (!team || typeof team.id !== "string" || !/^team_[A-Za-z0-9]{6,80}$/.test(team.id) || typeof team.name !== "string") continue;
    accounts.push({
      id: team.id,
      name: team.name.slice(0, 120),
      slug: typeof team.slug === "string" ? team.slug.slice(0, 100) : team.id,
      account_type: "team"
    });
  }
  return { accounts };
}

export function createVercelAdapter(
  resolveToken: (context: ProviderConnectionContext) => Promise<string | null>,
  definition: ProviderDefinition,
  fetcher: typeof fetch = fetch
): ProviderAdapter {
  if (definition.key !== "vercel") throw new Error("Vercel provider definition is invalid.");
  return {
    definition,
    async checkHealth(context) {
      const checkedAt = new Date().toISOString();
      try {
        const token = await resolveToken(context);
        if (!token) return { status: "needs_reauthorization", checkedAt, messageCode: "credential_unavailable" };
        if (!validAccount(context.externalAccountId)) return { status: "degraded", checkedAt, messageCode: "connection_invalid" };
        const user = await request<{ user?: VercelUser }>(token, "/v2/user", fetcher);
        if (!user.user?.id) return { status: "degraded", checkedAt, messageCode: "provider_response_invalid" };
        if (context.externalAccountId.startsWith("team_")) {
          const team = await request<{ id?: string; name?: string }>(token, "/v2/teams/" + encodeURIComponent(context.externalAccountId), fetcher);
          if (team.id !== context.externalAccountId) return { status: "degraded", checkedAt, messageCode: "provider_response_invalid" };
        } else if (context.externalAccountId !== "user:" + user.user.id) {
          return { status: "degraded", checkedAt, messageCode: "connection_invalid" };
        }
        return { status: "connected", checkedAt };
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        return {
          status: code === "vercel_authorization_failed" ? "needs_reauthorization" : "degraded",
          checkedAt,
          messageCode: code === "vercel_authorization_failed" ? code : "provider_verification_failed"
        };
      }
    },
    async discoverResources(context, resourceType, cursor) {
      const token = await resolveToken(context);
      if (!token) throw new Error("vercel_credential_unavailable");
      if (!validAccount(context.externalAccountId)) throw new Error("vercel_connection_invalid");
      const from = readCursor(cursor);
      const personal = context.externalAccountId.startsWith("user:");
      if (resourceType === "team" || resourceType === "user") {
        if (from !== null) return { resources: [], nextCursor: null, complete: true };
        if (resourceType === "team" && personal) throw new Error("vercel_resource_type_unsupported");
        if (resourceType === "user" && !personal) throw new Error("vercel_resource_type_unsupported");
        if (personal) {
          const response = await request<{ user?: VercelUser }>(token, "/v2/user", fetcher);
          const user = response.user;
          if (!user?.id) throw new Error("vercel_response_invalid");
          return { resources: [{
            providerKey: "vercel", resourceType: "user", externalResourceId: user.id,
            displayName: (user.name || user.username || "Personal account").slice(0, 160),
            description: "Vercel personal account", canonicalUrl: null, environment: "administration",
            status: "healthy", capabilities: ["read", "inspect"],
            metadata: { username: (user.username || "").slice(0, 100) }
          }], nextCursor: null, complete: true };
        }
        const response = await request<{ id?: string; slug?: string; name?: string }>(
          token, "/v2/teams/" + encodeURIComponent(context.externalAccountId), fetcher
        );
        if (response.id !== context.externalAccountId || typeof response.name !== "string") throw new Error("vercel_response_invalid");
        return { resources: [{
          providerKey: "vercel", resourceType: "team", externalResourceId: response.id,
          displayName: response.name.slice(0, 160), description: "Vercel team",
          canonicalUrl: typeof response.slug === "string" ? "https://vercel.com/" + encodeURIComponent(response.slug) : null,
          environment: "administration", status: "healthy", capabilities: ["read", "inspect"],
          metadata: { slug: (response.slug || "").slice(0, 100) }
        }], nextCursor: null, complete: true };
      }
      if (resourceType !== "project") throw new Error("vercel_resource_type_unsupported");
      const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (from) query.set("from", from);
      if (!personal) query.set("teamId", context.externalAccountId);
      const page = await request<VercelPage<VercelProject>>(token, "/v10/projects?" + query.toString(), fetcher);
      if (!Array.isArray(page.projects)) throw new Error("vercel_response_invalid");
      const resources: NormalizedResource[] = page.projects.slice(0, PAGE_SIZE).flatMap((project): NormalizedResource[] => {
        if (!project || typeof project.id !== "string" || !/^prj_[A-Za-z0-9_-]{6,128}$/.test(project.id) || typeof project.name !== "string") return [];
        const latest = Array.isArray(project.latestDeployments) ? project.latestDeployments[0] : undefined;
        const status = latest?.state === "READY" ? "healthy" : latest?.state === "ERROR" ? "degraded" : "unknown";
        return [{
          providerKey: "vercel", resourceType: "project", externalResourceId: project.id,
          displayName: project.name.slice(0, 160), description: "Vercel project",
          canonicalUrl: null,
          environment: "production", status, capabilities: ["read", "inspect"],
          metadata: {
            ...(typeof project.framework === "string" ? { framework: project.framework.slice(0, 60) } : {}),
            ...(typeof project.nodeVersion === "string" ? { node_version: project.nodeVersion.slice(0, 30) } : {}),
            ...(typeof project.createdAt === "number" && Number.isFinite(project.createdAt) ? { created_at: project.createdAt } : {}),
            ...(typeof project.updatedAt === "number" && Number.isFinite(project.updatedAt) ? { updated_at: project.updatedAt } : {}),
            ...(typeof latest?.state === "string" ? { latest_deployment_state: latest.state.slice(0, 30) } : {}),
            ...(typeof latest?.target === "string" ? { latest_deployment_target: latest.target.slice(0, 30) } : {})
          }
        }];
      });
      const next = page.pagination?.next;
      const nextCursor = next === null || next === undefined ? null : String(next);
      if (nextCursor !== null) readCursor(nextCursor);
      return { resources, nextCursor, complete: nextCursor === null };
    }
  };
}
