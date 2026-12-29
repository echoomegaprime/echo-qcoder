import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("ESH pane receives only the Qwen preload and retains the desktop mode selector", (t) => {
  const root = mkdtempSync(join(tmpdir(), "qcoder pane [test] "));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const folder = join(root, ".qwen", "echo-esh");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "Start-EchoPane.ps1"),
    [
      "param($Provider,[switch]$Manual,[switch]$Check,[guid]$RunKey)",
      "if (!$Check -or $Provider -ne 'qwen') { throw 'Incorrect entry' }",
      "Write-Output $env:NODE_OPTIONS",
    ].join("\n"),
  );
  const env = {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    NODE_OPTIONS: "--enable-source-maps",
  };
  const result = spawnSync(
    process.platform === "win32" ? "pwsh.exe" : "pwsh",
    ["-NoProfile", "-File", join(import.meta.dirname, "../../launcher/qcoder-esh.ps1"), "-Check"],
    { env, encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--enable-source-maps .*--require=".*finisher-hook\.cjs"/u);
});
