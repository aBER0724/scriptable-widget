import fs from "node:fs"
import path from "node:path"
import git from "isomorphic-git"

export const root = path.resolve(import.meta.dirname, "..")
const sourceDirs = new Set(["year-progress", "protocol", "scriptable", "web", "server", "scripts"])
const sourceExtensions = new Set([".js", ".mjs", ".cjs"])
const skippedDirs = new Set(["node_modules", ".git", ".cindy-worktrees"])
const testFilePattern = /^test\/[^/]+\.test\.mjs$/
const legacyUnformattedFiles = new Set(["year-progress/year-progress.js"])
const trackedFiles = await git.listFiles({ fs, dir: root })

function isSkipped(file) {
  return file.split("/").some((part) => skippedDirs.has(part))
}

function isSourceFile(file) {
  const parts = file.split("/")
  return (
    sourceDirs.has(parts[0]) && !isSkipped(file) && sourceExtensions.has(path.posix.extname(file))
  )
}

function isCodeFile(file) {
  if (isSourceFile(file)) return true
  if (isSkipped(file) || !sourceExtensions.has(path.posix.extname(file))) return false
  return file.startsWith("test/") || file === "eslint.config.js"
}

export function absolute(file) {
  return path.join(root, ...file.split("/"))
}

export const sourceFiles = trackedFiles.filter(isSourceFile).sort()
export const codeFiles = trackedFiles.filter(isCodeFile).sort()
export const formatFiles = codeFiles.filter((file) => !legacyUnformattedFiles.has(file))
export const testFiles = trackedFiles.filter((file) => testFilePattern.test(file)).sort()
