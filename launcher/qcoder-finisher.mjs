#!/usr/bin/env node
// Terminal entry point also works in installations without the Qwen UI hook.
import { createFinisherSession } from "./finisher.mjs";
const inks = {
  blue: "94",
  red: "91",
  orange: "38;5;208",
  yellow: "93",
  green: "92",
  purple: "95",
  white: "97",
};
const session = createFinisherSession((text, color) => {
  const stream = color === "red" ? process.stderr : process.stdout;
  stream.write(
    (stream.isTTY && !process.env.NO_COLOR
      ? "\x1b[" + inks[color] + "m" + text + "\x1b[0m"
      : text) + "\n",
  );
});
const args = process.argv.slice(2);
if (args[0] === "/finisher") args.shift();
const raw = args.join(" ");
const close = () => session.close();
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => {
    close();
    if (error.code !== "EPIPE") process.exitCode = 1;
  });
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(sig, close);
try {
  if (!(await session.command(raw)) || (await session.wait()) === false) process.exitCode = 1;
} finally {
  session.close();
}
