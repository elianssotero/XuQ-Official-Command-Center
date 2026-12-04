/**
 * Provider-neutral integration contracts.
 *
 * Adapters must keep provider credentials server-side and return only
 * normalized, non-secret resource data to the application layer.
 */

export type ProviderKey = string;
export type ConnectionStatus =
  | "pending"
  | "connected"
  | "needs_reauthorization"
  | "degraded"
  | "disconnected";

export type ResourceStatus = "healthy" | "degraded" | "down" | "unknown" | "attention";
export type ResourceEnvironment =
  | "production"
  | "staging"
  | "development"
  | "administration"
  | "documentation"
  | "other";

export interface ProviderDefinition {
  key: ProviderKey;
  name: string;
  description: string;
  resourceTypes: readonly string[];
  connectionMode: "oauth" | "api_token" | "installation" | "manual";
  implementationStatus: "catalog_only" | "adapter_contract" | "read_only" | "management";
}

export interface ProviderConnectionContext {
  ownerId: string;
  connectionId: string;
  providerKey: ProviderKey;
  externalAccountId: string;
  grantedScopes: readonly string[];
  /** Opaque server-side reference. Never resolve this in browser code. */
  credentialRef: string | null;
}

export interface NormalizedResource {
  providerKey: ProviderKey;
  resourceType: string;
  externalResourceId: string;
  displayName: string;
  description: string;
  canonicalUrl: string | null;
  environment: ResourceEnvironment;
  status: ResourceStatus;
  capabilities: readonly string[];
  /** Safe metadata only: no tokens, credentials, private keys or secret values. */
  metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export interface ProviderHealth {
  status: "connected" | "degraded" | "disconnected" | "needs_reauthorization";
  checkedAt: string;
  messageCode?: string;
}

export interface DiscoveryPage {
  resources: readonly NormalizedResource[];
  nextCursor: string | null;
  complete: boolean;
}

export interface ProviderAdapter {
  readonly definition: ProviderDefinition;
  checkHealth(context: ProviderConnectionContext): Promise<ProviderHealth>;
  discoverResources(
    context: ProviderConnectionContext,
    resourceType: string,
    cursor: string | null
  ): Promise<DiscoveryPage>;
}

/**
 * A provider adapter does not receive arbitrary browser requests. Mutating
 * operations will be introduced only through the central authorization and
 * risk-policy gate in a later implementation phase.
 */
