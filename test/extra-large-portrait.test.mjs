import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { startServer, closeServer } from "../server/index.mjs"
import { createStore } from "../server/store.mjs"
import { validateWidget, renderWidget } from "../protocol/index.mjs"
import { request, expectError, pngDimensions } from "./helpers/server-http.mjs"
import { makeDataDir, rejectsStore } from "./helpers/store-fixtures.mjs"

const TOKENS = {
  admin: "portrait-admin-token",
  agent: "portrait-agent-token",
  device: "portrait-device-token"
}
const DUSK = JSON.parse(readFileSync(new URL("../examples/dusk.json", import.meta.url), "utf8"))

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function svg(width, height, fill) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${fill}"/><text x="24" y="72" font-family="sans-serif" font-size="32" fill="#ffffff">{{title}}</text></svg>`
}

const PORTRAIT_SVG = svg(360, 712, "#102030")
const PORTRAIT_ONLY = {
  protocol: 1,
  id: "portrait-only",
  name: "竖版",
  views: { extraLargePortrait: PORTRAIT_SVG },
  defaults: { title: "Portrait" }
}
const LEGACY_THREE = {
  protocol: 1,
  id: "legacy-three",
  name: "旧三尺寸",
  views: {
    small: svg(160, 160, "#334455"),
    medium: svg(344, 160, "#334455"),
    large: svg(344, 360, "#334455")
  },
  defaults: { title: "Legacy" }
}
const LEGACY_FOUR = {
  protocol: 1,
  id: "legacy-four",
  name: "旧四尺寸",
  views: {
    ...LEGACY_THREE.views,
    extraLarge: svg(712, 360, "#334455")
  },
  defaults: { title: "Legacy Wide" }
}

async function startPortraitServer(t) {
  const dataDir = await makeDataDir(t)
  const instance = await startServer({
    env: {
      ADMIN_TOKEN: TOKENS.admin,
      AGENT_TOKEN: TOKENS.agent,
      DEVICE_TOKEN: TOKENS.device
    },
    dataDir,
    port: 0,
    host: "127.0.0.1",
    logger: { error() {} }
  })
  t.after(() => closeServer(instance))
  return instance.url
}

test("store renders extraLargePortrait for single, mixed and legacy widgets across restart", async (t) => {
  const dataDir = await makeDataDir(t)
  const store = createStore({ dataDir, validateWidget, renderWidget })
  assert.deepEqual(await store.putWidget(PORTRAIT_ONLY), { widget: PORTRAIT_ONLY, version: 1 })

  const previewA = await store.preview(PORTRAIT_ONLY, "extraLargePortrait", { title: "ASCII-A" })
  const previewB = await store.preview(PORTRAIT_ONLY, "extraLargePortrait", { title: "ASCII-B" })
  assert.deepEqual(pngDimensions(previewA.image), { width: 720, height: 1424 })
  assert.deepEqual(pngDimensions(previewB.image), { width: 720, height: 1424 })
  assert.notEqual(previewB.image, previewA.image)
  await rejectsStore(store.preview(PORTRAIT_ONLY, "extraLarge"), 422, "UNSUPPORTED_FAMILY")
  await rejectsStore(store.preview(PORTRAIT_ONLY, "extraLargePortrait2"), 422, "INVALID_FAMILY")

  const badViewBox = clone(PORTRAIT_ONLY)
  badViewBox.id = "portrait-bad-viewbox"
  badViewBox.views.extraLargePortrait = PORTRAIT_SVG.replace("0 0 360 712", "0 0 712 360")
  await rejectsStore(store.putWidget(badViewBox), 422, "INVALID_WIDGET")
  const unknownView = clone(PORTRAIT_ONLY)
  unknownView.id = "portrait-unknown-view"
  unknownView.views.extraLargePortrait2 = PORTRAIT_SVG
  await rejectsStore(store.putWidget(unknownView), 422, "INVALID_WIDGET")

  const portraitSlot = await store.putSlot("portrait-slot", {
    widgetId: "portrait-only",
    version: 1,
    family: "extraLargePortrait",
    params: { title: "ASCII-A" },
    expectedRevision: 0
  })
  assert.equal(portraitSlot.family, "extraLargePortrait")
  assert.equal(portraitSlot.params.title, "ASCII-A")
  const portraitSnapshot = await store.getSnapshot("portrait-slot", "extraLargePortrait")
  assert.equal(portraitSnapshot.family, "extraLargePortrait")
  assert.equal(portraitSnapshot.image, previewA.image)
  assert.deepEqual(pngDimensions(portraitSnapshot.image), { width: 720, height: 1424 })
  await rejectsStore(store.getSnapshot("portrait-slot", "extraLarge"), 409, "FAMILY_MISMATCH")
  await rejectsStore(
    store.getSnapshot("portrait-slot", "extraLargePortrait2"),
    422,
    "INVALID_FAMILY"
  )
  await rejectsStore(
    store.putSlot("bad-portrait", {
      widgetId: "portrait-only",
      version: 1,
      family: "extraLarge",
      params: {},
      expectedRevision: 0
    }),
    422,
    "UNSUPPORTED_FAMILY"
  )

  await store.putWidget(LEGACY_THREE)
  await store.putWidget(LEGACY_FOUR)
  await store.putWidget(DUSK)
  assert.deepEqual(pngDimensions((await store.preview(LEGACY_THREE, "medium", {})).image), {
    width: 688,
    height: 320
  })
  await rejectsStore(
    store.preview(LEGACY_THREE, "extraLargePortrait", {}),
    422,
    "UNSUPPORTED_FAMILY"
  )
  assert.deepEqual(pngDimensions((await store.preview(LEGACY_FOUR, "extraLarge", {})).image), {
    width: 1424,
    height: 720
  })
  await rejectsStore(
    store.preview(LEGACY_FOUR, "extraLargePortrait", {}),
    422,
    "UNSUPPORTED_FAMILY"
  )
  assert.deepEqual(
    pngDimensions((await store.preview(DUSK, "extraLargePortrait", { title: "ASCII-MIX" })).image),
    { width: 720, height: 1424 }
  )
  assert.deepEqual(pngDimensions((await store.preview(DUSK, "extraLarge", {})).image), {
    width: 1424,
    height: 720
  })
  const legacySlot = await store.putSlot("legacy-slot", {
    widgetId: "legacy-three",
    version: 1,
    family: "medium",
    params: {},
    expectedRevision: 0
  })
  assert.equal(legacySlot.family, "medium")

  const restarted = createStore({ dataDir, validateWidget, renderWidget })
  const widgetIds = (await restarted.listWidgets()).map((entry) => entry.widget.id)
  assert.ok(widgetIds.includes("portrait-only"))
  assert.ok(widgetIds.includes("legacy-three"))
  const slots = await restarted.listSlots()
  assert.equal(slots.find((slot) => slot.id === "portrait-slot").family, "extraLargePortrait")
  assert.equal(slots.find((slot) => slot.id === "legacy-slot").family, "medium")
  assert.deepEqual(pngDimensions((await restarted.getSnapshot("legacy-slot", "medium")).image), {
    width: 688,
    height: 320
  })
  assert.equal(
    (await restarted.getSnapshot("portrait-slot", "extraLargePortrait")).family,
    "extraLargePortrait"
  )
})

test("real HTTP supports extraLargePortrait preview, upload, slot and snapshot", async (t) => {
  const baseUrl = await startPortraitServer(t)
  const uploadMixed = await request(baseUrl, "/api/v1/widgets", {
    method: "POST",
    token: TOKENS.agent,
    body: DUSK
  })
  assert.equal(uploadMixed.status, 200)
  const mixedA = await request(baseUrl, "/api/v1/preview", {
    method: "POST",
    token: TOKENS.admin,
    body: { widget: DUSK, family: "extraLargePortrait", params: { title: "ASCII-A" } }
  })
  assert.equal(mixedA.status, 200)
  assert.deepEqual(pngDimensions(mixedA.json.image), { width: 720, height: 1424 })
  const mixedB = await request(baseUrl, "/api/v1/preview", {
    method: "POST",
    token: TOKENS.admin,
    body: { widget: DUSK, family: "extraLargePortrait", params: { title: "ASCII-B" } }
  })
  assert.equal(mixedB.status, 200)
  assert.deepEqual(pngDimensions(mixedB.json.image), { width: 720, height: 1424 })
  assert.notEqual(mixedB.json.image, mixedA.json.image)
  const mixedWide = await request(baseUrl, "/api/v1/preview", {
    method: "POST",
    token: TOKENS.admin,
    body: { widget: DUSK, family: "extraLarge" }
  })
  assert.equal(mixedWide.status, 200)
  assert.deepEqual(pngDimensions(mixedWide.json.image), { width: 1424, height: 720 })
  await expectError(
    request(baseUrl, "/api/v1/preview", {
      method: "POST",
      token: TOKENS.admin,
      body: { widget: DUSK, family: "extraLargePortrait2" }
    }),
    422,
    "INVALID_FAMILY"
  )

  const uploaded = await request(baseUrl, "/api/v1/widgets", {
    method: "POST",
    token: TOKENS.agent,
    body: PORTRAIT_ONLY
  })
  assert.equal(uploaded.status, 200)
  assert.deepEqual(uploaded.json, { widget: PORTRAIT_ONLY, version: 1 })
  const preview = await request(baseUrl, "/api/v1/preview", {
    method: "POST",
    token: TOKENS.agent,
    body: { widget: PORTRAIT_ONLY, family: "extraLargePortrait", params: { title: "ASCII-A" } }
  })
  assert.equal(preview.status, 200)
  assert.deepEqual(pngDimensions(preview.json.image), { width: 720, height: 1424 })
  await expectError(
    request(baseUrl, "/api/v1/preview", {
      method: "POST",
      token: TOKENS.agent,
      body: { widget: PORTRAIT_ONLY, family: "extraLarge", params: {} }
    }),
    422,
    "UNSUPPORTED_FAMILY"
  )
  const badViewBox = clone(PORTRAIT_ONLY)
  badViewBox.id = "bad-portrait-viewbox"
  badViewBox.views.extraLargePortrait = PORTRAIT_SVG.replace("0 0 360 712", "0 0 712 360")
  await expectError(
    request(baseUrl, "/api/v1/widgets", { method: "POST", token: TOKENS.agent, body: badViewBox }),
    422,
    "INVALID_WIDGET"
  )
  const unknownView = clone(PORTRAIT_ONLY)
  unknownView.id = "unknown-portrait-view"
  unknownView.views.extraLargePortrait2 = PORTRAIT_SVG
  await expectError(
    request(baseUrl, "/api/v1/widgets", { method: "POST", token: TOKENS.agent, body: unknownView }),
    422,
    "INVALID_WIDGET"
  )

  const created = await request(baseUrl, "/api/v1/slots/portrait-slot", {
    method: "PUT",
    token: TOKENS.admin,
    body: {
      widgetId: "portrait-only",
      version: 1,
      family: "extraLargePortrait",
      params: { title: "ASCII-A" },
      expectedRevision: 0
    }
  })
  assert.equal(created.status, 200)
  assert.equal(created.json.family, "extraLargePortrait")
  assert.equal(created.json.revision, 1)
  const snapshot = await request(
    baseUrl,
    "/api/v1/slots/portrait-slot/snapshot?family=extraLargePortrait",
    { token: TOKENS.device }
  )
  assert.equal(snapshot.status, 200)
  assert.equal(snapshot.json.protocol, 1)
  assert.equal(snapshot.json.slotId, "portrait-slot")
  assert.equal(snapshot.json.family, "extraLargePortrait")
  assert.equal(snapshot.json.revision, 1)
  assert.equal(snapshot.json.image, preview.json.image)
  assert.deepEqual(pngDimensions(snapshot.json.image), { width: 720, height: 1424 })
  await expectError(
    request(baseUrl, "/api/v1/slots/portrait-slot/snapshot?family=extraLarge", {
      token: TOKENS.device
    }),
    409,
    "FAMILY_MISMATCH"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/portrait-slot/snapshot?family=extraLargePortrait2", {
      token: TOKENS.device
    }),
    422,
    "INVALID_FAMILY"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/portrait-slot", {
      method: "PUT",
      token: TOKENS.admin,
      body: {
        widgetId: "portrait-only",
        version: 1,
        family: "extraLarge",
        params: {},
        expectedRevision: 1
      }
    }),
    422,
    "UNSUPPORTED_FAMILY"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/portrait-slot", {
      method: "PUT",
      token: TOKENS.admin,
      body: {
        widgetId: "portrait-only",
        version: 1,
        family: "extraLargePortrait2",
        params: {},
        expectedRevision: 1
      }
    }),
    422,
    "INVALID_FAMILY"
  )

  for (const legacy of [LEGACY_THREE, LEGACY_FOUR]) {
    const result = await request(baseUrl, "/api/v1/widgets", {
      method: "POST",
      token: TOKENS.admin,
      body: legacy
    })
    assert.equal(result.status, 200)
  }
  const legacyThreePreview = await request(baseUrl, "/api/v1/preview", {
    method: "POST",
    token: TOKENS.admin,
    body: { widget: LEGACY_THREE, family: "medium" }
  })
  assert.equal(legacyThreePreview.status, 200)
  assert.deepEqual(pngDimensions(legacyThreePreview.json.image), { width: 688, height: 320 })
  await expectError(
    request(baseUrl, "/api/v1/preview", {
      method: "POST",
      token: TOKENS.admin,
      body: { widget: LEGACY_THREE, family: "extraLargePortrait" }
    }),
    422,
    "UNSUPPORTED_FAMILY"
  )
  const legacyFourPreview = await request(baseUrl, "/api/v1/preview", {
    method: "POST",
    token: TOKENS.admin,
    body: { widget: LEGACY_FOUR, family: "extraLarge" }
  })
  assert.equal(legacyFourPreview.status, 200)
  assert.deepEqual(pngDimensions(legacyFourPreview.json.image), { width: 1424, height: 720 })
  await expectError(
    request(baseUrl, "/api/v1/preview", {
      method: "POST",
      token: TOKENS.admin,
      body: { widget: LEGACY_FOUR, family: "extraLargePortrait" }
    }),
    422,
    "UNSUPPORTED_FAMILY"
  )
  const legacySlot = await request(baseUrl, "/api/v1/slots/legacy-slot", {
    method: "PUT",
    token: TOKENS.admin,
    body: {
      widgetId: "legacy-three",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: 0
    }
  })
  assert.equal(legacySlot.status, 200)
  assert.equal(legacySlot.json.family, "medium")
  const legacySnapshot = await request(
    baseUrl,
    "/api/v1/slots/legacy-slot/snapshot?family=medium",
    { token: TOKENS.device }
  )
  assert.equal(legacySnapshot.status, 200)
  assert.deepEqual(pngDimensions(legacySnapshot.json.image), { width: 688, height: 320 })
  await expectError(
    request(baseUrl, "/api/v1/slots/legacy-slot/snapshot?family=extraLargePortrait", {
      token: TOKENS.device
    }),
    409,
    "FAMILY_MISMATCH"
  )
})
