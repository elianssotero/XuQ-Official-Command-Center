# Architecture

## Product principle

**XûQ Central Command Center** is the private command space for the XûQ ecosystem. It organizes the portfolio, destinations, provider inventory, and its own operational workflows. It does not replace the administration consoles of connected projects.

The Cloudflare Worker, D1 database, package, and user-facing product all follow the single official XûQ Central Command Center identity.

## Runtime

1. Cloudflare Access protects the entire production Worker hostname and admits only the owner's identity.
2. The Worker independently validates the Access JWT signature, issuer, expiry, and configured audience for every API request.
3. The Worker API uses the JWT subject as the data owner key.
4. D1 stores typed workspaces (businesses, projects/websites, and systems), parent-child relationships, lifecycle status, and resource records with category, environment, provider, description, and favorite metadata. A workspace cannot be deleted while it has child workspaces; child workspaces must first be moved or deleted. Deleting a leaf workspace cascades its own shortcuts.
5. The HTML, CSS, and browser JavaScript are imported as text modules and bundled into the Worker. The interface reuses the existing shortcut/resource registry rather than introducing a second website directory; categories distinguish websites, admin consoles, repositories, hosting, and custom destinations. The Worker serves them with explicit content types and security headers.
6. The browser interface is self-contained and uses the existing Cloudflare Access session; it does not load third-party runtime scripts or external stylesheets. The portfolio dashboard derives composition and lifecycle summaries from the canonical workspace list; workspace type, status, text search, favorites, recent links, and resource category filters compose without introducing duplicate registries.

## API

- `GET /api/health` — authenticated application health check.
- `GET /api/operations` — authenticated, owner-scoped D1 connectivity, portfolio totals, ownership-boundary, and hierarchy-cycle diagnostics.
- `GET /api/projects` — projects with their shortcuts; seeds an owner-scoped starter business hierarchy on first use; deterministic owner-specific identifiers prevent cross-account seed collisions.
- `POST /api/projects`, `PATCH /api/projects/:id`, `DELETE /api/projects/:id`; project records support `kind`, `parent_id`, and `status`.
- `POST /api/shortcuts`, `PATCH /api/shortcuts/:id`, `DELETE /api/shortcuts/:id`.
- `GET /api/export`, `POST /api/import`.

All database access is owner-scoped. URLs are limited to HTTP(S). API responses are not cacheable.

## Scope and preservation boundary

This document originally described the deployed portfolio baseline; it is not a complete inventory of the active unified-management feature branch. The Command Center repository retains its existing AI Operations modules, migrations, and UI, including provider foundations, workforce, central-agent/orchestration, task, AI Office, messenger, knowledge, automation, MCP, analytics, monitoring, administration, and security capabilities. Do not delete, hide, or force-move those features solely because the separate `auXQent-AI-Office` repository has overlapping functionality.

The two applications remain separate peers while domain responsibilities, data ownership, navigation, and side-effect authority are reconciled. No silent cross-database writes, duplicate active execution pipelines, paid AI, or external MCP execution are permitted. New or existing capabilities are not considered production-ready until their integrations, authorization, tests, and runtime verification pass.

The current production deployment remains the portfolio baseline described in the deployment runbook. Feature-branch additions are not production functionality until reviewed, merged, separately approved, and deployed.
