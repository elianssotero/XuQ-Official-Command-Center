import type { ProviderDefinition, ProviderKey } from "./contracts";

/**
 * Catalog entries describe the provider capabilities actually implemented.
 * All connected adapters are read-only; provider mutations remain disabled.
 */
const PROVIDERS: readonly ProviderDefinition[] = [
  {
    key: "github",
    name: "GitHub",
    description: "Source control organization and repository inventory.",
    resourceTypes: ["organization", "repository"],
    connectionMode: "installation",
    implementationStatus: "read_only"
  },
  {
    key: "cloudflare",
    name: "Cloudflare",
    description: "Cloudflare Workers and D1 database inventory.",
    resourceTypes: ["worker", "d1_database"],
    connectionMode: "api_token",
    implementationStatus: "read_only"
  },
  {
    key: "supabase",
    name: "Supabase",
    description: "Supabase organization and project inventory.",
    resourceTypes: ["organization", "project"],
    connectionMode: "api_token",
    implementationStatus: "read_only"
  },
  {
    key: "vercel",
    name: "Vercel",
    description: "Vercel team, personal account, and project inventory.",
    resourceTypes: ["team", "user", "project"],
    connectionMode: "api_token",
    implementationStatus: "read_only"
  }
];

export const listProviderDefinitions = (): readonly ProviderDefinition[] => PROVIDERS;

export const getProviderDefinition = (key: ProviderKey): ProviderDefinition | undefined =>
  PROVIDERS.find((provider) => provider.key === key);
