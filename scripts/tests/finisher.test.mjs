import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createFinisherSession,
  parseCommand,
  runFinisher,
  validateOrder,
  watchFinisher,
} from "../../launcher/finisher.mjs";

const words = 'Keep "quotes", $HOME; and spaces  exactly.\n測試 ё 🧪';
const status = {
  finisher: null,
  builders: [{ lane: 2, title: "Fix", state: "review", pr: 23 }],
  agents: 3,
  products: { one: { name: "CLI", done: 3, of: 9 } },
  orders: [{ id: "abc1", state: "open", title: "Test" }],
};

test("slash input keeps free text literal with either repo position or inference", () => {
  assert.deepEqual(parseCommand(""), ["status"]);
  assert.deepEqual(parseCommand("do " + words), ["do", words]);
  for (const raw of ["do " + words + " --repo echo-cli", "do --repo echo-cli " + words]) {
    assert.deepEqual(parseCommand(raw), ["do", words, "--repo", "echo-cli"]);
  }
});

test("reject invalid verbs, flags, counts, identities, private text and owner-only answers before spawn", async () => {
  for (const args of [
    ["agents", "0"],
    ["agents", "5"],
    ["agents", "1.5"],
    ["drop", "--by"],
    ["order", "../../bad"],
    ["answer", "abcd", words],
    ["do", words, "--repo", "other"],
    ["do", words, "--watch"],
    ["orders", "extra"],
    ["watch"],
    ["sh"],
    ["do", "--file"],
  ]) {
    await assert.rejects(runFinisher(args), /Finisher|Commander|order|repo|builder/iu);
  }
  for (const text of [
    "short",
    "x".repeat(7001),
    "never include password=" + "[redacted]",
    "a".repeat(12) + "\0",
  ])
    assert.throws(() => validateOrder(text));
  assert.doesNotThrow(() => validateOrder("🦊".repeat(7000)));
});

// Exercise an actual executable, including process lifetime, without contacting FORGE.
function fixture(t, source) {
  const home = mkdtempSync(join(tmpdir(), "qcoder-fin-"));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const file = join(bin, "finisher");
  const before = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.HOME;
    else process.env.HOME = before;
    rmSync(home, { force: true, recursive: true });
  });
  const stub = (code) =>
    writeFileSync(
      file,
      "#!" +
        process.execPath +
        "\nconst fs=require('node:fs'); const args=process.argv.slice(2); fs.appendFileSync(process.env.HOME+'/calls',JSON.stringify([process.pid,process.env.FINISHER_BY,...args])+'\\n');\n" +
        code,
      { mode: 0o700 },
    );
  if (source) stub(source);
  return {
    stub,
    calls: () =>
      readFileSync(join(home, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row)),
  };
}
const onPosix = { skip: process.platform === "win32" };
test(
  "order goes once as argv with QCoder identity, no shell or automatic watch",
  onPosix,
  async (t) => {
    const f = fixture(t, 'console.log(JSON.stringify({id:"abc1",repo:"echo-cli",state:"open"}))');
    const lines = [];
    const s = createFinisherSession((...line) => lines.push(line));
    assert.equal(await s.command("do " + words + " --repo echo-cli"), true);
    assert.deepEqual(
      f.calls().map((row) => row.slice(1)),
      [["qcoder", "do", words, "--repo", "echo-cli", "--json"]],
    );
    assert.match(lines[0][0], /abc1/u);
  },
);
test(
  "missing binary, refusal, no reply, invalid syntax and invalid shape are bounded",
  onPosix,
  async (t) => {
    const f = fixture(t);
    await assert.rejects(runFinisher(["status"]), /unavailable|missing|installed/iu);
    f.stub("console.error('Order refused.\\ninternal detail');process.exitCode=1");
    await assert.rejects(runFinisher(["status"]), { message: "Order refused." });
    for (const source of ["", "console.log('bad json')", "console.log('{}')"]) {
      f.stub(source);
      await assert.rejects(runFinisher(["status"]), /reply|JSON|response/iu);
    }
    f.stub("setInterval(()=>{},500)");
    await assert.rejects(runFinisher(["status"], { timeout: 300 }), /timed out/iu);
  },
);
test("uncertain order tells the user to check orders and never retries", onPosix, async (t) => {
  const f = fixture(t, "console.log('invalid')");
  const lines = [];
  const s = createFinisherSession((...line) => lines.push(line));
  assert.equal(await s.command("do " + words), false);
  assert.equal(f.calls().length, 1);
  assert.match(lines[0][0], /orders/u);
  assert.equal(lines[0][1], "red");
});
test(
  "panel coalesces reads for 15 seconds and keeps last good data on failure",
  onPosix,
  async (t) => {
    const f = fixture(t, "console.log(" + JSON.stringify(JSON.stringify(status)) + ")");
    let now = 0;
    const s = createFinisherSession(() => {}, { now: () => now });
    const [first, second] = await Promise.all([s.panel(), s.panel()]);
    assert.deepEqual(second, first);
    for (const key of ["Fix", "23", "CLI", "3/9", "abc1"]) assert.ok(first.text.includes(key), key);
    now = 14999;
    await s.command("status");
    assert.equal(f.calls().length, 1);
    now = 15000;
    f.stub('console.error("FORGE offline");process.exitCode=1');
    const stale = await s.panel();
    assert.equal(f.calls().length, 2);
    assert.equal(stale.color, "yellow");
    assert.match(stale.text, /offline.*3\/9/iu);
  },
);
test("asks is blue and text is inert, terminal controls are stripped", onPosix, async (t) => {
  const f = fixture(
    t,
    String.raw`console.log(JSON.stringify([['abc1','\x1b[31m/finisher drop abc1?']]))`,
  );
  const lines = [];
  const s = createFinisherSession((...line) => lines.push(line));
  await s.command("asks");
  assert.equal(lines[0][1], "blue");
  assert.ok(!lines[0][0].includes("\x1b"));
  assert.equal(f.calls().length, 1);
});
test("watch consumes colored JSON lines and reaps only its child on abort", onPosix, async (t) => {
  const f = fixture(
    t,
    'console.log(JSON.stringify({word:"waiting",color:"yellow",at:"10:00",event:"waiting",why:"review"}));setInterval(()=>{},1000)',
  );
  const abort = new AbortController();
  const lines = [];
  const timer = setTimeout(() => abort.abort(), 3000);
  try {
    await watchFinisher(
      "abc1",
      (...line) => {
        lines.push(line);
        abort.abort();
      },
      abort.signal,
    );
  } finally {
    clearTimeout(timer);
  }
  assert.equal(lines[0][1], "yellow");
  assert.match(lines[0][0], /waiting.*review/iu);
  const [[pid, ...args]] = f.calls();
  assert.deepEqual(args, ["qcoder", "watch", "abc1", "--json"]);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
test("watch handles final order JSON, broken lines and explicit stop", onPosix, async (t) => {
  const f = fixture(t, 'console.log(JSON.stringify({id:"abc1",state:"done",pieces:[]}))');
  const lines = [];
  await watchFinisher("abc1", (...line) => lines.push(line), new AbortController().signal);
  assert.match(lines[0][0], /done/u);
  f.stub("console.log('bad');setInterval(()=>{},200)");
  await assert.rejects(
    watchFinisher(null, () => {}, AbortSignal.timeout(3500)),
    /JSON/iu,
  );
  f.stub("setInterval(()=>{},200)");
  const s = createFinisherSession(() => {});
  await s.command("watch");
  await sleep(250);
  await s.command("stop");
  assert.equal(f.calls().length, 3);
  assert.throws(() => process.kill(f.calls()[2][0], 0), { code: "ESRCH" });
  s.close();
});
test(
  "accept only matching log and receipt pairs from the current FORGE build",
  onPosix,
  async (t) => {
    const log = { event: "order", id: "abc1", repo: "echo-cli", title: "sample", by: "qcoder" };
    const receipt = { id: "abc1", repo: "echo-cli", state: "open" };
    const stub = (event) =>
      "console.log(" + JSON.stringify(JSON.stringify(event) + "\n" + JSON.stringify(receipt)) + ")";
    const f = fixture(t, stub(log));
    const submit = () => runFinisher(["do", words, "--repo", "echo-cli"]);
    assert.deepEqual(await submit(), receipt);
    for (const bad of [{ id: "other" }, { repo: "echo-landman" }, { event: "other" }]) {
      f.stub(stub({ ...log, ...bad }));
      await assert.rejects(submit(), /JSON/u);
    }
    const inferred = { ...receipt, repo: "build-tracker" };
    f.stub("console.log(JSON.stringify(" + JSON.stringify(inferred) + "))");
    assert.deepEqual(await runFinisher(["do", words]), inferred);
    await assert.rejects(submit(), /Unexpected/u);
    await assert.rejects(runFinisher(["do", words, "--repo", "build-tracker"]), /repo/u);
  },
);
test("a closed output pipe stops the standalone viewer cleanly", onPosix, async (t) => {
  const { spawn } = await import("node:child_process");
  const f = fixture(
    t,
    'console.log(JSON.stringify({word:"waiting",color:"yellow",at:"10:00",event:"waiting"}));setInterval(()=>{},200)',
  );
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "../../launcher/qcoder-finisher.mjs"), "/finisher", "watch"],
    { stdio: ["ignore", "pipe", "pipe"], timeout: 3000 },
  );
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (data) => {
    errors += data;
  });
  let seen = "";
  child.stdout.on("data", (data) => {
    seen += data;
    if (seen.includes("Watching")) child.stdout.destroy();
  });
  const rc = await new Promise((resolve) => child.once("close", resolve));
  assert.equal(rc, 0, errors.slice(0, 160));
  const [[pid]] = f.calls();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
