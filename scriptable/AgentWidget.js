const COPY = {
  appTitle: "Agent Widget",
  connect: "连接工作台",
  serverAddress: "服务器地址",
  deviceToken: "设备令牌",
  save: "保存",
  cancel: "取消",
  refresh: "刷新",
  missingSlot: "请在小组件参数中填写工作台里的槽位名。",
  offline: "当前离线",
  showingCached: "显示上次同步的内容",
  syncFailed: "同步失败，请稍后重试。",
  invalidSnapshot: "快照无效，请重新同步。",
  notConfigured: "请先在 Scriptable 中运行脚本，连接工作台。",
  familyMismatch: "尺寸不符，请在工作台将槽位尺寸改为小组件的尺寸。",
  portraitUnsupported: "当前 Scriptable 版本不支持特大号竖屏，请升级到 iOS/iPadOS 27+ 的最新版本。",
  authFailed: "令牌无效或权限不足，请核对令牌。"
}

const KEYCHAIN_SERVER = "agent-widget.server"
const KEYCHAIN_TOKEN = "agent-widget.token"
const CACHE_DIRECTORY = "AgentWidgetCache"
const PENDING_CACHE_DIRECTORY = "AgentWidgetPending"
const MAX_CACHE_REVISIONS = 3
const REFRESH_INTERVAL_MS = 15 * 60 * 1000
const SLOT_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

const FAMILY_SPECS = {
  small: { designWidth: 160, designHeight: 160, pixelWidth: 320, pixelHeight: 320 },
  medium: { designWidth: 344, designHeight: 160, pixelWidth: 688, pixelHeight: 320 },
  large: { designWidth: 344, designHeight: 360, pixelWidth: 688, pixelHeight: 720 },
  extraLargePortrait: {
    designWidth: 360,
    designHeight: 712,
    pixelWidth: 720,
    pixelHeight: 1424
  },
  extraLarge: { designWidth: 712, designHeight: 360, pixelWidth: 1424, pixelHeight: 720 }
}

class WidgetError extends Error {
  constructor(kind, cause) {
    super(kind)
    this.kind = kind
    this.cause = cause
  }
}

function normalizeServer(raw) {
  if (typeof raw !== "string") return null
  const text = raw.trim()
  if (!text || /\s/.test(text)) return null
  if (!/^https:\/\//i.test(text)) return null
  if (text.includes("?") || text.includes("#")) return null
  if (typeof URL === "function") {
    try {
      const parsed = new URL(text)
      if (parsed.protocol !== "https:" || !parsed.hostname) return null
      if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
      const path = parsed.pathname.replace(/\/+$/, "")
      return `${parsed.protocol}//${parsed.host}${path}`
    } catch {
      return null
    }
  }
  const match = /^(https:\/\/[^/?#]+)(\/[^?#]*)?$/i.exec(text)
  if (!match) return null
  return match[1] + (match[2] || "").replace(/\/+$/, "")
}

function normalizeToken(raw) {
  if (typeof raw !== "string") return null
  const token = raw.trim()
  if (!token || /[\r\n]/.test(token)) return null
  return token
}

function normalizeSlot(raw) {
  if (typeof raw !== "string") return null
  const slot = raw.trim()
  return SLOT_PATTERN.test(slot) ? slot : null
}

function hashString(text) {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    first ^= code
    first = Math.imul(first, 0x01000193) >>> 0
    second ^= code + index
    second = Math.imul(second, 0x85ebca6b) >>> 0
  }
  return first.toString(16).padStart(8, "0") + second.toString(16).padStart(8, "0")
}

function readKeychain(key) {
  try {
    if (!Keychain.contains(key)) return null
    const value = Keychain.get(key)
    return typeof value === "string" ? value : null
  } catch (error) {
    console.error("Agent Widget: keychain read failed", key, error)
    return null
  }
}

async function promptConfig(initial) {
  let current = {
    server: initial && typeof initial.server === "string" ? initial.server.trim() : "",
    token: initial && typeof initial.token === "string" ? initial.token.trim() : ""
  }
  while (true) {
    const alert = new Alert()
    alert.title = COPY.appTitle
    alert.message = COPY.connect
    alert.addTextField(COPY.serverAddress, current.server)
    alert.addSecureTextField(COPY.deviceToken, current.token)
    alert.addAction(COPY.save)
    alert.addCancelAction(COPY.cancel)
    const selected = await alert.presentAlert()
    if (selected === -1) return null
    const serverRaw = alert.textFieldValue(0)
    const tokenRaw = alert.textFieldValue(1)
    const server = normalizeServer(serverRaw)
    const token = normalizeToken(tokenRaw)
    if (!server || !token) {
      console.error("Agent Widget: invalid server address or device token")
      current = {
        server: typeof serverRaw === "string" ? serverRaw.trim() : "",
        token: typeof tokenRaw === "string" ? tokenRaw.trim() : ""
      }
      continue
    }
    return { server, token }
  }
}

function decodePngBase64(imageBase64, family) {
  const spec = FAMILY_SPECS[family]
  if (!spec) return null
  if (typeof imageBase64 !== "string" || imageBase64.length % 4 !== 0) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) return null
  const data = Data.fromBase64String(imageBase64)
  if (!data) return null
  let bytes
  try {
    bytes = data.getBytes()
  } catch {
    return null
  }
  if (!bytes || typeof bytes.length !== "number" || bytes.length < 24) return null
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return null
  }
  if (bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) return null
  const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0
  const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0
  if (width !== spec.pixelWidth || height !== spec.pixelHeight) return null
  const image = Image.fromData(data)
  if (!image || !image.size) return null
  if (image.size.width !== spec.pixelWidth || image.size.height !== spec.pixelHeight) return null
  return { data, image }
}

function validateSnapshot(raw, expected, cachedRevision) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new WidgetError("invalid", "snapshot is not an object")
  }
  if (raw.protocol !== 1) throw new WidgetError("invalid", "unsupported protocol")
  if (raw.slotId !== expected.slot) throw new WidgetError("invalid", "slot mismatch")
  if (raw.family !== expected.family) throw new WidgetError("invalid", "family mismatch in payload")
  if (!Number.isInteger(raw.revision) || raw.revision < 1) {
    throw new WidgetError("invalid", "invalid revision")
  }
  if (cachedRevision && raw.revision < cachedRevision) {
    throw new WidgetError("invalid", "stale revision")
  }
  const decoded = decodePngBase64(raw.image, expected.family)
  if (!decoded) throw new WidgetError("invalid", "invalid png")
  return {
    protocol: 1,
    slotId: raw.slotId,
    revision: raw.revision,
    family: raw.family,
    image: raw.image,
    imageObject: decoded.image
  }
}

async function fetchSnapshot(server, token, slot, family, cachedRevision) {
  const url = `${server}/api/v1/slots/${encodeURIComponent(slot)}/snapshot?family=${encodeURIComponent(family)}`
  let body
  let status
  try {
    const request = new Request(url)
    request.method = "GET"
    request.headers = { Authorization: `Bearer ${token}`, Accept: "application/json" }
    request.timeoutInterval = 15
    body = await request.loadString()
    status = request.response ? request.response.statusCode : 0
  } catch (error) {
    throw new WidgetError("offline", error)
  }
  if (status === 401 || status === 403) throw new WidgetError("auth")
  if (status === 409) throw new WidgetError("family")
  if (status !== 200) throw new WidgetError("sync", `HTTP ${status}`)
  let parsed
  try {
    parsed = JSON.parse(body)
  } catch (error) {
    throw new WidgetError("invalid", error)
  }
  return validateSnapshot(parsed, { slot, family }, cachedRevision)
}

function getCacheLocation(fm, context) {
  const documents = fm.documentsDirectory()
  const key = hashString(
    [context.service, context.identity, context.slotId, context.family].join("\n")
  )
  return {
    directory: fm.joinPath(documents, CACHE_DIRECTORY),
    pendingDirectory: fm.joinPath(documents, PENDING_CACHE_DIRECTORY),
    key,
    prefix: `${key}-`,
    suffix: ".json"
  }
}

function ensureCacheDirectory(fm, directory) {
  let exists = false
  try {
    exists =
      fm.fileExists(directory) ||
      (typeof fm.isDirectory === "function" && fm.isDirectory(directory))
  } catch {
    exists = false
  }
  if (!exists) fm.createDirectory(directory, true)
}

function listCacheCandidates(fm, location) {
  if (!fm.fileExists(location.directory)) return []
  const names = fm.listContents(location.directory)
  if (!Array.isArray(names)) return []
  const candidates = []
  for (const rawName of names) {
    if (typeof rawName !== "string") continue
    const name = rawName.includes("/") ? rawName.slice(rawName.lastIndexOf("/") + 1) : rawName
    if (!name.startsWith(location.prefix) || !name.endsWith(location.suffix)) continue
    const revisionText = name.slice(location.prefix.length, name.length - location.suffix.length)
    if (!/^[1-9][0-9]*$/.test(revisionText)) continue
    candidates.push({
      path: fm.joinPath(location.directory, name),
      revision: Number(revisionText)
    })
  }
  candidates.sort((a, b) => b.revision - a.revision)
  return candidates
}

function readCacheEntry(fm, path, context) {
  try {
    const raw = fm.readString(path)
    if (typeof raw !== "string") return null
    const entry = JSON.parse(raw)
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null
    if (entry.protocol !== 1) return null
    if (entry.service !== context.service) return null
    if (entry.identity !== context.identity) return null
    if (entry.slotId !== context.slotId) return null
    if (entry.family !== context.family) return null
    if (!Number.isInteger(entry.revision) || entry.revision < 1) return null
    const decoded = decodePngBase64(entry.image, context.family)
    if (!decoded) return null
    return {
      protocol: 1,
      service: entry.service,
      identity: entry.identity,
      slotId: entry.slotId,
      family: entry.family,
      revision: entry.revision,
      image: entry.image,
      imageObject: decoded.image
    }
  } catch (error) {
    console.error("Agent Widget: cache read failed", error)
    return null
  }
}

function readCache(fm, location, context) {
  try {
    const candidates = listCacheCandidates(fm, location)
    let best = null
    for (const candidate of candidates) {
      const entry = readCacheEntry(fm, candidate.path, context)
      if (!entry) continue
      if (!best || entry.revision > best.revision) best = entry
    }
    return best
  } catch (error) {
    console.error("Agent Widget: cache read failed", error)
    return null
  }
}

function pruneCache(fm, location, context) {
  try {
    const candidates = listCacheCandidates(fm, location)
    const valid = []
    for (const candidate of candidates) {
      const entry = readCacheEntry(fm, candidate.path, context)
      if (entry) {
        valid.push({ path: candidate.path, revision: entry.revision })
      } else {
        try {
          fm.remove(candidate.path)
        } catch (error) {
          console.error("Agent Widget: cache prune failed", error)
        }
      }
    }
    valid.sort((a, b) => b.revision - a.revision)
    for (let index = MAX_CACHE_REVISIONS; index < valid.length; index += 1) {
      try {
        fm.remove(valid[index].path)
      } catch (error) {
        console.error("Agent Widget: cache prune failed", error)
      }
    }
  } catch (error) {
    console.error("Agent Widget: cache prune failed", error)
  }
}

function writeCache(fm, location, context, snapshot) {
  try {
    ensureCacheDirectory(fm, location.directory)
    const entry = {
      protocol: 1,
      service: context.service,
      identity: context.identity,
      slotId: context.slotId,
      family: context.family,
      revision: snapshot.revision,
      image: snapshot.image,
      savedAt: new Date().toISOString()
    }
    const path = fm.joinPath(
      location.directory,
      `${location.key}-${snapshot.revision}${location.suffix}`
    )
    fm.writeString(path, JSON.stringify(entry))
    pruneCache(fm, location, context)
    return true
  } catch (error) {
    console.error("Agent Widget: cache write failed", error)
    return false
  }
}

function pendingCachePath(fm, location) {
  return fm.joinPath(location.pendingDirectory, `${location.key}${location.suffix}`)
}

function readPendingCache(fm, location, context) {
  try {
    const path = pendingCachePath(fm, location)
    if (!fm.fileExists(path)) return null
    return readCacheEntry(fm, path, context)
  } catch (error) {
    console.error("Agent Widget: pending cache read failed", error)
    return null
  }
}

function removePendingCache(fm, location) {
  try {
    const path = pendingCachePath(fm, location)
    if (fm.fileExists(path)) fm.remove(path)
    return true
  } catch (error) {
    console.error("Agent Widget: pending cache remove failed", error)
    return false
  }
}

function writePendingCache(fm, location, context, snapshot) {
  try {
    ensureCacheDirectory(fm, location.pendingDirectory)
    const entry = {
      protocol: 1,
      service: context.service,
      identity: context.identity,
      slotId: context.slotId,
      family: context.family,
      revision: snapshot.revision,
      image: snapshot.image,
      savedAt: new Date().toISOString()
    }
    fm.writeString(pendingCachePath(fm, location), JSON.stringify(entry))
    return true
  } catch (error) {
    console.error("Agent Widget: pending cache write failed", error)
    return false
  }
}

function readDisplayState(fm, location, context) {
  const cached = readCache(fm, location, context)
  const pending = readPendingCache(fm, location, context)
  if (pending && (!cached || pending.revision > cached.revision)) {
    return { entry: pending, pending: true }
  }
  if (pending) removePendingCache(fm, location)
  return { entry: cached, pending: false }
}

function describeError(error, cached) {
  const hasCache = Boolean(cached)
  if (error.kind === "offline") {
    return { title: COPY.offline, detail: hasCache ? COPY.showingCached : COPY.syncFailed }
  }
  if (error.kind === "auth") {
    return { title: COPY.authFailed, detail: hasCache ? COPY.showingCached : null }
  }
  if (error.kind === "family") {
    return { title: COPY.familyMismatch, detail: hasCache ? COPY.showingCached : null }
  }
  if (error.kind === "invalid") {
    return { title: COPY.invalidSnapshot, detail: hasCache ? COPY.showingCached : null }
  }
  return { title: COPY.syncFailed, detail: hasCache ? COPY.showingCached : null }
}

function buildRefreshUrl(slot, family) {
  try {
    if (typeof URLScheme === "undefined" || typeof URLScheme.forRunningScript !== "function")
      return null
    const base = URLScheme.forRunningScript()
    if (!base) return null
    const parameters = ["refresh=1"]
    if (slot) parameters.push(`slot=${encodeURIComponent(slot)}`)
    if (family) parameters.push(`family=${encodeURIComponent(family)}`)
    return `${base}${base.includes("?") ? "&" : "?"}${parameters.join("&")}`
  } catch (error) {
    console.error("Agent Widget: failed to build refresh url", error)
    return null
  }
}

function buildRunUrl() {
  try {
    if (typeof URLScheme === "undefined" || typeof URLScheme.forRunningScript !== "function")
      return null
    return URLScheme.forRunningScript()
  } catch (error) {
    console.error("Agent Widget: failed to build run url", error)
    return null
  }
}

function createWidgetBase() {
  const widget = new ListWidget()
  widget.setPadding(0, 0, 0, 0)
  widget.spacing = 0
  widget.backgroundColor = new Color("#000000")
  widget.refreshAfterDate = new Date(Date.now() + REFRESH_INTERVAL_MS)
  return widget
}

function renderArtwork(widget, image, family) {
  const stack = widget.addStack()
  stack.layoutVertically()
  stack.setPadding(0, 0, 0, 0)
  const imageElement = stack.addImage(image)
  imageElement.resizable = true
  imageElement.imageSize = new Size(
    FAMILY_SPECS[family].designWidth,
    FAMILY_SPECS[family].designHeight
  )
  imageElement.applyFillingContentMode()
  return stack
}

function attachArtworkRefresh(stack, widget, slot, family) {
  if (typeof stack.setAction === "function") {
    stack.setAction(COPY.refresh, { id: "refresh" })
    return
  }
  if (typeof widget.addRefreshButton === "function") {
    widget.addRefreshButton(COPY.refresh)
    return
  }
  const url = buildRefreshUrl(slot, family)
  if (url) widget.url = url
}

function addRefreshControl(widget, target, slot, family) {
  const buttonHost =
    typeof target.addRefreshButton === "function"
      ? target
      : typeof widget.addRefreshButton === "function"
        ? widget
        : null
  if (buttonHost) {
    buttonHost.addRefreshButton(COPY.refresh)
    return
  }
  const url = buildRefreshUrl(slot, family)
  if (url) widget.url = url
}

function renderErrorState(widget, info, cached, slot, family, options) {
  const hasCache = Boolean(cached && cached.imageObject)
  if (hasCache) {
    widget.setPadding(8, 8, 8, 8)
    widget.backgroundImage = cached.imageObject
    widget.addSpacer(null)
    const panel = widget.addStack()
    panel.layoutVertically()
    panel.setPadding(6, 8, 6, 8)
    panel.backgroundColor = new Color("#000000")
    const titleText = panel.addText(info.title)
    titleText.font = Font.boldSystemFont(13)
    titleText.textColor = new Color("#ffffff")
    if (info.detail) {
      panel.addSpacer(2)
      const detailText = panel.addText(info.detail)
      detailText.font = Font.systemFont(11)
      detailText.textColor = new Color("#ffffff")
    }
    if (options && options.canRefresh) addRefreshControl(widget, panel, slot, family)
    return
  }
  widget.setPadding(14, 14, 14, 14)
  widget.addSpacer(null)
  const titleText = widget.addText(info.title)
  titleText.font = Font.boldSystemFont(15)
  titleText.textColor = new Color("#ffffff")
  titleText.centerAlignText()
  if (info.detail) {
    widget.addSpacer(4)
    const detailText = widget.addText(info.detail)
    detailText.font = Font.systemFont(12)
    detailText.textColor = new Color("#ffffff")
    detailText.centerAlignText()
  }
  widget.addSpacer(null)
  if (options && options.canRefresh) {
    addRefreshControl(widget, widget, slot, family)
  } else if (options && options.openConfigUrl) {
    const url = buildRunUrl()
    if (url) widget.url = url
  }
}

async function presentPreview(widget, family) {
  if (family === "small") await widget.presentSmall()
  else if (family === "large") await widget.presentLarge()
  else if (family === "extraLarge") await widget.presentExtraLarge()
  else if (
    family === "extraLargePortrait" &&
    typeof widget.presentExtraLargePortrait === "function"
  )
    await widget.presentExtraLargePortrait()
  else await widget.presentMedium()
}

async function finish(widget, family, isWidget) {
  Script.setWidget(widget)
  if (!isWidget) await presentPreview(widget, family)
  Script.complete()
}

async function main() {
  const isWidget = Boolean(config.runsInWidget)
  const query = (args && args.queryParameters) || {}
  const storedServerRaw = readKeychain(KEYCHAIN_SERVER)
  const storedTokenRaw = readKeychain(KEYCHAIN_TOKEN)
  let server = normalizeServer(storedServerRaw)
  let token = normalizeToken(storedTokenRaw)

  if (!isWidget && (!server || !token)) {
    const entered = await promptConfig({
      server: storedServerRaw || "",
      token: storedTokenRaw || ""
    })
    if (!entered) {
      Script.complete()
      return
    }
    server = entered.server
    token = entered.token
    try {
      Keychain.set(KEYCHAIN_SERVER, server)
      Keychain.set(KEYCHAIN_TOKEN, token)
    } catch (error) {
      console.error("Agent Widget: keychain write failed", error)
      throw error
    }
  }

  if (!server || !token) {
    const widget = createWidgetBase()
    renderErrorState(widget, { title: COPY.notConfigured, detail: null }, null, null, null, {
      canRefresh: false,
      openConfigUrl: true
    })
    await finish(widget, null, isWidget)
    return
  }

  const appFamily = FAMILY_SPECS[query.family] ? query.family : "medium"
  const rawSlot = isWidget
    ? args.widgetParameter
    : query.slot !== undefined
      ? query.slot
      : args.widgetParameter
  const slot = normalizeSlot(rawSlot)
  if (!slot) {
    const widget = createWidgetBase()
    renderErrorState(widget, { title: COPY.missingSlot, detail: null }, null, null, null, {
      canRefresh: false,
      openConfigUrl: false
    })
    await finish(widget, isWidget ? null : appFamily, isWidget)
    return
  }

  let family = null
  if (isWidget) {
    family = FAMILY_SPECS[config.widgetFamily] ? config.widgetFamily : null
  } else {
    family = appFamily
  }
  if (!family) {
    const widget = createWidgetBase()
    renderErrorState(widget, { title: COPY.familyMismatch, detail: null }, null, slot, null, {
      canRefresh: false,
      openConfigUrl: false
    })
    await finish(widget, null, isWidget)
    return
  }

  const widget = createWidgetBase()
  if (family === "extraLargePortrait" && typeof widget.presentExtraLargePortrait !== "function") {
    renderErrorState(widget, { title: COPY.portraitUnsupported, detail: null }, null, slot, null, {
      canRefresh: false,
      openConfigUrl: false
    })
    Script.setWidget(widget)
    Script.complete()
    return
  }

  const context = {
    service: server,
    identity: hashString(token),
    slotId: slot,
    family
  }
  let fm = null
  let location = null
  let cached = null
  try {
    fm = FileManager.local()
    location = getCacheLocation(fm, context)
    cached = readDisplayState(fm, location, context).entry
  } catch (error) {
    console.error("Agent Widget: cache access failed", error)
    cached = null
  }

  let snapshot = null
  let errorInfo = null
  try {
    snapshot = await fetchSnapshot(server, token, slot, family, cached ? cached.revision : null)
  } catch (error) {
    if (!(error instanceof WidgetError)) throw error
    if (fm && location) {
      const latestCached = readDisplayState(fm, location, context).entry
      if (latestCached) cached = latestCached
    }
    errorInfo = describeError(error, cached)
    console.error(
      "Agent Widget: snapshot fetch failed",
      error.kind,
      error.cause ? String(error.cause) : ""
    )
  }

  if (snapshot) {
    let cacheWriteFailed = false
    if (fm && location) {
      if (!writeCache(fm, location, context, snapshot)) {
        cacheWriteFailed = true
        const available = readDisplayState(fm, location, context).entry
        if (!available || snapshot.revision > available.revision) {
          writePendingCache(fm, location, context, snapshot)
        }
      }
    } else {
      cacheWriteFailed = true
    }
    const display =
      fm && location ? readDisplayState(fm, location, context) : { entry: null, pending: false }
    const renderSnapshot =
      display.entry && display.entry.revision > snapshot.revision ? display.entry : snapshot
    if (cacheWriteFailed || display.pending) {
      renderErrorState(
        widget,
        { title: COPY.syncFailed, detail: null },
        renderSnapshot,
        slot,
        family,
        {
          canRefresh: true,
          openConfigUrl: false
        }
      )
    } else {
      const stack = renderArtwork(widget, renderSnapshot.imageObject, family)
      attachArtworkRefresh(stack, widget, slot, family)
    }
  } else {
    renderErrorState(widget, errorInfo, cached, slot, family, {
      canRefresh: true,
      openConfigUrl: false
    })
  }
  await finish(widget, isWidget ? null : family, isWidget)
}

await main()
