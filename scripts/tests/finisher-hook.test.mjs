import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { createBridge, transform } from "../../launcher/finisher-hook.cjs";

const ui = "/chunks/startInteractiveUI-QTOSHYWI.js";
const render = "/chunks/chunk-Q2LSAMCI.js";
const snippet = [
  'setCommands(commandService.getCommandsForMode("interactive"))',
  "if(shellModeActive){shellHistory.addCommandToHistory(finalValue)}",
  "onSubmit(finalValue,{deferUntilIdle,submittedPrompt,displayText:submittedValue,humanInput,...pasteExpansions?{pasteExpansions}:{}})",
  "const statusLineRef=(0,import_react87.useRef)(null);",
  "minWidth:0,children:[executionSandbox&&",
].join(";");
const info =
  'itemForDisplay.type==="info"&&(0,import_jsx_runtime32.jsx)(InfoMessage,{text:itemForDisplay.text,linkUrl:itemForDisplay.linkUrl,linkText:itemForDisplay.linkText,presentation:itemForDisplay.presentation})';

test("patch only the tested Ink build, once and as a unit", () => {
  assert.equal(transform("/chunks/other.js", snippet), snippet);
  for (const broken of [snippet.slice(1), snippet + snippet, ""]) {
    assert.equal(transform(ui, broken), broken);
  }
  const patched = transform(ui, snippet);
  assert.match(patched, /\.submit\(humanText/u);
  assert.ok(patched.includes("if(!echoHandled&&shellModeActive)"));
  assert.ok(patched.includes("if(!echoHandled)onSubmit("));
  assert.match(patched, /\.subscribe\(/u);
  assert.match(patched, /\.commands\(/u);
  assert.equal(transform(ui, patched), patched);
  const colored = transform(render, info);
  assert.match(colored, /echoFinisherColor/u);
  assert.ok(colored.includes("InfoMessage"));
  assert.equal(transform(render, colored), colored);
});

function fixture(t) {
  const calls = [],
    rows = [],
    lines = [];
  const state = { polls: 0, closes: 0 };
  const bridge = createBridge(() => (emit) => ({
    async command(raw) {
      calls.push(raw);
      emit("Question?", "blue");
      emit("plain\n/finisher drop one", "white");
      return true;
    },
    async panel() {
      state.polls++;
      return { text: "CLI 2/3", color: "yellow" };
    },
    close() {
      state.closes++;
    },
  }));
  const history = { addItem: (row) => rows.push(row) };
  const off = bridge.subscribe((line) => lines.push(line));
  t.after(() => {
    off();
    bridge.close();
  });
  return { bridge, calls, rows, lines, history, state };
}

test("ordinary prompts and partial names pass through, exact commands never enter prompt history", async (t) => {
  const { bridge, calls, history, rows } = fixture(t);
  assert.equal(bridge.submit("explain /finisher", history, {}), false);
  assert.equal(bridge.submit("/finishers", history, {}), false);
  const raw = 'do keep "$HOME"; €\n  原文';
  assert.equal(bridge.submit("/finisher " + raw, history, {}), true);
  await tick();
  assert.deepEqual(calls, [raw]);
  assert.deepEqual(
    rows.map((r) => r.text),
    ["Question?", "plain\n/finisher drop one"],
  );
  assert.ok(rows.every((r) => r.type === "info"));
  assert.equal(rows[0].echoFinisherColor, "#60a5fa");
});

test("honor disabled commands and reject attachments without submitting a prompt", async (t) => {
  const { bridge, calls, history, rows } = fixture(t);
  const disabled = { getDisabledSlashCommands: () => ["finisher"] };
  assert.deepEqual(bridge.commands([], ["finisher"]), []);
  assert.equal(bridge.commands([], [])[0].name, "finisher");
  assert.equal(bridge.submit("/finisher do ignored", history, disabled), true);
  assert.equal(bridge.submit("/finisher", history, {}, 1), true);
  await tick();
  assert.deepEqual(calls, []);
  assert.equal(rows.length, 2);
});

test("no polling before first use, one shared footer timer, close terminates watch", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { bridge, history, state, lines } = fixture(t);
  t.mock.timers.tick(15000);
  assert.equal(state.polls, 0);
  bridge.submit("/finisher", history, {});
  await tick();
  const off = bridge.subscribe(() => {});
  assert.equal(state.polls, 1);
  assert.equal(lines.at(-1).text, "CLI 2/3");
  t.mock.timers.tick(14999);
  await tick();
  assert.equal(state.polls, 1);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(state.polls, 2);
  off();
  bridge.close();
  bridge.close();
  t.mock.timers.tick(30000);
  await tick();
  assert.equal(state.polls, 2);
  assert.equal(state.closes, 1);
});

test("accidental double submit never repeats an order, no model fallback on startup failure", async (t) => {
  const { bridge, history, calls, rows } = fixture(t);
  for (let n = 0; n < 2; n++)
    assert.equal(bridge.submit("/finisher do test order", history, {}), true);
  await tick();
  assert.deepEqual(calls, ["do test order"]);
  assert.ok(rows.some((row) => row.text.includes("already in progress")));
  const broken = createBridge(async () => {
    throw new Error("unexpected detail");
  });
  assert.equal(broken.submit("/finisher do test order", history, {}), true);
  await tick();
  assert.match(rows.at(-1).text, /Check orders/);
  assert.doesNotMatch(rows.at(-1).text, /unexpected detail/);
  broken.close();
});
