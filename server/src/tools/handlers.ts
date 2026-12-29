import { AppError, toAppError } from "../errors.js";
import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  getSessionInputSchema,
  listSessionsInputSchema,
  previewTaskInputSchema,
  renderConsoleInputSchema,
  sendTaskInputSchema,
  startSessionInputSchema,
  stopSessionInputSchema,
} from "../schemas/tools.js";
import type { QCoderSessionService } from "../services/sessionService.js";
import type { TokenVerifier } from "../auth/types.js";
import { runFinisher, safeText } from "../../../launcher/finisher.mjs";
import { redactText } from "../logging.js";
import {
  finisherAgents,
  finisherById,
  finisherNoArgs,
  finisherOrderRequest,
  finisherOutputs,
  finisherQuestionPairs,
} from "../schemas/finisher.js";
import { QCODER_CONSOLE_URI, toolDefinitions } from "./definitions.js";

export interface HandlerContext {
  bearerToken: string | null;
  verifier: TokenVerifier;
  service: QCoderSessionService;
  protectedResourceMetadataUrl: string;
}

export type ToolResult = CallToolResult;

function decodeCursor(cursor: string | undefined): string | undefined {
  if (!cursor) return undefined;
  try {
    const value = Buffer.from(cursor, "base64url").toString("utf8");
    if (Number.isNaN(Date.parse(value))) throw new Error("invalid");
    return value;
  } catch {
    throw new AppError("INVALID_INPUT", "The QCoder session cursor is invalid.", 400);
  }
}

function successful(value: Record<string, unknown>, summary: string): ToolResult {
  return { content: [{ type: "text", text: summary }], structuredContent: value };
}

// Only fixed verbs below reach the launcher. Never log arguments, raw orders
// or stderr, and never retry a dispatch after an ambiguous response.
async function finisher(...argv: string[]): Promise<unknown> {
  try {
    return await runFinisher(argv);
  } catch (error) {
    const reason = error instanceof Error ? safeText(redactText(error.message)).slice(0, 220) : "";
    const message = reason || "Finisher is unavailable.";
    const guidance =
      argv[0] === "do"
        ? message.replace(/[.?!]$/u, "") + " — check finisher_orders before resubmitting."
        : message;
    throw new AppError("UNAVAILABLE", guidance, 503);
  }
}

export async function invokeTool(
  context: HandlerContext,
  name: string,
  rawInput: unknown,
): Promise<ToolResult> {
  const definition = toolDefinitions.find((candidate) => candidate.name === name);
  if (!definition)
    return failure(context, new AppError("NOT_FOUND", "That QCoder tool does not exist.", 404));
  try {
    const scope = definition.securitySchemes[0].scopes[0];
    if (!scope)
      throw new AppError("INTERNAL_ERROR", "The QCoder tool has no authorization scope.", 500);
    const principal = await context.verifier.verify(context.bearerToken ?? "", scope);
    let value: unknown;
    switch (name) {
      case "list_qcoder_sessions": {
        const input = listSessionsInputSchema.parse(rawInput);
        const before = decodeCursor(input.cursor);
        const sessions = context.service.listSessions(principal, {
          limit: input.limit,
          ...(input.status ? { status: input.status } : {}),
          ...(before ? { before } : {}),
        });
        const next = sessions.length === input.limit ? sessions.at(-1)?.updated_at : undefined;
        value = { sessions, next_cursor: next ? Buffer.from(next).toString("base64url") : null };
        break;
      }
      case "get_qcoder_session": {
        const input = getSessionInputSchema.parse(rawInput);
        const detail = context.service.getSession(
          principal,
          input.session_id,
          input.transcript_lines,
        );
        value = {
          session: detail.session,
          tasks: detail.tasks,
          transcript: detail.transcript.map((entry, sequence) => ({
            sequence,
            timestamp: entry.at,
            stream: entry.stream,
            text: entry.text,
          })),
        };
        break;
      }
      case "preview_qcoder_task":
        value = {
          ...context.service.previewTask(principal, previewTaskInputSchema.parse(rawInput)),
        };
        break;
      case "start_qcoder_session":
        value = {
          ...(await context.service.startSession(
            principal,
            startSessionInputSchema.parse(rawInput),
          )),
        };
        break;
      case "send_qcoder_task": {
        const result = await context.service.sendTask(
          principal,
          sendTaskInputSchema.parse(rawInput),
        );
        value = {
          session_id: result.session.session_id,
          session_revision: result.session.revision,
          task: result.task,
          queue_position: result.task.queue_position,
          duplicate: result.duplicate,
        };
        break;
      }
      case "stop_qcoder_session":
        value = {
          ...(await context.service.stopSession(principal, stopSessionInputSchema.parse(rawInput))),
        };
        break;
      case "render_qcoder_console": {
        const input = renderConsoleInputSchema.parse(rawInput);
        const current = context.service.getSession(principal, input.session_id, 0).session;
        if (input.expected_revision !== undefined && input.expected_revision !== current.revision) {
          throw new AppError(
            "CONFLICT",
            "The QCoder session changed; refresh it before rendering.",
            409,
          );
        }
        value = {
          rendered: true,
          session_id: current.session_id,
          resource_uri: QCODER_CONSOLE_URI,
        };
        break;
      }
      case "finisher_status":
        finisherNoArgs.parse(rawInput);
        value = await finisher("status");
        break;
      case "finisher_orders":
        finisherNoArgs.parse(rawInput);
        value = { orders: await finisher("orders") };
        break;
      case "finisher_order": {
        const { id } = finisherById.parse(rawInput);
        const order = finisherOutputs.order.parse(await finisher("order", id));
        if (order.id !== id)
          throw new AppError("UNAVAILABLE", "Finisher returned a different order.", 503);
        value = order;
        break;
      }
      case "finisher_asks": {
        finisherNoArgs.parse(rawInput);
        const pairs = finisherQuestionPairs.parse(await finisher("asks"));
        value = { asks: pairs.map(([id, question]) => ({ id, question })) };
        break;
      }
      case "finisher_preview_order": {
        const { text, repo } = finisherOrderRequest.parse(rawInput);
        const { agents } = finisherOutputs.status.parse(await finisher("status"));
        value = { repo, characters: Array.from(text).length, agents };
        break;
      }
      case "finisher_give_order": {
        const { text, repo } = finisherOrderRequest.parse(rawInput);
        const result = finisherOutputs.given.safeParse(await finisher("do", text, "--repo", repo));
        if (!result.success || result.data.repo !== repo)
          throw new AppError(
            "UNAVAILABLE",
            "Check finisher_orders before resubmitting because Finisher did not confirm this order.",
            503,
          );
        value = result.data;
        break;
      }
      case "finisher_set_agents": {
        const { count } = finisherAgents.parse(rawInput);
        value = await finisher("agents", String(count));
        break;
      }
      case "finisher_drop_order": {
        const { id } = finisherById.parse(rawInput);
        value = await finisher("drop", id);
        break;
      }
      default:
        throw new AppError("NOT_FOUND", "That QCoder tool does not exist.", 404);
    }
    const parsed = definition.outputSchema.safeParse(value);
    if (!parsed.success)
      throw new AppError("INTERNAL_ERROR", "QCoder produced an invalid tool result.", 500);
    return successful(parsed.data as Record<string, unknown>, `${definition.title} completed.`);
  } catch (error) {
    return failure(context, error);
  }
}

function failure(context: HandlerContext, error: unknown): ToolResult {
  const normalized = toAppError(error);
  const result: ToolResult = {
    isError: true,
    content: [{ type: "text", text: `${normalized.code}: ${normalized.message}` }],
  };
  if (["AUTH_REQUIRED", "AUTH_INVALID", "SCOPE_REQUIRED"].includes(normalized.code)) {
    const error = normalized.code === "SCOPE_REQUIRED" ? "insufficient_scope" : "invalid_token";
    result._meta = {
      "mcp/www_authenticate": [
        `Bearer resource_metadata="${context.protectedResourceMetadataUrl}", error="${error}"`,
      ],
    };
  }
  return result;
}
