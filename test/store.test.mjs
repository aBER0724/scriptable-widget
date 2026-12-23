import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { createStore } from "../server/store.mjs"
import {
  validateWidget as realValidateWidget,
  renderWidget as realRenderWidget
} from "../protocol/index.mjs"
import {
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
} from "./helpers/store-fixtures.mjs"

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

  await rejectsStore(
    store.putSlot("slot-1", {
      widgetId: "alpha",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: 1
    }),
    409,
    "REVISION_CONFLICT"
  )
  await rejectsStore(
    store.putSlot("slot-1", {
      widgetId: "alpha",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: 0
    }),
    409,
    "REVISION_CONFLICT"
  )
  await rejectsStore(
    store.putSlot("missing-slot", {
      widgetId: "alpha",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: 1
    }),
    404,
    "SLOT_NOT_FOUND"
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
  await rejectsStore(store.putSlot("bad id!", base), 422, "INVALID_SLOT")
  await rejectsStore(
    store.putSlot("slot-a", { ...base, widgetId: "missing" }),
    404,
    "WIDGET_NOT_FOUND"
  )
  await rejectsStore(
    store.putSlot("slot-a", { ...base, version: 2 }),
    404,
    "WIDGET_VERSION_NOT_FOUND"
  )
  await rejectsStore(
    store.putSlot("slot-a", { ...base, family: "large" }),
    422,
    "UNSUPPORTED_FAMILY"
  )
  await rejectsStore(
    store.putSlot("slot-a", { ...base, family: "extraLarge" }),
    422,
    "UNSUPPORTED_FAMILY"
  )
  await rejectsStore(store.putSlot("slot-a", { ...base, family: "huge" }), 422, "INVALID_FAMILY")
  await rejectsStore(
    store.putSlot("slot-a", { ...base, params: { unknown: "x" } }),
    422,
    "INVALID_PARAMS"
  )
  await rejectsStore(
    store.putSlot("slot-a", { ...base, params: { label: 5 } }),
    422,
    "INVALID_PARAMS"
  )
  await rejectsStore(
    store.putSlot("slot-a", { ...base, params: { label: "😀".repeat(513) } }),
    422,
    "INVALID_PARAMS"
  )
  await rejectsStore(store.putSlot("slot-a", { ...base, params: [] }), 422, "INVALID_PARAMS")
  await rejectsStore(
    store.putSlot("slot-a", { ...base, expectedRevision: -1 }),
    422,
    "INVALID_REVISION"
  )
  await rejectsStore(store.putSlot("slot-a", { ...base, version: 0 }), 422, "INVALID_SLOT")
  await rejectsStore(store.putSlot("slot-a", { ...base, family: undefined }), 422, "INVALID_FAMILY")
  assert.deepEqual(await store.listSlots(), [])

  const extraLargeOnly = makeWidget("wide-only", {
    views: {
      extraLarge: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 712 360"></svg>'
    },
    defaults: { label: "hi", note: "x" }
  })
  await store.putWidget(extraLargeOnly)
  const wideSlot = await store.putSlot("slot-wide", {
    widgetId: "wide-only",
    version: 1,
    family: "extraLarge",
    params: { label: "wide" },
    expectedRevision: 0
  })
  assert.equal(wideSlot.family, "extraLarge")
  const wideSnapshot = await store.getSnapshot("slot-wide", "extraLarge")
  assert.equal(wideSnapshot.family, "extraLarge")
  await rejectsStore(
    store.putSlot("slot-wide", {
      ...base,
      widgetId: "wide-only",
      family: "extraLarge",
      expectedRevision: 0
    }),
    409,
    "REVISION_CONFLICT"
  )
  await rejectsStore(
    store.putSlot("slot-wide", {
      ...base,
      widgetId: "wide-only",
      family: "medium",
      expectedRevision: 1
    }),
    422,
    "UNSUPPORTED_FAMILY"
  )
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
  renderCalls.length = 0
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
  renderCalls.length = 0
  const snapshot2 = await store.getSnapshot("slot-1", "large")
  assert.deepEqual(snapshot2, {
    protocol: 1,
    slotId: "slot-1",
    revision: 2,
    family: "large",
    image: PNG_BASE64
  })
  assert.deepEqual(renderCalls[0].widget, v2)
  assert.equal(renderCalls[0].family, "large")
  assert.deepEqual(renderCalls[0].params, { label: "v2", note: "two" })

  await rejectsStore(store.getSnapshot("slot-1", "medium"), 409, "FAMILY_MISMATCH")
  await rejectsStore(store.getSnapshot("slot-1", undefined), 422, "INVALID_FAMILY")
  await rejectsStore(store.getSnapshot("slot-1", "tiny"), 422, "INVALID_FAMILY")
  await rejectsStore(store.getSnapshot("missing-slot", "medium"), 404, "SLOT_NOT_FOUND")
  await rejectsStore(store.getSnapshot("bad id!", "medium"), 422, "INVALID_SLOT")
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
  await rejectsStore(store.preview(noLarge, "large"), 422, "UNSUPPORTED_FAMILY")
  await rejectsStore(store.preview(widget, "medium", { unknown: "x" }), 422, "INVALID_PARAMS")
  await rejectsStore(store.preview({ protocol: 2 }, "medium"), 422, "INVALID_WIDGET")
  await rejectsStore(store.preview(widget, "huge"), 422, "INVALID_FAMILY")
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
  await rejectsStore(invalidStore.preview(widget, "medium"), 500, "RENDER_FAILED")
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
    stat: (...args) => fs.stat(...args),
    realpath: (...args) => fs.realpath(...args),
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
    await rejectsStore(
      store.putWidget(makeWidget("alpha", { name: `failed-${mode}` })),
      500,
      "STORE_WRITE_FAILED"
    )
    await rejectsStore(
      store.putSlot("slot-a", {
        widgetId: "alpha",
        version: 1,
        family: "medium",
        params: { label: `changed-${mode}` },
        expectedRevision: 1
      }),
      500,
      "STORE_WRITE_FAILED"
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
  const files = await listFilesRecursive(dataDir)
  const slotFile = files.find(
    (file) => file.split(path.sep).includes("slots") && path.basename(file).endsWith(".json")
  )
  const widgetFile = files.find(
    (file) => file.split(path.sep).includes("widgets") && path.basename(file) === "1.json"
  )
  assert.ok(slotFile)
  assert.ok(widgetFile)
  const slotText = await fs.readFile(slotFile, "utf8")
  const widgetText = await fs.readFile(widgetFile, "utf8")

  await fs.writeFile(slotFile, "{broken", "utf8")
  await rejectsStore(store.listSlots(), 500, "STORE_CORRUPTED")
  await rejectsStore(store.getSnapshot("slot-a", "medium"), 500, "STORE_CORRUPTED")
  await fs.writeFile(slotFile, slotText, "utf8")

  await fs.writeFile(widgetFile, "{broken", "utf8")
  await rejectsStore(store.listWidgets(), 500, "STORE_CORRUPTED")
  await rejectsStore(store.getSnapshot("slot-a", "medium"), 500, "STORE_CORRUPTED")

  await fs.writeFile(
    widgetFile,
    JSON.stringify({ version: 1, widget: makeWidget("alpha", { protocol: 2 }) }),
    "utf8"
  )
  await rejectsStore(store.listWidgets(), 500, "STORE_CORRUPTED")
  await fs.writeFile(widgetFile, widgetText, "utf8")
  assert.equal((await store.listWidgets()).length, 1)
})

test("real protocol rejects unrenderable params before writing or previewing", async (t) => {
  const dataDir = await makeDataDir(t)
  const store = createStore({
    dataDir,
    validateWidget: realValidateWidget,
    renderWidget: realRenderWidget
  })
  const widget = makeRealWidget("real")
  await store.putWidget(widget)
  const base = { widgetId: "real", version: 1, family: "medium", expectedRevision: 0 }

  await rejectsStore(
    store.putSlot("slot-real", { ...base, params: { label: "\u0001" } }),
    422,
    "INVALID_PARAMS"
  )
  assert.deepEqual(await store.listSlots(), [])
  await rejectsStore(store.preview(widget, "medium", { label: "\u0001" }), 422, "INVALID_PARAMS")

  const created = await store.putSlot("slot-real", { ...base, params: { label: "ok" } })
  assert.equal(created.revision, 1)
  await rejectsStore(
    store.putSlot("slot-real", {
      ...base,
      expectedRevision: 1,
      params: { label: "\u0001" }
    }),
    422,
    "INVALID_PARAMS"
  )
  const slots = await store.listSlots()
  assert.equal(slots[0].revision, 1)
  assert.equal(slots[0].params.label, "ok")
  assert.ok(
    (await store.preview(widget, "medium", { label: "ok" })).image.startsWith("iVBORw0KGgo")
  )
  assert.ok((await store.getSnapshot("slot-real", "medium")).image.startsWith("iVBORw0KGgo"))

  const xml11 = makeRealWidget("real11", {
    views: {
      medium:
        '<?xml version="1.1"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><text x="10" y="20">{{label}}</text></svg>'
    }
  })
  await store.putWidget(xml11)
  await rejectsStore(
    store.putSlot("slot-real11", {
      widgetId: "real11",
      version: 1,
      family: "medium",
      params: { label: "\u007f" },
      expectedRevision: 0
    }),
    422,
    "INVALID_PARAMS"
  )

  const huge = makeRealWidget("huge", {
    views: {
      medium: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><text x="10" y="20">${"a".repeat(65000)}{{label}}</text></svg>`
    }
  })
  await store.putWidget(huge)
  await rejectsStore(
    store.putSlot("slot-huge", {
      widgetId: "huge",
      version: 1,
      family: "medium",
      params: { label: "x".repeat(512) },
      expectedRevision: 0
    }),
    422,
    "INVALID_PARAMS"
  )
  assert.equal(
    (await store.listSlots()).some((slot) => slot.id === "slot-huge"),
    false
  )
})

test("two independent stores serialize concurrent widget uploads and slot CAS", async (t) => {
  const dataDir = await makeDataDir(t)
  const setup = createTestStore(dataDir).store
  await setup.putWidget(makeWidget("alpha"))
  await setup.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: { label: "stable" },
    expectedRevision: 0
  })

  const uploadA = createRaceFs(true)
  const uploadB = createRaceFs(false)
  const uploadStoreA = createTestStore(dataDir, { fs: uploadA.fs }).store
  const uploadStoreB = createTestStore(dataDir, { fs: uploadB.fs }).store
  const pendingUploadA = uploadStoreA.putWidget(makeWidget("alpha", { name: "A" }))
  await uploadA.reachedRename
  const pendingUploadB = uploadStoreB.putWidget(makeWidget("alpha", { name: "B" }))
  await Promise.resolve()
  assert.deepEqual(uploadB.events, [])
  const otherStore = createTestStore(await makeDataDir(t)).store
  assert.equal((await otherStore.putWidget(makeWidget("other"))).version, 1)
  uploadA.release()
  const uploads = await Promise.all([pendingUploadA, pendingUploadB])
  assert.deepEqual(
    uploads.map((entry) => entry.version).sort((a, b) => a - b),
    [2, 3]
  )
  assert.equal((await uploadStoreA.listWidgets()).length, 3)

  const slotA = createRaceFs(true)
  const slotB = createRaceFs(false)
  const slotStoreA = createTestStore(dataDir, { fs: slotA.fs }).store
  const slotStoreB = createTestStore(dataDir, { fs: slotB.fs }).store
  const pendingSlotA = slotStoreA.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: { label: "from-a" },
    expectedRevision: 1
  })
  await slotA.reachedRename
  const pendingSlotB = slotStoreB.putSlot("slot-a", {
    widgetId: "alpha",
    version: 1,
    family: "medium",
    params: { label: "from-b" },
    expectedRevision: 1
  })
  await Promise.resolve()
  assert.deepEqual(slotB.events, [])
  slotA.release()
  const outcomes = await Promise.allSettled([pendingSlotA, pendingSlotB])
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled")
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected")
  assert.equal(fulfilled.length, 1)
  assert.equal(fulfilled[0].value.revision, 2)
  assert.equal(rejected.length, 1)
  expectStoreError(rejected[0].reason, 409, "REVISION_CONFLICT")
  const slots = await slotStoreA.listSlots()
  assert.equal(slots[0].revision, 2)
  assert.equal(slots[0].params.label, fulfilled[0].value.params.label)
})

test("same existing directory aliases serialize concurrent uploads and slot CAS", async (t) => {
  const dataDir = await makeDataDir(t)
  const symlinkAlias = `${dataDir}-link`
  await createDirAlias(dataDir, symlinkAlias)
  t.after(() => fs.rm(symlinkAlias, { recursive: true, force: true }))
  const aliases = [symlinkAlias]
  const upper = path.join(path.dirname(dataDir), path.basename(dataDir).toUpperCase())
  if (upper !== dataDir) {
    try {
      const [original, alias] = await Promise.all([
        fs.stat(dataDir, { bigint: true }),
        fs.stat(upper, { bigint: true })
      ])
      if (original.dev === alias.dev && original.ino === alias.ino) aliases.push(upper)
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error
    }
  }

  for (const [index, alias] of aliases.entries()) {
    const widgetId = `alias-${index}`
    const slotId = `slot-alias-${index}`
    const setup = createTestStore(dataDir).store
    await setup.putWidget(makeWidget(widgetId))
    await setup.putSlot(slotId, {
      widgetId,
      version: 1,
      family: "medium",
      params: { label: "stable" },
      expectedRevision: 0
    })

    const uploadA = createRaceFs(true)
    const uploadB = createRaceFs(false)
    const uploadStoreA = createTestStore(dataDir, { fs: uploadA.fs }).store
    const uploadStoreB = createTestStore(alias, { fs: uploadB.fs }).store
    const pendingUploadA = uploadStoreA.putWidget(makeWidget(widgetId, { name: "A" }))
    await uploadA.reachedRename
    const pendingUploadB = uploadStoreB.putWidget(makeWidget(widgetId, { name: "B" }))
    await Promise.resolve()
    const uploadEvents = [...uploadB.events]
    uploadA.release()
    const uploads = await Promise.all([pendingUploadA, pendingUploadB])
    assert.deepEqual(uploadEvents, [])
    assert.deepEqual(
      uploads.map((entry) => entry.version).sort((a, b) => a - b),
      [2, 3]
    )

    const slotA = createRaceFs(true)
    const slotB = createRaceFs(false)
    const slotStoreA = createTestStore(dataDir, { fs: slotA.fs }).store
    const slotStoreB = createTestStore(alias, { fs: slotB.fs }).store
    const pendingSlotA = slotStoreA.putSlot(slotId, {
      widgetId,
      version: 1,
      family: "medium",
      params: { label: "from-a" },
      expectedRevision: 1
    })
    await slotA.reachedRename
    const pendingSlotB = slotStoreB.putSlot(slotId, {
      widgetId,
      version: 1,
      family: "medium",
      params: { label: "from-b" },
      expectedRevision: 1
    })
    await Promise.resolve()
    const slotEvents = [...slotB.events]
    slotA.release()
    const outcomes = await Promise.allSettled([pendingSlotA, pendingSlotB])
    assert.deepEqual(slotEvents, [])
    const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled")
    const rejected = outcomes.filter((outcome) => outcome.status === "rejected")
    assert.equal(fulfilled.length, 1)
    assert.equal(fulfilled[0].value.revision, 2)
    assert.equal(rejected.length, 1)
    expectStoreError(rejected[0].reason, 409, "REVISION_CONFLICT")
    const slots = await slotStoreA.listSlots()
    assert.equal(slots.find((slot) => slot.id === slotId).revision, 2)
    assert.equal(
      slots.find((slot) => slot.id === slotId).params.label,
      fulfilled[0].value.params.label
    )
  }
})

test("newly created directory aliases serialize concurrent uploads", async (t) => {
  const parent = await makeDataDir(t)
  const realParent = path.join(parent, "real-parent")
  await fs.mkdir(realParent)
  const parentAlias = path.join(parent, "parent-alias")
  await createDirAlias(realParent, parentAlias)
  t.after(() => fs.rm(parentAlias, { recursive: true, force: true }))
  const dataDirA = path.join(realParent, "new-store")
  const dataDirB = path.join(parentAlias, "new-store")

  const uploadA = createRaceFs(true)
  const uploadB = createRaceFs(false)
  const storeA = createTestStore(dataDirA, { fs: uploadA.fs }).store
  const storeB = createTestStore(dataDirB, { fs: uploadB.fs }).store
  const pendingA = storeA.putWidget(makeWidget("new-widget"))
  await uploadA.reachedRename
  const pendingB = storeB.putWidget(makeWidget("new-widget"))
  await Promise.resolve()
  const eventsB = [...uploadB.events]
  uploadA.release()
  const uploads = await Promise.all([pendingA, pendingB])
  assert.deepEqual(eventsB, [])
  assert.deepEqual(
    uploads.map((entry) => entry.version).sort((a, b) => a - b),
    [1, 2]
  )
  assert.equal((await storeA.listWidgets()).length, 2)
})

test("case-sensitive widget and slot ids stay isolated across restarts", async (t) => {
  const dataDir = await makeDataDir(t)
  const store = createTestStore(dataDir).store
  assert.equal((await store.putWidget(makeWidget("Alpha", { name: "Upper" }))).version, 1)
  assert.equal((await store.putWidget(makeWidget("alpha", { name: "Lower" }))).version, 1)
  assert.equal((await store.putWidget(makeWidget("Alpha", { name: "Upper2" }))).version, 2)
  assert.equal((await store.putWidget(makeWidget("alpha", { name: "Lower2" }))).version, 2)
  await store.putSlot("Slot", {
    widgetId: "Alpha",
    version: 1,
    family: "medium",
    params: { label: "U" },
    expectedRevision: 0
  })
  await store.putSlot("slot", {
    widgetId: "alpha",
    version: 1,
    family: "small",
    params: { label: "L" },
    expectedRevision: 0
  })

  const restarted = createTestStore(dataDir).store
  assert.deepEqual(
    (await restarted.listWidgets()).map((entry) => [entry.widget.id, entry.version]),
    [
      ["Alpha", 1],
      ["Alpha", 2],
      ["alpha", 1],
      ["alpha", 2]
    ]
  )
  assert.deepEqual(
    (await restarted.listSlots()).map((slot) => [slot.id, slot.widgetId, slot.family]),
    [
      ["Slot", "Alpha", "medium"],
      ["slot", "alpha", "small"]
    ]
  )
  assert.equal((await restarted.getSnapshot("Slot", "medium")).slotId, "Slot")
  assert.equal((await restarted.getSnapshot("slot", "small")).slotId, "slot")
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
