import fs from "node:fs"
import path from "node:path"
import * as prettier from "prettier"
import { absolute, formatFiles, root } from "./gate-files.mjs"

const requested = process.argv.slice(2)
const files =
  requested.length === 0
    ? formatFiles
    : requested.map((file) => {
        const resolved = path.resolve(root, file)
        const relative = path.relative(root, resolved)
        if (relative.startsWith("..") || path.isAbsolute(relative)) {
          throw new Error(`format: file is outside the worktree: ${file}`)
        }
        return relative.split(path.sep).join("/")
      })

let changed = 0
for (const file of files) {
  const filePath = absolute(file)
  const source = await fs.promises.readFile(filePath, "utf8")
  const config = await prettier.resolveConfig(filePath)
  const formatted = await prettier.format(source, { ...config, filepath: filePath })
  if (formatted !== source) {
    await fs.promises.writeFile(filePath, formatted)
    changed += 1
    console.log(`format: ${file}`)
  }
}
console.log(`format: ${changed} file(s) changed, ${files.length} file(s) checked`)
