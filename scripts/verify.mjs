import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import git from "isomorphic-git";

const root = path.resolve(import.meta.dirname, "..");
const sourceDirs = new Set(["year-progress", "protocol", "scriptable", "web", "server", "scripts"]);
const sourceExtensions = new Set([".js", ".mjs", ".cjs"]);
const skippedDirs = new Set(["node_modules", ".git", ".cindy-worktrees"]);
const testFilePattern = /^test\/[^/]+\.test\.mjs$/;

const trackedFiles = await git.listFiles({ fs, dir: root });

function isSourceFile(file) {
  const parts = file.split("/");
  return sourceDirs.has(parts[0])
    && !parts.some((part) => skippedDirs.has(part))
    && sourceExtensions.has(path.posix.extname(file));
}

function runNode(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? "");
    process.stderr.write(result.stdout ?? "");
  }
  return result.status;
}

const sourceFiles = trackedFiles.filter(isSourceFile).sort();
const failures = [];
console.log(`verify: checking syntax of ${sourceFiles.length} source file(s)`);
for (const file of sourceFiles) {
  const status = runNode(["--check", file]);
  if (status !== 0) failures.push(file);
}

if (failures.length > 0) {
  console.error(`verify: syntax check failed for ${failures.join(", ")}`);
  process.exit(1);
}
console.log(`verify: syntax check passed for ${sourceFiles.length} file(s)`);

const testFiles = trackedFiles.filter((file) => testFilePattern.test(file)).sort();

if (testFiles.length === 0) {
  console.log("verify: no test/*.test.mjs files found; no tests run");
} else {
  console.log(`verify: running ${testFiles.length} test file(s)`);
  const status = runNode(["--test", ...testFiles]);
  if (status !== 0) {
    console.error("verify: tests failed");
    process.exit(1);
  }
  console.log(`verify: tests passed (${testFiles.length} file(s))`);
}

console.log("verify: passed");
