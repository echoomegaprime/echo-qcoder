import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { open, realpath } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";

const idPattern = /^[a-z0-9][a-z0-9-]{3,59}$/u;
const repos = ["echo-cli", "echo-landman"];
const colors = ["blue", "red", "orange", "yellow", "green", "purple", "white"];
const sensitive =
  /\b(?:bearer\s+\S+|(?:[\w-]*(?:api[_-]?key|token|password|secret)|authorization|cookie|key)["']?\s*[:=]\s*\S+|(?:sk|pk|rk)-[\w-]{8,}|gh[pousr]_[\w-]{12,}|github_pat_\S+)|-----BEGIN [\w ]*PRIVATE KEY-----/iu;
export const safeText = (value) => {
  const text = stripVTControlCharacters(String(value ?? ""))
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .trim();
  return sensitive.test(text) ? "[private text withheld]" : text;
};
const validId = (value) => typeof value === "string" && idPattern.test(value);
export function validateOrder(text) {
  if (
    typeof text !== "string" ||
    [...text.trim()].length < 12 ||
    [...text].length > 7000 ||
    !text.isWellFormed() ||
    text.includes("\0")
  )
    throw new Error("Use a clear Finisher order of 12 to 7,000 characters.");
  if (sensitive.test(text)) throw new Error("Remove private information from the order.");
}
function validate(argv) {
  if (!Array.isArray(argv) || !argv.every((arg) => typeof arg === "string"))
    throw new Error("Invalid Finisher arguments.");
  const [verb, arg, option, repo] = argv;
  switch (verb) {
    case "status":
    case "orders":
    case "asks":
      if (argv.length === 1) return;
      break;
    case "order":
    case "drop":
      if (argv.length === 2 && validId(arg)) return;
      break;
    case "agents":
      if (argv.length === 1 || (argv.length === 2 && /^[1-4]$/u.test(arg))) return;
      break;
    case "answer":
      throw new Error("Only Commander can answer in the signed ESH terminal.");
    case "do":
      validateOrder(arg);
      if (argv.length === 2 || (argv.length === 4 && option === "--repo" && repos.includes(repo)))
        return;
      throw new Error("Choose a Finisher repo of echo-cli or echo-landman.");
  }
  throw new Error("Invalid Finisher command or arguments.");
}

// Only consume the verb and the repo selector. Quotes, newlines and shell
// metacharacters in the body are data, never syntax.
export function parseCommand(raw) {
  const input = raw.trimStart();
  if (!input) return ["status"];
  if (!/^do\s/u.test(input)) return input.trim().split(/\s+/u);
  const rest = input.replace(/^do\s+/u, "");
  const before = /^--repo\s+(\S+)\s+([\s\S]*)$/u.exec(rest);
  const after = /^([\s\S]*?)\s+--repo\s+(\S+)\s*$/u.exec(rest);
  let text = before?.[2] ?? after?.[1] ?? rest;
  const repo = before?.[1] ?? after?.[2];
  const file = /^--file\s+(.+)$/u.exec(text);
  if (file) text = file[1].replace(/^"(.+)"$/u, "$1");
  return ["do", ...(file ? ["--file"] : []), text, ...(repo ? ["--repo", repo] : [])];
}

// Only the interactive command may read a file. The MCP boundary takes text.
async function fileOrder(path) {
  const root = await realpath(".");
  const source = await realpath(path);
  const rel = relative(root, source);
  if (isAbsolute(rel) || rel.split(/[\\/]/u)[0] === ".." || !/\.(?:md|txt)$/iu.test(source))
    throw new Error();
  const handle = await open(source, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 28000) throw new Error();
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

const windows = process.platform === "win32";
function invocation(args) {
  if (!windows) return [join(homedir(), ".local", "bin", "finisher"), args];
  if (args[0] === "watch") {
    // The terminal sends HUP on disconnect, even during a long silent watch.
    // Match finisher.ps1's packed argv protocol. No raw input in SSH syntax.
    const packed = Buffer.from(JSON.stringify(args))
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_");
    return [
      join(process.env.SystemRoot, "System32", "OpenSSH", "ssh.exe"),
      [
        "-tt",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "forge",
        "env",
        "FINISHER_BY=qcoder",
        "FINISHER_COLOR=0",
        "/home/forge/.local/bin/finisher",
        "--packed",
        packed,
      ],
    ];
  }
  return [
    join(process.env.ProgramFiles, "PowerShell", "7", "pwsh.exe"),
    [
      "-NoProfile",
      "-NoLogo",
      "-NonInteractive",
      "-File",
      String.raw`E:\ECHO_RUNTIME\quench\bin\finisher.ps1`,
      ...args,
    ],
  ];
}

function parseJson(text) {
  if (!text.trim()) throw new Error("Finisher sent no reply.");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON from Finisher.");
  }
}

function execute(argv, { timeout = 20000, signal, onLine } = {}) {
  if (signal?.aborted) return Promise.resolve("");
  const [path, args] = invocation([...argv, "--json"]);
  const env = { FINISHER_BY: "qcoder", FINISHER_COLOR: "0" };
  for (const key of [
    "HOME",
    "PATH",
    "LANG",
    "LC_ALL",
    "USER",
    "USERPROFILE",
    "SystemRoot",
    "ProgramFiles",
    "ProgramData",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "PATHEXT",
    "SSH_AUTH_SOCK",
    "XDG_RUNTIME_DIR",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(path, args, {
      shell: false,
      windowsHide: true,
      detached: !windows,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    let buffer = "",
      stderr = "",
      failure,
      stopped = false;
    const kill = () => {
      if (stopped || !child.pid) return;
      stopped = true;
      try {
        if (windows) {
          if (onLine) child.kill();
          else
            spawn(
              join(process.env.SystemRoot, "System32", "taskkill.exe"),
              ["/pid", String(child.pid), "/T", "/F"],
              { windowsHide: true, stdio: "ignore" },
            ).on("error", () => child.kill());
        } else process.kill(-child.pid, "SIGKILL");
      } catch {
        /* Already reaped. */
      }
    };
    const fail = (error) => {
      failure ??= error;
      kill();
    };
    const timer = onLine ? null : setTimeout(() => fail(new Error("Finisher timed out.")), timeout);
    const abort = () => kill();
    signal?.addEventListener("abort", abort, { once: true });
    if (onLine) process.once("exit", kill);
    child.on("error", () => fail(new Error("Finisher is missing or unavailable.")));
    child.stderr.setEncoding("utf8").on("data", (data) => {
      stderr = (stderr + data).slice(0, 4096);
    });
    child.stdout.setEncoding("utf8").on("data", (data) => {
      if (stopped) return;
      buffer += data;
      if (buffer.length > (onLine ? 1024 * 1024 : 16 * 1024 * 1024)) {
        fail(new Error("Finisher response too large."));
        return;
      }
      if (!onLine) return;
      try {
        let index;
        while (!stopped && (index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line) onLine(parseJson(line));
        }
      } catch (error) {
        fail(error);
      }
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (onLine) process.off("exit", kill);
      if (failure) return reject(failure);
      if (signal?.aborted) return resolve("");
      if (code !== 0) {
        const reason = safeText(stderr.split(/[\r\n]/u)[0]).slice(0, 220);
        return reject(new Error(reason || "Finisher could not reach FORGE."));
      }
      if (onLine && buffer.trim()) {
        try {
          onLine(parseJson(buffer));
        } catch (error) {
          return reject(error);
        }
      }
      resolve(buffer);
    });
  });
}

export async function runFinisher(argv, { timeout, signal } = {}) {
  validate(argv);
  const verb = argv[0];
  const text = await execute(argv, { timeout, signal });
  if (verb === "agents" || verb === "drop") {
    if (!text.trim()) throw new Error("Finisher sent no reply.");
    return { message: safeText(text) };
  }
  // Some FORGE builds echo the order log record before the receipt.
  // Never guess which ID won, or retry a write with an uncertain outcome.
  const lines = text.trim().split(/\r?\n/u);
  let doc;
  if (verb === "do" && lines.length === 2) {
    const entry = parseJson(lines[0]);
    doc = parseJson(lines[1]);
    if (entry?.event !== "order" || entry.id !== doc?.id || entry.repo !== doc?.repo)
      throw new Error("Conflicting Finisher JSON receipt.");
  } else {
    doc = parseJson(text);
  }
  const ok = {
    status: () =>
      Array.isArray(doc?.builders) &&
      Array.isArray(doc.orders) &&
      doc.products &&
      typeof doc.products === "object" &&
      Number.isInteger(doc.agents),
    orders: () => Array.isArray(doc) && doc.every((item) => validId(item?.id)),
    asks: () => Array.isArray(doc) && doc.every((item) => Array.isArray(item) && item.length === 2),
    order: () => doc?.id === argv[1] && Array.isArray(doc.pieces),
    do: () =>
      validId(doc?.id) &&
      doc.state === "open" &&
      // An unscoped terminal order can be routed to the Landman website.
      (argv[3] ? doc.repo === argv[3] : repos.includes(doc.repo) || doc.repo === "build-tracker"),
  };
  if (!ok[verb]()) throw new Error("Unexpected Finisher JSON response.");
  return doc;
}

function orderColor(state) {
  if (state === "asks") return "blue";
  if (["done", "merged"].includes(state)) return "green";
  if (["failed", "needs a look"].includes(state)) return "red";
  return state === "open" ? "purple" : "yellow";
}
function withPr(item) {
  return item.pr ? " PR #" + item.pr : "";
}
function renderOrder(order, emit) {
  emit([order.id, order.state, order.title].filter(Boolean).join(" · "), orderColor(order.state));
  for (const piece of order.pieces ?? [])
    emit(piece.state + " " + piece.title + withPr(piece), orderColor(piece.state));
  if (order.question) emit("Commander · " + order.question, "blue");
  if (order.words) emit(order.words, "white");
}
export async function watchFinisher(id, emit, signal) {
  if (id != null && !validId(id)) throw new Error("Invalid Finisher order id.");
  const output = (text, color) => emit(safeText(text), color);
  await execute(["watch", ...(id ? [id] : [])], {
    signal,
    onLine: (event) => {
      if (validId(event?.id) && event.state && Array.isArray(event.pieces))
        return renderOrder(event, output);
      if (typeof event?.word !== "string" || typeof event.event !== "string")
        throw new Error("Invalid Finisher watch JSON.");
      const info =
        event.title ||
        event.why ||
        event.words ||
        event.goal ||
        event.job ||
        event.slug ||
        (event.met != null ? event.met + "/" + event.of : "");
      output(
        [event.at, event.word, info].filter(Boolean).join(" ") + withPr(event),
        colors.includes(event.color) ? event.color : "white",
      );
    },
  });
}
function panelLine(doc) {
  const builders = doc.builders.map(
    (b) => "B" + b.lane + " " + b.state + " " + b.title + withPr(b),
  );
  const products = Object.values(doc.products).map((p) => p.name + " " + p.done + "/" + p.of);
  const orders = doc.orders.map((o) => o.id + (o.state === "open" ? "" : " " + o.state));
  const text = [
    "Finisher " + doc.builders.length + " active · " + doc.agents + " configured",
    ...products,
    "Orders " + orders.length,
    ...builders,
    ...orders,
  ].join(" · ");
  const color = doc.orders.some((o) => o.state === "asks")
    ? "blue"
    : doc.orders.some((o) => o.state === "needs a look")
      ? "yellow"
      : builders.length
        ? "purple"
        : "white";
  return { text: safeText(text), color };
}

// Keep the last successful snapshot. A timer tick and an explicit request
// share one in-flight read and the same cooldown, including after failures.
export function createFinisherSession(emit, { now = Date.now } = {}) {
  let next = -Infinity,
    pending,
    last,
    warning,
    watch,
    closed = false;
  const send = (text, color = "white") => {
    if (!closed) emit(safeText(text), color);
  };
  const panel = async () => {
    if (!closed && !pending && now() >= next) {
      next = now() + 15000;
      pending = runFinisher(["status"])
        .then((doc) => {
          last = { line: panelLine(doc), doc };
          warning = undefined;
        })
        .catch((error) => {
          warning = safeText(error.message);
        })
        .finally(() => {
          pending = undefined;
        });
    }
    await pending;
    if (warning || !last)
      return {
        text:
          (warning || "Finisher unavailable.") + (last ? " · Last known · " + last.line.text : ""),
        color: "yellow",
      };
    return last.line;
  };
  async function command(raw) {
    if (closed) return false;
    const args = parseCommand(raw);
    const [verb, arg] = args;
    try {
      if (verb === "status" && args.length === 1) {
        const line = await panel();
        send(line.text, line.color);
        if (last) {
          for (const order of last.doc.orders) renderOrder(order, send);
        }
        return Boolean(last);
      }
      if (
        (verb === "stop" && args.length === 1) ||
        (verb === "watch" && arg === "stop" && args.length === 2)
      ) {
        if (watch) {
          watch.abort.abort();
          await watch.done;
        }
        send("Watch stopped. Orders continue.", "green");
        return true;
      }
      if (verb === "watch" && args.length <= 2) {
        if (arg !== undefined && !validId(arg)) throw new Error("Invalid Finisher order id.");
        if (watch) throw new Error("Use /finisher stop before starting another watch.");
        const abort = new AbortController();
        const done = watchFinisher(arg, send, abort.signal)
          .catch((error) => {
            send(error.message, "red");
            return false;
          })
          .finally(() => {
            watch = undefined;
          });
        watch = { abort, done };
        send("Watching · /finisher stop ends only this watch.", "purple");
        return true;
      }
      if (verb === "do" && arg === "--file") {
        let text;
        try {
          text = await fileOrder(args[2]);
        } catch {
          throw new Error("Use a readable .md or .txt file inside this workspace.");
        }
        args.splice(1, 2, text);
      }
      const doc = await runFinisher(args);
      switch (verb) {
        case "orders":
          if (!doc.length) send("No orders.");
          for (const order of doc)
            renderOrder({ id: order.id, state: order.state, title: order.title }, send);
          break;
        case "order":
          renderOrder(doc, send);
          break;
        case "asks":
          if (!doc.length) send("No questions for Commander.", "green");
          for (const [id, question] of doc) send(id + " · " + question, "blue");
          break;
        case "do":
          send("Open · " + doc.repo + " · /finisher watch " + doc.id, "green");
          break;
        default:
          send(doc.message, "green");
      }
      return true;
    } catch (error) {
      send(
        error.message + (verb === "do" ? " Check /finisher orders before resubmitting." : ""),
        "red",
      );
      return false;
    }
  }
  return {
    panel,
    command,
    wait: async () => watch?.done,
    close: () => {
      closed = true;
      watch?.abort.abort();
    },
  };
}
