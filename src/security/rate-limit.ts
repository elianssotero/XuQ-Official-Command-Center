import type { Env } from "../types";

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  routeKey: string;
}

export const classifyMutationRoute = (path: string): { routeKey: string; limit: number } => {
  if (/\/credential(?:\/|$)/.test(path)) return { routeKey: "credential", limit: 8 };
  if (/\/approvals?(?:\/|$)/.test(path)) return { routeKey: "approval", limit: 20 };
  if (/\/admin(?:\/|$)/.test(path)) return { routeKey: "administration", limit: 30 };
  if (/\/mcp(?:\/|$)/.test(path)) return { routeKey: "mcp_registry", limit: 20 };
  if (/\/tasks?(?:\/|$)/.test(path)) return { routeKey: "task", limit: 60 };
  return { routeKey: "mutation", limit: 60 };
};

export async function enforceApiRateLimit(
  env: Env, ownerId: string, path: string, now = Date.now()
): Promise<RateLimitDecision> {
  const policy = classifyMutationRoute(path);
  const windowStart = Math.floor(now / 60_000) * 60;
  const row = await env.DB.prepare(
    "INSERT INTO api_rate_limit_buckets (owner_id, route_key, window_start, request_count) VALUES (?, ?, ?, 1) ON CONFLICT(owner_id, route_key, window_start) DO UPDATE SET request_count = request_count + 1, updated_at = CURRENT_TIMESTAMP RETURNING request_count"
  ).bind(ownerId, policy.routeKey, windowStart).first<{ request_count: number }>();
  const count = Number(row?.request_count ?? policy.limit + 1);
  return {
    allowed: count <= policy.limit,
    limit: policy.limit,
    remaining: Math.max(0, policy.limit - count),
    retryAfterSeconds: Math.max(1, 60 - Math.floor((now / 1000) % 60)),
    routeKey: policy.routeKey
  };
}
