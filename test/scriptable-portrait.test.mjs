import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  configuredHost,
  findWidgetAction,
  makePngForFamily,
  makeSnapshot,
  renderedImageBuffer,
  snapshotResponse,
  collectTexts,
  collectImages
} from "./helpers/scriptable-host.mjs"
import {
  assertPortraitUnsupported,
  createPortraitFailureHost,
  portraitFailureResponse
} from "./helpers/portrait-failure-host.mjs"

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  test("extraLargePortrait widget family renders 720x1424 snapshot and registers tap action", async () => {
    const png = makePngForFamily("extraLargePortrait", "#203040")
    const host = configuredHost("device-token-1", "https://work.example")
    host.requestHandler = async (request) => {
      assert.equal(
        request.url,
        "https://work.example/api/v1/slots/tall-slot/snapshot?family=extraLargePortrait"
      )
      return snapshotResponse(
        makeSnapshot({
          slotId: "tall-slot",
          revision: 1,
          family: "extraLargePortrait",
          image: png
        })
      )
    }
    const run = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLargePortrait",
      widgetParameter: "tall-slot"
    })
    const buffer = renderedImageBuffer(run.widget)
    assert.ok(buffer, "extraLargePortrait widget should render the snapshot")
    assert.equal(buffer.readUInt32BE(16), 720)
    assert.equal(buffer.readUInt32BE(20), 1424)
    assert.equal(collectTexts(run.widget).length, 0)
    const action = findWidgetAction(run.widget)
    assert.ok(action, "extraLargePortrait automatic redraw should register a tap action")
    assert.equal(action.options.id, "refresh")
  })

  test("app run with extraLargePortrait query previews via presentExtraLargePortrait", async () => {
    const png = makePngForFamily("extraLargePortrait", "#314152")
    const host = configuredHost("device-token-1", "https://work.example")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "tall-slot",
          revision: 1,
          family: "extraLargePortrait",
          image: png
        })
      )
    const run = await host.run({
      runsInWidget: false,
      queryParameters: { slot: "tall-slot", family: "extraLargePortrait" }
    })
    assert.equal(run.preview.family, "extraLargePortrait")
    assert.deepEqual(collectImages(run.widget)[0].image.buffer, Buffer.from(png, "base64"))
  })

  test("missing presentExtraLargePortrait API shows explicit unsupported copy with zero requests", async () => {
    const host = createPortraitFailureHost()
    host.keychain.set("agent-widget.server", "https://work.example")
    host.keychain.set("agent-widget.token", "device-token-1")
    host.requestHandler = async () => portraitFailureResponse("slot-a")

    const widgetRun = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLargePortrait",
      widgetParameter: "slot-a"
    })
    assertPortraitUnsupported(widgetRun)

    const appHost = createPortraitFailureHost()
    appHost.keychain.set("agent-widget.server", "https://work.example")
    appHost.keychain.set("agent-widget.token", "device-token-1")
    appHost.requestHandler = async () => portraitFailureResponse("slot-a")
    const appRun = await appHost.run({
      runsInWidget: false,
      queryParameters: { slot: "slot-a", family: "extraLargePortrait" }
    })
    assertPortraitUnsupported(appRun)

    const landscapeHost = createPortraitFailureHost()
    landscapeHost.keychain.set("agent-widget.server", "https://work.example")
    landscapeHost.keychain.set("agent-widget.token", "device-token-1")
    landscapeHost.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 1,
          family: "extraLarge",
          image: makePngForFamily("extraLarge", "#556677")
        })
      )
    const landscapeRun = await landscapeHost.run({
      runsInWidget: true,
      widgetFamily: "extraLarge",
      widgetParameter: "slot-a"
    })
    assert.ok(
      renderedImageBuffer(landscapeRun.widget),
      "landscape extraLarge preview must keep working on the same runtime"
    )
  })

  test("portrait and landscape snapshots on one slot keep separate caches and offline art", async () => {
    const host = configuredHost("device-token-1", "https://work.example")
    const portraitPng = makePngForFamily("extraLargePortrait", "#102030")
    const landscapePng = makePngForFamily("extraLarge", "#405060")
    host.requestHandler = async (request) => {
      const family = new URL(request.url).searchParams.get("family")
      return snapshotResponse(
        makeSnapshot({
          slotId: "tall-slot",
          revision: 1,
          family,
          image: family === "extraLargePortrait" ? portraitPng : landscapePng
        })
      )
    }

    const portraitRun = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLargePortrait",
      widgetParameter: "tall-slot"
    })
    assert.equal(renderedImageBuffer(portraitRun.widget).readUInt32BE(16), 720)

    const landscapeRun = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLarge",
      widgetParameter: "tall-slot"
    })
    const landscapeBuffer = renderedImageBuffer(landscapeRun.widget)
    assert.equal(landscapeBuffer.readUInt32BE(16), 1424)

    const entries = host.cacheEntries().filter((entry) => entry.parsed)
    const portraitEntries = entries.filter((entry) => entry.parsed.family === "extraLargePortrait")
    const landscapeEntries = entries.filter((entry) => entry.parsed.family === "extraLarge")
    assert.equal(portraitEntries.length, 1)
    assert.equal(portraitEntries[0].parsed.slotId, "tall-slot")
    assert.equal(landscapeEntries.length, 1)
    assert.equal(landscapeEntries[0].parsed.slotId, "tall-slot")
    assert.notEqual(portraitEntries[0].path, landscapeEntries[0].path)
    assert.notEqual(
      Buffer.from(portraitEntries[0].parsed.image, "base64").equals(landscapeBuffer),
      true
    )

    host.requestHandler = async () => {
      throw new Error("offline")
    }
    const portraitOffline = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLargePortrait",
      widgetParameter: "tall-slot"
    })
    const portraitOfflineBuffer = portraitOffline.widget.backgroundImage?.buffer
    assert.ok(portraitOfflineBuffer, "offline portrait run should keep portrait artwork")
    assert.equal(
      portraitOfflineBuffer.equals(Buffer.from(portraitPng, "base64")),
      true,
      "offline portrait run must show the portrait cache, not the landscape one"
    )
    const landscapeOffline = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLarge",
      widgetParameter: "tall-slot"
    })
    const landscapeOfflineBuffer = landscapeOffline.widget.backgroundImage?.buffer
    assert.ok(landscapeOfflineBuffer)
    assert.equal(landscapeOfflineBuffer.equals(landscapeBuffer), true)
  })
}
