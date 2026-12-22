import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const sourceDirs = ["year-progress", "protocol", "scriptable", "web", "server", "scripts"];
const sourceExtensions = new Set([".js", ".mjs", ".cjs"]);
const skippedDirs = new Set(["node_modules", ".git", ".cindy-worktrees"]);

function collectSourceFiles(relativeDir) {
  const absoluteDir = path.join(root, relativeDir);
  let entries;
  try {
    entries = readdirSync(absoluteDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const relativePath = path.join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      if (!skippedDirs.has(entry.name)) files.push(...collectSourceFiles(relativePath));
    } else if (entry.isFile() && sourceExtensions.has(path.extname(entry.name))) {
      files.push(relativePath);
    }
  }
  return files;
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

const sourceFiles = sourceDirs.flatMap(collectSourceFiles);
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

let testFiles = [];
try {
  testFiles = readdirSync(path.join(root, "test"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
    .map((entry) => path.join("test", entry.name))
    .sort();
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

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
