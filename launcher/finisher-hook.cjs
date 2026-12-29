"use strict";

// Preload only in the Qwen interactive client. Pin the two Ink chunks from
// 0.34.0 so an update cannot leave a partially patched command dispatcher.
const { registerHooks } = require("node:module");
const palette = new Map(
  Object.entries({
    blue: "#60a5fa",
    red: "#ff6363",
    orange: "#fb923c",
    yellow: "#facc15",
    green: "#4ade80",
    purple: "#c084fc",
    white: "#ffffff",
  }),
);
const foreground = (color) => palette.get(color) ?? palette.get("white");
const disabled = (names) => names?.some((name) => name.trim().toLowerCase() === "finisher");

// A completion in the interactive UI only. Model-invocable commands, hooks,
// and the prompt logger never receive orders or the text returned by FORGE.
const completion = {
  kind: "built-in",
  name: "finisher",
  description: "Check builders, give an order or watch work on FORGE",
  action: async () => ({
    type: "message",
    messageType: "warning",
    content: "Enter /finisher at the QCoder prompt.",
  }),
};

function createBridge(start) {
  const listeners = new Set();
  let session, history, timer, latest;
  let closed = false,
    busy = false,
    refreshing = false;
  function emit(text, color) {
    if (!closed)
      history?.addItem({ type: "info", text, echoFinisherColor: foreground(color) }, Date.now());
  }
  async function refresh() {
    if (closed || !listeners.size || refreshing) return;
    refreshing = true;
    try {
      const { text, color } = await session.panel();
      latest = { text, color: foreground(color) };
    } catch {
      latest = { text: "Finisher status unavailable.", color: foreground("yellow") };
    } finally {
      refreshing = false;
    }
    if (!closed) for (const listener of listeners) listener(latest);
  }
  function activate() {
    if (!session || closed || timer || !listeners.size) return;
    void refresh();
    timer = setInterval(refresh, 15000);
    timer.unref?.();
  }
  async function dispatch(raw) {
    busy = true;
    try {
      if (!session) {
        const factory = await start();
        if (closed) return;
        session = factory(emit);
      }
      await session.command(raw);
      activate();
    } catch {
      emit("Finisher unavailable. Check orders before submitting again.", "red");
    } finally {
      busy = false;
    }
  }
  return {
    commands(list, excluded) {
      return disabled(excluded) ? list : [completion, ...list.filter((c) => c.name !== "finisher")];
    },
    submit(text, manager, config, attachments = 0) {
      const match = /^\s*\/finisher(?:\s|$)/iu.exec(text);
      if (!match) return false;
      history = manager;
      if (disabled(config.getDisabledSlashCommands?.())) emit("Finisher is disabled.", "yellow");
      else if (attachments) emit("Remove attachments before using /finisher.", "yellow");
      else if (busy) emit("Finisher request already in progress.", "yellow");
      else if (!closed) void dispatch(text.slice(match[0].length));
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      if (latest) listener(latest);
      activate();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          clearInterval(timer);
          timer = undefined;
        }
      };
    },
    close() {
      if (closed) return;
      closed = true;
      listeners.clear();
      clearInterval(timer);
      session?.close();
      history = undefined;
    },
  };
}

const bridge = "globalThis.__echoFinisher";
const submit =
  "onSubmit(finalValue,{deferUntilIdle,submittedPrompt,displayText:submittedValue,humanInput,...pasteExpansions?{pasteExpansions}:{}})";
const commands = 'setCommands(commandService.getCommandsForMode("interactive"))';
const footer = "const statusLineRef=(0,import_react87.useRef)(null);";
const row = "minWidth:0,children:[executionSandbox&&";
const message =
  'itemForDisplay.type==="info"&&(0,import_jsx_runtime32.jsx)(InfoMessage,{text:itemForDisplay.text,linkUrl:itemForDisplay.linkUrl,linkText:itemForDisplay.linkText,presentation:itemForDisplay.presentation})';
const ui = [
  // Consume expanded human text before Qwen queues, logs or interprets it.
  // Keep all the native input clearing, composition and paste cleanup.
  [
    "if(shellModeActive){shellHistory.addCommandToHistory(finalValue)}",
    "const echoHandled=" +
      bridge +
      ".submit(humanText,uiState.historyManager,config,attachments.length);if(!echoHandled&&shellModeActive){shellHistory.addCommandToHistory(finalValue)}",
  ],
  [submit, "if(!echoHandled)" + submit],
  [
    commands,
    "setCommands(" +
      bridge +
      '.commands(commandService.getCommandsForMode("interactive"),disabled))',
  ],
  [
    footer,
    footer +
      "const [echoLine,setEchoLine]=import_react87.useState(null);import_react87.useEffect(()=>" +
      bridge +
      ".subscribe(setEchoLine),[]);",
  ],
  [
    row,
    'minWidth:0,children:[echoLine&&(0,import_jsx_runtime113.jsx)(Text,{color:echoLine.color,wrap:"truncate",children:echoLine.text}),executionSandbox&&',
  ],
];
const rendering = [
  [
    message,
    'itemForDisplay.type==="info"&&(itemForDisplay.echoFinisherColor?(0,import_jsx_runtime32.jsx)(Text,{color:itemForDisplay.echoFinisherColor,children:itemForDisplay.text}):' +
      message +
      ")",
  ],
];
function transform(url, source) {
  let edits;
  if (url.endsWith("/chunks/startInteractiveUI-QTOSHYWI.js")) edits = ui;
  else if (url.endsWith("/chunks/chunk-Q2LSAMCI.js")) edits = rendering;
  else return source;
  if (
    source.includes(bridge) ||
    source.includes("echoFinisherColor") ||
    edits.some(([anchor]) => source.split(anchor).length !== 2)
  )
    return source;
  for (const [anchor, replacement] of edits) source = source.replace(anchor, () => replacement);
  return source;
}
module.exports = { createBridge, transform };
if (
  registerHooks &&
  /[/\\]cli(?:-entry)?\.js$/iu.test(process.argv[1] ?? "") &&
  process.stdin.isTTY
) {
  const client = createBridge(async () => (await import("./finisher.mjs")).createFinisherSession);
  globalThis.__echoFinisher = client;
  process.once("exit", client.close);
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (!url.includes("/chunks/") || !url.endsWith(".js") || !result.source) return result;
      if (
        !url.endsWith("/chunks/startInteractiveUI-QTOSHYWI.js") &&
        !url.endsWith("/chunks/chunk-Q2LSAMCI.js")
      )
        return result;
      return { ...result, source: transform(url, result.source.toString()) };
    },
  });
}
