import test from "node:test"
import assert from "node:assert/strict"
import {
  getViewportTransform,
  inverseTransformPoint,
  layoutRadialItems,
  transformPoint
} from "../web/radial-layout.js"
import { COPY } from "../web/model.js"
import { IMAGE, TEXT, flush, jsonResponse, makeSlot, makeWidget } from "./helpers/web-host.mjs"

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

const expectedLayout = (entries) => {
  const sorted = expectedWidgets(entries)
  return layoutRadialItems(sorted.map((entry) => ({ id: `${entry.widget.id}@${entry.version}` })))
}

let caseCounter = 0

async function bootApp({
  widgets,
  slots = [],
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
      return jsonResponse(200, { image: IMAGE })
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
    assert.match(card.style.transform, new RegExp(`rotate\\(${item.rotation}deg\\)`))
    assert.ok(allText(card).includes(COPY.version))
  }
  assert.ok(allText(cards[0]).includes("Alpha 新"))

  const initialTransform = parseWorldTransform(world)
  assert.equal(initialTransform.offsetX, 160)
  assert.equal(initialTransform.offsetY, 170)
  assert.ok(initialTransform.scale > 0 && initialTransform.scale <= 1)

  const outerCard = cards[2]
  const outer = expected[2]
  assert.equal(outerCard.dataset.sourceId, "beta@1")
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
  assert.equal(app.byId("radial-world").children[2].getAttribute("aria-pressed"), "true")
  assert.equal(app.byId("preview-image").src, `data:image/png;base64,${IMAGE}`)

  viewport.emit("click", { detail: 1, clientX: rect.left + 2, clientY: rect.top + 2 })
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
  const cards = app.byId("radial-world").children
  assert.equal(cards.length, 1)
  assert.equal(app.byId("radial-stage").hidden, false)
  assert.equal(cards[0].dataset.sourceId, "solo@1")
  assert.ok(allText(cards[0]).includes("Solo 作品"))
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
  assert.match(TEXT.css, /\.radial-viewport\s*\{/)
  assert.match(TEXT.css, /touch-action:\s*none/)
  assert.match(TEXT.css, /\.radial-card:focus-visible/)
  assert.match(TEXT.css, /\.radial-card\[aria-pressed="true"\]/)
  assert.match(TEXT.css, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(TEXT.app, /layoutRadialItems/)
  assert.match(TEXT.app, /hitTestRadialItems/)
  assert.match(TEXT.app, /studio\.selectEntry/)
  assert.doesNotMatch(TEXT.app, /innerHTML|outerHTML|insertAdjacentHTML|image\/svg\+xml/)
})
