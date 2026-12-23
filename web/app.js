import {
  COPY,
  FAMILY_LABELS,
  ID_PATTERN,
  availableFamilies,
  createStudio,
  groupLibrary
} from "./model.js"
import { createRadialLibraryView } from "./radial-ui.js"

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
  slotsSignature: "",
  draftMetaSignature: "",
  paramsSignature: "",
  previewSrc: null,
  wasSourceEditing: false
}

const radialView = createRadialLibraryView({
  stage: dom.radialStage,
  viewport: dom.radialViewport,
  world: dom.radialWorld,
  toggle: dom.libraryViewToggle,
  list: dom.libraryList,
  workspace: dom.workspace,
  getState: () => studio.getState(),
  selectEntry: (id, version) => {
    void studio.selectEntry(id, version)
  },
  loadPreview: (id, version) => studio.loadRadialPreview(id, version)
})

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
      familyPart.textContent =
        FAMILY_LABELS[slot.family] + (slot.family === "extraLarge" ? "横向" : "")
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
  radialView.render(state)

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
