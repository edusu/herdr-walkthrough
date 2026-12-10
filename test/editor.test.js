import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EDITOR, editorOf, fillArgs, fileFor, diffFiles } from "../mods/walkthrough/lib/editor.js";

const exec = (cmd, args, { cwd } = {}) => new Promise((resolve) => execFile(cmd, args, { cwd },
  (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout, stderr })));
const git = (cwd, ...args) => exec("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd }).then((r) => r.stdout.trim());

test("each side opens the working file when it matches, else a snapshot of its blob", async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "walkthrough-editor-"))), dir = join(top, ".snapshots");
  t.after(() => rmSync(top, { recursive: true, force: true }));
  await git(top, "init", "-q", "-b", "main");
  writeFileSync(join(top, "a.txt"), "one\n");
  await git(top, "add", "-A"); await git(top, "commit", "-qm", "first");
  const first = await git(top, "rev-parse", "--short", "HEAD");
  writeFileSync(join(top, "a.txt"), "two\n");
  await git(top, "commit", "-qam", "second");
  const second = await git(top, "rev-parse", "HEAD");

  const commit = { kind: "commit", hash: second }, file = { scope: "commit", path: "a.txt", oldPath: null, status: "modified" };
  assert.equal(await fileFor(exec, top, commit, file, "new", dir), join(top, "a.txt"));
  const old = await fileFor(exec, top, commit, file, "old", dir);
  assert.equal(old, join(dir, first, "a.txt"));
  assert.equal(readFileSync(old, "utf8"), "one\n");
  assert.deepEqual(await diffFiles(exec, top, commit, file, dir), { old, new: join(top, "a.txt") });

  // An unstaged edit: its old side is the index, which the working file no longer matches.
  writeFileSync(join(top, "a.txt"), "three\n");
  const working = { ...file, scope: "working" };
  assert.equal(readFileSync(await fileFor(exec, top, { kind: "unstaged" }, working, "old", dir), "utf8"), "two\n");
  assert.equal(await fileFor(exec, top, { kind: "unstaged" }, working, "new", dir), join(top, "a.txt"));

  // An added file has no old side: no diff, and Open falls back to the working file.
  const added = { ...file, status: "added" };
  assert.equal(await diffFiles(exec, top, commit, added, dir), null);
  assert.equal(await fileFor(exec, top, commit, added, "old", dir), join(top, "a.txt"));
});

test("a path that could leave the repository or the snapshot folder opens nothing", async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "walkthrough-editor-"))), top = join(base, "repo"), dir = join(top, ".snapshots");
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(top);
  await git(top, "init", "-q", "-b", "main");
  writeFileSync(join(top, "a.txt"), "one\n");
  await git(top, "add", "-A"); await git(top, "commit", "-qm", "first");
  writeFileSync(join(base, "outside.txt"), "outside\n");
  const commit = { kind: "commit", hash: await git(top, "rev-parse", "HEAD") };

  for (const path of ["../outside.txt", join(base, "outside.txt")]) {
    for (const scope of ["commit", "working"]) {
      const file = { scope, path, oldPath: null, status: "modified" };
      assert.equal(await fileFor(exec, top, commit, file, "new", dir), null);
      assert.equal(await fileFor(exec, top, commit, file, "old", dir), null);
      assert.equal(await diffFiles(exec, top, commit, file, dir), null);
    }
  }
  assert.deepEqual(readdirSync(base).sort(), ["outside.txt", "repo"]);
  assert.equal(readFileSync(join(base, "outside.txt"), "utf8"), "outside\n");
});

test("settings.editor fills in from the defaults the schema declares, and each argument stays one", () => {
  const schema = JSON.parse(readFileSync(new URL("../mods/walkthrough/mod.schema.json", import.meta.url), "utf8"));
  assert.deepEqual(schema.properties.settings.properties.editor.default, EDITOR);
  assert.deepEqual(editorOf({ command: "code", args: ["-g", "{file}:{line}"], diff: [] }), { command: "code", args: ["-g", "{file}:{line}"], diff: [] });
  assert.deepEqual(editorOf({ args: "nope" }), EDITOR);
  assert.deepEqual(fillArgs(EDITOR.args, { file: "/a b; rm x.txt", line: 3 }), ["/a b; rm x.txt:3"]);
});
