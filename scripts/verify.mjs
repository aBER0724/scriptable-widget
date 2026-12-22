import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { ESLint } from "eslint"
import * as prettier from "prettier"
import {
  absolute,
  formatFiles,
  lineCountFiles,
  lintFiles,
  root,
  sourceFiles,
  testFiles,
  trackedFiles
} from "./gate-files.mjs"

const maxLines = 1000

function runNode(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" })
  if (result.error) throw result.error
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? "")
    process.stderr.write(result.stdout ?? "")
  }
  return result.status
}

function countLines(text) {
  if (text.length === 0) return 0
  const lines = text.split(/\r\n|\r|\n/)
  if (lines.at(-1) === "") lines.pop()
  return lines.length
}

const failures = []
console.log(`verify: checking syntax of ${sourceFiles.length} source file(s)`)
for (const file of sourceFiles) {
  const status = runNode(["--check", file])
  if (status !== 0) failures.push(file)
}
if (failures.length > 0) {
  console.error(`verify: syntax check failed for ${failures.join(", ")}`)
  process.exit(1)
}
console.log(`verify: syntax check passed for ${sourceFiles.length} file(s)`)

const unformatted = []
for (const file of formatFiles) {
  const filePath = absolute(file)
  const source = await fs.promises.readFile(filePath, "utf8")
  const config = await prettier.resolveConfig(filePath)
  const formatted = await prettier.format(source, { ...config, filepath: filePath })
  if (formatted !== source) unformatted.push(file)
}
if (unformatted.length > 0) {
  console.error(`verify: format check failed for ${unformatted.join(", ")}`)
  console.error("verify: run npm run format")
  process.exit(1)
}
console.log(`verify: format check passed for ${formatFiles.length} file(s)`)

const eslint = new ESLint({ cwd: root })
const results = await eslint.lintFiles(lintFiles.map(absolute))
const errorCount = results.reduce((sum, result) => sum + result.errorCount, 0)
const warningCount = results.reduce((sum, result) => sum + result.warningCount, 0)
if (errorCount + warningCount > 0) {
  const formatter = await eslint.loadFormatter("stylish")
  process.stderr.write(await formatter.format(results))
  console.error(`verify: lint failed (${errorCount} error(s), ${warningCount} warning(s))`)
  process.exit(1)
}
console.log(`verify: lint passed for ${lintFiles.length} file(s)`)

if (testFiles.length === 0) {
  console.log("verify: no test/*.test.mjs files found; no tests run")
} else {
  console.log(`verify: running ${testFiles.length} test file(s)`)
  const status = runNode(["--test", ...testFiles])
  if (status !== 0) {
    console.error("verify: tests failed")
    process.exit(1)
  }
  console.log(`verify: tests passed (${testFiles.length} file(s))`)
}

const oversized = []
for (const file of lineCountFiles) {
  const text = await fs.promises.readFile(absolute(file), "utf8")
  const lineCount = countLines(text)
  if (lineCount > maxLines) oversized.push(`${file} (${lineCount})`)
}
if (oversized.length > 0) {
  console.error(`verify: line count check failed (max ${maxLines}): ${oversized.join(", ")}`)
  process.exit(1)
}
console.log(`verify: line count check passed for ${lineCountFiles.length} file(s)`)

const mirrorParent = path.join(root, ".tmp")
await fs.promises.mkdir(mirrorParent, { recursive: true })
const mirror = await fs.promises.mkdtemp(path.join(mirrorParent, "knip-"))
let knipStatus = 0
let knipStdout = ""
let knipStderr = ""
try {
  for (const file of trackedFiles) {
    const target = path.join(mirror, ...file.split("/"))
    await fs.promises.mkdir(path.dirname(target), { recursive: true })
    await fs.promises.copyFile(absolute(file), target)
  }
  const knipBin = path.join(root, "node_modules", "knip", "bin", "knip.js")
  const result = spawnSync(process.execPath, [knipBin, "--reporter", "compact", "--no-progress"], {
    cwd: mirror,
    encoding: "utf8"
  })
  if (result.error) throw result.error
  knipStatus = result.status
  knipStdout = result.stdout ?? ""
  knipStderr = result.stderr ?? ""
} finally {
  await fs.promises.rm(mirror, { recursive: true, force: true })
}
if (knipStatus !== 0) {
  process.stderr.write(knipStderr)
  process.stderr.write(knipStdout)
  console.error("verify: unused code check failed")
  process.exit(1)
}
console.log("verify: unused code check passed")

console.log("verify: passed")
