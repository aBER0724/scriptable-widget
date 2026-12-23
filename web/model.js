import { ApiError, createApi, parseSlot, parseWidget } from "./api.js"
import { createRadialPreviewLoader } from "./radial-preview-loader.js"

export { ApiError }

export const FAMILIES = ["small", "medium", "large", "extraLargePortrait", "extraLarge"]
export const FAMILY_LABELS = Object.freeze({
  small: "小号",
  medium: "中号",
  large: "大号",
  extraLargePortrait: "特大号",
  extraLarge: "特大号"
})
export const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

export const COPY = Object.freeze({
  appTitle: "Agent Widget",
  library: "作品库",
  empty: "还没有作品。上传作品包，或让 Agent 生成草稿。",
  upload: "上传作品包",
  editor: "编辑器",
  editSource: "编辑源码",
  saveNewVersion: "存为新版本",
  preview: "试画",
  showGuides: "显示辅助线",
  safeLine: "安全线",
  bleedLine: "出血线",
  small: "小号",
  medium: "中号",
  large: "大号",
  extraLarge: "特大号",
  params: "参数",
  agent: "Agent 创作",
  promptPlaceholder: "例如：画一张日落卡片，暖橙色背景，时间用大字靠左排。",
  generate: "生成草稿",
  generating: "正在生成草稿…",
  agentUnavailable: "Agent 暂不可用，可手动编辑或上传作品包。",
  draftGenerated: "草稿已生成，试画满意后再存入作品库。",
  slots: "桌面槽位",
  slotHint: "在 Scriptable 小组件的参数栏填入相同的槽位名。",
  slotPlaceholder: "槽位名，如 home-1",
  createSlot: "新建槽位",
  version: "版本",
  applySlot: "应用到槽位",
  saved: "已保存",
  slotSaved: "槽位已保存，等待手机同步。也可点按小组件同步。",
  slotConflict: "槽位已有更新，请刷新后再应用。",
  token: "管理令牌",
  connect: "连接",
  disconnect: "断开连接",
  invalidToken: "令牌无效或权限不足，请核对令牌。",
  invalidWidget: "作品包无效，请检查 JSON 格式和 SVG 内容。",
  previewFailed: "试画失败，请检查所选尺寸和参数。",
  requestFailed: "请求失败，请稍后重试。",
  loading: "正在加载…",
  save: "保存",
  cancel: "取消",
  refresh: "刷新",
  sizeMismatch: "尺寸不符，请在工作台将槽位尺寸改为小组件的尺寸。",
  guideHint: "重要文字建议放在安全线内，画布外的内容会被裁切。"
})

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

export function availableFamilies(widget) {
  if (!widget) return []
  return FAMILIES.filter((family) => hasOwn(widget.views, family))
}

export function pickFamily(widget, preferred) {
  const available = availableFamilies(widget)
  if (preferred && available.includes(preferred)) return preferred
  if (available.includes("medium")) return "medium"
  if (available.includes("extraLargePortrait")) return "extraLargePortrait"
  if (available.includes("extraLarge")) return "extraLarge"
  return available[0] ?? null
}

export function effectiveParams(widget, overrides = {}) {
  const params = {}
  for (const [key, fallback] of Object.entries(widget.defaults)) {
    params[key] = overrides && typeof overrides[key] === "string" ? overrides[key] : fallback
  }
  return params
}

export function formatWidgetSource(widget) {
  const normalized = parseWidget(widget)
  return `${JSON.stringify(normalized ?? widget, null, 2)}\n`
}

export function parseWidgetText(text) {
  if (typeof text !== "string") return null
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  return parseWidget(raw)
}

function sortedEntries(object) {
  return Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

export function widgetsEqual(a, b) {
  if (!a || !b) return false
  if (a.protocol !== b.protocol || a.id !== b.id || a.name !== b.name) return false
  const families = FAMILIES
  for (const family of families) {
    if (a.views[family] !== b.views[family]) return false
  }
  const aDefaults = sortedEntries(a.defaults)
  const bDefaults = sortedEntries(b.defaults)
  if (aDefaults.length !== bDefaults.length) return false
  return aDefaults.every(
    ([key, value], index) => bDefaults[index][0] === key && bDefaults[index][1] === value
  )
}

export function groupLibrary(entries) {
  const groups = new Map()
  for (const entry of [...entries].sort(compareEntries)) {
    if (!groups.has(entry.widget.id)) {
      groups.set(entry.widget.id, { id: entry.widget.id, name: entry.widget.name, versions: [] })
    }
    groups.get(entry.widget.id).versions.push(entry)
  }
  return [...groups.values()]
}

function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareEntries(a, b) {
  const byId = compareIds(a.widget.id, b.widget.id)
  if (byId !== 0) return byId
  return b.version - a.version
}

function sortEntries(entries) {
  return [...entries].sort(compareEntries)
}

function sortSlots(slots) {
  return [...slots].sort((a, b) => compareIds(a.id, b.id))
}

function createInitialState(showGuides = false) {
  return {
    connection: "disconnected",
    loading: false,
    widgets: [],
    slots: [],
    selectedSlotId: null,
    draft: null,
    family: null,
    params: {},
    preview: { status: "idle", image: null, stale: false },
    showGuides,
    sourceEditing: false,
    sourceText: "",
    saving: false,
    applying: false,
    generating: false,
    errors: {
      auth: null,
      upload: null,
      workspace: null,
      preview: null,
      save: null,
      source: null,
      generate: null,
      slot: null
    },
    notices: { save: null, generate: null, slot: null }
  }
}

function isAuthStatus(error) {
  return Boolean(error) && (error.status === 401 || error.status === 403)
}

function invalidResponseError(status = 200) {
  return new ApiError(status, "INVALID_RESPONSE", "Invalid server response")
}

function adoptEntries(entries) {
  if (!Array.isArray(entries)) throw invalidResponseError()
  return sortEntries(
    entries.map((entry) => {
      const widget = parseWidget(entry?.widget)
      if (!widget || !Number.isInteger(entry.version) || entry.version < 1)
        throw invalidResponseError()
      return { widget, version: entry.version }
    })
  )
}

function adoptSlots(slots) {
  if (!Array.isArray(slots)) throw invalidResponseError()
  return sortSlots(
    slots.map((slot) => {
      const normalized = parseSlot(slot)
      if (!normalized) throw invalidResponseError()
      return normalized
    })
  )
}

function mapPreviewError(error) {
  if (!error || error.status === 0 || error.status >= 500 || error.code === "INVALID_RESPONSE")
    return COPY.requestFailed
  return COPY.previewFailed
}

function mapSaveError(error) {
  if (!error || error.status === 0 || error.status >= 500 || error.code === "INVALID_RESPONSE")
    return COPY.requestFailed
  return COPY.invalidWidget
}

function isMissingViewError(error) {
  if (!error) return false
  const code = String(error.code ?? "").toUpperCase()
  if (
    code === "INVALID_PARAMS" ||
    code === "INVALID_PARAM" ||
    code === "INVALID_PARAMETER" ||
    code === "PARAM_TOO_LONG" ||
    code.includes("PARAM")
  )
    return false
  if (
    code === "FAMILY_MISMATCH" ||
    code === "UNSUPPORTED_FAMILY" ||
    code === "MISSING_VIEW" ||
    code === "UNSUPPORTED_VIEW" ||
    code === "VIEW_NOT_FOUND"
  )
    return true
  if (code.includes("FAMILY") || code.includes("VIEW")) return true
  if (error.status !== 422) return false
  const message = String(error.message ?? "").toLowerCase()
  if (message.includes("param") || message.includes("参数")) return false
  return (
    message.includes("family") ||
    message.includes("view") ||
    message.includes("视图") ||
    message.includes("尺寸")
  )
}

export function createStudio({ api = createApi(), showGuides = false } = {}) {
  let state = createInitialState(showGuides)
  let token = null
  let sessionEpoch = 0
  let draftEpoch = 0
  let draftUid = 0
  let bindingRevision = 0
  let dataWriteEpoch = 0
  let uploadSeq = 0
  let previewSeq = 0
  let generateSeq = 0
  const listeners = new Set()
  const radialPreviews = createRadialPreviewLoader({
    maxConcurrent: 2,
    load: async (request) => {
      const result = await api.preview(
        request.token,
        request.widget,
        request.family,
        request.params
      )
      if (!result || typeof result.image !== "string" || result.image === "") {
        throw new TypeError("Radial preview response missing image")
      }
      return result.image
    }
  })

  function notify() {
    for (const listener of listeners) listener(state)
  }

  function resetPreview() {
    previewSeq++
    state.preview = { status: "idle", image: null, stale: false }
  }

  function markPreviewStale() {
    previewSeq++
    state.errors.preview = null
    if (state.preview.status === "ready") {
      state.preview = { ...state.preview, stale: true }
    } else {
      state.preview = { status: "idle", image: null, stale: false }
    }
  }

  function clearSessionFeedback() {
    state.errors = {
      auth: null,
      upload: null,
      workspace: null,
      preview: null,
      save: null,
      source: null,
      generate: null,
      slot: null
    }
    state.notices = { save: null, generate: null, slot: null }
  }

  function expireSession(authError = COPY.invalidToken) {
    token = null
    sessionEpoch++
    radialPreviews.clear()
    previewSeq++
    draftEpoch++
    generateSeq++
    bindingRevision++
    state = createInitialState(state.showGuides)
    state.errors.auth = authError
    notify()
  }

  function disconnect() {
    token = null
    sessionEpoch++
    radialPreviews.clear()
    previewSeq++
    draftEpoch++
    generateSeq++
    bindingRevision++
    state = createInitialState(state.showGuides)
    notify()
  }

  function applyNewDraft({ widget, saved = null, origin, preferredFamily, overrides = null }) {
    const normalized = parseWidget(widget)
    draftUid++
    draftEpoch++
    bindingRevision++
    state.draft = {
      uid: draftUid,
      widget: normalized,
      saved: saved ? { version: saved.version, widget: parseWidget(saved.widget) } : null,
      dirty: saved ? false : true,
      origin
    }
    state.family = pickFamily(normalized, preferredFamily)
    state.params = effectiveParams(normalized, overrides)
    resetPreview()
    state.sourceEditing = false
    state.sourceText = ""
    state.errors.upload = null
    state.errors.preview = null
    state.errors.save = null
    state.errors.source = null
    state.errors.generate = null
    state.errors.slot = null
    state.notices.save = null
    state.notices.generate = null
    state.notices.slot = null
  }

  async function requestPreview() {
    const draft = state.draft
    if (!draft || state.connection !== "connected" || !token) return false
    const widget = parseWidget(draft.widget)
    const family = state.family
    if (!widget || !family || !hasOwn(widget.views, family)) {
      previewSeq++
      state.preview = { status: "error", image: null, stale: false }
      state.errors.preview = COPY.previewFailed
      notify()
      return false
    }
    const params = effectiveParams(widget, state.params)
    const epoch = sessionEpoch
    const requestId = ++previewSeq
    state.preview = { status: "loading", image: null, stale: false }
    state.errors.preview = null
    notify()

    try {
      const result = await api.preview(token, widget, family, params)
      if (epoch !== sessionEpoch || requestId !== previewSeq) return false
      const image = result && typeof result.image === "string" ? result.image : ""
      if (!image) {
        state.preview = { status: "error", image: null, stale: false }
        state.errors.preview = COPY.previewFailed
        notify()
        return false
      }
      state.preview = { status: "ready", image, stale: false }
      state.errors.preview = null
      notify()
      return true
    } catch (error) {
      if (epoch !== sessionEpoch || requestId !== previewSeq) return false
      if (isAuthStatus(error)) {
        expireSession()
        return false
      }
      state.preview = { status: "error", image: null, stale: false }
      state.errors.preview = mapPreviewError(error)
      notify()
      return false
    }
  }

  async function connect(rawToken) {
    if (state.connection !== "disconnected") return false
    const candidate = String(rawToken ?? "").trim()
    if (!candidate) return false
    const epoch = ++sessionEpoch
    radialPreviews.clear()
    previewSeq++
    draftEpoch++
    generateSeq++
    bindingRevision++
    state = createInitialState(state.showGuides)
    state.connection = "connecting"
    notify()

    try {
      const [entriesRaw, slotsRaw] = await Promise.all([
        api.listWidgets(candidate),
        api.listSlots(candidate)
      ])
      if (epoch !== sessionEpoch) return false
      const entries = adoptEntries(entriesRaw)
      const slots = adoptSlots(slotsRaw)
      token = candidate
      state.connection = "connected"
      state.loading = false
      state.widgets = entries
      state.slots = slots
      clearSessionFeedback()
      const first = entries[0] ?? null
      if (first) {
        applyNewDraft({
          widget: first.widget,
          saved: { version: first.version, widget: first.widget },
          origin: "library",
          preferredFamily: "medium"
        })
      }
      notify()
      if (state.draft) await requestPreview()
      return state.connection === "connected"
    } catch (error) {
      if (epoch !== sessionEpoch) return false
      token = null
      state = createInitialState(state.showGuides)
      state.errors.auth = isAuthStatus(error) ? COPY.invalidToken : COPY.requestFailed
      notify()
      return false
    }
  }

  async function refresh() {
    if (
      state.connection !== "connected" ||
      state.loading ||
      state.saving ||
      state.applying ||
      !token
    )
      return false
    const epoch = sessionEpoch
    const writeEpochAtStart = dataWriteEpoch
    const hadDraft = Boolean(state.draft)
    state.loading = true
    state.errors.workspace = null
    notify()

    try {
      const [entriesRaw, slotsRaw] = await Promise.all([
        api.listWidgets(token),
        api.listSlots(token)
      ])
      if (epoch !== sessionEpoch) return false
      if (writeEpochAtStart !== dataWriteEpoch) {
        state.loading = false
        notify()
        return false
      }
      const entries = adoptEntries(entriesRaw)
      const slots = adoptSlots(slotsRaw)
      state.widgets = entries
      state.slots = slots
      state.loading = false
      state.errors.workspace = null
      state.errors.slot = null
      state.notices.slot = null
      if (state.selectedSlotId && !slots.some((slot) => slot.id === state.selectedSlotId)) {
        state.selectedSlotId = null
      }
      if (state.draft && state.draft.saved) {
        const match = entries.find(
          (entry) =>
            entry.widget.id === state.draft.widget.id && entry.version === state.draft.saved.version
        )
        if (match) {
          state.draft = {
            ...state.draft,
            saved: { version: match.version, widget: parseWidget(match.widget) }
          }
        }
      }
      if (!state.draft && entries.length > 0) {
        applyNewDraft({
          widget: entries[0].widget,
          saved: { version: entries[0].version, widget: entries[0].widget },
          origin: "library",
          preferredFamily: "medium"
        })
      }
      notify()
      if (!hadDraft && state.draft) await requestPreview()
      return true
    } catch (error) {
      if (epoch !== sessionEpoch) return false
      if (isAuthStatus(error)) {
        expireSession()
        return false
      }
      state.loading = false
      if (writeEpochAtStart === dataWriteEpoch) state.errors.workspace = COPY.requestFailed
      notify()
      return false
    }
  }

  async function loadRadialPreview(widgetId, version) {
    if (state.connection !== "connected" || !token) return null
    const entry = state.widgets.find(
      (item) => item.widget.id === widgetId && item.version === version
    )
    if (!entry) return null
    const family = pickFamily(entry.widget, "medium")
    if (!family) return null
    const widget = parseWidget(entry.widget)
    if (!widget) return null
    return radialPreviews.load(`${widgetId}@${version}:${family}`, {
      token,
      widget,
      family,
      params: effectiveParams(widget, {})
    })
  }

  async function selectEntry(widgetId, version) {
    if (state.connection !== "connected") return false
    const entry = state.widgets.find(
      (item) => item.widget.id === widgetId && item.version === version
    )
    if (!entry) return false
    applyNewDraft({
      widget: entry.widget,
      saved: { version: entry.version, widget: entry.widget },
      origin: "library",
      preferredFamily: state.family
    })
    notify()
    await requestPreview()
    return true
  }

  async function selectSlot(slotId) {
    if (state.connection !== "connected") return false
    const slot = state.slots.find((item) => item.id === slotId)
    if (!slot) return false
    const entry = state.widgets.find(
      (item) => item.widget.id === slot.widgetId && item.version === slot.version
    )
    if (!entry) {
      state.errors.slot = COPY.requestFailed
      state.notices.slot = null
      notify()
      return false
    }
    applyNewDraft({
      widget: entry.widget,
      saved: { version: entry.version, widget: entry.widget },
      origin: "slot",
      preferredFamily: slot.family,
      overrides: slot.params
    })
    state.selectedSlotId = slot.id
    if (!hasOwn(state.draft.widget.views, slot.family)) {
      state.errors.slot = COPY.sizeMismatch
      state.family = pickFamily(state.draft.widget, state.family)
    }
    notify()
    await requestPreview()
    return true
  }

  async function uploadWidgetText(text) {
    if (state.connection !== "connected") return false
    const widget = parseWidgetText(text)
    if (!widget) {
      state.errors.upload = COPY.invalidWidget
      notify()
      return false
    }
    applyNewDraft({
      widget,
      saved: null,
      origin: "upload",
      preferredFamily: state.family
    })
    notify()
    await requestPreview()
    return true
  }

  async function uploadFile(file) {
    if (state.connection !== "connected" || !token) return false
    const epoch = sessionEpoch
    const draftEpochAtStart = draftEpoch
    const seq = ++uploadSeq
    if (state.errors.upload) {
      state.errors.upload = null
      notify()
    }
    let text
    try {
      text = await file.text()
    } catch {
      if (epoch !== sessionEpoch || seq !== uploadSeq || draftEpoch !== draftEpochAtStart)
        return false
      state.errors.upload = COPY.requestFailed
      notify()
      return false
    }
    if (epoch !== sessionEpoch || seq !== uploadSeq || draftEpoch !== draftEpochAtStart)
      return false
    return uploadWidgetText(text)
  }

  async function generate(rawPrompt) {
    if (state.connection !== "connected" || !token || state.generating) return false
    const prompt = String(rawPrompt ?? "").trim()
    if (!prompt) return false
    const epoch = sessionEpoch
    const startDraftEpoch = draftEpoch
    const op = ++generateSeq
    state.generating = true
    state.errors.generate = null
    state.notices.generate = null
    notify()

    try {
      const result = await api.generate(token, prompt)
      if (epoch !== sessionEpoch || op !== generateSeq) return false
      state.generating = false
      const widget = parseWidget(result?.widget)
      if (!widget) {
        state.errors.generate = COPY.invalidWidget
        notify()
        return false
      }
      if (draftEpoch !== startDraftEpoch) {
        notify()
        return false
      }
      applyNewDraft({
        widget,
        saved: null,
        origin: "generate",
        preferredFamily: state.family
      })
      state.notices.generate = COPY.draftGenerated
      notify()
      await requestPreview()
      return true
    } catch (error) {
      if (epoch !== sessionEpoch || op !== generateSeq) return false
      if (isAuthStatus(error)) {
        expireSession()
        return false
      }
      state.generating = false
      state.notices.generate = null
      state.errors.generate = error?.status === 503 ? COPY.agentUnavailable : COPY.requestFailed
      notify()
      return false
    }
  }

  async function setFamily(family) {
    if (!state.draft || !FAMILIES.includes(family) || !hasOwn(state.draft.widget.views, family))
      return false
    if (state.family === family) return false
    state.family = family
    bindingRevision++
    state.notices.slot = null
    state.errors.preview = null
    resetPreview()
    notify()
    await requestPreview()
    return true
  }

  function setParam(key, value) {
    if (!state.draft || !hasOwn(state.draft.widget.defaults, key)) return false
    const next = String(value)
    if (state.params[key] === next) return false
    state.params = { ...state.params, [key]: next }
    bindingRevision++
    state.notices.slot = null
    markPreviewStale()
    notify()
    return true
  }

  async function preview() {
    return requestPreview()
  }

  function startSourceEdit() {
    if (!state.draft || state.sourceEditing) return false
    draftEpoch++
    state.sourceEditing = true
    state.sourceText = formatWidgetSource(state.draft.widget)
    state.errors.source = null
    state.notices.save = null
    notify()
    return true
  }

  function setSourceText(text) {
    if (!state.sourceEditing) return false
    const next = String(text ?? "")
    if (state.sourceText === next) return false
    draftEpoch++
    state.sourceText = next
    state.errors.source = null
    notify()
    return true
  }

  function cancelSourceEdit() {
    if (!state.sourceEditing) return false
    state.sourceEditing = false
    state.sourceText = ""
    state.errors.source = null
    notify()
    return true
  }

  async function saveSource() {
    if (!state.sourceEditing || !state.draft) return false
    const widget = parseWidgetText(state.sourceText)
    if (!widget) {
      state.errors.source = COPY.invalidWidget
      notify()
      return false
    }
    const previous = state.draft
    const saved = previous.saved
      ? { version: previous.saved.version, widget: parseWidget(previous.saved.widget) }
      : null
    const overrides = {}
    for (const key of Object.keys(previous.widget.defaults)) {
      if (hasOwn(state.params, key) && state.params[key] !== previous.widget.defaults[key]) {
        overrides[key] = state.params[key]
      }
    }
    const nextParams = effectiveParams(widget, overrides)
    draftUid++
    draftEpoch++
    bindingRevision++
    state.draft = {
      uid: draftUid,
      widget,
      saved,
      dirty: !saved || !widgetsEqual(widget, saved.widget),
      origin: "edit"
    }
    state.family = pickFamily(widget, state.family)
    state.params = nextParams
    state.sourceEditing = false
    state.sourceText = ""
    state.errors.source = null
    state.errors.save = null
    state.notices.save = null
    state.notices.slot = null
    resetPreview()
    notify()
    await requestPreview()
    return true
  }

  async function saveNewVersion() {
    if (state.connection !== "connected" || !token || !state.draft || state.saving) return false
    if (state.sourceEditing || state.applying || state.generating) return false
    if (state.draft.saved && !state.draft.dirty) return false
    const epoch = sessionEpoch
    const startDraftEpoch = draftEpoch
    const widget = parseWidget(state.draft.widget)
    if (!widget) return false
    dataWriteEpoch++
    state.saving = true
    state.errors.save = null
    state.notices.save = null
    notify()

    try {
      const result = await api.putWidget(token, widget)
      if (epoch !== sessionEpoch) return false
      const storedWidget = parseWidget(result?.widget)
      if (!storedWidget || !Number.isInteger(result.version) || result.version < 1) {
        throw invalidResponseError()
      }
      const entry = { widget: storedWidget, version: result.version }
      state.widgets = sortEntries([
        ...state.widgets.filter(
          (item) => !(item.widget.id === entry.widget.id && item.version === entry.version)
        ),
        entry
      ])
      state.saving = false
      state.errors.save = null
      if (draftEpoch === startDraftEpoch && state.draft) {
        const nextParams = effectiveParams(storedWidget, state.params)
        state.draft = {
          ...state.draft,
          widget: storedWidget,
          saved: { version: result.version, widget: parseWidget(storedWidget) },
          dirty: false,
          origin: "library"
        }
        state.params = nextParams
        state.family = pickFamily(storedWidget, state.family)
        state.notices.save = COPY.saved
        state.notices.generate = null
        state.notices.slot = null
      }
      notify()
      return true
    } catch (error) {
      if (epoch !== sessionEpoch) return false
      if (isAuthStatus(error)) {
        expireSession()
        return false
      }
      state.saving = false
      state.notices.save = null
      state.errors.save = mapSaveError(error)
      notify()
      return false
    }
  }

  async function putSlotRequest(slotId, expectedRevision) {
    if (state.connection !== "connected" || !token || state.applying) return false
    if (state.saving || state.sourceEditing || state.generating) return false
    const draft = state.draft
    if (!draft || !draft.saved || draft.dirty) return false
    if (typeof slotId !== "string" || !ID_PATTERN.test(slotId)) return false
    const widget = parseWidget(draft.widget)
    if (!widget) return false
    if (!state.family || !hasOwn(widget.views, state.family)) {
      state.errors.slot = COPY.sizeMismatch
      state.notices.slot = null
      notify()
      return false
    }
    const payload = {
      widgetId: widget.id,
      version: draft.saved.version,
      family: state.family,
      params: effectiveParams(widget, state.params),
      expectedRevision
    }
    const epoch = sessionEpoch
    const startDraftEpoch = draftEpoch
    const startBindingRevision = bindingRevision
    dataWriteEpoch++
    state.applying = true
    state.errors.slot = null
    state.notices.slot = null
    notify()

    try {
      const response = await api.putSlot(token, slotId, payload)
      if (epoch !== sessionEpoch) return false
      const savedSlot = parseSlot(response)
      if (!savedSlot) throw invalidResponseError()
      state.slots = sortSlots([
        ...state.slots.filter((slot) => slot.id !== savedSlot.id),
        savedSlot
      ])
      state.applying = false
      state.errors.slot = null
      if (draftEpoch === startDraftEpoch && bindingRevision === startBindingRevision) {
        const currentWidget = parseWidget(state.draft.widget)
        if (currentWidget) {
          state.selectedSlotId = savedSlot.id
          state.family = pickFamily(currentWidget, savedSlot.family)
          state.params = effectiveParams(currentWidget, savedSlot.params)
          state.notices.slot = COPY.slotSaved
        }
      }
      notify()
      return true
    } catch (error) {
      if (epoch !== sessionEpoch) return false
      if (isAuthStatus(error)) {
        expireSession()
        return false
      }
      state.applying = false
      state.notices.slot = null
      if (error?.status === 409) state.errors.slot = COPY.slotConflict
      else if (isMissingViewError(error)) state.errors.slot = COPY.sizeMismatch
      else if (error?.status === 422) state.errors.slot = COPY.previewFailed
      else state.errors.slot = COPY.requestFailed
      notify()
      return false
    }
  }

  async function createSlot(name) {
    if (!ID_PATTERN.test(String(name ?? ""))) return false
    return putSlotRequest(String(name), 0)
  }

  async function applySlot() {
    if (!state.selectedSlotId) return false
    const slot = state.slots.find((item) => item.id === state.selectedSlotId)
    if (!slot) return false
    return putSlotRequest(slot.id, slot.revision)
  }

  function setShowGuides(value) {
    state.showGuides = Boolean(value)
    notify()
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getState() {
      return state
    },
    connect,
    disconnect,
    refresh,
    loadRadialPreview,
    selectEntry,
    selectSlot,
    uploadWidgetText,
    uploadFile,
    generate,
    setFamily,
    setParam,
    preview,
    startSourceEdit,
    setSourceText,
    cancelSourceEdit,
    saveSource,
    saveNewVersion,
    createSlot,
    applySlot,
    setShowGuides
  }
}
