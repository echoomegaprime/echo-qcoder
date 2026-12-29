import { z } from "zod";
import { safeText, validateOrder } from "../../../launcher/finisher.mjs";
import { redactText } from "../logging.js";

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{3,59}$/u);
const repo = z.enum(["echo-cli", "echo-landman"]);
const agents = z.number().int().min(1).max(4);
const state = z.enum(["open", "asks", "done", "not code", "needs a look", "dropped"]);
const title = z.string().max(2_000).overwrite(safeText);
const pr = z.number().int().positive().nullish();

export const finisherNoArgs = z.strictObject({});
export const finisherById = z.strictObject({ id });
export const finisherAgents = z.strictObject({ count: agents });
export const finisherOrderRequest = z.strictObject({
  text: z
    .string()
    .min(12)
    .refine((text) => {
      try {
        validateOrder(text);
        return redactText(text) === text;
      } catch {
        return false;
      }
    }, "Supply a clear order of 12–7,000 characters without credentials or command flags.")
    .describe(
      "12–7,000 Unicode characters. State what must change and what must stay the same. Omit credentials.",
    ),
  repo,
});

// Only project the fields clients use. Raw orders can also contain free-form
// notes, prior answers and implementation details which should stay on FORGE.
const activeOrder = z.object({ id, state, title });
const order = activeOrder.extend({
  // Shared reads also include website orders inferred by the installed CLI.
  project: z.enum(["echo-cli", "echo-landman", "build-tracker"]),
  by: z.string().max(40).overwrite(safeText).optional(),
});
const piece = z.object({ title, state: z.enum(["open", "merged", "failed"]), pr });
const question = z.string().max(10_000).overwrite(safeText);
const questionId = z.string().min(1).max(256).overwrite(safeText);
export const finisherQuestionPairs = z.array(z.tuple([questionId, question])).max(1000);
const product = z.object({
  name: title,
  done: z.number().int().nonnegative(),
  of: z.number().int().nonnegative(),
});
const builder = z.object({
  // Auxiliary lane IDs are independent of the 1–4 builder setting.
  lane: z.number().int().positive(),
  title: title.nullable(),
  state: z.enum(["building", "review"]),
  pr,
});

export const finisherOutputs = {
  status: z.object({
    finisher: title.nullable(),
    builders: z.array(builder).max(100),
    agents,
    products: z.record(z.string().regex(/^[\w.-]{1,100}$/u), product),
    orders: z.array(activeOrder).max(10_000),
  }),
  orders: z.strictObject({ orders: z.array(order).max(10_000) }),
  order: order.extend({
    pieces: z.array(piece).max(1000),
    question: question.nullish(),
    words: z.string().max(10_000).overwrite(safeText).nullish(),
  }),
  asks: z.strictObject({ asks: z.array(z.strictObject({ id: questionId, question })).max(1000) }),
  preview: z.strictObject({ repo, characters: z.number().int().min(12).max(7_000), agents }),
  given: z.strictObject({ id, repo, state: z.literal("open") }),
  message: z.strictObject({ message: z.string().min(1).max(1_000).overwrite(safeText) }),
};
