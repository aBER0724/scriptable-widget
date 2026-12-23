import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  getViewportTransform,
  hitTestRadialItems,
  inverseTransformPoint,
  transformPoint
} from "../web/radial-layout.js"
import {
  bentoOptionsFor,
  getBentoViewportRect,
  layoutVisibleBentoItems
} from "../web/radial-view.js"
import { COPY, createStudio } from "../web/model.js"
import { IMAGE, TEXT, deferred, flush, makeApi, makeSlot, makeWidget } from "./helpers/web-host.mjs"
import {
  allText,
  bootApp,
  connectApp,
  expectedLayout,
  parseWorldTransform,
  toggleView
} from "./helpers/radial-view-dom.mjs"

test("radial view renders current widgets, selects through layout hits and returns to the list", async () => {
  const beta = makeWidget("beta", { name: "Beta 卡片", defaults: { title: "B" } })
  const alpha1 = makeWidget("alpha", { name: "Alpha 旧", defaults: { title: "旧" } })
  const alpha2 = makeWidget("alpha", { name: "Alpha 新", defaults: { title: "新" } })
  const entries = [
    { widget: beta, version: 1 },
    { widget: alpha1, version: 1 },
    { widget: alpha2, version: 2 }
  ]
  const slot = makeSlot("home-1", "alpha", 1, "small", { title: "旧" }, 2)
  const app = await bootApp({
    widgets: entries,
    slots: [slot],
    viewport: { left: 12, top: 18, width: 900, height: 600 }
  })
  await connectApp(app)

  const toggle = app.byId("library-view-toggle")
  assert.ok(toggle)
  assert.equal(toggle.textContent.trim(), COPY.library)
  assert.equal(app.byId("radial-stage").hidden, true)
  assert.equal(app.byId("library-list").hidden, false)
  assert.equal(app.byId("slots-list").children.length, 1)

  toggleView(app)
  await flush()
  const world = app.byId("radial-world")
  const cards = world.children
  assert.equal(app.byId("radial-stage").hidden, false)
  assert.equal(app.byId("library-list").hidden, true)
  assert.equal(toggle.getAttribute("aria-pressed"), "true")
  const expected = expectedLayout(entries, { width: 900, height: 600 })
  const centerCard = [...world.children].find(
    (card) => card.dataset.layoutId === expected.find((item) => item.ring === 0).id
  )
  assert.ok(centerCard, "the center card must be present")
  assert.equal(app.document.activeElement, centerCard)
  assert.equal(cards.length, expected.length)
  for (let index = 0; index < expected.length; index += 1) {
    const item = expected[index]
    const card = cards[index]
    assert.equal(card.tagName, "BUTTON")
    assert.equal(card.dataset.layoutId, item.id)
    assert.equal(card.dataset.sourceId, item.sourceId)
    assert.equal(Number.parseFloat(card.style.left), item.x)
    assert.equal(Number.parseFloat(card.style.top), item.y)
    assert.equal(Number.parseFloat(card.style.width), item.width)
    assert.equal(Number.parseFloat(card.style.height), item.height)
    assert.equal(card.style.transform, "translate(-50%, -50%)")
    assert.ok(allText(card).includes(COPY.version))
  }
  assert.ok(allText(centerCard).includes("Alpha 新"))

  const initialTransform = parseWorldTransform(world)
  assert.equal(initialTransform.offsetX, 450)
  assert.equal(initialTransform.offsetY, 300)
  assert.equal(initialTransform.scale, 1)

  const outer = expected.find((item) => item.sourceId === "beta@1")
  const outerCard = cards.find((card) => card.dataset.layoutId === outer.id)
  assert.ok(outer)
  assert.ok(outerCard)
  const viewport = app.byId("radial-viewport")
  const rect = viewport.getBoundingClientRect()
  const outerScreen = transformPoint(
    { x: outer.x, y: outer.y },
    getViewportTransform(initialTransform)
  )
  const previewCalls = app.requests.filter((request) => request.url === "/api/v1/preview").length
  viewport.emit("click", {
    detail: 1,
    clientX: rect.left + outerScreen.x,
    clientY: rect.top + outerScreen.y
  })
  await flush()
  assert.equal(
    app.requests.filter((request) => request.url === "/api/v1/preview").length,
    previewCalls + 1
  )
  assert.equal(app.requests.at(-1).body.widget.id, "beta")
  assert.ok(allText(app.byId("draft-meta")).includes("Beta 卡片"))
  assert.equal(
    app
      .byId("radial-world")
      .children.find((card) => card.dataset.layoutId === outer.id)
      .getAttribute("aria-pressed"),
    "true"
  )
  assert.equal(app.byId("preview-image").src, `data:image/png;base64,${IMAGE}`)

  // the bento mosaic tiles the plane, so every visible point lands on exactly one card
  const coveredPoint = {
    clientX: rect.left + 460,
    clientY: rect.top + 55
  }
  const coveredCanvas = inverseTransformPoint(
    { x: coveredPoint.clientX - rect.left, y: coveredPoint.clientY - rect.top },
    getViewportTransform(initialTransform)
  )
  assert.ok(hitTestRadialItems(coveredCanvas, expected), "the mosaic must cover visible points")
  viewport.emit("click", { detail: 1, ...coveredPoint })
  await flush()
  const coveredHit = hitTestRadialItems(coveredCanvas, expected)
  assert.ok(coveredHit, "the covered point must land on a card")
  assert.equal(
    app.requests.filter((request) => request.url === "/api/v1/preview").length,
    previewCalls + 2
  )
  assert.equal(app.requests.at(-1).body.widget.id, coveredHit.sourceId.split("@")[0])

  toggleView(app)
  assert.equal(app.byId("radial-stage").hidden, true)
  assert.equal(app.byId("library-list").hidden, false)
  assert.equal(toggle.getAttribute("aria-pressed"), "false")
  assert.equal(app.document.activeElement, toggle)
})

test("radial cards traverse with arrow keys and activate with Enter and Space", async () => {
  const widgets = [
    { widget: makeWidget("alpha", { name: "Alpha" }), version: 1 },
    { widget: makeWidget("beta", { name: "Beta" }), version: 1 }
  ]
  const app = await bootApp({
    widgets,
    viewport: { left: 12, top: 18, width: 900, height: 600 }
  })
  await connectApp(app)
  toggleView(app)
  await flush()

  const world = app.byId("radial-world")
  const cards = world.children
  const expected = expectedLayout(widgets)
  const center = [...world.children].find(
    (card) => card.dataset.layoutId === expected.find((item) => item.ring === 0).id
  )
  assert.ok(center, "the center card must be present")
  assert.equal(app.document.activeElement, center)
  assert.ok(cards.length > 1)

  center.emit("keydown", { key: "ArrowRight" })
  const focused = app.document.activeElement
  assert.notEqual(focused, center)
  assert.equal(focused.tagName, "BUTTON")
  const itemIds = new Set(widgets.map((widget) => `${widget.widget.id}@${widget.version}`))
  assert.ok(itemIds.has(focused.dataset.sourceId), "focus must land on a real item")
  assert.ok(Number.parseFloat(focused.style.left) > 0, "ArrowRight must move focus rightward")

  focused.emit("keydown", { key: "Enter" })
  await flush()
  const afterEnter = app.requests.filter((request) => request.url === "/api/v1/preview").length
  const selectedId = focused.dataset.sourceId.split("@")[0]
  assert.equal(app.requests.at(-1).body.widget.id, selectedId)
  assert.equal(focused.getAttribute("aria-pressed"), "true")

  const other = cards.find(
    (card) =>
      card !== center && card !== focused && card.dataset.sourceId !== focused.dataset.sourceId
  )
  assert.ok(other)
  other.focus()
  other.emit("keydown", { key: " " })
  await flush()
  assert.equal(
    app.requests.filter((request) => request.url === "/api/v1/preview").length,
    afterEnter + 1
  )
  const otherId = other.dataset.sourceId.split("@")[0]
  assert.equal(app.requests.at(-1).body.widget.id, otherId)
  assert.equal(other.getAttribute("aria-pressed"), "true")

  other.emit("keydown", { key: "ArrowLeft" })
  assert.notEqual(app.document.activeElement, other)
})

test("radial view drag pan, wheel zoom and pinch zoom update the viewport and suppress gesture clicks", async () => {
  const widgets = [
    { widget: makeWidget("alpha", { name: "Alpha" }), version: 1 },
    { widget: makeWidget("beta", { name: "Beta" }), version: 1 }
  ]
  const app = await bootApp({ widgets })
  await connectApp(app)
  toggleView(app)
  await flush()

  const viewport = app.byId("radial-viewport")
  const world = app.byId("radial-world")
  const initial = parseWorldTransform(world)
  const previewCount = () =>
    app.requests.filter((request) => request.url === "/api/v1/preview").length
  const callsBefore = previewCount()

  viewport.emit("pointerdown", {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: 100,
    clientY: 120
  })
  viewport.emit("pointermove", { pointerId: 1, clientX: 136, clientY: 144 })
  viewport.emit("pointerup", { pointerId: 1, clientX: 136, clientY: 144 })
  const afterDrag = parseWorldTransform(world)
  assert.equal(afterDrag.scale, initial.scale)
  assert.ok(Math.abs(afterDrag.offsetX - (initial.offsetX + 36)) < 1e-9)
  assert.ok(Math.abs(afterDrag.offsetY - (initial.offsetY + 24)) < 1e-9)

  const cardScreen = transformPoint(
    {
      x: Number.parseFloat(world.children[0].style.left),
      y: Number.parseFloat(world.children[0].style.top)
    },
    getViewportTransform(afterDrag)
  )
  const rect = viewport.getBoundingClientRect()
  viewport.emit("click", {
    detail: 1,
    clientX: rect.left + cardScreen.x,
    clientY: rect.top + cardScreen.y
  })
  await flush()
  assert.equal(previewCount(), callsBefore)

  const anchor = { x: 210, y: 170 }
  const beforeWheel = parseWorldTransform(world)
  const canvasAnchor = inverseTransformPoint(anchor, getViewportTransform(beforeWheel))
  viewport.emit("wheel", {
    deltaY: -120,
    clientX: rect.left + anchor.x,
    clientY: rect.top + anchor.y
  })
  const afterWheel = parseWorldTransform(world)
  assert.ok(afterWheel.scale > beforeWheel.scale)
  const anchorScreen = transformPoint(canvasAnchor, getViewportTransform(afterWheel))
  assert.ok(Math.abs(anchorScreen.x - anchor.x) < 1e-6)
  assert.ok(Math.abs(anchorScreen.y - anchor.y) < 1e-6)

  const beforePinch = parseWorldTransform(world)
  viewport.emit("pointerdown", {
    pointerId: 2,
    pointerType: "touch",
    button: 0,
    clientX: 100,
    clientY: 170
  })
  viewport.emit("pointerdown", {
    pointerId: 3,
    pointerType: "touch",
    button: 0,
    clientX: 200,
    clientY: 170
  })
  viewport.emit("pointermove", { pointerId: 2, clientX: 70, clientY: 170 })
  viewport.emit("pointermove", { pointerId: 3, clientX: 230, clientY: 170 })
  viewport.emit("pointerup", { pointerId: 2, clientX: 70, clientY: 170 })
  viewport.emit("pointerup", { pointerId: 3, clientX: 230, clientY: 170 })
  const afterPinch = parseWorldTransform(world)
  assert.ok(afterPinch.scale > beforePinch.scale)
  assert.ok(afterPinch.scale <= 2.5)

  const center = [...world.children].find((card) => card.dataset.layoutId.startsWith("b0:0:"))
  assert.ok(center, "the center card must be present")
  const centerScreen = transformPoint(
    { x: Number.parseFloat(center.style.left), y: Number.parseFloat(center.style.top) },
    getViewportTransform(afterPinch)
  )
  viewport.emit("click", {
    detail: 1,
    clientX: rect.left + centerScreen.x,
    clientY: rect.top + centerScreen.y
  })
  await flush()
  assert.equal(previewCount(), callsBefore)

  viewport.emit("click", {
    detail: 1,
    clientX: rect.left + centerScreen.x,
    clientY: rect.top + centerScreen.y
  })
  await flush()
  assert.equal(previewCount(), callsBefore + 1)
})

test("refresh updates radial cards while active and handles empty and single-item libraries", async () => {
  const initial = [
    { widget: makeWidget("alpha", { name: "Alpha" }), version: 1 },
    { widget: makeWidget("beta", { name: "Beta" }), version: 1 }
  ]
  const app = await bootApp({ widgets: initial })
  await connectApp(app)
  toggleView(app)
  const initialCount = app.byId("radial-world").children.length
  assert.ok(initialCount > 1 && initialCount <= 120, "the bento view must be dense but bounded")

  app.setWidgets([])
  app.byId("refresh-button").emit("click")
  await flush()
  assert.equal(app.byId("radial-world").children.length, 0)
  assert.equal(app.byId("radial-stage").hidden, true)
  assert.equal(app.byId("library-empty").hidden, false)
  assert.equal(app.byId("library-view-toggle").getAttribute("aria-pressed"), "true")

  const solo = makeWidget("solo", { name: "Solo 作品" })
  app.setWidgets([{ widget: solo, version: 1 }])
  app.byId("refresh-button").emit("click")
  await flush()
  await flush()
  const cards = app.byId("radial-world").children
  assert.ok(cards.length > 1)
  assert.equal(app.byId("radial-stage").hidden, false)
  assert.ok(cards.every((card) => card.dataset.sourceId === "solo@1"))
  assert.equal(new Set(cards.map((card) => card.dataset.layoutId)).size, cards.length)
  assert.ok(cards.length >= 3, "the solo item must repeat across visible bento periods")
  assert.ok(cards[0].dataset.layoutId.endsWith("solo@1"))
  assert.ok(cards.some((card) => card.dataset.layoutId.startsWith("b0:0:")))
  assert.ok(allText(cards[0]).includes("Solo 作品"))
  const image = cards[0].children.find((child) => child.classList.contains("radial-card-image"))
  assert.equal(image.hidden, false)
  assert.equal(image.src, `data:image/png;base64,${IMAGE}`)
  assert.equal(app.byId("library-empty").hidden, true)
  toggleView(app)
  assert.equal(app.byId("library-list").hidden, false)
  assert.equal(app.byId("library-list").children.length, 1)
})

test("disconnect clears radial state and reconnect starts from the accessible list", async () => {
  const widgets = [
    { widget: makeWidget("alpha", { name: "Alpha" }), version: 1 },
    { widget: makeWidget("beta", { name: "Beta" }), version: 1 }
  ]
  const app = await bootApp({ widgets })
  await connectApp(app)
  toggleView(app)
  const beforeDisconnect = app.byId("radial-world").children.length
  assert.ok(beforeDisconnect > 1 && beforeDisconnect <= 120)

  app.byId("disconnect-button").emit("click")
  assert.equal(app.byId("workspace").hidden, true)
  assert.equal(app.byId("auth-view").hidden, false)
  assert.equal(app.byId("radial-world").children.length, 0)
  assert.equal(app.byId("radial-stage").hidden, true)
  assert.equal(app.byId("library-list").hidden, false)
  assert.equal(app.byId("library-view-toggle").getAttribute("aria-pressed"), "false")

  await connectApp(app, "new-token")
  assert.equal(app.byId("workspace").hidden, false)
  assert.equal(app.byId("radial-stage").hidden, true)
  assert.equal(app.byId("library-list").hidden, false)
  toggleView(app)
  assert.equal(app.byId("radial-world").children.length, beforeDisconnect)
  assert.equal(
    app.document.activeElement.dataset.layoutId.startsWith("b0:0:"),
    true,
    "focus must return to the center card"
  )
})

test("radial stylesheet keeps touch, focus, overflow and reduced-motion safeguards", () => {
  const radialUi = readFileSync(new URL("../web/radial-ui.js", import.meta.url), "utf8")
  const radialView = readFileSync(new URL("../web/radial-view.js", import.meta.url), "utf8")
  assert.match(TEXT.css, /\.radial-viewport\s*\{/)
  assert.match(TEXT.css, /touch-action:\s*none/)
  assert.match(TEXT.css, /\.radial-card:focus-visible/)
  assert.match(TEXT.css, /\.radial-card\[aria-pressed="true"\]/)
  assert.match(TEXT.css, /\.radial-card-image\s*\{[^}]*object-fit:\s*contain/s)
  assert.match(TEXT.css, /\.workspace\.is-radial-view \.workspace-grid\s*\{/)
  assert.match(TEXT.css, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(radialView, /layoutVisibleBentoItems/)
  assert.match(radialView, /bentoOptionsFor/)
  assert.match(radialUi, /hitTestRadialItems/)
  assert.match(radialUi, /selectEntry/)
  assert.doesNotMatch(
    TEXT.app + radialUi + radialView,
    /innerHTML|outerHTML|insertAdjacentHTML|image\/svg\+xml/
  )
})

test("radial preview loader deduplicates versions, limits concurrency and drops stale sessions", async () => {
  const entries = [
    { widget: makeWidget("alpha", { name: "Alpha 1" }), version: 1 },
    { widget: makeWidget("alpha", { name: "Alpha 2" }), version: 2 },
    { widget: makeWidget("beta", { name: "Beta 1" }), version: 1 },
    { widget: makeWidget("gamma", { name: "Gamma 1" }), version: 1 }
  ]
  const pending = []
  const api = makeApi({
    listWidgets: async () => entries,
    listSlots: async () => [],
    preview: async (...args) => {
      const request = { args, result: deferred() }
      pending.push(request)
      return request.result.promise
    }
  })
  const studio = createStudio({ api })
  const connecting = studio.connect("token-1")
  await flush()
  assert.equal(api.calls.preview.length, 1)
  pending[0].result.resolve({ image: "primary" })
  assert.equal(await connecting, true)
  assert.equal(typeof studio.loadRadialPreview, "function")

  const first = studio.loadRadialPreview("alpha", 1)
  const duplicate = studio.loadRadialPreview("alpha", 1)
  studio.loadRadialPreview("alpha", 2)
  studio.loadRadialPreview("beta", 1)
  await flush()
  assert.equal(api.calls.preview.length, 3)
  assert.deepEqual(
    api.calls.preview.slice(1).map((call) => call[1].name),
    ["Alpha 1", "Alpha 2"]
  )

  pending[1].result.resolve({ image: "image-alpha-1" })
  await flush()
  assert.equal(await first, "image-alpha-1")
  assert.equal(await duplicate, "image-alpha-1")
  assert.equal(api.calls.preview.length, 4)
  assert.equal(api.calls.preview.at(-1)[1].name, "Beta 1")
  assert.equal(await studio.loadRadialPreview("alpha", 1), "image-alpha-1")
  assert.equal(api.calls.preview.length, 4)

  pending[2].result.resolve({ image: "image-alpha-2" })
  pending[3].result.resolve({ image: "image-beta-1" })
  await flush()
  const stale = studio.loadRadialPreview("gamma", 1)
  await flush()
  assert.equal(api.calls.preview.length, 5)
  studio.disconnect()
  pending[4].result.resolve({ image: "stale-image" })
  assert.equal(await stale, null)

  const reconnecting = studio.connect("token-2")
  await flush()
  pending[5].result.resolve({ image: "new-primary" })
  assert.equal(await reconnecting, true)
  const beforeFresh = api.calls.preview.length
  const fresh = studio.loadRadialPreview("alpha", 1)
  await flush()
  assert.equal(api.calls.preview.length, beforeFresh + 1)
  assert.equal(api.calls.preview.at(-1)[0], "token-2")
  pending[6].result.resolve({ image: "fresh-alpha-1" })
  assert.equal(await fresh, "fresh-alpha-1")
})

test("bento layout lays out aspect-true rows edge-to-edge with no holes", () => {
  const items = [
    { id: "alpha@2", aspect: 344 / 160 },
    { id: "alpha@1", aspect: 1 },
    { id: "beta@1", aspect: 344 / 360 }
  ]
  const plan = { rowHeight: 108, gap: 6, centerScale: 1.15 }
  const originRect = getBentoViewportRect(
    { width: 900, height: 600 },
    { scale: 1, offsetX: 450, offsetY: 300 }
  )
  assert.deepEqual(originRect, { x: -450, y: -300, width: 900, height: 600 })

  const origin = layoutVisibleBentoItems(items, originRect, plan)
  const center = origin.find((card) => card.x === 0 && card.y === 0)
  assert.ok(center, "one card must sit exactly on the center focus")
  assert.equal(center.sourceId, "alpha@2")
  assert.equal(center.ring, 0)
  assert.deepEqual(
    [center.width, center.height, center.rotation],
    [plan.rowHeight * plan.centerScale * (344 / 160), plan.rowHeight * plan.centerScale, 0]
  )

  const rows = new Map()
  for (const card of origin) {
    const top = card.y - card.height / 2
    const key = Math.round(top * 1000) / 1000
    if (!rows.has(key)) rows.set(key, [])
    rows.get(key).push(card)
  }
  assert.ok(rows.size >= 4, "the mosaic must stitch multiple rows")

  const rowTops = [...rows.keys()].sort((a, b) => a - b)
  const eps = 1e-6
  let previousBottom = null
  for (const top of rowTops) {
    const row = rows.get(top)
    const expectedRowHeight = row.some((card) => card.ring === 0)
      ? plan.rowHeight * plan.centerScale
      : plan.rowHeight
    assert.ok(
      row.every((card) => card.height === expectedRowHeight),
      "cards in a row share the row height"
    )
    for (const card of row) {
      const aspect = items.find((item) => item.id === card.sourceId).aspect
      const expectedWidth = expectedRowHeight * aspect
      assert.ok(
        Math.abs(card.width - expectedWidth) < 1e-6,
        `card width must equal row height x aspect (${card.id})`
      )
    }
    const ordered = [...row].sort((a, b) => a.x - b.x)
    for (let index = 1; index < ordered.length; index += 1) {
      const left = ordered[index - 1]
      const right = ordered[index]
      const gap = right.x - right.width / 2 - (left.x + left.width / 2)
      assert.ok(
        Math.abs(gap - plan.gap) < eps,
        `consecutive cards must sit ${plan.gap}px apart (got ${gap})`
      )
    }
    if (previousBottom !== null) {
      assert.ok(Math.abs(top - previousBottom - plan.gap) < eps, "rows must sit 6px apart")
    }
    previousBottom = top + expectedRowHeight
  }

  const smallOnly = origin.find((card) => card.sourceId === "alpha@1")
  assert.ok(smallOnly, "the square preview must be present")
  assert.ok(
    Math.abs(smallOnly.width / smallOnly.height - 1) < 1e-6,
    "a square preview must occupy a square slot, not a landscape slot with blank bands"
  )

  assert.deepEqual(layoutVisibleBentoItems(items, originRect, plan), origin)
})

test("bento layout continues across far four-direction viewports and stays stable", () => {
  const items = [
    { id: "alpha@2", aspect: 344 / 160 },
    { id: "alpha@1", aspect: 1 },
    { id: "beta@1", aspect: 344 / 360 }
  ]
  const plan = { rowHeight: 108, emphasisRowHeight: 222, gap: 6 }
  const originRect = { x: -450, y: -300, width: 900, height: 600 }
  const origin = layoutVisibleBentoItems(items, originRect, plan)
  const farRects = [
    { x: 50000, y: -300, width: 900, height: 600 },
    { x: -50300, y: -300, width: 900, height: 600 },
    { x: -300, y: 50000, width: 900, height: 600 },
    { x: -300, y: -50300, width: 900, height: 600 },
    { x: 10000000, y: -10000000, width: 900, height: 600 }
  ]
  for (const rect of farRects) {
    const visible = layoutVisibleBentoItems(items, rect, plan)
    assert.ok(visible.length > 0 && visible.length < 200)
    assert.equal(new Set(visible.map((card) => card.id)).size, visible.length)
    assert.ok(visible.every((card) => card.rotation === 0))
    assert.ok(visible.every((card) => items.some((source) => source.id === card.sourceId)))
    assert.ok(
      visible.every(
        (card) =>
          Math.abs(
            card.width / card.height - items.find((item) => item.id === card.sourceId).aspect
          ) < 1e-6
      )
    )
  }
  const farSingle = layoutVisibleBentoItems([{ id: "solo", aspect: 344 / 160 }], farRects[4], plan)
  assert.ok(farSingle.length > 0 && farSingle.length < 200)
  assert.ok(farSingle.every((card) => card.sourceId === "solo"))
  assert.equal(new Set(farSingle.map((card) => card.id)).size, farSingle.length)
  assert.deepEqual(layoutVisibleBentoItems(items, originRect, plan), origin)
})

test("bento plan fits the center card and keeps side hints at 320px", () => {
  const aspects = [344 / 160, 1, 344 / 360]
  const plan = bentoOptionsFor({ width: 320, height: 844 }, aspects)
  assert.equal(plan.gap, 6)
  assert.ok(plan.rowHeight >= 40)
  const centerWidth = plan.centerScale * plan.rowHeight * aspects[0]
  assert.ok(
    centerWidth <= 320 - 2 * (44 + 6),
    `the center card (${centerWidth}px) must fit the 320px viewport with side hints`
  )
  const rect = getBentoViewportRect(
    { width: 320, height: 844 },
    { scale: 1, offsetX: 160, offsetY: 422 }
  )
  const items = [
    { id: "alpha@2", aspect: 344 / 160 },
    { id: "alpha@1", aspect: 1 },
    { id: "beta@1", aspect: 344 / 360 }
  ]
  const visible = layoutVisibleBentoItems(items, rect, plan)
  const center = visible.find((card) => card.ring === 0)
  assert.ok(center, "the center card must exist")
  assert.ok(
    center.x - center.width / 2 >= rect.x - 1e-6 &&
      center.x + center.width / 2 <= rect.x + rect.width + 1e-6,
    "the center card must be fully visible at 320px"
  )
  const leftHint = visible.find(
    (card) =>
      card !== center &&
      card.x + card.width / 2 <= center.x - center.width / 2 + plan.gap + 4 &&
      card.x + card.width / 2 > rect.x
  )
  const rightHint = visible.find(
    (card) =>
      card !== center &&
      card.x - card.width / 2 >= center.x + center.width / 2 - plan.gap - 4 &&
      card.x - card.width / 2 < rect.x + rect.width
  )
  assert.ok(leftHint || rightHint, "neighbouring cards must peek in from the sides")
})

test("radial cards show shared service PNG previews and recycle visible rings during far panning", async () => {
  const entries = [
    { widget: makeWidget("alpha", { name: "Alpha 1" }), version: 1 },
    { widget: makeWidget("alpha", { name: "Alpha 2" }), version: 2 },
    { widget: makeWidget("beta", { name: "Beta 1" }), version: 1 }
  ]
  const alphaImage = "iVBORw0KGgoAAA="
  const betaImage = "iVBORw0KGgoBBB="
  const app = await bootApp({
    widgets: entries,
    viewport: { left: 12, top: 18, width: 900, height: 600 },
    imageFor: (widget) => (widget.id === "beta" ? betaImage : alphaImage)
  })
  await connectApp(app)
  toggleView(app)
  await flush()
  await flush()

  const viewport = app.byId("radial-viewport")
  const world = app.byId("radial-world")
  const initialCards = [...world.children]
  assert.ok(initialCards.length > 1)
  const imageOf = (card) =>
    card.children.find((child) => child.classList.contains("radial-card-image"))
  for (const card of initialCards) {
    const image = imageOf(card)
    assert.ok(image, "every radial card should contain an image preview")
    assert.equal(image.hidden, false)
    assert.match(image.src, /^data:image\/png;base64,/)
    assert.equal(
      image.src,
      `data:image/png;base64,${card.dataset.sourceId.startsWith("beta@") ? betaImage : alphaImage}`
    )
  }
  const alphaCards = initialCards.filter((card) => card.dataset.sourceId.startsWith("alpha@"))
  const alphaSources = new Set(alphaCards.map((card) => imageOf(card).src))
  assert.equal(alphaSources.size, 1)
  const previewRequests = () => app.requests.filter((request) => request.url === "/api/v1/preview")
  assert.equal(previewRequests().length, 4)

  const initialTransform = parseWorldTransform(world)
  const initialPositions = new Map(
    initialCards.map((card) => [
      card.dataset.layoutId,
      [card.style.left, card.style.top, card.style.width, card.style.height]
    ])
  )
  const drag = (dx, dy) => {
    viewport.emit("pointerdown", {
      pointerId: 7,
      pointerType: "mouse",
      button: 0,
      clientX: 250,
      clientY: 250
    })
    viewport.emit("pointermove", { pointerId: 7, clientX: 250 + dx, clientY: 250 + dy })
    viewport.emit("pointerup", { pointerId: 7, clientX: 250 + dx, clientY: 250 + dy })
  }
  const expectedPreviewCalls = previewRequests().length
  for (const [dx, dy] of [
    [20000, 0],
    [-40000, 0],
    [0, 20000],
    [0, -40000]
  ]) {
    drag(dx, dy)
    const cards = world.children
    assert.ok(cards.length > 0)
    assert.ok(cards.length < 120)
    const rows = cards.map((card) =>
      Number.parseInt(/^b(-?\d+):/.exec(card.dataset.layoutId)[1], 10)
    )
    const columns = cards.map((card) =>
      Number.parseInt(/^b-?\d+:(-?\d+):/.exec(card.dataset.layoutId)[1], 10)
    )
    assert.ok(
      rows.some((row) => Math.abs(row) > 20) || columns.some((column) => Math.abs(column) > 20),
      "far panning must reach bento periods far from the center"
    )
    assert.equal(previewRequests().length, expectedPreviewCalls)
    assert.ok(allText(app.byId("draft-meta")).includes("Alpha 2"))
  }

  const current = parseWorldTransform(world)
  drag(initialTransform.offsetX - current.offsetX, initialTransform.offsetY - current.offsetY)
  const restored = world.children
  assert.equal(restored.length, initialCards.length)
  for (const card of restored) {
    assert.deepEqual(
      [card.style.left, card.style.top, card.style.width, card.style.height],
      initialPositions.get(card.dataset.layoutId)
    )
  }
  assert.equal(previewRequests().length, expectedPreviewCalls)

  const repeated = restored.find((card) => card.dataset.sourceId === "alpha@1")
  assert.ok(repeated)
  const rect = viewport.getBoundingClientRect()
  const repeatedScreen = transformPoint(
    {
      x: Number.parseFloat(repeated.style.left),
      y: Number.parseFloat(repeated.style.top)
    },
    getViewportTransform(parseWorldTransform(world))
  )
  const clickPoint = {
    clientX: rect.left + repeatedScreen.x,
    clientY: rect.top + repeatedScreen.y
  }
  viewport.emit("pointerdown", {
    pointerId: 8,
    pointerType: "mouse",
    button: 0,
    ...clickPoint
  })
  viewport.emit("pointerup", { pointerId: 8, ...clickPoint })
  viewport.emit("click", { detail: 1, ...clickPoint })
  await flush()
  assert.equal(app.requests.at(-1).body.widget.name, "Alpha 1")
  assert.ok(allText(app.byId("draft-meta")).includes("版本 1"))
  const selectedClones = world.children.filter((card) => card.dataset.sourceId === "alpha@1")
  assert.ok(selectedClones.length > 1)
  assert.ok(selectedClones.every((card) => card.getAttribute("aria-pressed") === "true"))
  assert.equal(previewRequests().length, expectedPreviewCalls + 1)
})

test("arrow keys traverse beyond the visible edge and Shift+arrows pan the canvas", async () => {
  const widgets = [
    { widget: makeWidget("alpha", { name: "Alpha" }), version: 1 },
    { widget: makeWidget("beta", { name: "Beta" }), version: 1 }
  ]
  const app = await bootApp({
    widgets,
    viewport: { left: 12, top: 18, width: 900, height: 600 }
  })
  await connectApp(app)
  toggleView(app)
  await flush()

  const viewport = app.byId("radial-viewport")
  const world = app.byId("radial-world")
  let focused = app.document.activeElement
  assert.ok(focused.dataset.layoutId.startsWith("b0:0:"), "focus must start on the center card")
  const initialIds = new Set([...world.children].map((card) => card.dataset.layoutId))
  const initialCount = initialIds.size
  const itemIds = new Set(widgets.map((widget) => `${widget.widget.id}@${widget.version}`))

  for (let step = 0; step < 6; step += 1) {
    focused.emit("keydown", { key: "ArrowRight" })
    focused = app.document.activeElement
    assert.equal(focused.tagName, "BUTTON")
    assert.ok(focused.classList.contains("radial-card"))
    assert.ok(itemIds.has(focused.dataset.sourceId))
  }
  await flush()
  assert.ok(!initialIds.has(focused.dataset.layoutId), "focus must leave the initial mosaic window")

  const before = parseWorldTransform(world)
  focused.emit("keydown", { key: "ArrowRight", shiftKey: true })
  await flush()
  const after = parseWorldTransform(world)
  assert.ok(after.offsetX < before.offsetX)
  assert.equal(after.scale, before.scale)
  assert.equal(app.document.activeElement, focused)

  const viewportBefore = parseWorldTransform(world)
  viewport.emit("keydown", { key: "ArrowLeft", shiftKey: true })
  await flush()
  const viewportAfter = parseWorldTransform(world)
  assert.ok(viewportAfter.offsetX > viewportBefore.offsetX)
  assert.equal(app.document.activeElement, focused)

  for (let step = 0; step < 8; step += 1) {
    viewport.emit("keydown", { key: "+" })
  }
  await flush()
  const zoomedCount = world.children.length
  assert.ok(zoomedCount >= 1)
  assert.ok(zoomedCount < initialCount)

  focused.emit("keydown", { key: "ArrowRight" })
  await flush()
  const expanded = app.document.activeElement
  assert.notEqual(expanded, focused)
  assert.ok(expanded.classList.contains("radial-card"))
  assert.ok(itemIds.has(expanded.dataset.sourceId))

  expanded.emit("keydown", { key: "Enter" })
  await flush()
  const selectedId = expanded.dataset.sourceId.split("@")[0]
  assert.equal(app.requests.at(-1).body.widget.id, selectedId)
  assert.equal(expanded.getAttribute("aria-pressed"), "true")
})

test("portrait 360x712 cards keep 4-8px edges, center fit, cycle and hit-testing", () => {
  const portrait = 360 / 712
  const landscape = 344 / 160
  const items = [
    { id: "portrait@1", aspect: portrait },
    { id: "landscape@1", aspect: landscape },
    { id: "portrait@2", aspect: portrait }
  ]
  const plan = { rowHeight: 108, gap: 6, centerScale: 1.15 }
  const originRect = { x: -450, y: -300, width: 900, height: 600 }
  const origin = layoutVisibleBentoItems(items, originRect, plan)

  // adjacency: every substantially-stacked pair must sit exactly 6px apart
  const rects = new Map(
    origin.map((card) => [
      card.id,
      {
        left: card.x - card.width / 2,
        right: card.x + card.width / 2,
        top: card.y - card.height / 2,
        bottom: card.y + card.height / 2
      }
    ])
  )
  const eps = 1e-6
  let stackedPairs = 0
  for (let a = 0; a < origin.length; a += 1) {
    for (let b = a + 1; b < origin.length; b += 1) {
      const A = rects.get(origin[a].id)
      const B = rects.get(origin[b].id)
      const ox = Math.min(A.right, B.right) - Math.max(A.left, B.left)
      const oy = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top)
      const overlapX = Math.min(ox, 1)
      const overlapY = Math.min(oy, 1)
      const narrowerA = Math.min(origin[a].width, origin[b].width)
      if (ox > narrowerA * 0.4) {
        const gap = Math.max(A.top, B.top) - Math.min(A.bottom, B.bottom)
        if (gap > 0.5 && gap < 60) {
          stackedPairs += 1
          assert.ok(
            Math.abs(gap - plan.gap) < eps,
            `stacked pair ${origin[a].id}/${origin[b].id} gap ${gap} must equal ${plan.gap}`
          )
        }
      }
      if (oy > narrowerA * 0.4) {
        const gap = Math.max(A.left, B.left) - Math.min(A.right, B.right)
        if (gap > 0.5 && gap < 60) {
          stackedPairs += 1
          assert.ok(
            Math.abs(gap - plan.gap) < eps,
            `stacked pair ${origin[a].id}/${origin[b].id} gap ${gap} must equal ${plan.gap}`
          )
        }
      }
      assert.ok(
        overlapX <= eps || overlapY <= eps,
        `cards ${origin[a].id} and ${origin[b].id} overlap`
      )
    }
  }
  assert.ok(stackedPairs > 0, "adjacent portrait/landscape pairs must be measured")

  // narrow viewport: center portrait card fully visible with side hints
  const narrowPlan = { rowHeight: 48, gap: 6, centerScale: 1.15 }
  const narrowRect = { x: -160, y: -422, width: 320, height: 844 }
  const narrow = layoutVisibleBentoItems(items, narrowRect, narrowPlan)
  const narrowCenter = narrow.find((card) => card.ring === 0)
  assert.ok(narrowCenter, "the center card must exist at 320px")
  assert.equal(narrowCenter.sourceId, "portrait@1")
  assert.ok(
    narrowCenter.x - narrowCenter.width / 2 >= narrowRect.x - 1e-6 &&
      narrowCenter.x + narrowCenter.width / 2 <= narrowRect.x + narrowRect.width + 1e-6,
    "the portrait center card must be fully visible at 320px"
  )
  const hints = narrow.filter(
    (card) =>
      card !== narrowCenter &&
      card.x + card.width / 2 > narrowRect.x &&
      card.x - card.width / 2 < narrowRect.x + narrowRect.width
  )
  assert.ok(hints.length >= 2, "neighbouring cards must peek in from the sides")

  // far four-direction viewport: portrait cycle continues deterministically
  const farRect = { x: 10000000, y: -10000000, width: 900, height: 600 }
  const far = layoutVisibleBentoItems(items, farRect, plan)
  assert.ok(far.length > 0 && far.length < 200)
  for (const card of far) {
    const aspect = items.find((item) => item.id === card.sourceId).aspect
    assert.ok(Math.abs(card.width / card.height - aspect) < 1e-6)
  }
  assert.deepEqual(layoutVisibleBentoItems(items, farRect, plan), far)
  assert.deepEqual(layoutVisibleBentoItems(items, originRect, plan), origin)

  // hit-testing: the center card is hit at its own center; the midpoint of the
  // 6px gap to its same-row right neighbour hits nothing
  const centerCard = origin.find((card) => card.ring === 0)
  const centerRect = rects.get(centerCard.id)
  assert.equal(hitTestRadialItems({ x: centerCard.x, y: centerCard.y }, origin).id, centerCard.id)
  const rightNeighbour = origin
    .filter(
      (card) =>
        card.id !== centerCard.id &&
        Math.abs(card.y - centerCard.y) < eps &&
        rects.get(card.id).left > centerRect.right
    )
    .sort((a, b) => rects.get(a.id).left - rects.get(b.id).left)[0]
  assert.ok(rightNeighbour, "the center card must have a same-row right neighbour")
  const nRect = rects.get(rightNeighbour.id)
  const gapMid = {
    x: (centerRect.right + nRect.left) / 2,
    y: centerCard.y
  }
  assert.equal(
    hitTestRadialItems(gapMid, origin),
    null,
    "the midpoint of a 6px gap must not hit any card"
  )
})
