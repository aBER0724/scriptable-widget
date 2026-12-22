import {
  COPY,
  FAMILY_LABELS,
  ID_PATTERN,
  availableFamilies,
  createStudio,
  groupLibrary
} from "./model.js"
import {
  getViewportTransform,
  hitTestRadialItems,
  inverseTransformPoint,
  layoutRadialItems,
  transformPoint
} from "./radial-layout.js"

const MIN_RADIAL_SCALE = 0.35
const MAX_RADIAL_SCALE = 2.5
const RADIAL_DRAG_THRESHOLD = 4
const RADIAL_DIRECTIONS = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
}

const byId = (id) => document.getElementById(id)

const dom = {
  authView: byId("auth-view"),
  workspace: byId("workspace"),
  headerActions: byId("header-actions"),
  tokenInput: byId("token-input"),
  authForm: byId("auth-form"),
  connectButton: byId("connect-button"),
  authStatus: byId("auth-status"),
  authError: byId("auth-error"),
  refreshButton: byId("refresh-button"),
  disconnectButton: byId("disconnect-button"),
  workspaceLoading: byId("workspace-loading"),
  workspaceError: byId("workspace-error"),
  uploadButton: byId("upload-button"),
  uploadInput: byId("upload-input"),
  uploadError: byId("upload-error"),
  libraryViewToggle: byId("library-view-toggle"),
  libraryEmpty: byId("library-empty"),
  libraryList: byId("library-list"),
  radialStage: byId("radial-stage"),
  radialViewport: byId("radial-viewport"),
  radialWorld: byId("radial-world"),
  draftMeta: byId("draft-meta"),
  saveNotice: byId("save-notice"),
  saveError: byId("save-error"),
  saveVersionButton: byId("save-version-button"),
  stageLoading: byId("stage-loading"),
  stageEmpty: byId("stage-empty"),
  canvasWrap: byId("canvas-wrap"),
  previewImage: byId("preview-image"),
  guideLayer: byId("guide-layer"),
  bleedRing: byId("bleed-ring"),
  familyButtons: [...document.querySelectorAll(".segment")],
  previewButton: byId("preview-button"),
  showGuides: byId("show-guides"),
  guideLegend: byId("guide-legend"),
  previewError: byId("preview-error"),
  paramsFields: byId("params-fields"),
  editSourceButton: byId("edit-source-button"),
  sourceEditor: byId("source-editor"),
  sourceInput: byId("source-input"),
  sourceError: byId("source-error"),
  sourceSaveButton: byId("source-save-button"),
  sourceCancelButton: byId("source-cancel-button"),
  slotsList: byId("slots-list"),
  newSlotForm: byId("new-slot-form"),
  slotInput: byId("slot-input"),
  createSlotButton: byId("create-slot-button"),
  applySlotButton: byId("apply-slot-button"),
  slotNotice: byId("slot-notice"),
  slotError: byId("slot-error"),
  agentPrompt: byId("agent-prompt"),
  generateButton: byId("generate-button"),
  generateLoading: byId("generate-loading"),
  generateNotice: byId("generate-notice"),
  generateError: byId("generate-error")
}

const studio = createStudio()
const ui = {
  lastConnection: "disconnected",
  lastSelectedSlotId: null,
  librarySignature: "",
  libraryView: "list",
  radialLayout: [],
  radialEntries: new Map(),
  radialNodes: new Map(),
  radialSignature: "",
  radialViewportState: { scale: 1, offsetX: 0, offsetY: 0 },
  radialViewportReady: false,
  radialPointers: new Map(),
  radialDrag: null,
  radialPinch: null,
  radialSuppressClick: false,
  slotsSignature: "",
  draftMetaSignature: "",
  paramsSignature: "",
  previewSrc: null,
  wasSourceEditing: false
}

function setMessage(element, text) {
  if (text) {
    element.textContent = text
    element.hidden = false
  } else {
    element.textContent = ""
    element.hidden = true
  }
}

function syncConnectButton() {
  const state = studio.getState()
  dom.connectButton.disabled =
    state.connection === "connecting" || dom.tokenInput.value.trim() === ""
}

function syncGenerateButton() {
  const state = studio.getState()
  const connected = state.connection === "connected"
  const busy = state.generating || state.saving || state.applying
  dom.generateButton.disabled = !connected || busy || dom.agentPrompt.value.trim() === ""
}

function syncSlotButtons() {
  const state = studio.getState()
  const connected = state.connection === "connected"
  const busy = state.saving || state.applying || state.generating
  const draft = state.draft
  const savedUsable = Boolean(draft && draft.saved && !draft.dirty && !state.sourceEditing)
  const name = dom.slotInput.value.trim()
  dom.createSlotButton.disabled =
    !connected || !savedUsable || busy || state.loading || !ID_PATTERN.test(name)
  dom.applySlotButton.disabled =
    !connected || !savedUsable || busy || state.loading || !state.selectedSlotId
}

function resetRadialState() {
  ui.radialLayout = []
  ui.radialEntries = new Map()
  ui.radialNodes = new Map()
  ui.radialSignature = ""
  ui.radialViewportState = { scale: 1, offsetX: 0, offsetY: 0 }
  ui.radialViewportReady = false
  ui.radialPointers.clear()
  ui.radialDrag = null
  ui.radialPinch = null
  ui.radialSuppressClick = false
  dom.radialWorld.replaceChildren()
}

function resetLibraryView() {
  ui.libraryView = "list"
  resetRadialState()
  dom.radialStage.hidden = true
  dom.libraryList.hidden = false
}

function radialEntryKey(entry) {
  return `${entry.widget.id}@${entry.version}`
}

function radialViewportSize() {
  const rect = dom.radialViewport.getBoundingClientRect()
  return {
    width: dom.radialViewport.clientWidth || rect.width || 280,
    height: dom.radialViewport.clientHeight || rect.height || 320
  }
}

function radialViewportTransform() {
  return getViewportTransform(ui.radialViewportState)
}

function applyRadialViewport() {
  const transform = radialViewportTransform()
  dom.radialWorld.style.transform = `translate(${transform.offsetX}px, ${transform.offsetY}px) scale(${transform.scale})`
}

function fitRadialScale() {
  const ringOne = ui.radialLayout.filter((item) => item.ring === 1)
  if (ringOne.length === 0) return 1
  let extent = 0
  for (const item of ringOne) {
    const distance = Math.hypot(item.x, item.y) + Math.hypot(item.width / 2, item.height / 2)
    extent = Math.max(extent, distance)
  }
  const size = radialViewportSize()
  const fit = Math.min(size.width / (2 * (extent + 24)), size.height / (2 * (extent + 24)))
  return Math.min(1, Math.max(MIN_RADIAL_SCALE, fit))
}

function resetRadialViewport() {
  const size = radialViewportSize()
  ui.radialViewportState = {
    scale: fitRadialScale(),
    offsetX: size.width / 2,
    offsetY: size.height / 2
  }
  ui.radialViewportReady = true
  applyRadialViewport()
}

function activateRadialSource(sourceId) {
  const entry = ui.radialEntries.get(sourceId)
  if (!entry) return
  void studio.selectEntry(entry.widget.id, entry.version)
}

function selectRadialAtClient(clientX, clientY) {
  const rect = dom.radialViewport.getBoundingClientRect()
  const screenPoint = { x: clientX - rect.left, y: clientY - rect.top }
  const canvasPoint = inverseTransformPoint(screenPoint, radialViewportTransform())
  const hit = hitTestRadialItems(canvasPoint, ui.radialLayout)
  if (hit) activateRadialSource(hit.sourceId)
}

function setRadialScaleAt(nextScale, anchorScreen) {
  const transform = radialViewportTransform()
  const anchorCanvas = inverseTransformPoint(anchorScreen, transform)
  const scale = Math.min(MAX_RADIAL_SCALE, Math.max(MIN_RADIAL_SCALE, nextScale))
  ui.radialViewportState = {
    scale,
    offsetX: anchorScreen.x - anchorCanvas.x * scale,
    offsetY: anchorScreen.y - anchorCanvas.y * scale
  }
  applyRadialViewport()
}

function bringRadialCardIntoView(item) {
  if (!ui.radialViewportReady) return
  const size = radialViewportSize()
  const transform = radialViewportTransform()
  const point = transformPoint({ x: item.x, y: item.y }, transform)
  const radius = Math.hypot(item.width / 2, item.height / 2) * transform.scale
  const padding = 4
  const visible =
    point.x - radius >= padding &&
    point.x + radius <= size.width - padding &&
    point.y - radius >= padding &&
    point.y + radius <= size.height - padding
  if (visible) return
  ui.radialViewportState = {
    ...ui.radialViewportState,
    offsetX: ui.radialViewportState.offsetX + (size.width / 2 - point.x),
    offsetY: ui.radialViewportState.offsetY + (size.height / 2 - point.y)
  }
  applyRadialViewport()
}

function focusAdjacentRadialCard([dx, dy]) {
  const current = document.activeElement
  const currentId = current?.dataset?.layoutId
  const currentItem = ui.radialLayout.find((item) => item.id === currentId)
  if (!currentItem) return
  let best = null
  let bestScore = Infinity
  for (const item of ui.radialLayout) {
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
  if (!best) return
  const node = ui.radialNodes.get(best.id)
  if (node) node.focus()
}

function handleRadialCardKeydown(event) {
  const card = event.currentTarget
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault()
    activateRadialSource(card.dataset.sourceId)
    return
  }
  const direction = RADIAL_DIRECTIONS[event.key]
  if (!direction) return
  event.preventDefault()
  focusAdjacentRadialCard(direction)
}

function buildRadialLayout(state) {
  const signature = JSON.stringify(
    state.widgets.map((entry) => [entry.widget.id, entry.version, entry.widget.name])
  )
  if (signature === ui.radialSignature) return
  ui.radialSignature = signature
  ui.radialEntries = new Map(state.widgets.map((entry) => [radialEntryKey(entry), entry]))
  ui.radialLayout = layoutRadialItems(state.widgets.map((entry) => ({ id: radialEntryKey(entry) })))
  ui.radialNodes = new Map()
  const fragment = document.createDocumentFragment()
  for (const item of ui.radialLayout) {
    const entry = ui.radialEntries.get(item.sourceId)
    const labelName = entry.widget.name.trim() ? entry.widget.name : entry.widget.id
    const button = document.createElement("button")
    button.type = "button"
    button.className = "radial-card"
    button.setAttribute("aria-pressed", "false")
    button.setAttribute("aria-label", `${labelName} ${COPY.version} ${entry.version}`)
    button.dataset.layoutId = item.id
    button.dataset.sourceId = item.sourceId
    button.style.left = `${item.x}px`
    button.style.top = `${item.y}px`
    button.style.width = `${item.width}px`
    button.style.height = `${item.height}px`
    button.style.transform = `translate(-50%, -50%) rotate(${item.rotation}deg)`
    const nameElement = document.createElement("span")
    nameElement.className = "radial-card-name"
    nameElement.textContent = labelName
    const idElement = document.createElement("span")
    idElement.className = "radial-card-id"
    idElement.textContent = entry.widget.id
    const versionElement = document.createElement("span")
    versionElement.className = "radial-card-version"
    versionElement.textContent = `${COPY.version} ${entry.version}`
    button.append(nameElement, idElement, versionElement)
    button.addEventListener("focus", () => {
      if (ui.radialPointers.size === 0) bringRadialCardIntoView(item)
    })
    button.addEventListener("click", (event) => {
      if (event.detail !== 0) return
      event.stopPropagation()
      activateRadialSource(item.sourceId)
    })
    button.addEventListener("keydown", handleRadialCardKeydown)
    ui.radialNodes.set(item.id, button)
    fragment.append(button)
  }
  dom.radialWorld.replaceChildren(fragment)
  if (ui.radialViewportReady) applyRadialViewport()
}

function updateRadialHighlights(state) {
  const highlightId = state.draft?.saved && !state.draft.dirty ? state.draft.widget.id : ""
  const highlightVersion =
    state.draft?.saved && !state.draft.dirty ? state.draft.saved.version : null
  for (const node of ui.radialNodes.values()) {
    const entry = ui.radialEntries.get(node.dataset.sourceId)
    const selected = Boolean(
      entry && entry.widget.id === highlightId && entry.version === highlightVersion
    )
    node.setAttribute("aria-pressed", selected ? "true" : "false")
  }
}

function renderRadial(state) {
  const connected = state.connection === "connected"
  const radialActive = connected && ui.libraryView === "radial"
  dom.libraryViewToggle.disabled = !connected
  dom.libraryViewToggle.setAttribute("aria-pressed", radialActive ? "true" : "false")
  dom.libraryViewToggle.dataset.view = radialActive ? "radial" : "list"
  dom.libraryList.hidden = radialActive
  if (!radialActive) {
    dom.radialStage.hidden = true
    return
  }
  buildRadialLayout(state)
  updateRadialHighlights(state)
  if (state.widgets.length === 0) {
    dom.radialStage.hidden = true
    return
  }
  dom.radialStage.hidden = false
  if (!ui.radialViewportReady) resetRadialViewport()
  else applyRadialViewport()
}

function openRadialView() {
  ui.libraryView = "radial"
  ui.radialViewportReady = false
  render(studio.getState())
  const center = dom.radialWorld.children[0] ?? null
  if (center) center.focus()
}

function closeRadialView() {
  ui.libraryView = "list"
  render(studio.getState())
  dom.libraryViewToggle.focus()
}

function handleRadialPointerDown(event) {
  if (ui.libraryView !== "radial" || !ui.radialViewportReady) return
  if (event.pointerType === "mouse" && event.button !== 0) return
  const pointerId = event.pointerId ?? 0
  ui.radialSuppressClick = false
  ui.radialPointers.set(pointerId, { x: event.clientX, y: event.clientY })
  dom.radialViewport.setPointerCapture(pointerId)
  if (ui.radialPointers.size === 1) {
    const state = ui.radialViewportState
    ui.radialDrag = {
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: state.offsetX,
      offsetY: state.offsetY,
      scale: state.scale,
      moved: false
    }
    ui.radialPinch = null
  } else if (ui.radialPointers.size === 2) {
    ui.radialDrag = null
    const points = [...ui.radialPointers.values()]
    const rect = dom.radialViewport.getBoundingClientRect()
    const midScreen = {
      x: (points[0].x + points[1].x) / 2 - rect.left,
      y: (points[0].y + points[1].y) / 2 - rect.top
    }
    ui.radialPinch = {
      startDistance: Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y) || 1,
      startScale: ui.radialViewportState.scale,
      canvasMid: inverseTransformPoint(midScreen, radialViewportTransform())
    }
  }
}

function handleRadialPointerMove(event) {
  const pointerId = event.pointerId ?? 0
  if (!ui.radialPointers.has(pointerId)) return
  ui.radialPointers.set(pointerId, { x: event.clientX, y: event.clientY })
  if (ui.radialPointers.size >= 2 && ui.radialPinch) {
    const points = [...ui.radialPointers.values()]
    const rect = dom.radialViewport.getBoundingClientRect()
    const midScreen = {
      x: (points[0].x + points[1].x) / 2 - rect.left,
      y: (points[0].y + points[1].y) / 2 - rect.top
    }
    const distance = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y)
    const rawScale = ui.radialPinch.startScale * (distance / ui.radialPinch.startDistance)
    const scale = Math.min(MAX_RADIAL_SCALE, Math.max(MIN_RADIAL_SCALE, rawScale))
    ui.radialViewportState = {
      scale,
      offsetX: midScreen.x - ui.radialPinch.canvasMid.x * scale,
      offsetY: midScreen.y - ui.radialPinch.canvasMid.y * scale
    }
    ui.radialSuppressClick = true
    applyRadialViewport()
    return
  }
  if (!ui.radialDrag || ui.radialDrag.pointerId !== pointerId) return
  const dx = event.clientX - ui.radialDrag.startX
  const dy = event.clientY - ui.radialDrag.startY
  if (!ui.radialDrag.moved && Math.hypot(dx, dy) > RADIAL_DRAG_THRESHOLD) {
    ui.radialDrag.moved = true
  }
  if (!ui.radialDrag.moved) return
  ui.radialViewportState = {
    scale: ui.radialDrag.scale,
    offsetX: ui.radialDrag.offsetX + dx,
    offsetY: ui.radialDrag.offsetY + dy
  }
  ui.radialSuppressClick = true
  applyRadialViewport()
}

function finishRadialPointer(event) {
  const pointerId = event.pointerId ?? 0
  if (!ui.radialPointers.has(pointerId)) return
  ui.radialPointers.delete(pointerId)
  dom.radialViewport.releasePointerCapture(pointerId)
  const hadPinch = Boolean(ui.radialPinch)
  if (ui.radialPointers.size === 1) {
    const [remainingId, point] = [...ui.radialPointers.entries()][0]
    const state = ui.radialViewportState
    ui.radialDrag = {
      pointerId: remainingId,
      startX: point.x,
      startY: point.y,
      offsetX: state.offsetX,
      offsetY: state.offsetY,
      scale: state.scale,
      moved: hadPinch || Boolean(ui.radialDrag?.moved)
    }
    ui.radialPinch = null
    if (hadPinch) ui.radialSuppressClick = true
    return
  }
  if (ui.radialPointers.size === 0) {
    if (hadPinch || ui.radialDrag?.moved) ui.radialSuppressClick = true
    ui.radialDrag = null
    ui.radialPinch = null
  }
}

function handleRadialWheel(event) {
  if (ui.libraryView !== "radial" || !ui.radialViewportReady) return
  event.preventDefault()
  const rect = dom.radialViewport.getBoundingClientRect()
  const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top }
  const factor = Math.exp(-event.deltaY * 0.0015)
  setRadialScaleAt(ui.radialViewportState.scale * factor, anchor)
}

function handleRadialClick(event) {
  if (ui.libraryView !== "radial" || !ui.radialViewportReady) return
  if (ui.radialSuppressClick) {
    ui.radialSuppressClick = false
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (event.detail === 0) return
  if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return
  selectRadialAtClient(event.clientX, event.clientY)
}

function handleRadialViewportKeydown(event) {
  if (ui.libraryView !== "radial" || !ui.radialViewportReady) return
  if (event.key === "0") {
    event.preventDefault()
    resetRadialViewport()
    return
  }
  if (event.key !== "+" && event.key !== "=" && event.key !== "-") return
  event.preventDefault()
  const size = radialViewportSize()
  const anchor = { x: size.width / 2, y: size.height / 2 }
  const factor = event.key === "-" ? 1 / 1.2 : 1.2
  setRadialScaleAt(ui.radialViewportState.scale * factor, anchor)
}

function renderLibrary(state) {
  const groups = groupLibrary(state.widgets)
  const highlightId = state.draft?.saved && !state.draft.dirty ? state.draft.widget.id : ""
  const highlightVersion = state.draft?.saved && !state.draft.dirty ? state.draft.saved.version : ""
  const signature = JSON.stringify({
    groups: groups.map((group) => [
      group.id,
      group.name,
      group.versions.map((entry) => [entry.version, entry.widget.name])
    ]),
    highlightId,
    highlightVersion
  })
  if (signature === ui.librarySignature) return
  ui.librarySignature = signature

  const fragment = document.createDocumentFragment()
  for (const group of groups) {
    const groupElement = document.createElement("section")
    groupElement.className = "library-group"

    const nameElement = document.createElement("p")
    nameElement.className = "library-name"
    nameElement.textContent = group.name
    const idElement = document.createElement("p")
    idElement.className = "library-id"
    idElement.textContent = group.id

    const versionsElement = document.createElement("div")
    versionsElement.className = "version-list"
    for (const entry of group.versions) {
      const button = document.createElement("button")
      button.type = "button"
      button.className = "version-chip"
      button.textContent = `${COPY.version} ${entry.version}`
      const labelName = entry.widget.name.trim() ? entry.widget.name : entry.widget.id
      button.setAttribute("aria-label", `${labelName} ${COPY.version} ${entry.version}`)
      button.setAttribute(
        "aria-pressed",
        group.id === highlightId && entry.version === highlightVersion ? "true" : "false"
      )
      button.addEventListener("click", () => {
        void studio.selectEntry(entry.widget.id, entry.version)
      })
      versionsElement.append(button)
    }
    groupElement.append(nameElement, idElement, versionsElement)
    fragment.append(groupElement)
  }
  dom.libraryList.replaceChildren(fragment)
}

function renderSlots(state) {
  const selectedId = state.selectedSlotId ?? ""
  const signature = JSON.stringify({
    slots: state.slots.map((slot) => [
      slot.id,
      slot.widgetId,
      slot.version,
      slot.family,
      slot.revision
    ]),
    widgets: state.widgets.map((entry) => [entry.widget.id, entry.widget.name, entry.version]),
    selectedId
  })
  if (signature !== ui.slotsSignature) {
    ui.slotsSignature = signature
    const fragment = document.createDocumentFragment()
    for (const slot of state.slots) {
      const button = document.createElement("button")
      button.type = "button"
      button.className = "slot-item"
      button.setAttribute("aria-pressed", slot.id === state.selectedSlotId ? "true" : "false")

      const idElement = document.createElement("span")
      idElement.className = "slot-id"
      idElement.textContent = slot.id

      const metaElement = document.createElement("span")
      metaElement.className = "slot-meta"
      const entry = state.widgets.find(
        (item) => item.widget.id === slot.widgetId && item.version === slot.version
      )
      const widgetName = entry ? entry.widget.name : slot.widgetId
      const namePart = document.createElement("span")
      namePart.textContent = widgetName
      const versionPart = document.createElement("span")
      versionPart.textContent = `${COPY.version} ${slot.version}`
      const familyPart = document.createElement("span")
      familyPart.textContent = FAMILY_LABELS[slot.family]
      metaElement.append(namePart, versionPart, familyPart)
      button.append(idElement, metaElement)
      button.addEventListener("click", () => {
        void studio.selectSlot(slot.id)
      })
      fragment.append(button)
    }
    dom.slotsList.replaceChildren(fragment)
  }

  if (state.selectedSlotId !== ui.lastSelectedSlotId) {
    if (state.selectedSlotId) dom.slotInput.value = state.selectedSlotId
    ui.lastSelectedSlotId = state.selectedSlotId
  }
  setMessage(dom.slotNotice, state.notices.slot)
  setMessage(dom.slotError, state.errors.slot)
}

function renderDraftMeta(state) {
  const draft = state.draft
  const signature = draft
    ? [
        draft.uid,
        draft.widget.name,
        draft.widget.id,
        draft.dirty ? "dirty" : "clean",
        draft.saved?.version ?? ""
      ].join("|")
    : ""
  if (signature === ui.draftMetaSignature) return
  ui.draftMetaSignature = signature
  if (!draft) {
    dom.draftMeta.replaceChildren()
    return
  }
  const nameElement = document.createElement("span")
  nameElement.className = "draft-name"
  nameElement.textContent = draft.widget.name
  const idElement = document.createElement("span")
  idElement.className = "draft-id"
  idElement.textContent = draft.widget.id
  const children = [nameElement, idElement]
  if (!draft.dirty && draft.saved) {
    const versionElement = document.createElement("span")
    versionElement.className = "draft-version"
    versionElement.textContent = `${COPY.version} ${draft.saved.version}`
    children.push(versionElement)
  }
  dom.draftMeta.replaceChildren(...children)
}

function renderParams(state) {
  const draft = state.draft
  const signature = draft ? `${draft.uid}:${Object.keys(draft.widget.defaults).join("\u001f")}` : ""
  if (signature !== ui.paramsSignature) {
    ui.paramsSignature = signature
    const fragment = document.createDocumentFragment()
    if (draft) {
      for (const key of Object.keys(draft.widget.defaults)) {
        const field = document.createElement("label")
        field.className = "param-field"
        const label = document.createElement("span")
        label.className = "param-label"
        label.textContent = key
        const input = document.createElement("input")
        input.type = "text"
        input.className = "input param-input"
        input.value = state.params[key] ?? ""
        input.dataset.paramKey = key
        input.autocomplete = "off"
        input.spellcheck = false
        input.addEventListener("input", () => {
          studio.setParam(key, input.value)
        })
        field.append(label, input)
        fragment.append(field)
      }
    }
    dom.paramsFields.replaceChildren(fragment)
  } else if (draft) {
    for (const input of dom.paramsFields.querySelectorAll(".param-input")) {
      const key = input.dataset.paramKey
      if (document.activeElement !== input && input.value !== (state.params[key] ?? "")) {
        input.value = state.params[key] ?? ""
      }
    }
  }
}

function renderPreview(state) {
  const draft = state.draft
  const preview = state.preview
  const hasImage =
    preview.status === "ready" && typeof preview.image === "string" && preview.image !== ""
  const isLoading = preview.status === "loading"

  dom.canvasWrap.className = "canvas-wrap" + (state.family ? ` family-${state.family}` : "")
  dom.canvasWrap.hidden = !hasImage
  dom.previewImage.hidden = !hasImage
  dom.stageLoading.hidden = !isLoading
  dom.stageEmpty.hidden = hasImage || isLoading

  if (hasImage) {
    const src = `data:image/png;base64,${preview.image}`
    if (ui.previewSrc !== src) {
      dom.previewImage.src = src
      ui.previewSrc = src
    }
    dom.previewImage.alt = draft?.widget.name ?? ""
    dom.previewImage.classList.toggle("is-stale", Boolean(preview.stale))
  } else if (ui.previewSrc !== null) {
    dom.previewImage.removeAttribute("src")
    ui.previewSrc = null
    dom.previewImage.classList.remove("is-stale")
  }

  const guidesOn = state.showGuides && hasImage
  dom.guideLayer.hidden = !guidesOn
  dom.bleedRing.hidden = !guidesOn
  if (dom.showGuides.checked !== state.showGuides) dom.showGuides.checked = state.showGuides
  dom.guideLegend.classList.toggle("is-off", !state.showGuides)

  const available = draft ? availableFamilies(draft.widget) : []
  for (const button of dom.familyButtons) {
    const family = button.dataset.family
    button.disabled = !available.includes(family)
    button.setAttribute("aria-pressed", state.family === family ? "true" : "false")
  }
  dom.previewButton.disabled = !draft || isLoading
  setMessage(dom.previewError, state.errors.preview)
}

function render(state) {
  const connected = state.connection === "connected"
  const connecting = state.connection === "connecting"

  if (state.connection === "connected" && ui.lastConnection !== "connected") {
    dom.tokenInput.value = ""
  }
  if (state.connection !== "connected" && ui.lastConnection === "connected") {
    dom.slotInput.value = ""
    dom.agentPrompt.value = ""
    dom.sourceInput.value = ""
    ui.lastSelectedSlotId = null
    resetLibraryView()
  }
  ui.lastConnection = state.connection

  dom.authView.hidden = connected
  dom.workspace.hidden = !connected
  dom.headerActions.hidden = !connected
  dom.tokenInput.disabled = connecting
  dom.authStatus.hidden = !connecting
  setMessage(dom.authError, state.errors.auth)
  syncConnectButton()

  dom.workspaceLoading.hidden = !(connected && state.loading)
  setMessage(dom.workspaceError, connected ? state.errors.workspace : null)
  dom.refreshButton.disabled = !connected || state.loading || state.saving || state.applying

  const draft = state.draft
  const busy = state.saving || state.applying || state.generating

  dom.uploadButton.disabled = !connected || state.loading || busy
  setMessage(dom.uploadError, state.errors.upload)
  dom.libraryEmpty.hidden = !(
    connected &&
    !state.loading &&
    !state.errors.workspace &&
    state.widgets.length === 0
  )
  renderLibrary(state)
  renderRadial(state)

  renderDraftMeta(state)
  setMessage(dom.saveNotice, state.notices.save)
  setMessage(dom.saveError, state.errors.save)
  dom.saveVersionButton.disabled =
    !connected ||
    !draft ||
    state.saving ||
    state.applying ||
    state.generating ||
    state.sourceEditing ||
    !draft.dirty

  renderPreview(state)
  renderParams(state)

  dom.editSourceButton.hidden = state.sourceEditing
  dom.editSourceButton.disabled = !connected || !draft || busy
  dom.sourceEditor.hidden = !state.sourceEditing
  if (state.sourceEditing) {
    if (dom.sourceInput.value !== state.sourceText) dom.sourceInput.value = state.sourceText
    if (!ui.wasSourceEditing) dom.sourceInput.focus()
  }
  ui.wasSourceEditing = state.sourceEditing
  setMessage(dom.sourceError, state.errors.source)

  renderSlots(state)
  syncSlotButtons()

  dom.generateLoading.hidden = !state.generating
  setMessage(dom.generateNotice, state.notices.generate)
  setMessage(dom.generateError, state.errors.generate)
  syncGenerateButton()
}

function bindEvents() {
  dom.tokenInput.addEventListener("input", syncConnectButton)
  dom.authForm.addEventListener("submit", (event) => {
    event.preventDefault()
    if (dom.connectButton.disabled) return
    void studio.connect(dom.tokenInput.value).then(() => {
      if (studio.getState().connection !== "connected") dom.tokenInput.focus()
    })
  })

  dom.disconnectButton.addEventListener("click", () => {
    studio.disconnect()
    dom.tokenInput.value = ""
    syncConnectButton()
    dom.tokenInput.focus()
  })
  dom.refreshButton.addEventListener("click", () => {
    void studio.refresh()
  })

  dom.libraryViewToggle.addEventListener("click", () => {
    if (ui.libraryView === "list") openRadialView()
    else closeRadialView()
  })
  dom.radialViewport.addEventListener("pointerdown", handleRadialPointerDown)
  dom.radialViewport.addEventListener("pointermove", handleRadialPointerMove)
  dom.radialViewport.addEventListener("pointerup", finishRadialPointer)
  dom.radialViewport.addEventListener("pointercancel", finishRadialPointer)
  dom.radialViewport.addEventListener("wheel", handleRadialWheel, { passive: false })
  dom.radialViewport.addEventListener("click", handleRadialClick)
  dom.radialViewport.addEventListener("keydown", handleRadialViewportKeydown)

  dom.uploadButton.addEventListener("click", () => {
    if (!dom.uploadButton.disabled) dom.uploadInput.click()
  })
  dom.uploadInput.addEventListener("change", () => {
    const file = dom.uploadInput.files?.[0]
    if (!file) return
    dom.uploadInput.value = ""
    void studio.uploadFile(file)
  })

  for (const button of dom.familyButtons) {
    button.addEventListener("click", () => {
      if (!button.disabled) void studio.setFamily(button.dataset.family)
    })
  }
  dom.previewButton.addEventListener("click", () => {
    if (!dom.previewButton.disabled) void studio.preview()
  })
  dom.showGuides.addEventListener("change", () => {
    studio.setShowGuides(dom.showGuides.checked)
  })

  dom.saveVersionButton.addEventListener("click", () => {
    if (!dom.saveVersionButton.disabled) void studio.saveNewVersion()
  })
  dom.editSourceButton.addEventListener("click", () => {
    if (!dom.editSourceButton.disabled) studio.startSourceEdit()
  })
  dom.sourceInput.addEventListener("input", () => {
    studio.setSourceText(dom.sourceInput.value)
  })
  dom.sourceSaveButton.addEventListener("click", () => {
    void studio.saveSource()
  })
  dom.sourceCancelButton.addEventListener("click", () => {
    studio.cancelSourceEdit()
  })

  dom.slotInput.addEventListener("input", syncSlotButtons)
  dom.newSlotForm.addEventListener("submit", (event) => {
    event.preventDefault()
    if (dom.createSlotButton.disabled) return
    void studio.createSlot(dom.slotInput.value.trim())
  })
  dom.applySlotButton.addEventListener("click", () => {
    if (!dom.applySlotButton.disabled) void studio.applySlot()
  })

  dom.agentPrompt.addEventListener("input", syncGenerateButton)
  dom.generateButton.addEventListener("click", () => {
    if (!dom.generateButton.disabled) void studio.generate(dom.agentPrompt.value)
  })
}

bindEvents()
studio.subscribe(render)
render(studio.getState())
