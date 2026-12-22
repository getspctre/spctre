# @spctre/mcp-server

## 0.4.1

### Patch Changes

- 2ccc7de: Require axios 1.21.1 or later (GHSA-6746-99mh-37fc).

## 0.4.0

### Minor Changes

- 609836f: Serve an MCP Server Card (SEP-2127) at `<http-path>/server-card` over the HTTP transport, built from the running package version and the deployment's public endpoint. Also point the OAuth protected-resource metadata's `resource_documentation` at the MCP server page that exists.

## 0.3.5

### Patch Changes

- c3831bb: Every tool now declares the four MCP annotation hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) in `tools/list`, so clients no longer fall back to the spec's "destructive, open-world" defaults. Read tools are marked read-only. Tools that record decisions, evidence, escalations, or gateway events are marked as non-destructive writes.

## 0.3.4

### Patch Changes

- 072c4f1: Move OpenTelemetry to the SDK 3.0 line (`@opentelemetry/api` 1.10, `sdk-node` 0.300, `auto-instrumentations-node` 0.82).

## 0.3.3

### Patch Changes

- cb5f479: Require `@modelcontextprotocol/client` 2.2.0 or later, which fixes a high-severity advisory in the 2.0–2.1 range.
- 104ccaf: Raise the OpenTelemetry SDK to 0.222.0 and keep the OTLP exporters and the
  `sdk-node` override on the same release.

  `@opentelemetry/sdk-node` and the `exporter-*-otlp-http` packages ship as one
  lockstep release and resolve `@opentelemetry/core` through it, so moving the SDK
  alone split `core` across two instances. The `>=0.220.0` workspace override also
  outranks whatever the manifests ask for, so the bump reverted on the next
  resolution. Both are corrected here.

## 0.3.2

### Patch Changes

- 7e3832c: Expire the cached workspace MCP policy after 60 seconds. A successful load was previously kept for the life of the process, so granting an agent a capability changed nothing for any MCP server already running — with no expiry to wait out. The previously loaded allowlists stay in force while a refetch runs and if it fails, so an expiry never widens the gate.

## 0.3.1

### Patch Changes

- 91a0c1b: Stop workspace MCP policy from widening the operator's env-var allowlists. The
  fetched policy is now a second constraint that a tool call must satisfy
  alongside `SPCTRE_ALLOWED_TOOLS`/`SPCTRE_ALLOWED_CONNECTORS`, instead of being
  unioned into them — previously the workspace list (the full first-party tool
  surface) silently erased a narrower operator allowlist on the first tool call.
- 91a0c1b: Treat an empty `allowedTools`/`allowedConnectors` array in the workspace MCP
  policy as an explicit deny-all rather than as no policy, so a workspace can be
  frozen pending review. An omitted field still leaves the layer unconstrained.
- 91a0c1b: Retry a failed workspace MCP policy fetch after a 30s backoff instead of
  stranding the session on env-var allowlists for its lifetime, and share a single
  in-flight fetch across concurrent tool calls.
- c8453d5: Honour `SPCTRE_TRUSTED_PROXY_HOPS` when deriving the client address for the
  source-IP allowlist and rate-limit key, matching the control plane. Without it
  the leftmost `x-forwarded-for` entry is caller-supplied and the allowlist can be
  bypassed.

## 0.3.0

### Minor Changes

- f77ecad: Derive `policies_count` and `connectors` in `get_policy_status` from the
  published bundle rather than from `/api/adapters`. The count measured adapter
  declarations, not policies, and `connectors` carried the whole `{ adapters,
meta }` response body instead of a list. Adapter declarations now report under
  `adapters`, the name they actually carry.

### Patch Changes

- 41d172b: Probe the control plane's health endpoint for readiness rather than its root.
  The root is an application page behind the proxy's source-IP allowlist, so where
  one is configured it answers 403 to this service — which egresses from a
  platform address no operator allowlist can contain — and readiness reported the
  upstream unreachable while it was serving requests normally.
- 9ad5614: Update `@opentelemetry/exporter-trace-otlp-http` to `^0.221.0`. It is a runtime
  dependency, and under 0.x semantics the published range `^0.220.0` resolves
  below 0.221.0 — so consumers of the released package would not otherwise pick
  this up.

## 0.2.1

### Patch Changes

- 6614935: Percent-encode decision, approval, and agent ids when building control-plane
  paths. These are free-form strings by contract, so an id containing `/`, `?`, or
  `#` was changing the shape of the request rather than its id.
- 3521c62: Stop double-encoding ids read from resource URIs. The id arrives percent-encoded
  and must leave percent-encoded, so encoding it as read escaped the escapes:
  `%2F` travelled as `%252F` and matched no record. Decode once, then encode once.

## 0.2.0

### Minor Changes

- eccb81a: Enforce caller authentication and correct resource routing on the HTTP transport.

  HTTP requests are now executed with the caller's own bearer token only: the
  per-request config no longer falls back to the service `SPCTRE_API_TOKEN`, and
  no longer carries `SPCTRE_API_REFRESH_TOKEN`. Previously an expired caller
  token produced a 401 that was retried with an access token minted from the
  service refresh token, promoting the caller to the service identity.

  `SPCTRE_MCP_REQUIRE_BEARER_AUTH=false` is no longer supported — the HTTP
  transport refuses to start, because without a service-credential fallback every
  upstream call would be unauthenticated. `SPCTRE_API_TOKEN` and
  `SPCTRE_API_REFRESH_TOKEN` now apply to STDIO mode only.

  Also fixes two resource defects: `spctre://agents/<agent-id>/audit` took the
  agent ID from the URI authority (always `agents`) instead of the path, and
  `spctre://approvals/queue` was dispatched after the approval-ID route, making
  the queue resource unreachable. Resource read spans now use a bounded route
  label instead of embedding decision, approval, and principal IDs.

## 0.1.3

### Patch Changes

- 6ffe2e5: Release the pending `@opentelemetry/auto-instrumentations-node` range bump.

  The dependency moved from `^0.78.0` to `^0.79.0` in the batched dependency
  update, but no changeset accompanied it, so the published 0.1.2 still resolves
  the older range and every install has been picking up instrumentation a major
  behind what this repository builds and tests against. Also carries the README
  formatting fix that landed with the Python tooling adoption.

  No source change to the server itself.

## 0.1.2

### Patch Changes

- 7871457: Advertise the real package version in the MCP `serverInfo` handshake. The
  version was a hardcoded literal (`"0.2.0"`) that had already drifted from the
  `0.1.1` package version, so clients saw a wrong version on `initialize`. It now
  resolves from `package.json` at runtime and can no longer drift.

## 0.1.1

### Patch Changes

- 51b9686: Prepare the MCP server for standalone npm publication by making its observability runtime self-contained and validating its packed artifact in release readiness.
