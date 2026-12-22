import fs from "node:fs"
import path from "node:path"
import git from "isomorphic-git"

export const root = path.resolve(import.meta.dirname, "..")
const sourceDirs = new Set(["year-progress", "protocol", "scriptable", "web", "server", "scripts"])
const jsExtensions = new Set([".js", ".mjs", ".cjs"])
const sourceExtensions = new Set([".js", ".mjs", ".cjs", ".html", ".css"])
const skippedDirs = new Set(["node_modules", ".git", ".cindy-worktrees"])
const testFilePattern = /^test\/[^/]+\.test\.mjs$/
const legacyUnformattedFiles = new Set(["year-progress/year-progress.js"])
export const trackedFiles = await git.listFiles({ fs, dir: root })

function isSkipped(file) {
  return file.split("/").some((part) => skippedDirs.has(part))
}

function isJsFile(file) {
  return !isSkipped(file) && jsExtensions.has(path.posix.extname(file))
}

function isSourceFile(file) {
  const parts = file.split("/")
  return sourceDirs.has(parts[0]) && isJsFile(file)
}

export function absolute(file) {
  return path.join(root, ...file.split("/"))
}

export const sourceFiles = trackedFiles.filter(isSourceFile).sort()
export const lintFiles = trackedFiles.filter(isJsFile).sort()
const resourceFiles = trackedFiles
  .filter((file) => !isSkipped(file) && sourceExtensions.has(path.posix.extname(file)))
  .sort()
export const formatFiles = resourceFiles.filter((file) => !legacyUnformattedFiles.has(file))
export const lineCountFiles = resourceFiles
export const testFiles = trackedFiles.filter((file) => testFilePattern.test(file)).sort()
