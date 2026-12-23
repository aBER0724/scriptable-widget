import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  COPY,
  createScriptableHost,
  configuredHost,
  snapshotResponse,
  latestCacheEntry,
  collectTexts,
  collectImages,
  renderedImageBuffer,
  collectRefreshButtons,
  findWidgetAction,
  makePngForFamily,
  makeSnapshot
} from "./helpers/scriptable-host.mjs"

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  test("first run configures HTTPS server and token in Keychain and previews medium", async () => {
    const host = createScriptableHost()
    const png = makePngForFamily("medium", "#123456")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 1,
          family: "medium",
          image: png
        })
      )
    host.queueAlert({ index: 0, values: ["https://work.example/", "device-token-1"] })
    const result = await host.run({ runsInWidget: false, widgetParameter: "slot-a" })

    assert.equal(result.alerts.length, 1)
    assert.equal(result.alerts[0].title, COPY.appTitle)
    assert.equal(result.alerts[0].message, COPY.connect)
    assert.deepEqual(
      result.alerts[0].fields.map((field) => field.placeholder),
      [COPY.serverAddress, COPY.deviceToken]
    )
    assert.equal(result.alerts[0].fields[1].secure, true)
    assert.deepEqual(result.alerts[0].actions, [COPY.save])
    assert.deepEqual(result.alerts[0].cancelActions, [COPY.cancel])
    assert.equal(host.keychain.get("agent-widget.server"), "https://work.example")
    assert.equal(host.keychain.get("agent-widget.token"), "device-token-1")
    assert.equal(result.requests.length, 1)
    assert.equal(
      result.requests[0].url,
      "https://work.example/api/v1/slots/slot-a/snapshot?family=medium"
    )
    assert.equal(result.preview.family, "medium")
    assert.equal(result.widget.backgroundImage, null)
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(png, "base64"))
    assert.equal(result.completed, true)
  })

  test("config rejects non-HTTPS input and cancel stores nothing", async () => {
    const host = createScriptableHost()
    host.queueAlert({ index: 0, values: ["http://insecure.example", "token-x"] })
    host.queueAlert({ index: -1 })
    const result = await host.run({ runsInWidget: false })

    assert.equal(result.alerts.length, 2)
    assert.equal(result.alerts[1].fields[0].text, "http://insecure.example")
    assert.equal(host.keychain.size, 0)
    assert.equal(result.requests.length, 0)
    assert.equal(result.preview, null)
    assert.equal(result.completed, true)
  })

  test("automatic redraw requests actual family and renders full-bleed artwork with refresh action", async () => {
    const host = configuredHost()
    const png = makePngForFamily("medium", "#224466")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 1,
          family: "medium",
          image: png
        })
      )
    const result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })

    assert.equal(result.requests.length, 1)
    const request = result.requests[0]
    assert.equal(request.method, "GET")
    assert.equal(request.url, "https://work.example/api/v1/slots/slot-a/snapshot?family=medium")
    assert.equal(request.headers.Authorization, "Bearer token-a")
    assert.equal(request.headers.Accept, "application/json")

    const widget = result.widget
    assert.deepEqual(widget.padding, { top: 0, leading: 0, bottom: 0, trailing: 0 })
    assert.equal(widget.children.length, 1)
    const stack = widget.children[0]
    assert.equal(stack.kind, "stack")
    assert.deepEqual(stack.padding, { top: 0, leading: 0, bottom: 0, trailing: 0 })
    const action = findWidgetAction(widget)
    assert.ok(action, "widget must register a non-cleared refresh action")
    assert.equal(action.title, COPY.refresh)
    assert.equal(action.options.id, "refresh")
    const image = collectImages(widget)[0]
    assert.deepEqual(image.image.buffer, Buffer.from(png, "base64"))
    assert.deepEqual(
      { width: image.imageSize.width, height: image.imageSize.height },
      { width: 344, height: 160 }
    )
    assert.equal(image.filling, true)
    assert.deepEqual(collectTexts(widget), [])
    assert.equal(widget.url, null)
    assert.ok(
      widget.refreshAfterDate instanceof Date ||
        typeof widget.refreshAfterDate.getTime === "function"
    )
    assert.ok(widget.refreshAfterDate.getTime() > Date.now())
    assert.equal(result.preview, null)
    assert.equal(result.completed, true)

    const entries = host.cacheEntries()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].parsed.revision, 1)
    assert.equal(entries[0].parsed.slotId, "slot-a")
    assert.equal(entries[0].parsed.family, "medium")
    assert.equal(entries[0].parsed.service, "https://work.example")
    assert.equal(entries[0].content.includes("token-a"), false)
    assert.equal(entries[0].path.includes("token-a"), false)
  })

  test("automatic redraw and tap action both switch artwork", async () => {
    const host = configuredHost()
    const pngA = makePngForFamily("medium", "#aa0000")
    const pngB = makePngForFamily("medium", "#00aa00")
    const pngC = makePngForFamily("medium", "#0000aa")
    let current = { revision: 1, image: pngA }
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: current.revision,
          family: "medium",
          image: current.image
        })
      )

    let result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngA, "base64"))

    current = { revision: 2, image: pngB }
    result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.equal(result.requests.length, 1)
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngB, "base64"))
    const registeredAction = findWidgetAction(result.widget)
    assert.ok(registeredAction)
    assert.equal(registeredAction.title, COPY.refresh)

    current = { revision: 3, image: pngC }
    result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a",
      widgetAction: { id: registeredAction.options.id }
    })
    assert.equal(result.requests.length, 1)
    assert.equal(collectTexts(result.widget).length, 0)
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngC, "base64"))
    assert.equal(latestCacheEntry(host).parsed.revision, 3)
    assert.deepEqual(
      Buffer.from(latestCacheEntry(host).parsed.image, "base64"),
      Buffer.from(pngC, "base64")
    )
  })

  test("legacy host falls back to URL refresh and app run previews refreshed cache", async () => {
    const host = createScriptableHost({ disableInteractive: true })
    host.keychain.set("agent-widget.server", "https://work.example")
    host.keychain.set("agent-widget.token", "token-a")
    const pngA = makePngForFamily("medium", "#aa5500")
    const pngB = makePngForFamily("medium", "#0055aa")
    let current = { revision: 1, image: pngA }
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: current.revision,
          family: "medium",
          image: current.image
        })
      )

    let result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.equal(result.widget.children[0].action, null)
    assert.equal(
      result.widget.url,
      "scriptable:///run/AgentWidget?refresh=1&slot=slot-a&family=medium"
    )
    assert.deepEqual(collectRefreshButtons(result.widget), [])

    current = { revision: 2, image: pngB }
    result = await host.run({
      runsInWidget: false,
      queryParameters: { refresh: "1", slot: "slot-a", family: "medium" }
    })
    assert.equal(result.requests.length, 1)
    assert.equal(result.preview.family, "medium")
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngB, "base64"))
    assert.equal(latestCacheEntry(host).parsed.revision, 2)
  })

  test("refresh button fallback triggers normal redraw when setAction is unavailable", async () => {
    const host = createScriptableHost({ disableSetAction: true })
    host.keychain.set("agent-widget.server", "https://work.example")
    host.keychain.set("agent-widget.token", "token-a")
    const pngA = makePngForFamily("medium", "#771100")
    const pngB = makePngForFamily("medium", "#007711")
    let current = { revision: 1, image: pngA }
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: current.revision,
          family: "medium",
          image: current.image
        })
      )

    let result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.equal(findWidgetAction(result.widget), null)
    assert.deepEqual(collectRefreshButtons(result.widget), [COPY.refresh])
    assert.equal(result.widget.url, null)
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngA, "base64"))

    current = { revision: 2, image: pngB }
    result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.equal(result.requests.length, 1)
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngB, "base64"))
    assert.equal(latestCacheEntry(host).parsed.revision, 2)
  })

  test("offline shows cached artwork and explicit offline copy without overwriting cache", async () => {
    const host = configuredHost()
    const png = makePngForFamily("medium", "#336699")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 4,
          family: "medium",
          image: png
        })
      )
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" })
    const before = host.cacheEntries()[0].content

    host.requestHandler = async () => {
      throw new Error("network offline")
    }
    const result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.equal(result.requests.length, 1)
    assert.deepEqual(result.widget.backgroundImage.buffer, Buffer.from(png, "base64"))
    const texts = collectTexts(result.widget)
    assert.ok(texts.includes(COPY.offline))
    assert.ok(texts.includes(COPY.showingCached))
    assert.equal(host.cacheEntries()[0].content, before)
  })

  test("offline without cache shows offline and sync failure copy", async () => {
    const host = configuredHost()
    host.requestHandler = async () => {
      throw new Error("offline")
    }
    const result = await host.run({
      runsInWidget: true,
      widgetFamily: "small",
      widgetParameter: "slot-a"
    })
    const texts = collectTexts(result.widget)
    assert.ok(texts.includes(COPY.offline))
    assert.ok(texts.includes(COPY.syncFailed))
    assert.equal(result.widget.backgroundImage, null)
    assert.deepEqual(collectRefreshButtons(result.widget), [COPY.refresh])
  })

  test("corrupt or stale snapshots never overwrite cached content", async () => {
    const host = configuredHost()
    const pngGood = makePngForFamily("medium", "#00ff00")
    const pngOther = makePngForFamily("medium", "#ff00ff")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 2,
          family: "medium",
          image: pngGood
        })
      )
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" })
    const before = host.cacheEntries()[0].content

    const invalidSnapshots = [
      makeSnapshot({
        slotId: "slot-a",
        revision: 3,
        family: "medium",
        image: `data:image/png;base64,${pngOther}`
      }),
      makeSnapshot({ slotId: "slot-a", revision: 3, family: "medium", image: "not-base64!!" }),
      makeSnapshot({
        slotId: "slot-a",
        revision: 3,
        family: "medium",
        image: makePngForFamily("small", "#ff0000")
      }),
      makeSnapshot({ slotId: "other-slot", revision: 3, family: "medium", image: pngOther }),
      makeSnapshot({ slotId: "slot-a", revision: 3, family: "small", image: pngOther }),
      {
        ...makeSnapshot({ slotId: "slot-a", revision: 3, family: "medium", image: pngOther }),
        protocol: 2
      },
      makeSnapshot({ slotId: "slot-a", revision: 0, family: "medium", image: pngOther }),
      makeSnapshot({ slotId: "slot-a", revision: 1, family: "medium", image: pngOther })
    ]

    for (const invalid of invalidSnapshots) {
      host.requestHandler = async () => snapshotResponse(invalid)
      const result = await host.run({
        runsInWidget: true,
        widgetFamily: "medium",
        widgetParameter: "slot-a"
      })
      const texts = collectTexts(result.widget)
      assert.ok(texts.includes(COPY.invalidSnapshot), JSON.stringify(invalid).slice(0, 120))
      assert.ok(texts.includes(COPY.showingCached))
      assert.deepEqual(result.widget.backgroundImage.buffer, Buffer.from(pngGood, "base64"))
      assert.equal(host.cacheEntries()[0].content, before)
    }
  })

  test("corrupted cache is ignored and reported as unavailable", async () => {
    const host = configuredHost()
    const png = makePngForFamily("medium", "#123123")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 1,
          family: "medium",
          image: png
        })
      )
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" })
    const cacheFile = host.cacheEntries()[0].path
    host.files.set(cacheFile, "{broken json")

    host.requestHandler = async () => {
      throw new Error("offline")
    }
    const result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    const texts = collectTexts(result.widget)
    assert.ok(texts.includes(COPY.offline))
    assert.ok(texts.includes(COPY.syncFailed))
    assert.equal(texts.includes(COPY.showingCached), false)
    assert.equal(result.widget.backgroundImage, null)
  })

  test("HTTP errors map to explicit copy", async () => {
    const cases = [
      { statusCode: 401, expected: COPY.authFailed },
      { statusCode: 403, expected: COPY.authFailed },
      { statusCode: 409, expected: COPY.familyMismatch },
      { statusCode: 500, expected: COPY.syncFailed }
    ]
    for (const item of cases) {
      const host = configuredHost()
      host.requestHandler = async () => ({
        statusCode: item.statusCode,
        body: JSON.stringify({ error: { code: "X", message: "x" } })
      })
      const result = await host.run({
        runsInWidget: true,
        widgetFamily: "medium",
        widgetParameter: "slot-a"
      })
      const texts = collectTexts(result.widget)
      assert.ok(texts.includes(item.expected), `status ${item.statusCode}`)
      assert.deepEqual(collectRefreshButtons(result.widget), [COPY.refresh])
    }
  })

  test("missing config, missing slot parameter, and unsupported family show explicit copy", async () => {
    const noConfig = createScriptableHost()
    let result = await noConfig.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.ok(collectTexts(result.widget).includes(COPY.notConfigured))
    assert.equal(result.widget.url, "scriptable:///run/AgentWidget")
    assert.equal(result.requests.length, 0)

    const host = configuredHost()
    result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: null })
    assert.ok(collectTexts(result.widget).includes(COPY.missingSlot))
    assert.equal(result.requests.length, 0)

    result = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLargePortrait2",
      widgetParameter: "slot-a"
    })
    assert.ok(collectTexts(result.widget).includes(COPY.familyMismatch))
    assert.equal(result.requests.length, 0)
  })

  test("app run after configuration with missing slot previews missing slot copy", async () => {
    const host = createScriptableHost()
    host.queueAlert({ index: 0, values: ["https://work.example", "token-a"] })
    const result = await host.run({ runsInWidget: false })
    assert.ok(collectTexts(result.widget).includes(COPY.missingSlot))
    assert.equal(result.preview.family, "medium")
    assert.equal(result.requests.length, 0)
  })

  test("extraLarge widget family renders 1424x720 snapshot and app preview calls presentExtraLarge", async () => {
    const png = makePngForFamily("extraLarge", "#304050")
    const host = configuredHost("device-token-1", "https://work.example")
    host.requestHandler = async (request) => {
      assert.equal(
        request.url,
        "https://work.example/api/v1/slots/wide-slot/snapshot?family=extraLarge"
      )
      return snapshotResponse(
        makeSnapshot({ slotId: "wide-slot", revision: 1, family: "extraLarge", image: png })
      )
    }
    const widgetRun = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLarge",
      widgetParameter: "wide-slot"
    })
    const buffer = renderedImageBuffer(widgetRun.widget)
    assert.ok(buffer, "extraLarge widget should render the snapshot")
    assert.equal(buffer.readUInt32BE(16), 1424)
    assert.equal(buffer.readUInt32BE(20), 720)
    assert.equal(collectTexts(widgetRun.widget).length, 0)

    const appHost = configuredHost("device-token-1", "https://work.example")
    appHost.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({ slotId: "wide-slot", revision: 1, family: "extraLarge", image: png })
      )
    const appRun = await appHost.run({
      runsInWidget: false,
      queryParameters: { slot: "wide-slot", family: "extraLarge" }
    })
    assert.equal(appRun.preview.family, "extraLarge")
    assert.deepEqual(collectImages(appRun.widget)[0].image.buffer, Buffer.from(png, "base64"))
  })

  test("extraLarge and medium snapshots for different slots never share cache entries", async () => {
    const widePng = makePngForFamily("extraLarge", "#102030")
    const mediumPng = makePngForFamily("medium", "#405060")
    const host = configuredHost("device-token-1", "https://work.example")
    host.requestHandler = async (request) => {
      const url = new URL(request.url)
      const slot = url.pathname.split("/").at(-2)
      const family = url.searchParams.get("family")
      if (slot === "wide-slot")
        return snapshotResponse(
          makeSnapshot({ slotId: "wide-slot", revision: 1, family, image: widePng })
        )
      return snapshotResponse(
        makeSnapshot({ slotId: "home-slot", revision: 1, family, image: mediumPng })
      )
    }
    const wideRun = await host.run({
      runsInWidget: true,
      widgetFamily: "extraLarge",
      widgetParameter: "wide-slot"
    })
    assert.equal(renderedImageBuffer(wideRun.widget).readUInt32BE(16), 1424)
    const mediumRun = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "home-slot"
    })
    const mediumBuffer = renderedImageBuffer(mediumRun.widget)
    assert.equal(mediumBuffer.readUInt32BE(16), 688)
    assert.equal(
      mediumBuffer.equals(widePng === undefined ? widePng : Buffer.from(widePng, "base64")),
      false
    )
    const entries = host.cacheEntries().filter((entry) => entry.parsed)
    const wideEntries = entries.filter((entry) => entry.parsed.family === "extraLarge")
    const mediumEntries = entries.filter((entry) => entry.parsed.family === "medium")
    assert.equal(wideEntries.length, 1)
    assert.equal(wideEntries[0].parsed.slotId, "wide-slot")
    assert.equal(mediumEntries.length, 1)
    assert.equal(mediumEntries[0].parsed.slotId, "home-slot")
    assert.notEqual(wideEntries[0].path, mediumEntries[0].path)
  })

  test("out-of-order concurrent sync never lets an older revision overwrite newer cache", async () => {
    const host = configuredHost()
    const png1 = makePngForFamily("medium", "#101010")
    const png2 = makePngForFamily("medium", "#202020")
    const png3 = makePngForFamily("medium", "#303030")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 1,
          family: "medium",
          image: png1
        })
      )
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" })

    const pending = []
    let resolveFirst
    let resolveSecond
    const firstRequested = new Promise((resolve) => {
      resolveFirst = resolve
    })
    const secondRequested = new Promise((resolve) => {
      resolveSecond = resolve
    })
    host.requestHandler = (request) =>
      new Promise((resolve) => {
        pending.push({ request, resolve })
        if (pending.length === 1) resolveFirst()
        if (pending.length === 2) resolveSecond()
      })

    const olderRun = host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    await firstRequested
    const newerRun = host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    await secondRequested

    pending[1].resolve(
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 3,
          family: "medium",
          image: png3
        })
      )
    )
    const newerResult = await newerRun
    assert.deepEqual(collectImages(newerResult.widget)[0].image.buffer, Buffer.from(png3, "base64"))

    pending[0].resolve(
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 2,
          family: "medium",
          image: png2
        })
      )
    )
    const olderResult = await olderRun
    assert.deepEqual(collectImages(olderResult.widget)[0].image.buffer, Buffer.from(png3, "base64"))

    host.requestHandler = async () => {
      throw new Error("offline")
    }
    const offline = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.deepEqual(offline.widget.backgroundImage.buffer, Buffer.from(png3, "base64"))
    assert.ok(collectTexts(offline.widget).includes(COPY.showingCached))
    const revisions = host
      .cacheEntries()
      .map((entry) => entry.parsed.revision)
      .sort((a, b) => a - b)
    assert.ok(revisions.includes(3))
    assert.equal(Math.max(...revisions), 3)
  })

  test("cache keeps bounded revision files and falls back to latest valid revision", async () => {
    const host = configuredHost()
    const pngs = {}
    for (let revision = 1; revision <= 6; revision += 1) {
      const color = `#${String(revision).repeat(2)}${String(revision).repeat(2)}${String(revision).repeat(2)}`
      pngs[revision] = makePngForFamily("medium", color)
      host.requestHandler = async () =>
        snapshotResponse(
          makeSnapshot({
            slotId: "slot-a",
            revision,
            family: "medium",
            image: pngs[revision]
          })
        )
      const result = await host.run({
        runsInWidget: true,
        widgetFamily: "medium",
        widgetParameter: "slot-a"
      })
      assert.deepEqual(
        collectImages(result.widget)[0].image.buffer,
        Buffer.from(pngs[revision], "base64")
      )
    }

    const entries = host.cacheEntries()
    assert.ok(entries.length <= 3)
    assert.ok(entries.some((entry) => entry.parsed.revision === 6))
    const newest = entries.find((entry) => entry.parsed.revision === 6)
    host.files.set(newest.path, "{broken newest revision")

    host.requestHandler = async () => {
      throw new Error("offline")
    }
    const result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.deepEqual(result.widget.backgroundImage.buffer, Buffer.from(pngs[5], "base64"))
    assert.ok(collectTexts(result.widget).includes(COPY.showingCached))
  })

  test("corrupt higher revisions cannot evict a lower valid cache entry during prune", async () => {
    const host = configuredHost()
    const png = makePngForFamily("medium", "#abcdef")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 1,
          family: "medium",
          image: png
        })
      )
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" })
    const validPath = host.cacheEntries()[0].path
    const prefix = validPath.slice(0, validPath.lastIndexOf("-") + 1)
    host.files.delete(validPath)
    for (const revision of [2, 3, 4]) {
      host.files.set(`${prefix}${revision}.json`, "{corrupt snapshot")
    }

    const result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(png, "base64"))
    assert.equal(latestCacheEntry(host).parsed.revision, 1)
    assert.ok(host.cacheEntries().length <= 3)

    host.requestHandler = async () => {
      throw new Error("offline")
    }
    const offline = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.deepEqual(offline.widget.backgroundImage.buffer, Buffer.from(png, "base64"))
    assert.ok(collectTexts(offline.widget).includes(COPY.showingCached))
  })

  test("cache write failure renders the current snapshot with visible failure status", async () => {
    const host = configuredHost()
    const png2 = makePngForFamily("medium", "#120000")
    const png3 = makePngForFamily("medium", "#130000")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 2,
          family: "medium",
          image: png2
        })
      )
    let result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.deepEqual(renderedImageBuffer(result.widget), Buffer.from(png2, "base64"))

    host.failWrites = () => true
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 3,
          family: "medium",
          image: png3
        })
      )
    result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.deepEqual(renderedImageBuffer(result.widget), Buffer.from(png3, "base64"))
    assert.ok(collectTexts(result.widget).includes(COPY.syncFailed))
    assert.ok(result.logs.some((entry) => entry.level === "error"))
    assert.equal(latestCacheEntry(host).parsed.revision, 2)
  })

  test("cache write failure keeps a concurrent higher valid revision on screen", async () => {
    const host = configuredHost()
    const png2 = makePngForFamily("medium", "#210000")
    const png3 = makePngForFamily("medium", "#310000")
    const png4 = makePngForFamily("medium", "#410000")
    host.requestHandler = async () =>
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 2,
          family: "medium",
          image: png2
        })
      )
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" })

    let call = 0
    let resolveRev3
    let notifyRev3Requested
    const pendingRev3 = new Promise((resolve) => {
      resolveRev3 = resolve
    })
    const rev3Requested = new Promise((resolve) => {
      notifyRev3Requested = resolve
    })
    host.requestHandler = () => {
      call += 1
      if (call === 1) {
        notifyRev3Requested()
        return pendingRev3
      }
      return Promise.resolve(
        snapshotResponse(
          makeSnapshot({
            slotId: "slot-a",
            revision: 4,
            family: "medium",
            image: png4
          })
        )
      )
    }
    host.failWrites = (filePath) => filePath.includes("-3.json")

    const rev3Run = host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    await rev3Requested
    const rev4Result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a"
    })
    assert.deepEqual(renderedImageBuffer(rev4Result.widget), Buffer.from(png4, "base64"))
    assert.equal(latestCacheEntry(host).parsed.revision, 4)

    resolveRev3(
      snapshotResponse(
        makeSnapshot({
          slotId: "slot-a",
          revision: 3,
          family: "medium",
          image: png3
        })
      )
    )
    const rev3Result = await rev3Run
    assert.deepEqual(renderedImageBuffer(rev3Result.widget), Buffer.from(png4, "base64"))
    assert.ok(collectTexts(rev3Result.widget).includes(COPY.syncFailed))
    assert.equal(latestCacheEntry(host).parsed.revision, 4)
  })

  test("cache is isolated by server, identity, slot, and family", async () => {
    const host = configuredHost("token-a", "https://a.example")
    const combos = [
      {
        server: "https://a.example",
        token: "token-a",
        slot: "slot-a",
        family: "medium",
        png: makePngForFamily("medium", "#111111")
      },
      {
        server: "https://a.example",
        token: "token-b",
        slot: "slot-a",
        family: "medium",
        png: makePngForFamily("medium", "#222222")
      },
      {
        server: "https://a.example",
        token: "token-a",
        slot: "slot-b",
        family: "medium",
        png: makePngForFamily("medium", "#333333")
      },
      {
        server: "https://a.example",
        token: "token-a",
        slot: "slot-a",
        family: "small",
        png: makePngForFamily("small", "#444444")
      },
      {
        server: "https://b.example",
        token: "token-a",
        slot: "slot-a",
        family: "medium",
        png: makePngForFamily("medium", "#555555")
      },
      {
        server: "https://a.example",
        token: "token-a",
        slot: "slot-a",
        family: "large",
        png: makePngForFamily("large", "#666666")
      }
    ]

    for (const combo of combos) {
      host.keychain.set("agent-widget.server", combo.server)
      host.keychain.set("agent-widget.token", combo.token)
      host.requestHandler = async () =>
        snapshotResponse(
          makeSnapshot({
            slotId: combo.slot,
            revision: 1,
            family: combo.family,
            image: combo.png
          })
        )
      const result = await host.run({
        runsInWidget: true,
        widgetFamily: combo.family,
        widgetParameter: combo.slot
      })
      assert.deepEqual(
        collectImages(result.widget)[0].image.buffer,
        Buffer.from(combo.png, "base64")
      )
    }

    const entries = host.cacheEntries()
    assert.equal(entries.length, combos.length)
    assert.equal(new Set(entries.map((entry) => entry.path)).size, combos.length)
    assert.equal(
      entries.some((entry) => entry.path.includes("token-")),
      false
    )
    assert.equal(
      entries.some(
        (entry) => entry.content.includes("token-a") || entry.content.includes("token-b")
      ),
      false
    )
    const identityA = entries.find(
      (entry) =>
        entry.parsed.service === "https://a.example" &&
        entry.parsed.slotId === "slot-a" &&
        entry.parsed.family === "medium" &&
        entry.parsed.revision === 1
    )
    assert.ok(identityA)

    host.requestHandler = async () => {
      throw new Error("offline")
    }
    for (const combo of combos) {
      host.keychain.set("agent-widget.server", combo.server)
      host.keychain.set("agent-widget.token", combo.token)
      const result = await host.run({
        runsInWidget: true,
        widgetFamily: combo.family,
        widgetParameter: combo.slot
      })
      assert.deepEqual(result.widget.backgroundImage.buffer, Buffer.from(combo.png, "base64"))
      assert.ok(collectTexts(result.widget).includes(COPY.showingCached))
    }
  })
}
