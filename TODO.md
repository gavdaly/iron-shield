# Iron Shield — remaining work

This is the working checklist distilled from the implementation roadmap and
operator checklist. The roadmap remains the source of truth for detailed
design and acceptance criteria.

## Complete

- [x] Delivery foundation: fast CI, pinned Rust toolchain, frontend build, and
  container smoke coverage.
- [x] Current JSON5 launcher, in-memory uptime history, SSE updates, settings
  editing, and basic usage telemetry.

## Next: monitoring core

- [ ] Add stable, validated service IDs and distinguish `launch_url` from an
  optional probe target, while migrating existing `disabled` configuration.
- [x] Run probing as a single boot-time service independently of browser
  connections (covered by a lifecycle test).
- [ ] Model `Unknown`, `Stale`, timestamped results, and bounded failure
  categories; trim histories by both age and sample count.
- [x] Reuse an HTTP client, cap probe concurrency, and set a request deadline.
- [x] Schedule probes independently and prevent per-service overlap.
- [ ] Add jitter and verify scheduling under load.
- [ ] Replace the legacy uptime JSON export with bounded, non-blocking
  OTLP/HTTP metrics. Site-open events already use OTLP logs; those are separate
  from uptime metrics.
- [ ] Add the specified migration, freshness, retention, timeout, queue-cap,
  and Collector-contract tests.

## Then: launcher and live updates

- [ ] Load TOML through the same validated domain model, retaining JSON5
  compatibility.
- [ ] Add sections, pinning/order, short labels, and searchable aliases.
- [ ] Render launcher-only entries without probes or status badges.
- [ ] Send bounded snapshot/delta events and verify reconnect convergence and
  slow-client behavior.

## Then: favicon safety

- [ ] Add per-service local overrides and the authorized `/icons/:site_id`
  route.
- [ ] Implement deduplicated, bounded discovery with a persistent cache for
  hits and misses.
- [ ] Enforce redirect, scheme, destination, size, and concurrency limits.
- [ ] Verify no browser request reaches a private service origin for icons.

## Then: Managed Nebula visibility

- [ ] Confirm inventory fields using a non-production host.
- [ ] Add a read-only inventory adapter and one fail-closed visibility policy.
- [ ] Apply visibility consistently to HTML, snapshots, SSE, and icon routes.
- [ ] Test authorized, unauthorized, stale, and revoked-device cases.

## Operator and release decisions

- [ ] Choose the deployment target, service manager, and direct-Nebula versus
  trusted-proxy access model.
- [ ] Set probe, history, freshness, concurrency, and resource budgets.
- [ ] Provision a non-production OTLP Collector and define the retention,
  dashboard, alerting, and ownership model.
- [ ] Supply safe monitored, launcher-only, and failing-service fixtures.
- [ ] Confirm icon-cache location/budget and allowed internal origins.
- [ ] Create narrowly scoped Managed Nebula inventory credentials and test
  devices, if visibility work proceeds.
- [ ] Grant package-publishing permissions, store deployment secrets outside
  Git, document rollback, and name a post-deploy smoke-test owner.

## Definition of done for each phase

- [ ] `just ci` passes.
- [ ] Phase-specific integration tests pass; run `just test-browser` once its
  local fixture replaces the external dependency.
- [ ] Container smoke test uses a safe fixture configuration.
- [ ] Document deployment, rollback, and manual verification changes.

