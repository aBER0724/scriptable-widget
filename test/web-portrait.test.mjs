import test from "node:test"
import assert from "node:assert/strict"
import { createStudio } from "../web/model.js"
import { IMAGE, makeApi } from "./helpers/web-host.mjs"

test("extraLargePortrait is the primary extra-large view with landscape kept separate", async () => {
  const { createPortraitStudio, makeFiveViewWidget, PORTRAIT_PNG } =
    await import("./helpers/web-client-host.mjs")
  const fiveViews = makeFiveViewWidget("five-views")
  const { studio } = createPortraitStudio({
    handlers: { listWidgets: async () => [{ widget: fiveViews, version: 1 }] }
  })
  await studio.connect("t")
  assert.equal(await studio.selectEntry("five-views", 1), true)
  assert.equal(studio.getState().family, "medium")
  assert.equal(await studio.setFamily("extraLargePortrait"), true)
  assert.equal(studio.getState().family, "extraLargePortrait")
  assert.equal(await studio.preview(), true)
  assert.equal(studio.getState().preview.image, PORTRAIT_PNG)
  assert.equal(await studio.setFamily("extraLarge"), true)
  assert.equal(studio.getState().family, "extraLarge")
  assert.notEqual(studio.getState().preview.image, PORTRAIT_PNG)
  assert.equal(await studio.setFamily("extraLargePortrait"), true)
  assert.equal(studio.getState().family, "extraLargePortrait")
})

test("portrait-only packs fall back to extraLargePortrait and reject landscape binding", async () => {
  const { makeWidget, PORTRAIT_PNG } = await import("./helpers/web-client-host.mjs")
  const portraitOnly = makeWidget("portrait-only", { views: ["extraLargePortrait"] })
  const api = makeApi({
    listWidgets: async () => [{ widget: portraitOnly, version: 1 }],
    listSlots: async () => [],
    preview: async () => ({ image: PORTRAIT_PNG }),
    putSlot: async (...[, slotId, payload]) => ({
      id: slotId,
      widgetId: payload.widgetId,
      version: payload.version,
      family: payload.family,
      params: payload.params,
      revision: 1
    })
  })
  const studio = createStudio({ api })
  await studio.connect("t")
  assert.equal(studio.getState().family, "extraLargePortrait")
  assert.equal(await studio.setFamily("extraLarge"), false)
  assert.equal(studio.getState().family, "extraLargePortrait")
  assert.equal(await studio.createSlot("portrait-slot"), true)
  const slot = studio.getState().slots.find((entry) => entry.id === "portrait-slot")
  assert.equal(slot.family, "extraLargePortrait")
})

test("legacy three-size packs never enable the portrait extra-large view", async () => {
  const { makeWidget } = await import("./helpers/web-client-host.mjs")
  const legacy = makeWidget("legacy", { views: ["small", "medium", "large"] })
  const api = makeApi({
    listWidgets: async () => [{ widget: legacy, version: 1 }],
    listSlots: async () => [],
    preview: async () => ({ image: IMAGE })
  })
  const studio = createStudio({ api })
  await studio.connect("t")
  assert.equal(await studio.setFamily("extraLargePortrait"), false)
  assert.equal(studio.getState().family, "medium")
  assert.equal(await studio.setFamily("extraLarge"), false)
  assert.equal(studio.getState().family, "medium")
})

test("editor exposes the portrait segment first and a clearly marked landscape segment", async () => {
  const { readFileSync } = await import("node:fs")
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8")
  const css = readFileSync(new URL("../web/styles.css", import.meta.url), "utf8")
  const portraitIndex = html.indexOf('data-family="extraLargePortrait"')
  const landscapeIndex = html.indexOf('data-family="extraLarge"')
  assert.ok(portraitIndex > -1, "portrait segment must exist in the editor")
  assert.ok(landscapeIndex > -1, "landscape segment must exist in the editor")
  assert.ok(
    portraitIndex < landscapeIndex,
    "the portrait 特大号 button must come before the landscape one"
  )
  assert.match(html, /特大号/)
  assert.match(
    html,
    /aria-label="特大号横向"/,
    "the landscape segment must be explicitly marked 横向 for assistive tech"
  )
  assert.match(css, /\.canvas-wrap\.family-extraLargePortrait/)
  assert.match(css, /360 \/ 712/)
  assert.match(css, /data-family="extraLarge"\]::after/)
  assert.match(css, /content:\s*"横向"/)
})
