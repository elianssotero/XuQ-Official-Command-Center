import type { NormalizedResource, ProviderAdapter, ProviderConnectionContext, ProviderDefinition } from "./contracts";

const API = "https://api.github.com";
const PAGE_SIZE = 50;
const ACCEPT = "application/vnd.github+json";

interface GitHubUser {
  id: number;
  login: string;
  name?: string | null;
  html_url?: string;
  description?: string | null;
  public_repos?: number;
  updated_at?: string;
}
interface GitHubRepository {
  id: number;
  name: string;
  full_name: string;
  description?: string | null;
  html_url?: string;
  private?: boolean;
  archived?: boolean;
  disabled?: boolean;
  default_branch?: string;
  language?: string | null;
  updated_at?: string;
  pushed_at?: string | null;
  visibility?: string;
}

const validOwner = (value: string): boolean => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37})$/.test(value);
const pageFromCursor = (cursor: string | null): number => {
  if (cursor === null) return 1;
  if (!/^\d{1,6}$/.test(cursor)) throw new Error("github_cursor_invalid");
  const page = Number(cursor);
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new Error("github_cursor_invalid");
  return page;
};

const githubRequest = async <T>(token: string, path: string, fetcher: typeof fetch): Promise<{ data: T; nextPage: number | null }> => {
  const response = await fetcher(API + path, {
    method: "GET",
    headers: {
      Authorization: "Bearer " + token,
      Accept: ACCEPT,
      "X-GitHub-Api-Version": "2022-11-28"
    },
    signal: AbortSignal.timeout(12_000)
  });
  if (response.status === 401 || response.status === 403) throw new Error("github_authorization_failed");
  if (response.status === 404) throw new Error("github_resource_not_found");
  if (response.status === 429 || response.status >= 500) throw new Error("github_provider_unavailable");
  if (!response.ok) throw new Error("github_request_failed");
  const data = await response.json() as T;
  const link = response.headers.get("Link") ?? "";
  const next = link.match(/<https:\/\/api\.github\.com\/[^>]*[?&]page=(\d+)[^>]*>;\s*rel="next"/);
  return { data, nextPage: next ? Number(next[1]) : null };
};

export function createGitHubAdapter(
  resolveInstallationToken: (context: ProviderConnectionContext) => Promise<string | null>,
  definition: ProviderDefinition,
  fetcher: typeof fetch = fetch
): ProviderAdapter {
  if (definition.key !== "github") throw new Error("GitHub provider definition is invalid.");
  return {
    definition,
    async checkHealth(context) {
      const checkedAt = new Date().toISOString();
      try {
        const token = await resolveInstallationToken(context);
        if (!token) return { status: "needs_reauthorization", checkedAt, messageCode: "credential_unavailable" };
        const { data } = await githubRequest<GitHubUser>(token, "/orgs/" + encodeURIComponent(context.externalAccountId), fetcher);
        if (!data?.id || !data.login) return { status: "degraded", checkedAt, messageCode: "provider_response_invalid" };
        return { status: "connected", checkedAt };
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        return {
          status: code === "github_authorization_failed" ? "needs_reauthorization" : "degraded",
          checkedAt,
          messageCode: code === "github_authorization_failed" ? code : "provider_verification_failed"
        };
      }
    },
    async discoverResources(context, resourceType, cursor) {
      const token = await resolveInstallationToken(context);
      if (!token) throw new Error("github_credential_unavailable");
      if (!validOwner(context.externalAccountId)) throw new Error("github_connection_invalid");
      const page = pageFromCursor(cursor);
      if (resourceType === "organization") {
        if (page !== 1) return { resources: [], nextCursor: null, complete: true };
        const { data } = await githubRequest<GitHubUser>(
          token,
          "/orgs/" + encodeURIComponent(context.externalAccountId),
          fetcher
        );
        if (!data?.id || !data.login) throw new Error("github_response_invalid");
        const resource: NormalizedResource = {
          providerKey: "github",
          resourceType: "organization",
          externalResourceId: String(data.id),
          displayName: data.name?.slice(0, 160) || data.login,
          description: (data.description ?? "GitHub organization").slice(0, 500),
          canonicalUrl: typeof data.html_url === "string" && data.html_url.startsWith("https://github.com/") ? data.html_url : null,
          environment: "administration",
          status: "healthy",
          capabilities: ["read", "inspect"],
          metadata: {
            login: data.login.slice(0, 80),
            ...(typeof data.public_repos === "number" ? { public_repos: data.public_repos } : {}),
            ...(typeof data.updated_at === "string" ? { updated_at: data.updated_at.slice(0, 40) } : {})
          }
        };
        return { resources: [resource], nextCursor: null, complete: true };
      }
      if (resourceType !== "repository") throw new Error("github_resource_type_unsupported");
      const result = await githubRequest<GitHubRepository[]>(
        token,
        "/orgs/" + encodeURIComponent(context.externalAccountId) + "/repos?per_page=" + PAGE_SIZE + "&page=" + page + "&type=all&sort=updated",
        fetcher
      );
      if (!Array.isArray(result.data)) throw new Error("github_response_invalid");
      const resources: NormalizedResource[] = result.data.slice(0, PAGE_SIZE).flatMap((repo): NormalizedResource[] => {
        if (!Number.isSafeInteger(repo.id) || !repo.id || !repo.name || !repo.full_name) return [];
        const visibility = repo.visibility === "private" || repo.private ? "private" : "public";
        return [{
          providerKey: "github",
          resourceType: "repository",
          externalResourceId: String(repo.id),
          displayName: repo.name.slice(0, 160),
          description: (repo.description ?? "").slice(0, 500),
          canonicalUrl: typeof repo.html_url === "string" && repo.html_url.startsWith("https://github.com/") ? repo.html_url : null,
          environment: "development",
          status: repo.disabled ? "down" : repo.archived ? "attention" : "unknown",
          capabilities: ["read", "inspect"],
          metadata: {
            full_name: repo.full_name.slice(0, 200),
            visibility,
            archived: Boolean(repo.archived),
            ...(typeof repo.default_branch === "string" ? { default_branch: repo.default_branch.slice(0, 100) } : {}),
            ...(typeof repo.language === "string" ? { language: repo.language.slice(0, 80) } : {}),
            ...(typeof repo.updated_at === "string" ? { updated_at: repo.updated_at.slice(0, 40) } : {}),
            ...(typeof repo.pushed_at === "string" ? { pushed_at: repo.pushed_at.slice(0, 40) } : {})
          }
        }];
      });
      const nextCursor = result.nextPage && result.nextPage > page && result.nextPage <= 10000 ? String(result.nextPage) : null;
      return { resources, nextCursor, complete: nextCursor === null };
    }
  };
}
