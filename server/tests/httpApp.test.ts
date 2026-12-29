import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StaticPrincipalVerifier } from "../src/auth/staticVerifier.js";
import { createHttpApp, MAX_REQUEST_BODY_BYTES } from "../src/httpApp.js";
import { SessionRepository } from "../src/persistence/sessionRepository.js";
import { QCoderSessionService } from "../src/services/sessionService.js";
import type { ManagedTaskRunner } from "../src/services/taskRunner.js";
import { TranscriptStore } from "../src/services/transcriptStore.js";
import { WorkspaceRegistry } from "../src/services/workspaceRegistry.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function start(): Promise<number> {
  const root = mkdtempSync(join(tmpdir(), "qcoder-http-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const webBundlePath = join(root, "index.html");
  writeFileSync(webBundlePath, "<!doctype html><title>QCoder</title>");
  const runner: ManagedTaskRunner = {
    run: () => new Promise(() => undefined),
    stop: () => Promise.resolve(true),
  };
  const service = new QCoderSessionService({
    // HTTP contract checks need no persistent database. Disk recovery is tested in repository.test.ts.
    repository: new SessionRepository(":memory:"),
    workspaces: new WorkspaceRegistry({ repo: workspace }),
    transcripts: new TranscriptStore(join(root, "transcripts")),
    runner,
    previewSecret: Buffer.alloc(32, 4),
  });
  const verifier = new StaticPrincipalVerifier({
    subject: "echo:commander",
    tenant: "echo-omega-prime",
    clientId: "test",
    scopes: new Set(["qcoder.sessions.read"]),
    expiresAt: 4_102_444_800,
    allowedRoles: new Set(["*"]),
    allowedWorkspaces: new Set(["*"]),
  });
  const app = createHttpApp({
    host: "127.0.0.1",
    verifier,
    service,
    protectedResourceMetadataUrl:
      "https://mcp.example.test/.well-known/oauth-protected-resource/qcoder",
    authorizationServer: "https://auth.example.test",
    resource: "https://mcp.example.test/qcoder",
    webBundlePath,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

function send(
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path ?? "/healthz",
        headers: options.headers,
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.on("end", () =>
          resolve({
            status: incoming.statusCode ?? 0,
            headers: incoming.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}

function jsonBody(bytes: number): string {
  const frame = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "" } });
  return frame.replace('""', `"${"a".repeat(bytes - frame.length)}"`);
}

const jsonHeaders = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

describe("HTTP entrypoint request size", () => {
  it("lets a JSON body between 100 KiB and the limit reach the MCP handler", async () => {
    const port = await start();
    const body = jsonBody(200 * 1024);
    expect(Buffer.byteLength(body)).toBe(200 * 1024);
    const reply = await send(port, { method: "POST", path: "/mcp", headers: jsonHeaders, body });
    expect(reply.status).not.toBe(413);
    expect(reply.text).not.toContain("request_too_large");
  });

  it("accepts a JSON body of exactly the limit", async () => {
    const port = await start();
    const body = jsonBody(MAX_REQUEST_BODY_BYTES);
    const reply = await send(port, { method: "POST", path: "/mcp", headers: jsonHeaders, body });
    expect(reply.status).not.toBe(413);
  });

  it("answers its own JSON 413 for a JSON body over the limit", async () => {
    const port = await start();
    const body = jsonBody(MAX_REQUEST_BODY_BYTES + 1);
    const reply = await send(port, {
      method: "POST",
      path: "/mcp",
      headers: { ...jsonHeaders, "x-correlation-id": "corr-1" },
      body,
    });
    expect(reply.status).toBe(413);
    expect(JSON.parse(reply.text)).toEqual({
      error: "request_too_large",
      correlation_id: "corr-1",
    });
    expect(reply.headers["x-correlation-id"]).toBe("corr-1");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["cache-control"]).toBe("no-store");
  });

  it("answers the same 413 for an oversized body the JSON parser does not read", async () => {
    const port = await start();
    const reply = await send(port, {
      method: "POST",
      path: "/mcp",
      headers: { "content-type": "text/plain" },
      body: "a".repeat(MAX_REQUEST_BODY_BYTES + 1),
    });
    expect(reply.status).toBe(413);
    expect((JSON.parse(reply.text) as { error: string }).error).toBe("request_too_large");
  });

  it("refuses a chunked non-JSON body over the limit without accepting it", async () => {
    const port = await start();
    const reply = await new Promise<Reply>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: "127.0.0.1",
          port,
          method: "POST",
          path: "/mcp",
          headers: {
            "content-type": "text/plain",
            accept: "application/json, text/event-stream",
            "transfer-encoding": "chunked",
          },
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
          incoming.on("end", () =>
            resolve({
              status: incoming.statusCode ?? 0,
              headers: incoming.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      outgoing.on("error", reject);
      outgoing.write("a".repeat(MAX_REQUEST_BODY_BYTES));
      outgoing.end("a".repeat(1024));
    });
    expect(reply.status).toBe(415);
    expect(reply.headers["x-correlation-id"]).toBeTruthy();
  });

  it("refuses a chunked JSON body over the limit with the JSON 413", async () => {
    const port = await start();
    const reply = await new Promise<Reply>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: "127.0.0.1",
          port,
          method: "POST",
          path: "/mcp",
          headers: { ...jsonHeaders, "transfer-encoding": "chunked" },
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
          incoming.on("end", () =>
            resolve({
              status: incoming.statusCode ?? 0,
              headers: incoming.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      outgoing.on("error", reject);
      outgoing.end(jsonBody(MAX_REQUEST_BODY_BYTES + 1));
    });
    expect(reply.status).toBe(413);
    expect((JSON.parse(reply.text) as { error: string }).error).toBe("request_too_large");
  });

  it("answers JSON 400 without a stack trace for a malformed JSON body", async () => {
    const port = await start();
    const reply = await send(port, {
      method: "POST",
      path: "/mcp",
      headers: jsonHeaders,
      body: '{"jsonrpc": ',
    });
    expect(reply.status).toBe(400);
    const parsed = JSON.parse(reply.text) as { error: string; correlation_id: string };
    expect(parsed.error).toBe("invalid_json");
    expect(parsed.correlation_id).toBe(reply.headers["x-correlation-id"]);
    expect(reply.text).not.toMatch(/SyntaxError|node_modules|\bat /u);
  });
});

describe("HTTP entrypoint on a loopback bind", () => {
  it("serves a request that has no Origin header", async () => {
    const port = await start();
    const reply = await send(port, {});
    expect(reply.status).toBe(200);
  });

  it("serves a request whose Origin is loopback", async () => {
    const port = await start();
    const reply = await send(port, { headers: { origin: "http://localhost:5173" } });
    expect(reply.status).toBe(200);
  });

  it("refuses a request whose Origin is another site", async () => {
    const port = await start();
    const reply = await send(port, { headers: { origin: "https://chatgpt.com" } });
    expect(reply.status).toBe(403);
  });

  it("accepts a bracketed IPv6 loopback Host header", async () => {
    const port = await start();
    const reply = await send(port, { headers: { host: `[::1]:${port}` } });
    expect(reply.status).toBe(200);
  });

  it("refuses a Host header that is not loopback", async () => {
    const port = await start();
    const reply = await send(port, { headers: { host: "attacker.example" } });
    expect(reply.status).toBe(403);
  });
});

it("advertises separate scopes for shared Finisher access", async () => {
  const port = await start();
  const reply = await send(port, {
    path: "/.well-known/oauth-protected-resource/oauth-mcp-qcoder-v1",
  });
  const body = JSON.parse(reply.text) as { scopes_supported: string[] };
  expect(body.scopes_supported).toEqual(
    expect.arrayContaining([
      "qcoder.finisher.read",
      "qcoder.finisher.start",
      "qcoder.finisher.write",
      "qcoder.finisher.stop",
    ]),
  );
});
