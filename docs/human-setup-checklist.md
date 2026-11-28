# Iron Shield operator checklist

These inputs are required before the corresponding implementation phase can be completed. Keep all credentials in the deployment secret manager, never in JSON5, TOML, or Git.

## Decisions to make now

- [ ] Choose where Iron Shield runs and its service manager or deployment target.
- [ ] Choose direct binding to the Nebula interface or a trusted proxy. If proxying, define the signed/asserted identity header, strip client-supplied forwarding headers, and block direct access.
- [ ] Set the probe interval, deadline, global concurrency limit, history age/count, stale threshold, and idle-memory/page-response budget.
- [ ] Decide whether production settings writes stay enabled. If yes, specify overlay-only authentication and authorization before deployment.
- [ ] Confirm the release policy: tags that publish GHCR images, expected image names, and who owns rollback.

## Monitoring and telemetry

- [ ] Configure an OTLP/HTTP logs collector for site-open events by setting `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` to its full logs URL (for example, `http://localhost:4318/v1/logs`), or set `OTEL_EXPORTER_OTLP_ENDPOINT` to a base URL. Set `OTEL_EXPORTER_OTLP_LOGS_HEADERS` when the collector requires authentication. Restart Iron Shield after changing these variables.
- Site-open events contain the dashboard and site names and a timestamp, but no site URL or request headers. Exports are best-effort and buffered; events can be lost during collector outages or abrupt shutdown. The existing `opentelemetry_endpoint` setting remains a separate, legacy JSON destination and is not an OTLP endpoint.
- [ ] Provision an OTLP/HTTP metrics endpoint (including TLS and authentication policy).
- [ ] Choose the Collector's downstream retention backend and dashboard/alert owner.
- [ ] Provide a non-production Collector endpoint for contract and outage testing.
- [ ] Supply a representative safe service fixture: monitored, launcher-only, and intentionally failing service.

## Managed Nebula visibility

- [ ] Create a narrowly scoped, read-only Defined Networking inventory credential in the secret manager.
- [ ] Provide one non-production inventory example confirming the overlay-IP and host-tag fields.
- [ ] Provide test devices for tagged, untagged, and revoked cases.
- [ ] Confirm the allowed tag policy for each restricted service.
- [ ] Keep NAS access rules separate and test them separately from launcher visibility.

## Icons and network boundaries

- [ ] Choose the cache/static icon directory and a cache-size budget.
- [ ] List the internal origins Iron Shield may probe or use for favicon discovery.
- [ ] Confirm redirect and private-network policy for those origins.

## Release readiness

- [ ] Grant GitHub Actions permission to publish the GHCR package.
- [ ] Add deployment secrets outside the repository.
- [ ] Agree on a health/readiness endpoint and a post-deploy smoke owner.
- [ ] Record rollback steps and the on-call/recovery owner.
