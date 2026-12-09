# Deployment

## Target

QCoder Console is a private ECHO deployment on HAMMER/FORGE. The MCP server runs beside the Windows launcher and reaches FORGE through the existing governed GPU-lease and SOL paths. A container is deliberately not supplied: containerizing the MCP process while delegating terminal control back to the host would add a privileged host-control bridge and weaken the boundary.

Production uses stable HTTPS at `https://mcp.echo-op.com/oauth-mcp-qcoder-v1`, Streamable HTTP `/mcp`, and the existing ECHO OAuth authority. The route is currently absent and must be deployed before host testing.

## Release procedure

1. Run `scripts/verify-plugin.ps1` and the Inspector smoke.
2. Package with `scripts/package-plugin.ps1` and retain the ZIP plus SHA-256 sidecar.
3. Install exact production dependencies with the lockfile under a dedicated, non-administrator service identity.
4. Supply OAuth/introspection configuration from the secret store; never bake it into the package.
5. Restrict outbound connections to the OAuth authority and governed FORGE endpoints.
6. Start on a staging port, run health/readiness/version and MCP protocol checks, then promote the reverse-proxy route.
7. Run ChatGPT Scan Tools and the golden direct/indirect/negative/authorization/destructive tests.
8. Roll back by restoring the previous versioned package and route, then re-run health and MCP initialization.

The edge must enforce valid TLS, request size/time limits, structured redacted logs, health monitoring, and rate limits. The service must run from a fast local volume; authoritative repository data remains in Git, not SQLite. Back up audit/session evidence only according to the approved retention policy.

## Request size and browser origins

The server reads JSON request bodies of up to 256 KiB. A larger JSON body, or any request whose `Content-Length` is over 256 KiB, gets `413` with `{"error":"request_too_large"}`. A malformed JSON body gets `400` with `{"error":"invalid_json"}`. A `POST /mcp` body that is not `application/json` is refused with `415` whatever its size; when it is sent chunked, with no `Content-Length`, that `415` is the answer and not the `413`. Set the edge's request size limit to 256 KiB or lower so the two agree.

With the default `HOST=127.0.0.1` (and with `localhost` or `::1`), the server checks two headers before anything else:

- `Host` must be `localhost`, `127.0.0.1` or `[::1]`, with any port. Any other value gets `403`. The reverse proxy must therefore send a loopback `Host` to the server, not the public hostname.
- `Origin`, when the request has one, must also be loopback. A request with no `Origin` passes. That covers the Inspector CLI, the smoke client, stdio and server-side connectors such as ChatGPT. A browser page on any other origin that calls the server directly gets `403`.

Both checks are off when `HOST` is a non-loopback address. Then the edge and the OAuth check are the only protection, so bind to a non-loopback address only behind the reverse proxy.

## Compatibility

Keep tool names stable, add optional schema fields rather than changing required fields, preserve safety annotations, and version `ui://qcoder/console/v1` when UI behavior becomes cache-incompatible.
