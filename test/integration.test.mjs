import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import { readFileSync } from "node:fs"
import path from "node:path"
import { startServer, closeServer } from "../server/index.mjs"
import { createStore } from "../server/store.mjs"
import { createGenerator } from "../server/generate.mjs"
import { renderWidget, validateWidget } from "../protocol/index.mjs"
import { createApi } from "../web/api.js"
import { createStudio } from "../web/model.js"
import {
  COPY,
  createScriptableHost,
  findWidgetAction,
  renderedImageBuffer
} from "./helpers/scriptable-host.mjs"

const ROOT_DIR = path.resolve(import.meta.dirname, "..")
const DUSK = JSON.parse(readFileSync(new URL("../examples/dusk.json", import.meta.url), "utf8"))
const NIGHT_RUN = JSON.parse(
  readFileSync(new URL("../examples/night-run.json", import.meta.url), "utf8")
)

const TEST_ORIGIN = "https://widget-sync.test"
const KEYCHAIN_SERVER = "agent-widget.server"
const KEYCHAIN_TOKEN = "agent-widget.token"

function pngBuffer(base64) {
  return Buffer.from(base64, "base64")
}

async function makeDataDir(t) {
  const tempRoot = path.join(ROOT_DIR, ".tmp")
  await fs.mkdir(tempRoot, { recursive: true })
  const dataDir = await fs.mkdtemp(path.join(tempRoot, "sync-test-"))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  return dataDir
}

function createTestStudio(baseUrl) {
  return createStudio({
    api: createApi({ baseUrl: `${baseUrl}/api/v1` })
  })
}

async function startIntegrationServer(t, tokens) {
  const dataDir = await makeDataDir(t)
  const instance = await startServer({
    env: {
      ADMIN_TOKEN: tokens.admin,
      AGENT_TOKEN: tokens.agent,
      DEVICE_TOKEN: tokens.device
    },
    store: createStore({ dataDir, validateWidget, renderWidget }),
    generator: createGenerator({ env: {} }),
    dataDir,
    port: 0,
    host: "127.0.0.1",
    logger: { error() {} }
  })
  t.after(() => closeServer(instance))
  assert.equal(instance.server.address().address, "127.0.0.1")
  return instance
}

test("empty library to two-slot sync and offline cache through real HTTP and Scriptable host", async (t) => {
  const tokens = {
    admin: `sync-admin-${Math.random().toString(36).slice(2)}`,
    agent: `sync-agent-${Math.random().toString(36).slice(2)}`,
    device: `sync-device-${Math.random().toString(36).slice(2)}`
  }
  const instance = await startIntegrationServer(t, tokens)
  const { url: baseUrl } = instance

  const agentApi = createApi({ baseUrl: `${baseUrl}/api/v1` })
  await assert.rejects(agentApi.listWidgets(tokens.agent), (error) => {
    assert.equal(error.status, 403)
    assert.equal(error.code, "FORBIDDEN")
    return true
  })
  assert.deepEqual(await agentApi.putWidget(tokens.agent, DUSK), { widget: DUSK, version: 1 })

  const adminStudio = createTestStudio(baseUrl)
  assert.equal(await adminStudio.connect(tokens.admin), true)
  assert.equal(adminStudio.getState().connection, "connected")
  assert.deepEqual(
    adminStudio.getState().widgets.map((entry) => [entry.widget.id, entry.version]),
    [["dusk", 1]]
  )
  assert.deepEqual(adminStudio.getState().slots, [])

  const nightUpload = await agentApi.putWidget(tokens.agent, NIGHT_RUN)
  assert.deepEqual(nightUpload, { widget: NIGHT_RUN, version: 1 })

  assert.equal(await adminStudio.refresh(), true)
  assert.deepEqual(
    adminStudio.getState().widgets.map((entry) => [entry.widget.id, entry.version]),
    [
      ["dusk", 1],
      ["night-run", 1]
    ]
  )

  assert.equal(await adminStudio.selectEntry("dusk", 1), true)
  assert.equal(adminStudio.getState().family, "medium")
  assert.equal(await adminStudio.setParam("title", "DUSK 42 黄昏"), true)
  assert.equal(await adminStudio.preview(), true)
  let state = adminStudio.getState()
  assert.equal(state.preview.status, "ready")
  const previewImage = state.preview.image
  assert.match(previewImage, /^iVBORw0KGgo/)
  const previewBuffer = pngBuffer(previewImage)
  const mediumSnapshot = await (
    await fetch(`${baseUrl}/api/v1/preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.admin}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ widget: DUSK, family: "medium", params: { title: "DUSK 42 黄昏" } })
    })
  ).json()
  assert.equal(mediumSnapshot.image, previewImage)
  const expectedMediumDimensions = pngBuffer(mediumSnapshot.image)
  assert.equal(expectedMediumDimensions.readUInt32BE(16), 688)
  assert.equal(expectedMediumDimensions.readUInt32BE(20), 320)

  assert.equal(await adminStudio.createSlot("home-1"), true)
  assert.equal(await adminStudio.createSlot("work-1"), true)
  state = adminStudio.getState()
  assert.deepEqual(
    state.slots.map((slot) => [slot.id, slot.widgetId, slot.version, slot.family, slot.revision]),
    [
      ["home-1", "dusk", 1, "medium", 1],
      ["work-1", "dusk", 1, "medium", 1]
    ]
  )

  const staleWrite = await fetch(`${baseUrl}/api/v1/slots/home-1`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${tokens.admin}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      widgetId: "dusk",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: 0
    })
  })
  assert.equal(staleWrite.status, 409)
  assert.equal((await staleWrite.json()).error.code, "REVISION_CONFLICT")

  const nightWorkSwitch = await fetch(`${baseUrl}/api/v1/slots/work-1`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${tokens.admin}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      widgetId: "night-run",
      version: 1,
      family: "large",
      params: { value: "13.2 km" },
      expectedRevision: 1
    })
  })
  assert.equal(nightWorkSwitch.status, 200)
  assert.equal((await nightWorkSwitch.json()).revision, 2)
  assert.equal(await adminStudio.refresh(), true)
  const workAfterSwitch = adminStudio.getState().slots.find((slot) => slot.id === "work-1")
  assert.deepEqual(
    [workAfterSwitch.widgetId, workAfterSwitch.family, workAfterSwitch.revision],
    ["night-run", "large", 2]
  )

  const duskSnapshotV1 = await (
    await fetch(`${baseUrl}/api/v1/slots/home-1/snapshot?family=medium`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  assert.equal(duskSnapshotV1.revision, 1)

  assert.equal(await adminStudio.selectSlot("home-1"), true)
  assert.equal(await adminStudio.selectEntry("dusk", 1), true)
  assert.equal(await adminStudio.applySlot(), true)
  state = adminStudio.getState()
  const homeSlotAfterSwitch = state.slots.find((slot) => slot.id === "home-1")
  assert.equal(homeSlotAfterSwitch.revision, 2)
  assert.deepEqual(homeSlotAfterSwitch.params, DUSK.defaults)

  const deviceSnapshot = await (
    await fetch(`${baseUrl}/api/v1/slots/home-1/snapshot?family=medium`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  assert.equal(deviceSnapshot.protocol, 1)
  assert.equal(deviceSnapshot.slotId, "home-1")
  assert.equal(deviceSnapshot.family, "medium")
  assert.equal(deviceSnapshot.revision, 2)
  const switchedBuffer = pngBuffer(deviceSnapshot.image)
  assert.equal(switchedBuffer.readUInt32BE(16), 688)
  assert.equal(switchedBuffer.readUInt32BE(20), 320)
  assert.equal(switchedBuffer.equals(previewBuffer), false)
  const duskDefaultReference = await (
    await fetch(`${baseUrl}/api/v1/preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.admin}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ widget: DUSK, family: "medium", params: {} })
    })
  ).json()
  assert.equal(switchedBuffer.equals(pngBuffer(duskDefaultReference.image)), true)

  const workSnapshot = await (
    await fetch(`${baseUrl}/api/v1/slots/work-1/snapshot?family=large`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  const workBuffer = pngBuffer(workSnapshot.image)
  assert.equal(workBuffer.readUInt32BE(16), 688)
  assert.equal(workBuffer.readUInt32BE(20), 720)
  assert.equal(workBuffer.equals(switchedBuffer), false)
  const workSnapshotAgain = await (
    await fetch(`${baseUrl}/api/v1/slots/work-1/snapshot?family=large`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  assert.equal(workSnapshotAgain.image, workSnapshot.image)
  assert.equal(workSnapshotAgain.revision, 2)

  const familyMismatch = await fetch(`${baseUrl}/api/v1/slots/home-1/snapshot?family=small`, {
    headers: { Authorization: `Bearer ${tokens.device}` }
  })
  assert.equal(familyMismatch.status, 409)
  assert.equal((await familyMismatch.json()).error.code, "FAMILY_MISMATCH")

  const requestLog = []
  const host = createScriptableHost({
    requestHandler: async (request) => {
      const target = new URL(request.url)
      assert.equal(target.protocol, `${TEST_ORIGIN.split(":")[0]}:`)
      assert.equal(target.origin, TEST_ORIGIN)
      assert.equal(target.pathname.startsWith("/api/v1/slots/"), true)
      assert.match(target.pathname, /^\/api\/v1\/slots\/home-1\/snapshot$/)
      assert.equal(target.search, `?family=${target.searchParams.get("family")}`)
      assert.equal(request.headers.Accept, "application/json")
      assert.equal(request.headers.Authorization, `Bearer ${tokens.device}`)
      requestLog.push({ path: target.pathname, search: target.search })
      const upstream = await fetch(`${baseUrl}${target.pathname}${target.search}`, {
        headers: {
          Authorization: request.headers.Authorization,
          Accept: request.headers.Accept
        }
      })
      return { statusCode: upstream.status, body: await upstream.text() }
    }
  })
  host.keychain.set(KEYCHAIN_SERVER, TEST_ORIGIN)
  host.keychain.set(KEYCHAIN_TOKEN, tokens.device)

  const firstRun = await host.run({
    runsInWidget: true,
    widgetFamily: "medium",
    widgetParameter: "home-1"
  })
  const firstBuffer = renderedImageBuffer(firstRun.widget)
  assert.ok(firstBuffer, "automatic redraw should render snapshot PNG")
  assert.equal(firstBuffer.equals(switchedBuffer), true)
  assert.equal(requestLog.length, 1)

  const action = findWidgetAction(firstRun.widget)
  assert.ok(action, "automatic redraw should register a tap action")
  assert.equal(action.options.id, "refresh")
  assert.equal(action.title, COPY.refresh)

  const tapRun = await host.run({
    runsInWidget: true,
    widgetFamily: "medium",
    widgetParameter: "home-1",
    widgetAction: action
  })
  const tapBuffer = renderedImageBuffer(tapRun.widget)
  assert.ok(tapBuffer, "tap-triggered redraw should render snapshot PNG")
  assert.equal(tapBuffer.equals(switchedBuffer), true)
  assert.equal(requestLog.length, 2)
  assert.deepEqual(
    requestLog.map((entry) => entry.search),
    ["?family=medium", "?family=medium"]
  )

  const switchToNight = await fetch(`${baseUrl}/api/v1/slots/home-1`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${tokens.admin}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      widgetId: "night-run",
      version: 1,
      family: "medium",
      params: {},
      expectedRevision: homeSlotAfterSwitch.revision
    })
  })
  assert.equal(switchToNight.status, 200)
  const nightOnHome = await switchToNight.json()
  assert.equal(nightOnHome.revision, 3)
  const nightSnapshot = await (
    await fetch(`${baseUrl}/api/v1/slots/home-1/snapshot?family=medium`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  const nightBuffer = pngBuffer(nightSnapshot.image)
  assert.equal(nightSnapshot.revision, 3)
  assert.equal(nightBuffer.equals(switchedBuffer), false)

  const switchedRun = await host.run({
    runsInWidget: true,
    widgetFamily: "medium",
    widgetParameter: "home-1"
  })
  const switchedSyncBuffer = renderedImageBuffer(switchedRun.widget)
  assert.ok(switchedSyncBuffer)
  assert.equal(switchedSyncBuffer.equals(nightBuffer), true)
  assert.equal(switchedSyncBuffer.equals(switchedBuffer), false)

  const slotsBeforeShutdown = await (
    await fetch(`${baseUrl}/api/v1/slots`, {
      headers: { Authorization: `Bearer ${tokens.admin}` }
    })
  ).json()
  assert.deepEqual(
    slotsBeforeShutdown.slots.map((slot) => [slot.id, slot.widgetId, slot.revision]),
    [
      ["home-1", "night-run", 3],
      ["work-1", "night-run", 2]
    ]
  )

  await closeServer(instance)
  const offlineRun = await host.run({
    runsInWidget: true,
    widgetFamily: "medium",
    widgetParameter: "home-1"
  })
  const offlineTexts = []
  const visit = (node) => {
    if (!node || typeof node !== "object") return
    if (node.kind === "text") offlineTexts.push(node.text)
    if (Array.isArray(node.children)) for (const child of node.children) visit(child)
  }
  visit(offlineRun.widget)
  assert.ok(offlineTexts.includes(COPY.offline), `expected offline notice, got ${offlineTexts}`)
  assert.ok(
    offlineTexts.includes(COPY.showingCached),
    `expected cached notice, got ${offlineTexts}`
  )
  const offlineBuffer =
    offlineRun.widget.backgroundImage && offlineRun.widget.backgroundImage.buffer
  assert.ok(offlineBuffer, "offline run should keep the last successful artwork visible")
  assert.equal(offlineBuffer.equals(nightBuffer), true)
  assert.equal(requestLog.length, 4)
})

test("extraLarge slots sync 1424x720 bytes to the device with isolation and offline cache", async (t) => {
  const tokens = {
    admin: `xl-admin-${Math.random().toString(36).slice(2)}`,
    agent: `xl-agent-${Math.random().toString(36).slice(2)}`,
    device: `xl-device-${Math.random().toString(36).slice(2)}`
  }
  const instance = await startIntegrationServer(t, tokens)
  const { url: baseUrl } = instance

  const wideOnly = {
    protocol: 1,
    id: "wide-only",
    name: "横向横幅",
    views: {
      extraLarge:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 712 360"><rect width="712" height="360" fill="#1b2440"/><text x="28" y="70" font-family="sans-serif" font-size="44" font-weight="700" fill="#f4f7ff">{{title}}</text></svg>'
    },
    defaults: { title: "横向横幅" }
  }
  const legacyOnly = {
    protocol: 1,
    id: "legacy-only",
    name: "旧三尺寸",
    views: {
      small:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#234"/><text x="12" y="80" font-family="sans-serif" font-size="18" fill="#fff">{{title}}</text></svg>',
      medium:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><rect width="344" height="160" fill="#345"/><text x="16" y="80" font-family="sans-serif" font-size="28" fill="#fff">{{title}}</text></svg>',
      large:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 360"><rect width="344" height="360" fill="#456"/><text x="16" y="180" font-family="sans-serif" font-size="36" fill="#fff">{{title}}</text></svg>'
    },
    defaults: { title: "旧三尺寸" }
  }
  const agentApi = createApi({ baseUrl: `${baseUrl}/api/v1` })
  assert.deepEqual(await agentApi.putWidget(tokens.agent, DUSK), { widget: DUSK, version: 1 })
  assert.deepEqual(await agentApi.putWidget(tokens.agent, wideOnly), {
    widget: wideOnly,
    version: 1
  })
  assert.deepEqual(await agentApi.putWidget(tokens.agent, legacyOnly), {
    widget: legacyOnly,
    version: 1
  })

  const adminStudio = createTestStudio(baseUrl)
  assert.equal(await adminStudio.connect(tokens.admin), true)
  assert.deepEqual(
    adminStudio.getState().widgets.map((entry) => entry.widget.id),
    ["dusk", "legacy-only", "wide-only"]
  )

  const extraLargePreview = await (
    await fetch(`${baseUrl}/api/v1/preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.admin}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ widget: DUSK, family: "extraLarge", params: { title: "XL 预览" } })
    })
  ).json()
  const extraLargePreviewBuffer = pngBuffer(extraLargePreview.image)
  assert.equal(extraLargePreviewBuffer.readUInt32BE(16), 1424)
  assert.equal(extraLargePreviewBuffer.readUInt32BE(20), 720)

  // wide-only has only extraLarge: selectEntry must fall back to extraLarge
  assert.equal(await adminStudio.selectEntry("wide-only", 1), true)
  let state = adminStudio.getState()
  assert.equal(state.draft.widget.id, "wide-only")
  assert.equal(state.family, "extraLarge")
  assert.equal(await adminStudio.setParam("title", "XL-ASCII-1"), true)
  assert.equal(await adminStudio.preview(), true)
  state = adminStudio.getState()
  assert.equal(state.preview.status, "ready")
  const wideStudioImage = state.preview.image
  assert.equal(pngBuffer(wideStudioImage).readUInt32BE(16), 1424)
  assert.equal(pngBuffer(wideStudioImage).readUInt32BE(20), 720)

  const directWide = await (
    await fetch(`${baseUrl}/api/v1/preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.admin}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        widget: wideOnly,
        family: "extraLarge",
        params: { title: "XL-ASCII-1" }
      })
    })
  ).json()
  assert.equal(wideStudioImage, directWide.image)

  assert.equal(await adminStudio.createSlot("xl-slot"), true)
  state = adminStudio.getState()
  const xlSlot = state.slots.find((slot) => slot.id === "xl-slot")
  assert.equal(xlSlot.family, "extraLarge")
  assert.equal(xlSlot.revision, 1)
  assert.equal(xlSlot.widgetId, "wide-only")
  assert.equal(xlSlot.params.title, "XL-ASCII-1")

  // dusk (four views) also renders extraLarge for a byte-different comparison
  assert.equal(await adminStudio.selectEntry("dusk", 1), true)
  assert.equal(adminStudio.getState().family, "extraLarge")
  assert.equal(await adminStudio.setParam("title", "XL-ASCII-2"), true)
  assert.equal(await adminStudio.preview(), true)
  const duskStudioImage = adminStudio.getState().preview.image
  assert.equal(pngBuffer(duskStudioImage).readUInt32BE(16), 1424)
  assert.equal(pngBuffer(duskStudioImage).readUInt32BE(20), 720)
  assert.equal(pngBuffer(duskStudioImage).equals(pngBuffer(wideStudioImage)), false)

  const legacySlot = await fetch(`${baseUrl}/api/v1/slots/legacy-slot`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${tokens.admin}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      widgetId: "legacy-only",
      version: 1,
      family: "small",
      params: { title: "旧尺寸正常" },
      expectedRevision: 0
    })
  })
  assert.equal(legacySlot.status, 200)
  assert.equal((await legacySlot.json()).family, "small")

  const extraLargeSnapshot = await (
    await fetch(`${baseUrl}/api/v1/slots/xl-slot/snapshot?family=extraLarge`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  assert.equal(extraLargeSnapshot.protocol, 1)
  assert.equal(extraLargeSnapshot.slotId, "xl-slot")
  assert.equal(extraLargeSnapshot.family, "extraLarge")
  assert.equal(extraLargeSnapshot.revision, 1)
  const extraLargeBuffer = pngBuffer(extraLargeSnapshot.image)
  assert.equal(extraLargeBuffer.readUInt32BE(16), 1424)
  assert.equal(extraLargeBuffer.readUInt32BE(20), 720)
  assert.equal(extraLargeBuffer.equals(pngBuffer(wideStudioImage)), true)
  assert.equal(extraLargeBuffer.equals(extraLargePreviewBuffer), false)

  // full snapshot of the other slot before any later updates
  const legacySlotBefore = await (
    await fetch(`${baseUrl}/api/v1/slots`, {
      headers: { Authorization: `Bearer ${tokens.admin}` }
    })
  ).json()
  const legacyBeforeObject = legacySlotBefore.slots.find((slot) => slot.id === "legacy-slot")
  const legacySnapshotBefore = await (
    await fetch(`${baseUrl}/api/v1/slots/legacy-slot/snapshot?family=small`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  const legacyBufferBefore = pngBuffer(legacySnapshotBefore.image)
  assert.equal(legacyBufferBefore.readUInt32BE(16), 320)
  assert.equal(legacyBufferBefore.readUInt32BE(20), 320)

  const requestLog = []
  const host = createScriptableHost({
    requestHandler: async (request) => {
      const target = new URL(request.url)
      assert.equal(target.origin, TEST_ORIGIN)
      assert.match(target.pathname, /^\/api\/v1\/slots\/xl-slot\/snapshot$/)
      assert.equal(request.headers.Authorization, `Bearer ${tokens.device}`)
      requestLog.push({ search: target.search, family: target.searchParams.get("family") })
      const upstream = await fetch(`${baseUrl}${target.pathname}${target.search}`, {
        headers: {
          Authorization: request.headers.Authorization,
          Accept: request.headers.Accept
        }
      })
      return { statusCode: upstream.status, body: await upstream.text() }
    }
  })
  host.keychain.set(KEYCHAIN_SERVER, TEST_ORIGIN)
  host.keychain.set(KEYCHAIN_TOKEN, tokens.device)

  const firstRun = await host.run({
    runsInWidget: true,
    widgetFamily: "extraLarge",
    widgetParameter: "xl-slot"
  })
  const firstBuffer = renderedImageBuffer(firstRun.widget)
  assert.ok(firstBuffer, "extraLarge automatic redraw should render the snapshot")
  assert.equal(firstBuffer.readUInt32BE(16), 1424)
  assert.equal(firstBuffer.readUInt32BE(20), 720)
  assert.equal(firstBuffer.equals(extraLargeBuffer), true)
  assert.equal(requestLog.length, 1)

  const action = findWidgetAction(firstRun.widget)
  assert.ok(action, "extraLarge automatic redraw should register a tap action")
  assert.equal(action.options.id, "refresh")

  const tapRun = await host.run({
    runsInWidget: true,
    widgetFamily: "extraLarge",
    widgetParameter: "xl-slot",
    widgetAction: action
  })
  const tapBuffer = renderedImageBuffer(tapRun.widget)
  assert.ok(tapBuffer)
  assert.equal(tapBuffer.equals(extraLargeBuffer), true)
  assert.equal(requestLog.length, 2)
  assert.deepEqual(
    requestLog.map((entry) => entry.family),
    ["extraLarge", "extraLarge"]
  )

  // switch the same xl-slot to another widget (dusk) with distinct ASCII content
  assert.equal(await adminStudio.selectSlot("xl-slot"), true)
  assert.equal(await adminStudio.selectEntry("dusk", 1), true)
  assert.equal(adminStudio.getState().family, "extraLarge")
  assert.equal(await adminStudio.setParam("title", "XL-DUSK-42"), true)
  assert.equal(await adminStudio.preview(), true)
  state = adminStudio.getState()
  assert.equal(state.preview.status, "ready")
  const switchedStudioImage = state.preview.image

  const switchedDirect = await (
    await fetch(`${baseUrl}/api/v1/preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.admin}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ widget: DUSK, family: "extraLarge", params: { title: "XL-DUSK-42" } })
    })
  ).json()
  assert.equal(switchedStudioImage, switchedDirect.image)
  const switchedStudioBuffer = pngBuffer(switchedStudioImage)
  assert.equal(switchedStudioBuffer.readUInt32BE(16), 1424)
  assert.equal(switchedStudioBuffer.readUInt32BE(20), 720)
  assert.equal(switchedStudioBuffer.equals(extraLargeBuffer), false)

  assert.equal(await adminStudio.applySlot(), true)
  state = adminStudio.getState()
  const xlSlotAfterUpdate = state.slots.find((slot) => slot.id === "xl-slot")
  assert.equal(xlSlotAfterUpdate.revision, 2)
  assert.equal(xlSlotAfterUpdate.widgetId, "dusk")
  assert.equal(xlSlotAfterUpdate.params.title, "XL-DUSK-42")

  const switchedSnapshot = await (
    await fetch(`${baseUrl}/api/v1/slots/xl-slot/snapshot?family=extraLarge`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  assert.equal(switchedSnapshot.revision, 2)
  const switchedBuffer = pngBuffer(switchedSnapshot.image)
  assert.equal(switchedBuffer.readUInt32BE(16), 1424)
  assert.equal(switchedBuffer.readUInt32BE(20), 720)
  assert.equal(switchedBuffer.equals(extraLargeBuffer), false)
  assert.equal(switchedBuffer.equals(switchedStudioBuffer), true)

  const switchedRun = await host.run({
    runsInWidget: true,
    widgetFamily: "extraLarge",
    widgetParameter: "xl-slot"
  })
  const switchedSyncBuffer = renderedImageBuffer(switchedRun.widget)
  assert.ok(switchedSyncBuffer)
  assert.equal(switchedSyncBuffer.equals(switchedBuffer), true)
  assert.equal(requestLog.length, 3)

  // the other slot is untouched: full object and PNG bytes identical
  const slotsAfterUpdates = await (
    await fetch(`${baseUrl}/api/v1/slots`, {
      headers: { Authorization: `Bearer ${tokens.admin}` }
    })
  ).json()
  const legacyAfterObject = slotsAfterUpdates.slots.find((slot) => slot.id === "legacy-slot")
  assert.deepEqual(legacyAfterObject, legacyBeforeObject)
  const legacySnapshot = await (
    await fetch(`${baseUrl}/api/v1/slots/legacy-slot/snapshot?family=small`, {
      headers: { Authorization: `Bearer ${tokens.device}` }
    })
  ).json()
  const legacyBuffer = pngBuffer(legacySnapshot.image)
  assert.equal(legacyBuffer.readUInt32BE(16), 320)
  assert.equal(legacyBuffer.readUInt32BE(20), 320)
  assert.equal(legacySnapshot.revision, 1)
  assert.equal(legacyBuffer.equals(legacyBufferBefore), true)
  assert.equal(legacyBuffer.equals(switchedBuffer), false)

  await closeServer(instance)
  const offlineRun = await host.run({
    runsInWidget: true,
    widgetFamily: "extraLarge",
    widgetParameter: "xl-slot"
  })
  const offlineTexts = []
  const visit = (node) => {
    if (!node || typeof node !== "object") return
    if (node.kind === "text") offlineTexts.push(node.text)
    if (Array.isArray(node.children)) for (const child of node.children) visit(child)
  }
  visit(offlineRun.widget)
  assert.ok(offlineTexts.includes(COPY.offline), `expected offline notice, got ${offlineTexts}`)
  assert.ok(
    offlineTexts.includes(COPY.showingCached),
    `expected cached notice, got ${offlineTexts}`
  )
  const offlineBuffer =
    offlineRun.widget.backgroundImage && offlineRun.widget.backgroundImage.buffer
  assert.ok(offlineBuffer, "offline extraLarge run should keep the last successful artwork")
  assert.equal(offlineBuffer.equals(switchedBuffer), true)
  assert.equal(requestLog.filter((entry) => entry.family === "extraLarge").length >= 3, true)
  assert.equal(
    requestLog.every((entry) => entry.family === "extraLarge"),
    true
  )
})
