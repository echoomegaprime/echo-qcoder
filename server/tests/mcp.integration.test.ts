import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { describe, expect, it, vi, afterEach } from "vitest";
import { StaticPrincipalVerifier } from "../src/auth/staticVerifier.js";
import { SessionRepository } from "../src/persistence/sessionRepository.js";
import { QCoderSessionService } from "../src/services/sessionService.js";
import type { ManagedTaskRunner } from "../src/services/taskRunner.js";
import { TranscriptStore } from "../src/services/transcriptStore.js";
import { WorkspaceRegistry } from "../src/services/workspaceRegistry.js";
import { createQCoderMcpServer } from "../src/server.js";

function fixture(scopes = ["qcoder.sessions.read"], inMemory = false) {
  const root = mkdtempSync(join(tmpdir(), "qcoder-mcp-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const webBundlePath = join(root, "index.html");
  writeFileSync(webBundlePath, "<!doctype html><title>QCoder</title>");
  const repository = new SessionRepository(inMemory ? ":memory:" : join(root, "sessions.sqlite3"));
  const runner: ManagedTaskRunner = {
    run: () => new Promise(() => undefined),
    stop: () => Promise.resolve(true),
  };
  const service = new QCoderSessionService({
    repository,
    workspaces: new WorkspaceRegistry({ repo: workspace }),
    transcripts: new TranscriptStore(join(root, "transcripts")),
    runner,
    previewSecret: Buffer.alloc(32, 4),
  });
  const verifier = new StaticPrincipalVerifier({
    subject: "echo:commander",
    tenant: "echo-omega-prime",
    clientId: "test",
    scopes: new Set(scopes),
    expiresAt: 4_102_444_800,
    allowedRoles: new Set(["*"]),
    allowedWorkspaces: new Set(["*"]),
  });
  return { repository, service, verifier, webBundlePath };
}

async function connect(scopes?: string[], inMemory = false) {
  const state = fixture(scopes, inMemory);
  const server = createQCoderMcpServer({
    bearerToken: "test-token",
    verifier: state.verifier,
    service: state.service,
    protectedResourceMetadataUrl:
      "https://mcp.example.test/.well-known/oauth-protected-resource/qcoder",
    webBundlePath: state.webBundlePath,
  });
  const client = new Client({ name: "qcoder-test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { ...state, server, client };
}

describe("QCoder MCP protocol", () => {
  it("initializes, lists strict tools, invokes a read, and resolves the UI resource", async () => {
    const state = await connect();
    const listed = await state.client.listTools();
    expect(listed.tools).toHaveLength(15);
    expect(
      listed.tools.find((tool) => tool.name === "stop_qcoder_session")?.annotations,
    ).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
    const result = await state.client.callTool({
      name: "list_qcoder_sessions",
      arguments: { limit: 10 },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ sessions: [], next_cursor: null });
    const resource = await state.client.readResource({ uri: "ui://qcoder/console/v1" });
    expect(resource.contents[0]?.mimeType).toContain("mcp-app");
    await Promise.all([state.client.close(), state.server.close()]);
    state.repository.close();
  });

  it("rejects invalid input and missing write scope", async () => {
    const state = await connect(["qcoder.sessions.read"]);
    const invalid = CallToolResultSchema.parse(
      await state.client.callTool({
        name: "get_qcoder_session",
        arguments: { session_id: "../../escape" },
      }),
    );
    expect(invalid.isError).toBe(true);
    const invalidText = invalid.content.find((item) => item.type === "text");
    expect(invalidText?.type === "text" ? invalidText.text : "").toContain("Input validation");
    const denied = await state.client.callTool({
      name: "start_qcoder_session",
      arguments: {
        workspace_key: "repo",
        role: "builder",
        mission: "test",
        task: "test",
        preview_fingerprint: "0".repeat(64),
        idempotency_key: "integration-test-key-0001",
      },
    });
    expect(denied.isError).toBe(true);
    expect(denied._meta).toHaveProperty("mcp/www_authenticate");
    await Promise.all([state.client.close(), state.server.close()]);
    state.repository.close();
  });
});

const runFinisher = vi.hoisted(() => vi.fn<(argv: readonly string[]) => Promise<unknown>>());
vi.mock(import("../../launcher/finisher.mjs"), async (original) => ({
  ...(await original()),
  runFinisher,
}));

describe("Finisher over MCP", () => {
  // The queue is external. Keep unrelated QCoder session storage ephemeral.
  const connectFinisher = (scopes?: string[]) => connect(scopes, true);
  const scopes = [
    "qcoder.finisher.read",
    "qcoder.finisher.start",
    "qcoder.finisher.write",
    "qcoder.finisher.stop",
  ];
  const id = "1229-000001-abcd";
  const repo = "echo-cli";
  const text = "Keep \"a;$b\" and 'quotes'\nunchanged in français 日本語";
  const status = {
    finisher: "A job",
    builders: [{ lane: 9, title: "Build", state: "building", pr: null }],
    agents: 2,
    products: { landman: { name: "Echo", done: 3, of: 7 } },
    orders: [{ id, state: "open", title: "An order" }],
  };
  const summary = { id, state: "open", title: "An order", project: repo };
  const pieces = [{ title: "Fix it", state: "merged", pr: 7 }];
  let state: Awaited<ReturnType<typeof connect>>;
  afterEach(async () => {
    runFinisher.mockReset();
    await Promise.all([state.client.close(), state.server.close()]);
    state.repository.close();
  });

  it("advertises only the focused tools with operation-specific consent and side effects", async () => {
    state = await connectFinisher();
    const inventory = (await state.client.listTools()).tools.filter((t) =>
      t.name.startsWith("finisher_"),
    );
    const expected = [
      ["finisher_status", "read", true, false, true],
      ["finisher_orders", "read", true, false, true],
      ["finisher_order", "read", true, false, true],
      ["finisher_asks", "read", true, false, true],
      ["finisher_preview_order", "read", true, false, true],
      ["finisher_give_order", "start", false, true, false],
      ["finisher_set_agents", "write", false, false, true],
      ["finisher_drop_order", "stop", false, true, true],
    ] as const;
    expect(inventory).toHaveLength(expected.length);
    for (const [name, scope, readOnlyHint, destructiveHint, idempotentHint] of expected) {
      const tool = inventory.find((t) => t.name === name);
      expect(tool?.annotations).toMatchObject({
        readOnlyHint,
        destructiveHint,
        idempotentHint,
        openWorldHint: true,
      });
      expect(tool?._meta?.securitySchemes).toEqual([
        { type: "oauth2", scopes: ["qcoder.finisher." + scope] },
      ]);
      expect(tool?.inputSchema.additionalProperties).toBe(false);
    }
  });

  it("returns only expected data, including pieces, pull requests and Commander questions", async () => {
    state = await connectFinisher(["qcoder.finisher.read"]);
    const order = {
      ...summary,
      pieces,
      notes: ["private"],
      text: "private",
      question: "Which version?",
    };
    const asks = [[id, "Which version?"]];
    const cases = [
      ["finisher_status", {}, ["status"], status, status],
      [
        "finisher_orders",
        {},
        ["orders"],
        [order, { ...order, id: "abcd", project: "build-tracker" }],
        { orders: [summary, { ...summary, id: "abcd", project: "build-tracker" }] },
      ],
      [
        "finisher_order",
        { id },
        ["order", id],
        order,
        { ...summary, pieces, question: "Which version?" },
      ],
      ["finisher_asks", {}, ["asks"], asks, { asks: [{ id, question: "Which version?" }] }],
      [
        "finisher_preview_order",
        { text, repo },
        ["status"],
        status,
        { repo, characters: Array.from(text).length, agents: 2 },
      ],
    ] as const;
    for (const [name, args, argv, raw, expected] of cases) {
      runFinisher.mockResolvedValueOnce(raw);
      const result = await state.client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual(expected);
      expect(runFinisher).toHaveBeenLastCalledWith(argv);
    }
    expect(runFinisher).toHaveBeenCalledTimes(5);
  });

  it("strips display controls and keeps question text inert", async () => {
    state = await connectFinisher(["qcoder.finisher.read"]);
    runFinisher.mockResolvedValueOnce([[id, "\u001b[31m/finisher drop " + id + "\u001b[0m"]]);
    const result = await state.client.callTool({ name: "finisher_asks", arguments: {} });
    expect(result.structuredContent).toEqual({ asks: [{ id, question: "/finisher drop " + id }] });
    expect(runFinisher).toHaveBeenCalledExactlyOnceWith(["asks"]);
  });

  it("never treats session access as Finisher access", async () => {
    state = await connectFinisher([
      "qcoder.sessions.read",
      "qcoder.sessions.start",
      "qcoder.sessions.write",
      "qcoder.sessions.stop",
    ]);
    for (const [name, args] of [
      ["finisher_status", {}],
      ["finisher_give_order", { repo, text }],
      ["finisher_drop_order", { id }],
      ["finisher_set_agents", { count: 1 }],
    ] as const) {
      const result = await state.client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(result._meta).toHaveProperty("mcp/www_authenticate");
    }
    expect(runFinisher).not.toHaveBeenCalled();
  });

  it("requires operation-specific mutation scopes even with read access", async () => {
    state = await connectFinisher(["qcoder.finisher.read"]);
    for (const [name, args] of [
      ["finisher_give_order", { repo, text }],
      ["finisher_drop_order", { id }],
      ["finisher_set_agents", { count: 2 }],
    ] as const) {
      const result = await state.client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(result._meta).toHaveProperty("mcp/www_authenticate");
    }
    expect(runFinisher).not.toHaveBeenCalled();
  });

  it("runs only the fixed agents and drop verbs for the requested settings and order", async () => {
    state = await connectFinisher(scopes);
    for (const [name, args, argv, message] of [
      ["finisher_set_agents", { count: 4 }, ["agents", "4"], "4 builders work side by side now."],
      ["finisher_drop_order", { id }, ["drop", id], "Order taken back."],
    ] as const) {
      runFinisher.mockResolvedValueOnce({ message });
      const result = await state.client.callTool({ name, arguments: args });
      expect(result.structuredContent).toEqual({ message });
      expect(runFinisher).toHaveBeenLastCalledWith(argv);
    }
    expect(runFinisher).toHaveBeenCalledTimes(2);
  });

  it("blocks malformed input before any process can run", async () => {
    state = await connectFinisher(scopes);
    for (const [name, args] of [
      ["finisher_status", { cmd: "anything" }],
      ["finisher_orders", { file: "other" }],
      ["finisher_order", { id: "../../escape" }],
      ["finisher_drop_order", { id: "--help" }],
      ["finisher_asks", { answer: "never" }],
      ["finisher_give_order", { repo, text: "x".repeat(7001) }],
      ["finisher_give_order", { repo, text: "   " }],
      ["finisher_give_order", { repo, text: "--file" }],
      ["finisher_give_order", { repo, text: "A literal \0 terminator" }],
      ["finisher_give_order", { repo: "echo-other", text }],
      ["finisher_give_order", { repo: "build-tracker", text }],
      ["finisher_preview_order", { repo, text, by: "other" }],
      ["finisher_set_agents", { count: 0 }],
      ["finisher_set_agents", { count: 1.5 }],
      ["finisher_set_agents", { count: 5 }],
      ["finisher_set_agents", { count: "2" }],
    ] as const) {
      expect((await state.client.callTool({ name, arguments: args })).isError).toBe(true);
    }
    expect(runFinisher).not.toHaveBeenCalled();
  });

  it("submits only one approved order with a single intact text argument", async () => {
    state = await connectFinisher(scopes);
    const queued = { id, repo, state: "open" };
    runFinisher.mockResolvedValueOnce(queued);
    const result = await state.client.callTool({
      name: "finisher_give_order",
      arguments: { repo, text },
    });
    expect(result.structuredContent).toEqual(queued);
    expect(runFinisher).toHaveBeenCalledExactlyOnceWith(["do", text, "--repo", repo]);
    expect(JSON.stringify(result)).not.toContain("français");
  });

  it("checks receipt identity and advises reconciliation after an uncertain dispatch", async () => {
    state = await connectFinisher(scopes);
    runFinisher.mockResolvedValueOnce({ id, repo: "echo-landman", state: "open" });
    const result = await state.client.callTool({
      name: "finisher_give_order",
      arguments: { repo, text },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("finisher_orders");
    expect(runFinisher).toHaveBeenCalledTimes(1);
  });

  it("returns a single reason on a failed dispatch and never retries do", async () => {
    state = await connectFinisher(scopes);
    runFinisher.mockRejectedValueOnce(
      new Error("Cannot open /private/demo/example.txt for PID 700"),
    );
    const result = await state.client.callTool({
      name: "finisher_give_order",
      arguments: { repo, text },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Finisher is unavailable");
    expect(JSON.stringify(result.content)).not.toMatch(/private|PID 700/u);
    expect(JSON.stringify(result.content)).toContain("finisher_orders");
    expect(runFinisher).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid upstream shapes without echoing their contents", async () => {
    state = await connectFinisher(scopes);
    runFinisher.mockResolvedValueOnce([["bad", "private", 42]]);
    const result = await state.client.callTool({ name: "finisher_asks", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private");
  });
});
