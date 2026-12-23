import { COPY, pickFamily } from "./model.js"
import {
  getViewportTransform,
  hitTestRadialItems,
  inverseTransformPoint,
  transformPoint
} from "./radial-layout.js"
import {
  bentoOptionsFor,
  familyAspect,
  getBentoViewportRect,
  layoutVisibleBentoItems
} from "./radial-view.js"

const MIN_RADIAL_SCALE = 0.3
const MAX_RADIAL_SCALE = 2.5
const RADIAL_DRAG_THRESHOLD = 4
const RADIAL_KEY_PAN_FACTOR = 0.5
const MAX_VISITED_ITEMS = 512
const RADIAL_DIRECTIONS = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
}

const entryKey = (entry) => `${entry.widget.id}@${entry.version}`

export function createRadialLibraryView({
  stage,
  viewport,
  world,
  toggle,
  list,
  workspace,
  getState,
  selectEntry,
  loadPreview
}) {
  const state = {
    view: "list",
    lastConnected: false,
    signature: "",
    entries: new Map(),
    items: [],
    layout: [],
    nodes: new Map(),
    parts: new WeakMap(),
    images: new Map(),
    pending: new Set(),
    errors: new Set(),
    visitedItems: new Map(),
    lastLoading: false,
    session: 0,
    viewportState: { scale: 1, offsetX: 0, offsetY: 0 },
    viewportReady: false,
    pointers: new Map(),
    drag: null,
    pinch: null,
    suppressClick: false
  }

  function viewportSize() {
    const rect = viewport.getBoundingClientRect()
    return {
      width: viewport.clientWidth || rect.width || 280,
      height: viewport.clientHeight || rect.height || 320
    }
  }

  function transform() {
    return getViewportTransform(state.viewportState)
  }

  function refreshSource(sourceId) {
    for (const node of state.nodes.values()) {
      if (node.dataset.sourceId === sourceId) updatePreview(node, sourceId)
    }
  }

  function updatePreview(node, sourceId) {
    const parts = state.parts.get(node)
    const image = state.images.get(sourceId)
    if (image !== undefined) {
      const src = `data:image/png;base64,${image}`
      if (parts.imageSrc !== src) {
        parts.img.src = src
        parts.imageSrc = src
      }
      parts.img.hidden = false
      parts.fallback.hidden = true
      node.setAttribute("aria-busy", "false")
      return
    }
    parts.img.hidden = true
    parts.fallback.hidden = false
    node.setAttribute("aria-busy", state.pending.has(sourceId) ? "true" : "false")
  }

  function ensurePreview(sourceId, entry) {
    if (state.images.has(sourceId) || state.pending.has(sourceId) || state.errors.has(sourceId)) {
      return
    }
    state.pending.add(sourceId)
    const session = state.session
    Promise.resolve()
      .then(() => loadPreview(entry.widget.id, entry.version))
      .then(
        (image) => {
          if (session !== state.session) return
          state.pending.delete(sourceId)
          if (!state.entries.has(sourceId)) return
          if (typeof image === "string" && image !== "") {
            state.images.set(sourceId, image)
            state.errors.delete(sourceId)
          } else {
            state.errors.add(sourceId)
          }
          refreshSource(sourceId)
        },
        () => {
          if (session !== state.session) return
          state.pending.delete(sourceId)
          if (!state.entries.has(sourceId)) return
          state.errors.add(sourceId)
          refreshSource(sourceId)
        }
      )
  }

  function selectedEntry(value) {
    const draft = value.draft
    if (!draft || !draft.saved || draft.dirty) return null
    return { id: draft.widget.id, version: draft.saved.version }
  }

  function applyCardGeometry(node, item) {
    node.style.left = `${item.x}px`
    node.style.top = `${item.y}px`
    node.style.width = `${item.width}px`
    node.style.height = `${item.height}px`
    node.style.transform = "translate(-50%, -50%)"
  }

  function updateCard(node, item, entry, value) {
    applyCardGeometry(node, item)
    const parts = state.parts.get(node)
    const labelName = entry.widget.name.trim() ? entry.widget.name : entry.widget.id
    const label = `${labelName} ${COPY.version} ${entry.version}`
    node.setAttribute("aria-label", label)
    const selected = selectedEntry(value)
    const pressed = Boolean(
      selected && selected.id === entry.widget.id && selected.version === entry.version
    )
    node.setAttribute("aria-pressed", pressed ? "true" : "false")
    parts.fallback.textContent = labelName
    parts.badge.textContent = `${COPY.version} ${entry.version}`
    ensurePreview(item.sourceId, entry)
    updatePreview(node, item.sourceId)
  }

  function createCard(item) {
    const button = document.createElement("button")
    button.type = "button"
    button.className = `radial-card${item.ring === 0 ? " radial-card-center" : ""}`
    button.setAttribute("aria-pressed", "false")
    button.dataset.layoutId = item.id
    button.dataset.sourceId = item.sourceId
    applyCardGeometry(button, item)

    const img = document.createElement("img")
    img.className = "radial-card-image"
    img.alt = ""
    img.draggable = false
    img.hidden = true
    const fallback = document.createElement("span")
    fallback.className = "radial-card-fallback"
    const badge = document.createElement("span")
    badge.className = "radial-card-badge"
    button.append(img, fallback, badge)
    state.parts.set(button, { img, fallback, badge, imageSrc: null })

    button.addEventListener("focus", () => {
      if (state.pointers.size === 0) bringCardIntoView(item)
    })
    button.addEventListener("click", (event) => {
      if (event.detail !== 0) return
      event.stopPropagation()
      activate(button.dataset.sourceId)
    })
    button.addEventListener("keydown", handleCardKeydown)
    return button
  }

  function syncVisibleCards(value) {
    if (!state.viewportReady) return
    const size = viewportSize()
    const sizeKey = `${size.width}x${size.height}`
    if (state.viewportSizeKey !== sizeKey) {
      state.viewportSizeKey = sizeKey
      state.viewportState = {
        scale: 1,
        offsetX: size.width / 2,
        offsetY: size.height / 2
      }
      world.style.transform = `translate(${size.width / 2}px, ${size.height / 2}px) scale(1)`
      clearCards()
    }
    const plan = bentoOptionsFor(
      size,
      state.items.map((item) => item.aspect)
    )
    const rect = getBentoViewportRect(size, state.viewportState)
    const layout = layoutVisibleBentoItems(state.items, rect, plan)
    state.layout = layout
    for (const item of layout) state.visitedItems.set(item.id, item)
    if (state.visitedItems.size > MAX_VISITED_ITEMS) {
      const visible = new Set(layout.map((item) => item.id))
      for (const id of state.visitedItems.keys()) {
        if (!visible.has(id)) state.visitedItems.delete(id)
        if (state.visitedItems.size <= MAX_VISITED_ITEMS) break
      }
    }
    const nextNodes = new Map()
    for (const item of layout) {
      const entry = state.entries.get(item.sourceId)
      if (!entry) continue
      let node = state.nodes.get(item.id)
      if (!node) {
        node = createCard(item)
        world.append(node)
      }
      updateCard(node, item, entry, value)
      nextNodes.set(item.id, node)
    }
    for (const [id, node] of state.nodes) {
      if (!nextNodes.has(id)) node.remove()
    }
    state.nodes = nextNodes
  }

  function syncEntries(value) {
    const signature = JSON.stringify(
      value.widgets.map((entry) => [entry.widget.id, entry.version, entry.widget.name])
    )
    if (signature === state.signature) return
    state.signature = signature
    state.entries = new Map(value.widgets.map((entry) => [entryKey(entry), entry]))
    state.items = value.widgets.map((entry) => ({
      id: entryKey(entry),
      aspect: familyAspect(pickFamily(entry.widget, "medium"))
    }))
    for (const sourceId of [...state.images.keys()]) {
      if (!state.entries.has(sourceId)) state.images.delete(sourceId)
    }
    for (const sourceId of [...state.errors]) {
      if (!state.entries.has(sourceId)) state.errors.delete(sourceId)
    }
  }

  function applyViewport(value = getState()) {
    const current = transform()
    world.style.transform = `translate(${current.offsetX}px, ${current.offsetY}px) scale(${current.scale})`
    syncVisibleCards(value)
  }

  function resetViewport(value) {
    const size = viewportSize()
    state.viewportState = {
      scale: 1,
      offsetX: size.width / 2,
      offsetY: size.height / 2
    }
    state.viewportReady = true
    applyViewport(value)
  }

  function clearCards() {
    for (const node of state.nodes.values()) node.remove()
    state.nodes = new Map()
    state.layout = []
  }

  function reset() {
    state.session += 1
    state.view = "list"
    state.viewportReady = false
    state.signature = ""
    state.entries = new Map()
    state.items = []
    state.images.clear()
    state.pending.clear()
    state.errors.clear()
    state.visitedItems.clear()
    state.lastLoading = false
    clearCards()
    world.replaceChildren()
    world.style.transform = ""
    state.viewportState = { scale: 1, offsetX: 0, offsetY: 0 }
    state.viewportSizeKey = ""
    state.pointers.clear()
    state.drag = null
    state.pinch = null
    state.suppressClick = false
  }

  function render(value) {
    const connected = value.connection === "connected"
    if (!connected && state.lastConnected) reset()
    state.lastConnected = connected
    if (connected && value.loading && !state.lastLoading) state.errors.clear()
    state.lastLoading = Boolean(connected && value.loading)
    const radialActive = connected && state.view === "radial"
    toggle.disabled = !connected
    toggle.setAttribute("aria-pressed", radialActive ? "true" : "false")
    toggle.dataset.view = radialActive ? "radial" : "list"
    list.hidden = radialActive
    workspace.classList.toggle("is-radial-view", radialActive)
    if (!radialActive) {
      stage.hidden = true
      return
    }
    syncEntries(value)
    if (value.widgets.length === 0) {
      clearCards()
      stage.hidden = true
      return
    }
    stage.hidden = false
    if (!state.viewportReady) resetViewport(value)
    else applyViewport(value)
  }

  function toggleView() {
    const value = getState()
    if (state.view === "list") {
      state.view = "radial"
      state.viewportReady = false
      state.errors.clear()
      render(value)
      const center = state.layout.find((item) => item.ring === 0)
      const node = center ? state.nodes.get(center.id) : null
      if (node) node.focus()
      return
    }
    state.view = "list"
    render(value)
    toggle.focus()
  }

  function activate(sourceId) {
    const entry = state.entries.get(sourceId)
    if (!entry) return
    selectEntry(entry.widget.id, entry.version)
  }

  function selectAtClient(clientX, clientY) {
    const rect = viewport.getBoundingClientRect()
    const screenPoint = { x: clientX - rect.left, y: clientY - rect.top }
    const canvasPoint = inverseTransformPoint(screenPoint, transform())
    const hit = hitTestRadialItems(canvasPoint, state.layout)
    if (hit) activate(hit.sourceId)
  }

  function setScaleAt(nextScale, anchorScreen) {
    const current = transform()
    const anchorCanvas = inverseTransformPoint(anchorScreen, current)
    const scale = Math.min(MAX_RADIAL_SCALE, Math.max(MIN_RADIAL_SCALE, nextScale))
    state.viewportState = {
      scale,
      offsetX: anchorScreen.x - anchorCanvas.x * scale,
      offsetY: anchorScreen.y - anchorCanvas.y * scale
    }
    applyViewport()
  }

  function bringCardIntoView(item) {
    if (!state.viewportReady) return
    const size = viewportSize()
    const current = transform()
    const point = transformPoint({ x: item.x, y: item.y }, current)
    const radius = Math.hypot(item.width / 2, item.height / 2) * current.scale
    const padding = 4
    const visible =
      point.x - radius >= padding &&
      point.x + radius <= size.width - padding &&
      point.y - radius >= padding &&
      point.y + radius <= size.height - padding
    if (visible) return
    state.viewportState = {
      ...state.viewportState,
      offsetX: state.viewportState.offsetX + (size.width / 2 - point.x),
      offsetY: state.viewportState.offsetY + (size.height / 2 - point.y)
    }
    applyViewport()
  }

  function panViewport([dx, dy]) {
    const size = viewportSize()
    state.viewportState = {
      ...state.viewportState,
      offsetX: state.viewportState.offsetX - dx * size.width * RADIAL_KEY_PAN_FACTOR,
      offsetY: state.viewportState.offsetY - dy * size.height * RADIAL_KEY_PAN_FACTOR
    }
    applyViewport()
  }

  function pickAdjacent(currentItem, [dx, dy]) {
    let best = null
    let bestScore = Infinity
    for (const item of state.layout) {
      if (item.id === currentItem.id) continue
      const vx = item.x - currentItem.x
      const vy = item.y - currentItem.y
      const along = vx * dx + vy * dy
      if (along <= 0) continue
      const cross = Math.abs(vx * dy - vy * dx)
      const score = along + cross * 2
      if (score < bestScore) {
        best = item
        bestScore = score
      }
    }
    return best
  }

  function focusAdjacent(direction) {
    const currentId = document.activeElement?.dataset?.layoutId
    const currentItem =
      state.layout.find((item) => item.id === currentId) ?? state.visitedItems.get(currentId)
    if (!currentItem) return
    let target = pickAdjacent(currentItem, direction)
    for (let attempt = 0; attempt < 3 && !target; attempt += 1) {
      panViewport(direction)
      target = pickAdjacent(currentItem, direction)
    }
    if (!target) return
    const node = state.nodes.get(target.id)
    if (node) node.focus()
  }

  function handleCardKeydown(event) {
    const card = event.currentTarget
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      event.stopPropagation()
      activate(card.dataset.sourceId)
      return
    }
    const direction = RADIAL_DIRECTIONS[event.key]
    if (!direction) return
    event.preventDefault()
    event.stopPropagation()
    if (event.shiftKey) panViewport(direction)
    else focusAdjacent(direction)
  }

  function handlePointerDown(event) {
    if (state.view !== "radial" || !state.viewportReady) return
    if (event.pointerType === "mouse" && event.button !== 0) return
    const pointerId = event.pointerId ?? 0
    state.suppressClick = false
    state.pointers.set(pointerId, { x: event.clientX, y: event.clientY })
    viewport.setPointerCapture(pointerId)
    if (state.pointers.size === 1) {
      const current = state.viewportState
      state.drag = {
        pointerId,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: current.offsetX,
        offsetY: current.offsetY,
        scale: current.scale,
        moved: false
      }
      state.pinch = null
    } else if (state.pointers.size === 2) {
      state.drag = null
      const points = [...state.pointers.values()]
      const rect = viewport.getBoundingClientRect()
      const midScreen = {
        x: (points[0].x + points[1].x) / 2 - rect.left,
        y: (points[0].y + points[1].y) / 2 - rect.top
      }
      state.pinch = {
        startDistance: Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y) || 1,
        startScale: state.viewportState.scale,
        canvasMid: inverseTransformPoint(midScreen, transform())
      }
    }
  }

  function handlePointerMove(event) {
    const pointerId = event.pointerId ?? 0
    if (!state.pointers.has(pointerId)) return
    state.pointers.set(pointerId, { x: event.clientX, y: event.clientY })
    if (state.pointers.size >= 2 && state.pinch) {
      const points = [...state.pointers.values()]
      const rect = viewport.getBoundingClientRect()
      const midScreen = {
        x: (points[0].x + points[1].x) / 2 - rect.left,
        y: (points[0].y + points[1].y) / 2 - rect.top
      }
      const distance = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y)
      const rawScale = state.pinch.startScale * (distance / state.pinch.startDistance)
      const scale = Math.min(MAX_RADIAL_SCALE, Math.max(MIN_RADIAL_SCALE, rawScale))
      state.viewportState = {
        scale,
        offsetX: midScreen.x - state.pinch.canvasMid.x * scale,
        offsetY: midScreen.y - state.pinch.canvasMid.y * scale
      }
      state.suppressClick = true
      applyViewport()
      return
    }
    if (!state.drag || state.drag.pointerId !== pointerId) return
    const dx = event.clientX - state.drag.startX
    const dy = event.clientY - state.drag.startY
    if (!state.drag.moved && Math.hypot(dx, dy) > RADIAL_DRAG_THRESHOLD) {
      state.drag.moved = true
    }
    if (!state.drag.moved) return
    state.viewportState = {
      scale: state.drag.scale,
      offsetX: state.drag.offsetX + dx,
      offsetY: state.drag.offsetY + dy
    }
    state.suppressClick = true
    applyViewport()
  }

  function finishPointer(event) {
    const pointerId = event.pointerId ?? 0
    if (!state.pointers.has(pointerId)) return
    state.pointers.delete(pointerId)
    viewport.releasePointerCapture(pointerId)
    const hadPinch = Boolean(state.pinch)
    if (state.pointers.size === 1) {
      const [remainingId, point] = [...state.pointers.entries()][0]
      const current = state.viewportState
      state.drag = {
        pointerId: remainingId,
        startX: point.x,
        startY: point.y,
        offsetX: current.offsetX,
        offsetY: current.offsetY,
        scale: current.scale,
        moved: hadPinch || Boolean(state.drag?.moved)
      }
      state.pinch = null
      if (hadPinch) state.suppressClick = true
      return
    }
    if (state.pointers.size === 0) {
      if (hadPinch || state.drag?.moved) state.suppressClick = true
      state.drag = null
      state.pinch = null
    }
  }

  function handleWheel(event) {
    if (state.view !== "radial" || !state.viewportReady) return
    event.preventDefault()
    const rect = viewport.getBoundingClientRect()
    const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top }
    const factor = Math.exp(-event.deltaY * 0.0015)
    setScaleAt(state.viewportState.scale * factor, anchor)
  }

  function handleClick(event) {
    if (state.view !== "radial" || !state.viewportReady) return
    if (state.suppressClick) {
      state.suppressClick = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (event.detail === 0) return
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return
    selectAtClient(event.clientX, event.clientY)
  }

  function handleViewportKeydown(event) {
    if (state.view !== "radial" || !state.viewportReady) return
    const panDirection = event.shiftKey ? RADIAL_DIRECTIONS[event.key] : null
    if (panDirection) {
      event.preventDefault()
      panViewport(panDirection)
      return
    }
    if (event.key === "0") {
      event.preventDefault()
      resetViewport(getState())
      return
    }
    if (event.key !== "+" && event.key !== "=" && event.key !== "-") return
    event.preventDefault()
    const size = viewportSize()
    const anchor = { x: size.width / 2, y: size.height / 2 }
    const factor = event.key === "-" ? 1 / 1.2 : 1.2
    setScaleAt(state.viewportState.scale * factor, anchor)
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", () => {
      if (state.view === "radial" && state.viewportReady) resetViewport(getState())
    })
  }
  toggle.addEventListener("click", toggleView)
  viewport.addEventListener("pointerdown", handlePointerDown)
  viewport.addEventListener("pointermove", handlePointerMove)
  viewport.addEventListener("pointerup", finishPointer)
  viewport.addEventListener("pointercancel", finishPointer)
  viewport.addEventListener("wheel", handleWheel, { passive: false })
  viewport.addEventListener("click", handleClick)
  viewport.addEventListener("keydown", handleViewportKeydown)

  return {
    render,
    toggle: toggleView
  }
}
