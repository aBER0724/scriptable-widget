import fs from "node:fs"
import { spawnSync } from "node:child_process"
import { ESLint } from "eslint"
import * as prettier from "prettier"
import { absolute, codeFiles, formatFiles, root, sourceFiles, testFiles } from "./gate-files.mjs"

function runNode(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" })
  if (result.error) throw result.error
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? "")
    process.stderr.write(result.stdout ?? "")
  }
  return result.status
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
const results = await eslint.lintFiles(codeFiles.map(absolute))
const errorCount = results.reduce((sum, result) => sum + result.errorCount, 0)
const warningCount = results.reduce((sum, result) => sum + result.warningCount, 0)
if (errorCount + warningCount > 0) {
  const formatter = await eslint.loadFormatter("stylish")
  process.stderr.write(await formatter.format(results))
  console.error(`verify: lint failed (${errorCount} error(s), ${warningCount} warning(s))`)
  process.exit(1)
}
console.log(`verify: lint passed for ${codeFiles.length} file(s)`)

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

console.log("verify: passed")
