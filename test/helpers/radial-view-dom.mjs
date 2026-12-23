import assert from "node:assert/strict"
import { getViewportTransform } from "../../web/radial-layout.js"
import {
  bentoOptionsFor,
  familyAspect,
  getBentoViewportRect,
  layoutVisibleBentoItems
} from "../../web/radial-view.js"
import { pickFamily } from "../../web/model.js"
import { TEXT, IMAGE, flush, jsonResponse } from "./web-host.mjs"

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
    scale: 1,
    offsetX: viewport.width / 2,
    offsetY: viewport.height / 2
  })
  const rect = getBentoViewportRect(viewport, transform)
  return layoutVisibleBentoItems(
    sorted.map((entry) => ({
      id: `${entry.widget.id}@${entry.version}`,
      aspect: familyAspect(pickFamily(entry.widget, "medium"))
    })),
    rect,
    bentoOptionsFor(
      viewport,
      sorted.map((entry) => familyAspect(pickFamily(entry.widget, "medium")))
    )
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
  await import(`../../web/app.js?radial-view-case=${++caseCounter}`)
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

export { allText, parseWorldTransform, expectedLayout, bootApp, connectApp, toggleView }
