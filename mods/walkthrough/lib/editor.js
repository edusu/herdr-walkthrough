// Which file an editor opens for a line of a diff, and the arguments that open it.
// Takes the mod's `exec`, like sources.js, so the same code runs under `node --test`.

import { git, READ } from "./sources.js";

/** settings.editor's defaults: Zed. */
export const EDITOR = { command: "zed", args: ["{file}:{line}"], diff: ["--diff", "{old}", "{new}"] };

const strings = (a) => Array.isArray(a) && a.every((s) => typeof s === "string");
// Diff paths may come from an untrusted pull request; these could escape the folder they are joined to.
const safe = (path) => !path.split("/").some((c) => c === "" || c === "." || c === "..");

/** settings.editor, each part that is missing or malformed taken from EDITOR. An empty `diff` means no diff mode. */
export function editorOf(own) {
  return {
    command: typeof own?.command === "string" && own.command.trim() ? own.command.trim() : EDITOR.command,
    args: strings(own?.args) && own.args.length ? own.args : EDITOR.args,
    diff: strings(own?.diff) ? own.diff : EDITOR.diff,
  };
}

/** A template's arguments with {file}, {line}, {old} and {new} filled in; each stays one argument, as no shell reads it. */
export const fillArgs = (template, values) => template.map((a) => a.replace(/\{(file|line|old|new)\}/g, (m, k) => String(values[k] ?? m)));

/**
 * Where each side of a diff's file lives: `rev` a commit or tree ("" the index,
 * null the working tree, undefined when it can't be found); a side the file
 * doesn't have (an added file's old one) is null. `env` lets git read a turn's snapshots.
 * The sides are those loadSections diffs for the source and the file's scope.
 */
export async function sidesOf(exec, top, source, file) {
  let old, now, env = [];
  if (file.scope === "staged") [old, now] = ["HEAD", ""];
  else if (file.scope === "working") [old, now] = ["", null];
  else if (source.kind === "branch") {
    const base = await git(exec, top, ["merge-base", source.base, "HEAD"]);
    [old, now] = [base.ok ? base.out.trim() : undefined, null];
  } else if (source.kind === "commit") [old, now] = [`${source.hash}^`, source.hash];
  else if (source.kind === "range") [old, now] = [source.from, source.to];
  else if (source.kind === "pr") {
    // gh pr diff is against the merge base; both commits are found only when the pull request's objects were fetched.
    const r = await exec("gh", ["pr", "view", String(source.number), "--json", "baseRefOid,headRefOid"], { cwd: top }).catch(() => null);
    let ids = {};
    try { ids = JSON.parse(r?.stdout ?? "{}"); } catch {}
    const base = ids.baseRefOid && ids.headRefOid ? await git(exec, top, ["merge-base", ids.baseRefOid, ids.headRefOid]) : null;
    [old, now] = [base?.ok ? base.out.trim() : undefined, ids.headRefOid || undefined];
  } else if (source.kind === "turn") {
    [old, now] = [source.startTree, source.endTree ?? null];
    env = [`GIT_ALTERNATE_OBJECT_DIRECTORIES=${[...new Set([source.dir, source.endDir ?? source.dir])].map((d) => `${d}/objects`).join(":")}`];
  }
  return {
    old: file.status === "added" ? null : { rev: old, path: file.oldPath ?? file.path },
    new: file.status === "deleted" ? null : { rev: now, path: file.path },
    env,
  };
}

/**
 * A file on disk holding one side: the working file when the side is the
 * working tree or byte-identical to it, so what opens can be edited; else the
 * blob written under `dir`/<short rev>/<path>, keeping its name for the
 * editor's syntax. Null when the side can't be read.
 */
export async function sideFile(exec, top, side, env, dir) {
  if (!safe(side.path)) return null;
  const working = `${top}/${side.path}`;
  if (side.rev === null) return working;
  if (side.rev === undefined) return null;
  const run = (args) => exec("env", [...env, "git", ...READ, ...args], { cwd: top });
  const blob = await run(["rev-parse", "--verify", "-q", `${side.rev}:${side.path}`]);
  if (blob.code !== 0) return null;
  const id = blob.stdout.trim();
  if ((await run(["hash-object", "--", side.path])).stdout?.trim() === id) return working;
  const label = side.rev ? (await run(["rev-parse", "--short", side.rev])).stdout.trim() : "index";
  const out = `${dir}/${label || id.slice(0, 12)}/${side.path}`;
  // Snapshots older than a day go first, so the folder doesn't grow without end.
  const r = await exec("env", [...env, "sh", "-c", 'find "$2" -mindepth 1 -maxdepth 1 -mmin +1440 -exec rm -rf {} + 2>/dev/null; mkdir -p "${1%/*}" && git cat-file blob "$0" > "$1"', id, out, dir], { cwd: top });
  return r.code === 0 ? out : null;
}

/** The file to open for one side ("old" or "new") of a diff's file; the working file when that side can't be read, if it exists; else null. */
export async function fileFor(exec, top, source, file, which, dir) {
  const sides = await sidesOf(exec, top, source, file);
  const found = sides[which] && await sideFile(exec, top, sides[which], sides.env, dir);
  if (found) return found;
  if (!safe(file.path)) return null;
  const working = `${top}/${file.path}`;
  return (await exec("test", ["-f", working])).code === 0 ? working : null;
}

/** Both sides of a diff's file on disk, for the editor's diff: { old, new }, or null when either can't be read. */
export async function diffFiles(exec, top, source, file, dir) {
  const sides = await sidesOf(exec, top, source, file);
  if (!sides.old || !sides.new) return null;
  const [old, now] = await Promise.all([sideFile(exec, top, sides.old, sides.env, dir), sideFile(exec, top, sides.new, sides.env, dir)]);
  return old && now ? { old, new: now } : null;
}
