import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  getViewportTransform,
  hitTestRadialItems,
  inverseTransformPoint,
  layoutRadialItems,
  transformPoint
} from "../web/radial-layout.js"
import {
  RADIAL_DISPLAY_OPTIONS,
  getInitialRadialScale,
  getRadialViewportRect,
  layoutVisibleRadialItems
} from "../web/radial-view.js"
import { COPY, createStudio } from "../web/model.js"
import {
  IMAGE,
  TEXT,
  deferred,
  flush,
  jsonResponse,
  makeApi,
  makeSlot,
  makeWidget
} from "./helpers/web-host.mjs"

class FakeClassList {
  constructor(element) {
    this.element = element
  }
  names() {
    return this.element.className.split(/\s+/).filter(Boolean)
  }
  write(names) {
    this.element.className = [...new Set(names)].join(" ")
  }
  add(...tokens) {
    const names = this.names()
    for (const token of tokens) if (!names.includes(token)) names.push(token)
    this.write(names)
  }
  remove(...tokens) {
    this.write(this.names().filter((name) => !tokens.includes(name)))
  }
  contains(token) {
    return this.names().includes(token)
  }
  toggle(token, force) {
    const on = force === undefined ? !this.contains(token) : Boolean(force)
    if (on) this.add(token)
    else this.remove(token)
    return on
  }
}

class FakeElement {
  constructor(tagName, doc) {
    this.tagName = tagName.toUpperCase()
    this.doc = doc
    this.children = []
    this.parentNode = null
    this.listeners = new Map()
    this.attributes = new Map()
    this.dataset = {}
    this.style = {
      setProperty: (name, value) => {
        this.style[name] = value
      }
    }
    this.classList = new FakeClassList(this)
    this.hidden = false
    this.disabled = false
    this.checked = false
    this.value = ""
    this.textContent = ""
    this.className = ""
    this.clientWidth = 0
    this.clientHeight = 0
    this._rect = { left: 0, top: 0, width: 0, height: 0 }
  }
  append(...nodes) {
    const add = (node) => {
      if (!node) return
      if (node.isFragment) {
        for (const child of [...node.children]) add(child)
        node.children = []
        return
      }
      node.parentNode = this
      this.children.push(node)
    }
    for (const node of nodes) add(node)
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null
    this.children = []
    this.textContent = ""
    this.append(...nodes)
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(listener)
  }
  removeEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((item) => item !== listener)
    )
  }
  setAttribute(name, value) {
    const text = String(value)
    this.attributes.set(name, text)
    if (name === "id") this.id = text
    if (name === "class") this.className = text
    if (name === "hidden") this.hidden = true
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null
  }
  removeAttribute(name) {
    this.attributes.delete(name)
    if (name === "hidden") this.hidden = false
    if (name === "src") delete this.src
  }
  focus() {
    this.doc.activeElement = this
    this.emit("focus")
  }
  getBoundingClientRect() {
    const { left, top, width, height } = this._rect
    return { left, top, width, height, right: left + width, bottom: top + height }
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  remove() {
    if (!this.parentNode) return
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this)
    this.parentNode = null
  }
  querySelectorAll(selector) {
    const matches = []
    const visit = (node) => {
      for (const child of node.children) {
        if (selector.startsWith(".") && child.classList.contains(selector.slice(1))) {
          matches.push(child)
        }
        visit(child)
      }
    }
    visit(this)
    return matches
  }
  emit(type, init = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true
      },
      stopPropagation() {
        this.propagationStopped = true
      },
      ...init
    }
    let node = this
    while (node && !event.propagationStopped) {
      event.currentTarget = node
      for (const listener of [...(node.listeners.get(type) ?? [])]) listener(event)
      if (type === "focus" || type === "blur") break
      node = node.parentNode
    }
    return event
  }
}

class FakeDocument {
  constructor(html) {
    this.activeElement = null
    this.byId = new Map()
    this.root = new FakeElement("body", this)
    for (const match of html.matchAll(/<([a-zA-Z0-9-]+)([^>]*\bid="([^"]+)"[^>]*)>/g)) {
      const element = this.createElement(match[1])
      element.id = match[3]
      const afterTag = match.index + match[0].length
      const nextTag = html.indexOf("<", afterTag)
      const initialText = html.slice(afterTag, nextTag === -1 ? undefined : nextTag).trim()
      if (initialText) element.textContent = initialText
      this.byId.set(match[3], element)
      this.root.append(element)
    }
    for (const family of ["small", "medium", "large"]) {
      const button = this.createElement("button")
      button.className = "segment"
      button.dataset.family = family
      this.root.append(button)
    }
  }
  createElement(tagName) {
    return new FakeElement(tagName, this)
  }
  createDocumentFragment() {
    const fragment = new FakeElement("#fragment", this)
    fragment.isFragment = true
    return fragment
  }
  getElementById(id) {
    return this.byId.get(id) ?? null
  }
  querySelectorAll(selector) {
    return this.root.querySelectorAll(selector)
  }
}

const allText = (node) =>
  [node.textContent, ...node.children.map((child) => allText(child))].join(" ").trim()

const parseWorldTransform = (world) => {
  const match = /translate\((-?[\d.e+-]+)px, (-?[\d.e+-]+)px\) scale\((-?[\d.e+-]+)\)/.exec(
    world.style.transform
  )
  assert.ok(match, `unexpected world transform: ${world.style.transform}`)
  return { offsetX: Number(match[1]), offsetY: Number(match[2]), scale: Number(match[3]) }
}

const expectedWidgets = (entries) =>
  [...entries].sort((a, b) => {
    if (a.widget.id !== b.widget.id) return a.widget.id < b.widget.id ? -1 : 1
    return b.version - a.version
  })

const expectedLayout = (entries, viewport = { width: 320, height: 340 }) => {
  const sorted = expectedWidgets(entries)
  const transform = getViewportTransform({
    scale: getInitialRadialScale(viewport, RADIAL_DISPLAY_OPTIONS),
    offsetX: viewport.width / 2,
    offsetY: viewport.height / 2
  })
  const rect = getRadialViewportRect(viewport, transform)
  return layoutVisibleRadialItems(
    sorted.map((entry) => ({ id: `${entry.widget.id}@${entry.version}` })),
    rect,
    RADIAL_DISPLAY_OPTIONS
  )
}

let caseCounter = 0

async function bootApp({
  widgets,
  slots = [],
  imageFor = () => IMAGE,
  viewport = { left: 12, top: 18, width: 320, height: 340 }
}) {
  const document = new FakeDocument(TEXT.html)
  const viewportElement = document.getElementById("radial-viewport")
  if (viewportElement) {
    viewportElement.clientWidth = viewport.width
    viewportElement.clientHeight = viewport.height
    viewportElement._rect = { ...viewport }
  }
  let currentWidgets = widgets
  let currentSlots = slots
  let nextVersion = 20
  const requests = []
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET"
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined
    requests.push({ url, method, body, headers: init.headers ?? {} })
    if (url === "/api/v1/widgets" && method === "GET") {
      return jsonResponse(200, { widgets: currentWidgets })
    }
    if (url === "/api/v1/slots" && method === "GET") {
      return jsonResponse(200, { slots: currentSlots })
    }
    if (url === "/api/v1/preview" && method === "POST") {
      return jsonResponse(200, { image: imageFor(body.widget, body.family, body.params) })
    }
    if (url === "/api/v1/widgets" && method === "POST") {
      return jsonResponse(200, { widget: body.widget, version: nextVersion++ })
    }
    if (url.startsWith("/api/v1/slots/") && method === "PUT") {
      const id = decodeURIComponent(url.slice("/api/v1/slots/".length))
      const stored = {
        id,
        widgetId: body.widgetId,
        version: body.version,
        family: body.family,
        params: body.params,
        revision: body.expectedRevision + 1
      }
      currentSlots = currentSlots.map((slot) => (slot.id === id ? stored : slot))
      return jsonResponse(200, stored)
    }
    throw new Error(`Unexpected request ${method} ${url}`)
  }
  globalThis.document = document
  globalThis.fetch = fetchImpl
  await import(`../web/app.js?radial-view-case=${++caseCounter}`)
  return {
    document,
    byId: (id) => document.getElementById(id),
    requests,
    setWidgets(entries) {
      currentWidgets = entries
    },
    setSlots(nextSlots) {
      currentSlots = nextSlots
    }
  }
}

async function connectApp(app, token = "admin-token") {
  app.byId("token-input").value = token
  app.byId("token-input").emit("input")
  app.byId("auth-form").emit("submit")
  await flush()
}

const toggleView = (app) => {
  const button = app.byId("library-view-toggle")
  assert.ok(button, "library view toggle must exist")
  button.emit("click")
}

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
  const app = await bootApp({ widgets: entries, slots: [slot] })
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
  assert.equal(app.document.activeElement, cards[0])

  const expected = expectedLayout(entries)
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
  assert.ok(allText(cards[0]).includes("Alpha 新"))

  const initialTransform = parseWorldTransform(world)
  assert.equal(initialTransform.offsetX, 160)
  assert.equal(initialTransform.offsetY, 170)
  assert.ok(initialTransform.scale > 0 && initialTransform.scale <= 1)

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

  const blank = [
    [rect.width - 1, rect.height - 1],
    [1, rect.height - 1],
    [1, 1],
    [rect.width / 2, rect.height - 1]
  ]
    .map(([x, y]) => ({ clientX: rect.left + x, clientY: rect.top + y }))
    .find(({ clientX, clientY }) => {
      const canvasPoint = inverseTransformPoint(
        { x: clientX - rect.left, y: clientY - rect.top },
        getViewportTransform(initialTransform)
      )
      return !hitTestRadialItems(canvasPoint, expected)
    })
  assert.ok(blank)
  viewport.emit("click", { detail: 1, ...blank })
  await flush()
  assert.equal(
    app.requests.filter((request) => request.url === "/api/v1/preview").length,
    previewCalls + 1
  )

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
  const app = await bootApp({ widgets })
  await connectApp(app)
  toggleView(app)
  await flush()

  const cards = app.byId("radial-world").children
  const center = cards[0]
  assert.equal(app.document.activeElement, center)
  const expected = expectedLayout(widgets)
  assert.ok(cards.length > 1)

  center.emit("keydown", { key: "ArrowRight" })
  const focused = app.document.activeElement
  assert.notEqual(focused, center)
  assert.equal(focused.tagName, "BUTTON")
  const focusedItem = expected.find((item) => item.id === focused.dataset.layoutId)
  assert.ok(focusedItem)
  assert.ok(focusedItem.x > 0)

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

  const center = world.children[0]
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
  assert.equal(app.byId("radial-world").children.length, 7)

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
  assert.ok(cards.some((card) => /^r[1-9]/.test(card.dataset.layoutId)))
  assert.equal(cards[0].dataset.layoutId, "r0:i0:solo@1")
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
  assert.equal(app.byId("radial-world").children.length, 7)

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
  assert.equal(app.byId("radial-world").children.length, 7)
  assert.equal(app.document.activeElement, app.byId("radial-world").children[0])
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
  assert.match(radialView, /layoutVisibleRadialItems/)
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

test("visible radial layout handles far four-direction viewports with bounded stable output", async () => {
  const items = [{ id: "alpha@2" }, { id: "alpha@1" }, { id: "beta@1" }]
  const originRect = getRadialViewportRect(
    { width: 900, height: 600 },
    { scale: 1, offsetX: 450, offsetY: 300 }
  )
  assert.deepEqual(originRect, { x: -450, y: -300, width: 900, height: 600 })

  const origin = layoutVisibleRadialItems(items, originRect)
  const base = layoutRadialItems(items, { ...RADIAL_DISPLAY_OPTIONS, ringCount: 2 })
  const center = origin.find((item) => item.ring === 0)
  const outer = origin.find((item) => item.ring === 1)
  assert.ok(center)
  assert.ok(outer)
  assert.equal(center.rotation, 0)
  assert.equal(outer.rotation, 0)
  assert.ok(center.width > outer.width)
  assert.ok(Math.abs(outer.width / outer.height - 344 / 160) < 1e-9)
  assert.equal(center.width, outer.width * RADIAL_DISPLAY_OPTIONS.centerScale)
  for (const expected of base) {
    const actual = origin.find((item) => item.id === expected.id)
    if (!actual) continue
    assert.equal(actual.x, expected.x)
    assert.equal(actual.y, expected.y)
    assert.equal(actual.sourceId, expected.sourceId)
    assert.equal(actual.width, actual.ring === 0 ? expected.width * 1.15 : expected.width)
  }

  const farRects = [
    { x: 50000, y: -300, width: 900, height: 600 },
    { x: -50300, y: -300, width: 900, height: 600 },
    { x: -300, y: 50000, width: 900, height: 600 },
    { x: -300, y: -50300, width: 900, height: 600 }
  ]
  const seenRings = []
  for (const rect of farRects) {
    const visible = layoutVisibleRadialItems(items, rect)
    assert.ok(visible.length > 0)
    assert.ok(visible.length < 120)
    assert.equal(new Set(visible.map((item) => item.id)).size, visible.length)
    assert.ok(visible.every((item) => item.ring > 100 && item.rotation === 0))
    assert.ok(visible.every((item) => items.some((source) => source.id === item.sourceId)))
    seenRings.push(...visible.map((item) => item.ring))
  }
  const farSingle = layoutVisibleRadialItems([{ id: "solo" }], farRects[0])
  assert.ok(farSingle.length > 0)
  assert.ok(farSingle.length < 80)
  assert.ok(farSingle.every((item) => item.sourceId === "solo" && item.ring > 100))
  assert.equal(new Set(farSingle.map((item) => item.id)).size, farSingle.length)

  const veryFar = layoutVisibleRadialItems([{ id: "solo" }], {
    x: 10000000,
    y: -10000000,
    width: 900,
    height: 600
  })
  assert.ok(veryFar.length > 0)
  assert.ok(veryFar.length < 80)
  assert.ok(veryFar.every((item) => item.ring > 10000))
  const veryFarRings = veryFar.map((item) => item.ring)
  assert.ok(Math.max(...veryFarRings) - Math.min(...veryFarRings) < 20)
  assert.ok(Math.max(...seenRings) > 100)

  assert.deepEqual(layoutVisibleRadialItems(items, originRect), origin)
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
    const rings = cards.map((card) =>
      Number.parseInt(/^r(\d+):/.exec(card.dataset.layoutId)[1], 10)
    )
    assert.ok(Math.max(...rings) > 10)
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
