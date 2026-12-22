import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { createStore, StoreError } from "../server/store.mjs"

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/
const FAMILIES = new Set(["small", "medium", "large"])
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
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 360"><text>{{label}}</text></svg>'
    },
    defaults: { label: "hello", note: "default" },
    ...overrides
  }
}

async function makeDataDir(t) {
  const tempRoot = path.resolve(import.meta.dirname, "..", ".tmp")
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

test("createStore requires dataDir, validateWidget, and renderWidget", () => {
  assert.throws(() => createStore({ validateWidget, renderWidget: () => PNG_BASE64 }), TypeError)
  assert.throws(() => createStore({ dataDir: ".tmp/x", renderWidget: () => PNG_BASE64 }), TypeError)
  assert.throws(() => createStore({ dataDir: ".tmp/x", validateWidget }), TypeError)
})

test("persists widget history and reloads after restart", async (t) => {
  const dataDir = await makeDataDir(t)
  const first = makeWidget("alpha")
  const second = makeWidget("alpha", { name: "Alpha v2", defaults: { label: "v2", note: "new" } })
  const other = makeWidget("beta")

  const { store } = createTestStore(dataDir)
  const saved1 = await store.putWidget(first)
  assert.deepEqual(saved1, { widget: first, version: 1 })
  const saved2 = await store.putWidget(second)
  assert.deepEqual(saved2, { widget: second, version: 2 })
  const savedOther = await store.putWidget(other)
  assert.deepEqual(savedOther, { widget: other, version: 1 })

  let listed = await store.listWidgets()
  assert.deepEqual(
    listed.map((entry) => [entry.widget.id, entry.version]),
    [
      ["alpha", 1],
      ["alpha", 2],
      ["beta", 1]
    ]
  )
  assert.deepEqual(listed[1].widget, second)

  const { store: restarted } = createTestStore(dataDir)
  listed = await restarted.listWidgets()
  assert.equal(listed.length, 3)
  assert.deepEqual(listed[0].widget, first)
  assert.deepEqual(listed[1].widget, second)
  const third = makeWidget("alpha", { name: "Alpha v3" })
  const saved3 = await restarted.putWidget(third)
  assert.equal(saved3.version, 3)
  listed = await restarted.listWidgets()
  assert.deepEqual(
    listed.filter((entry) => entry.widget.id === "alpha").map((entry) => entry.version),
    [1, 2, 3]
  )
})

test("putWidget uses injected validateWidget and writes nothing on validation failure", async (t) => {
  const dataDir = await makeDataDir(t)
  const validateCalls = []
  const store = createStore({
    dataDir,
    validateWidget: (widget) => {
      validateCalls.push(widget)
      if (widget.name === "reject") throw new Error("validator rejected widget")
      return validateWidget(widget)
    },
    renderWidget: () => PNG_BASE64
  })
  const bad = makeWidget("bad", { name: "reject" })
  await assert.rejects(store.putWidget(bad), (error) => {
    expectStoreError(error, 422, "INVALID_WIDGET")
    assert.match(error.message, /validator rejected widget/)
    return true
  })
  assert.equal(validateCalls.length, 1)
  assert.deepEqual(await store.listWidgets(), [])
  assert.equal(await fs.readdir(path.join(dataDir, "widgets")).catch(() => null), null)
})

test("putSlot creates, updates with CAS, merges defaults, and persists", async (t) => {
  const dataDir = await makeDataDir(t)
  const widget = makeWidget("alpha", { defaults: { label: "hi", note: "x" } })
  const { store } = createTestStore(dataDir)
  await store.putWidget(widget)

  const created = await store.putSlot("slot-1", {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: { label: "custom" },
    expectedRevision: 0
  })
  assert.deepEqual(created, {
    id: "slot-1",
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: { label: "custom", note: "x" },
    revision: 1
  })

  const updated = await store.putSlot("slot-1", {
    widgetId: "alpha",
    version: 1,
    family: "large",
    params: { note: "updated" },
    expectedRevision: 1
  })
  assert.deepEqual(updated, {
    id: "slot-1",
    widgetId: "alpha",
    version: 1,
    family: "large",
    params: { label: "hi", note: "updated" },
    revision: 2
  })

  await assert.rejects(
    store.putSlot("slot-1", {
      widgetId: "alpha",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: 1
    }),
    (error) => {
      expectStoreError(error, 409, "REVISION_CONFLICT")
      return true
    }
  )
  await assert.rejects(
    store.putSlot("slot-1", {
      widgetId: "alpha",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: 0
    }),
    (error) => {
      expectStoreError(error, 409, "REVISION_CONFLICT")
      return true
    }
  )
  await assert.rejects(
    store.putSlot("missing-slot", {
      widgetId: "alpha",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: 1
    }),
    (error) => {
      expectStoreError(error, 404, "SLOT_NOT_FOUND")
      return true
    }
  )

  const { store: restarted } = createTestStore(dataDir)
  assert.deepEqual(await restarted.listSlots(), [updated])
})

test("putSlot validates widget/version, family views, params, ids, and revisions", async (t) => {
  const dataDir = await makeDataDir(t)
  const widget = makeWidget("alpha", {
    views: {
      small: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"></svg>',
      medium: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"></svg>'
    },
    defaults: { label: "hi", note: "x" }
  })
  const { store } = createTestStore(dataDir)
  await store.putWidget(widget)

  const base = {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: {},
    expectedRevision: 0
  }
  await assert.rejects(store.putSlot("bad id!", base), (error) => {
    expectStoreError(error, 422, "INVALID_SLOT")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, widgetId: "missing" }), (error) => {
    expectStoreError(error, 404, "WIDGET_NOT_FOUND")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, version: 2 }), (error) => {
    expectStoreError(error, 404, "WIDGET_VERSION_NOT_FOUND")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, family: "large" }), (error) => {
    expectStoreError(error, 422, "UNSUPPORTED_FAMILY")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, family: "huge" }), (error) => {
    expectStoreError(error, 422, "INVALID_FAMILY")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, params: { unknown: "x" } }), (error) => {
    expectStoreError(error, 422, "INVALID_PARAMS")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, params: { label: 5 } }), (error) => {
    expectStoreError(error, 422, "INVALID_PARAMS")
    return true
  })
  await assert.rejects(
    store.putSlot("slot-a", { ...base, params: { label: "😀".repeat(513) } }),
    (error) => {
      expectStoreError(error, 422, "INVALID_PARAMS")
      return true
    }
  )
  await assert.rejects(store.putSlot("slot-a", { ...base, params: [] }), (error) => {
    expectStoreError(error, 422, "INVALID_PARAMS")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, expectedRevision: -1 }), (error) => {
    expectStoreError(error, 422, "INVALID_REVISION")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, version: 0 }), (error) => {
    expectStoreError(error, 422, "INVALID_SLOT")
    return true
  })
  await assert.rejects(store.putSlot("slot-a", { ...base, family: undefined }), (error) => {
    expectStoreError(error, 422, "INVALID_FAMILY")
    return true
  })
  assert.deepEqual(await store.listSlots(), [])
})

test("snapshot uses slot widget version and params, enforces family match", async (t) => {
  const dataDir = await makeDataDir(t)
  const v1 = makeWidget("alpha", { defaults: { label: "v1", note: "one" } })
  const v2 = makeWidget("alpha", { defaults: { label: "v2", note: "two" } })
  const { store, renderCalls } = createTestStore(dataDir)
  await store.putWidget(v1)
  await store.putWidget(v2)

  await store.putSlot("slot-1", {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: { label: "p1" },
    expectedRevision: 0
  })
  const snapshot1 = await store.getSnapshot("slot-1", "medium")
  assert.deepEqual(snapshot1, {
    protocol: 1,
    slotId: "slot-1",
    revision: 1,
    family: "medium",
    image: PNG_BASE64
  })
  assert.equal(renderCalls.length, 1)
  assert.deepEqual(renderCalls[0].widget, v1)
  assert.equal(renderCalls[0].family, "medium")
  assert.deepEqual(renderCalls[0].params, { label: "p1", note: "one" })

  await store.putSlot("slot-1", {
    widgetId: "alpha",
    version: 2,
    family: "large",
    params: {},
    expectedRevision: 1
  })
  const snapshot2 = await store.getSnapshot("slot-1", "large")
  assert.deepEqual(snapshot2, {
    protocol: 1,
    slotId: "slot-1",
    revision: 2,
    family: "large",
    image: PNG_BASE64
  })
  assert.deepEqual(renderCalls[1].widget, v2)
  assert.equal(renderCalls[1].family, "large")
  assert.deepEqual(renderCalls[1].params, { label: "v2", note: "two" })

  await assert.rejects(store.getSnapshot("slot-1", "medium"), (error) => {
    expectStoreError(error, 409, "FAMILY_MISMATCH")
    return true
  })
  await assert.rejects(store.getSnapshot("slot-1", undefined), (error) => {
    expectStoreError(error, 422, "INVALID_FAMILY")
    return true
  })
  await assert.rejects(store.getSnapshot("slot-1", "extraLarge"), (error) => {
    expectStoreError(error, 422, "INVALID_FAMILY")
    return true
  })
  await assert.rejects(store.getSnapshot("missing-slot", "medium"), (error) => {
    expectStoreError(error, 404, "SLOT_NOT_FOUND")
    return true
  })
  await assert.rejects(store.getSnapshot("bad id!", "medium"), (error) => {
    expectStoreError(error, 422, "INVALID_SLOT")
    return true
  })
})

test("preview validates widget, family, params and delegates rendering", async (t) => {
  const dataDir = await makeDataDir(t)
  const widget = makeWidget("alpha", { defaults: { label: "hi", note: "x" } })
  const renderCalls = []
  const store = createStore({
    dataDir,
    validateWidget,
    renderWidget: (inputWidget, family, params) => {
      renderCalls.push({ inputWidget, family, params: { ...params } })
      return PNG_BASE64
    }
  })
  const preview = await store.preview(widget, "medium", { label: "preview" })
  assert.deepEqual(preview, { image: PNG_BASE64 })
  assert.equal(renderCalls.length, 1)
  assert.deepEqual(renderCalls[0].params, { label: "preview", note: "x" })
  assert.equal(renderCalls[0].family, "medium")

  const noLarge = makeWidget("no-large", {
    views: {
      small: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"></svg>',
      medium: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"></svg>'
    }
  })
  await assert.rejects(store.preview(noLarge, "large"), (error) => {
    expectStoreError(error, 422, "UNSUPPORTED_FAMILY")
    return true
  })
  await assert.rejects(store.preview(widget, "medium", { unknown: "x" }), (error) => {
    expectStoreError(error, 422, "INVALID_PARAMS")
    return true
  })
  await assert.rejects(store.preview({ protocol: 2 }, "medium"), (error) => {
    expectStoreError(error, 422, "INVALID_WIDGET")
    return true
  })
  await assert.rejects(store.preview(widget, "huge"), (error) => {
    expectStoreError(error, 422, "INVALID_FAMILY")
    return true
  })
  assert.equal(renderCalls.length, 1)
})

test("render failures and invalid renderer output are exposed explicitly", async (t) => {
  const dataDir = await makeDataDir(t)
  const widget = makeWidget("alpha")
  const throwingStore = createStore({
    dataDir,
    validateWidget,
    renderWidget: () => {
      throw new Error("render exploded")
    }
  })
  await assert.rejects(throwingStore.preview(widget, "medium"), (error) => {
    expectStoreError(error, 500, "RENDER_FAILED")
    assert.match(error.message, /render exploded/)
    return true
  })
  const invalidStore = createStore({
    dataDir,
    validateWidget,
    renderWidget: () => "data:image/png;base64,abc"
  })
  await assert.rejects(invalidStore.preview(widget, "medium"), (error) => {
    expectStoreError(error, 500, "RENDER_FAILED")
    return true
  })
})

test("concurrent widget writes allocate distinct versions", async (t) => {
  const dataDir = await makeDataDir(t)
  const { store } = createTestStore(dataDir)
  const results = await Promise.all([
    store.putWidget(makeWidget("alpha", { name: "one" })),
    store.putWidget(makeWidget("alpha", { name: "two" })),
    store.putWidget(makeWidget("alpha", { name: "three" }))
  ])
  assert.deepEqual(
    results.map((entry) => entry.version).sort((a, b) => a - b),
    [1, 2, 3]
  )
  const listed = await store.listWidgets()
  assert.equal(listed.length, 3)
  assert.equal(new Set(listed.map((entry) => entry.version)).size, 3)
})

test("concurrent slot updates enforce CAS and isolate slots", async (t) => {
  const dataDir = await makeDataDir(t)
  const { store } = createTestStore(dataDir)
  await store.putWidget(makeWidget("alpha", { defaults: { label: "hi", note: "x" } }))
  await store.putWidget(makeWidget("beta", { defaults: { label: "b", note: "y" } }))
  await store.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: { label: "initial" },
    expectedRevision: 0
  })

  const outcomes = await Promise.allSettled([
    store.putSlot("slot-a", {
      widgetId: "alpha",
      version: 1,
      family: "medium",
      params: { label: "first" },
      expectedRevision: 1
    }),
    store.putSlot("slot-a", {
      widgetId: "alpha",
      version: 1,
      family: "medium",
      params: { label: "second" },
      expectedRevision: 1
    })
  ])
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled")
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected")
  assert.equal(fulfilled.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal(fulfilled[0].value.revision, 2)
  expectStoreError(rejected[0].reason, 409, "REVISION_CONFLICT")

  const slots = await store.listSlots()
  assert.equal(slots.length, 1)
  assert.equal(slots[0].revision, 2)
  assert.equal(slots[0].params.label, fulfilled[0].value.params.label)

  const createOutcomes = await Promise.allSettled([
    store.putSlot("slot-b", {
      widgetId: "beta",
      version: 1,
      family: "small",
      params: {},
      expectedRevision: 0
    }),
    store.putSlot("slot-b", {
      widgetId: "beta",
      version: 1,
      family: "small",
      params: {},
      expectedRevision: 0
    })
  ])
  assert.equal(createOutcomes.filter((outcome) => outcome.status === "fulfilled").length, 1)
  const failedCreate = createOutcomes.find((outcome) => outcome.status === "rejected")
  expectStoreError(failedCreate.reason, 409, "REVISION_CONFLICT")

  await store.putSlot("slot-c", {
    widgetId: "beta",
    version: 1,
    family: "large",
    params: {},
    expectedRevision: 0
  })
  const after = await store.listSlots()
  assert.deepEqual(
    after.map((slot) => slot.id),
    ["slot-a", "slot-b", "slot-c"]
  )
  assert.equal(
    after.find((slot) => slot.id === "slot-a").params.label,
    fulfilled[0].value.params.label
  )
})

test("atomic write failures leave old state intact, clean temp files, and allow retry", async (t) => {
  const dataDir = await makeDataDir(t)
  let failMode = null
  const faultyFs = {
    readFile: (...args) => fs.readFile(...args),
    readdir: (...args) => fs.readdir(...args),
    mkdir: (...args) => fs.mkdir(...args),
    rm: (...args) => fs.rm(...args),
    writeFile: async (filePath, data, options) => {
      if (failMode === "write" && String(filePath).includes(".tmp-")) {
        await fs.writeFile(filePath, String(data).slice(0, 7), options)
        throw new Error("simulated disk full")
      }
      return fs.writeFile(filePath, data, options)
    },
    rename: async (oldPath, newPath) => {
      if (failMode === "rename" && String(oldPath).includes(".tmp-")) {
        throw new Error("simulated rename failure")
      }
      return fs.rename(oldPath, newPath)
    }
  }
  const { store } = createTestStore(dataDir, { fs: faultyFs })
  const widgetV1 = makeWidget("alpha", { name: "v1" })
  await store.putWidget(widgetV1)
  await store.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: { label: "stable" },
    expectedRevision: 0
  })

  for (const mode of ["write", "rename"]) {
    failMode = mode
    await assert.rejects(
      store.putWidget(makeWidget("alpha", { name: `failed-${mode}` })),
      (error) => {
        expectStoreError(error, 500, "STORE_WRITE_FAILED")
        return true
      }
    )
    await assert.rejects(
      store.putSlot("slot-a", {
        widgetId: "alpha",
        version: 1,
        family: "medium",
        params: { label: `changed-${mode}` },
        expectedRevision: 1
      }),
      (error) => {
        expectStoreError(error, 500, "STORE_WRITE_FAILED")
        return true
      }
    )
    assert.deepEqual(await store.listWidgets(), [{ widget: widgetV1, version: 1 }])
    const slots = await store.listSlots()
    assert.equal(slots.length, 1)
    assert.equal(slots[0].revision, 1)
    assert.equal(slots[0].params.label, "stable")
    const files = await listFilesRecursive(dataDir)
    assert.equal(
      files.some((file) => path.basename(file).startsWith(".tmp-")),
      false
    )
    failMode = null
  }

  const retried = await store.putWidget(makeWidget("alpha", { name: "v2" }))
  assert.equal(retried.version, 2)
  const updated = await store.putSlot("slot-a", {
    widgetId: "alpha",
    version: 2,
    family: "medium",
    params: { label: "retried" },
    expectedRevision: 1
  })
  assert.equal(updated.revision, 2)
  assert.equal(updated.params.label, "retried")
})

test("corrupted persistence is reported explicitly, not skipped", async (t) => {
  const dataDir = await makeDataDir(t)
  const { store } = createTestStore(dataDir)
  await store.putWidget(makeWidget("alpha"))
  await store.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: {},
    expectedRevision: 0
  })
  const slotFile = path.join(dataDir, "slots", "slot-a.json")
  const widgetFile = path.join(dataDir, "widgets", "alpha", "1.json")
  const slotText = await fs.readFile(slotFile, "utf8")
  const widgetText = await fs.readFile(widgetFile, "utf8")

  await fs.writeFile(slotFile, "{broken", "utf8")
  await assert.rejects(store.listSlots(), (error) => {
    expectStoreError(error, 500, "STORE_CORRUPTED")
    return true
  })
  await assert.rejects(store.getSnapshot("slot-a", "medium"), (error) => {
    expectStoreError(error, 500, "STORE_CORRUPTED")
    return true
  })
  await fs.writeFile(slotFile, slotText, "utf8")

  await fs.writeFile(widgetFile, "{broken", "utf8")
  await assert.rejects(store.listWidgets(), (error) => {
    expectStoreError(error, 500, "STORE_CORRUPTED")
    return true
  })
  await assert.rejects(store.getSnapshot("slot-a", "medium"), (error) => {
    expectStoreError(error, 500, "STORE_CORRUPTED")
    return true
  })

  await fs.writeFile(
    widgetFile,
    JSON.stringify({ version: 1, widget: makeWidget("alpha", { protocol: 2 }) }),
    "utf8"
  )
  await assert.rejects(store.listWidgets(), (error) => {
    expectStoreError(error, 500, "STORE_CORRUPTED")
    return true
  })
  await fs.writeFile(widgetFile, widgetText, "utf8")
  assert.equal((await store.listWidgets()).length, 1)
})

test("separate data directories and slots/widgets remain isolated", async (t) => {
  const dirA = await makeDataDir(t)
  const dirB = await makeDataDir(t)
  const storeA = createTestStore(dirA).store
  const storeB = createTestStore(dirB).store

  const alphaA = makeWidget("alpha", { name: "A-alpha" })
  const betaA = makeWidget("beta", { name: "A-beta" })
  const alphaB = makeWidget("alpha", { name: "B-alpha" })
  await storeA.putWidget(alphaA)
  await storeA.putWidget(betaA)
  await storeB.putWidget(alphaB)

  await storeA.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "small",
    params: { label: "a1" },
    expectedRevision: 0
  })
  await storeA.putSlot("slot-b", {
    widgetId: "beta",
    version: 1,
    family: "medium",
    params: { label: "b1" },
    expectedRevision: 0
  })
  await storeB.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "large",
    params: { label: "b1" },
    expectedRevision: 0
  })

  await storeA.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "small",
    params: { label: "a2" },
    expectedRevision: 1
  })
  const slotsA = await storeA.listSlots()
  assert.equal(slotsA.find((slot) => slot.id === "slot-a").revision, 2)
  assert.equal(slotsA.find((slot) => slot.id === "slot-b").revision, 1)
  assert.equal(slotsA.find((slot) => slot.id === "slot-b").params.label, "b1")
  assert.equal((await storeB.listSlots())[0].revision, 1)
  assert.equal((await storeB.listSlots())[0].family, "large")
  const snapshotB = await storeB.getSnapshot("slot-a", "large")
  assert.equal(snapshotB.family, "large")
  assert.equal(snapshotB.revision, 1)
  assert.deepEqual(
    (await storeA.listWidgets()).map((entry) => entry.widget.name),
    ["A-alpha", "A-beta"]
  )
  assert.deepEqual(
    (await storeB.listWidgets()).map((entry) => entry.widget.name),
    ["B-alpha"]
  )
})
