import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { createStore, StoreError } from "../../server/store.mjs"

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/
const FAMILIES = new Set(["small", "medium", "large", "extraLargePortrait", "extraLarge"])
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII="

function validateWidget(widget) {
  if (!widget || typeof widget !== "object" || Array.isArray(widget)) {
    throw new Error("widget must be an object")
  }
  if (widget.protocol !== 1) throw new Error("unsupported protocol")
  if (typeof widget.id !== "string" || !ID_PATTERN.test(widget.id)) {
    throw new Error("invalid widget id")
  }
  if (typeof widget.name !== "string" || widget.name.length === 0) {
    throw new Error("invalid widget name")
  }
  if (!widget.views || typeof widget.views !== "object" || Array.isArray(widget.views)) {
    throw new Error("invalid views")
  }
  const families = Object.keys(widget.views)
  if (families.length === 0) throw new Error("views must not be empty")
  for (const family of families) {
    if (!FAMILIES.has(family)) throw new Error(`unsupported family: ${family}`)
    if (typeof widget.views[family] !== "string" || widget.views[family].length === 0) {
      throw new Error(`invalid view: ${family}`)
    }
  }
  if (!widget.defaults || typeof widget.defaults !== "object" || Array.isArray(widget.defaults)) {
    throw new Error("invalid defaults")
  }
  for (const [key, value] of Object.entries(widget.defaults)) {
    if (typeof key !== "string" || typeof value !== "string") {
      throw new Error("invalid default value")
    }
  }
  return widget
}

function makeWidget(id, overrides = {}) {
  return {
    protocol: 1,
    id,
    name: `Widget ${id}`,
    views: {
      small:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><text>{{label}}</text></svg>',
      medium:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><text>{{label}}</text></svg>',
      large:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 360"><text>{{label}}</text></svg>',
      extraLargePortrait:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 712"><text>{{label}}</text></svg>',
      extraLarge:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 712 360"><text>{{label}}</text></svg>'
    },
    defaults: { label: "hello", note: "default" },
    ...overrides
  }
}

async function makeDataDir(t) {
  const tempRoot = path.resolve(import.meta.dirname, "..", "..", ".tmp")
  await fs.mkdir(tempRoot, { recursive: true })
  const dataDir = await fs.mkdtemp(path.join(tempRoot, "store-test-"))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  return dataDir
}

function createTestStore(dataDir, options = {}) {
  const renderCalls = []
  const validateCalls = []
  const store = createStore({
    dataDir,
    validateWidget:
      options.validateWidget ||
      ((widget) => {
        validateCalls.push(widget)
        return validateWidget(widget)
      }),
    renderWidget:
      options.renderWidget ||
      ((widget, family, params) => {
        renderCalls.push({ widget, family, params: { ...params } })
        return PNG_BASE64
      }),
    fs: options.fs
  })
  return { store, renderCalls, validateCalls }
}

function expectStoreError(error, status, code) {
  assert.ok(error instanceof StoreError, `expected StoreError, got ${error}`)
  assert.equal(error.status, status)
  if (code) assert.equal(error.code, code)
  assert.equal(typeof error.message, "string")
  assert.ok(error.message.length > 0)
}

async function rejectsStore(promise, status, code) {
  await assert.rejects(promise, (error) => {
    expectStoreError(error, status, code)
    return true
  })
}

async function listFilesRecursive(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await listFilesRecursive(fullPath)))
    else files.push(fullPath)
  }
  return files
}

function makeRealWidget(id, overrides = {}) {
  return {
    protocol: 1,
    id,
    name: `Real ${id}`,
    views: {
      small:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><text x="10" y="20">{{label}}</text></svg>',
      medium:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><text x="10" y="20">{{label}}</text></svg>',
      large:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 360"><text x="10" y="20">{{label}}</text></svg>',
      extraLargePortrait:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 712"><text x="10" y="20">{{label}}</text></svg>',
      extraLarge:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 712 360"><text x="10" y="20">{{label}}</text></svg>'
    },
    defaults: { label: "ok" },
    ...overrides
  }
}

function createRaceFs(holdRename) {
  let releaseRename
  const releasePromise = new Promise((resolve) => {
    releaseRename = resolve
  })
  let signalReached
  const reachedRename = new Promise((resolve) => {
    signalReached = resolve
  })
  const events = []
  let hold = holdRename
  const impl = {
    readFile: async (...args) => {
      events.push("readFile")
      return fs.readFile(...args)
    },
    readdir: async (...args) => {
      events.push("readdir")
      return fs.readdir(...args)
    },
    mkdir: (...args) => fs.mkdir(...args),
    stat: (...args) => fs.stat(...args),
    realpath: (...args) => fs.realpath(...args),
    writeFile: async (...args) => {
      events.push("writeFile")
      return fs.writeFile(...args)
    },
    rm: (...args) => fs.rm(...args),
    rename: async (oldPath, newPath) => {
      events.push("rename")
      if (hold && String(oldPath).includes(".tmp-")) {
        hold = false
        signalReached()
        await releasePromise
      }
      return fs.rename(oldPath, newPath)
    }
  }
  return { fs: impl, reachedRename, release: () => releaseRename(), events }
}

async function createDirAlias(target, alias) {
  await fs.symlink(target, alias, process.platform === "win32" ? "junction" : "dir")
}

export {
  PNG_BASE64,
  validateWidget,
  makeWidget,
  makeDataDir,
  createTestStore,
  expectStoreError,
  rejectsStore,
  listFilesRecursive,
  makeRealWidget,
  createRaceFs,
  createDirAlias
}
