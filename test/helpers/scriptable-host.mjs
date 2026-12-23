import vm from "node:vm"
import { readFileSync } from "node:fs"
import path from "node:path"
import { Resvg } from "@resvg/resvg-js"

const scriptPath = path.resolve(import.meta.dirname, "..", "..", "scriptable", "AgentWidget.js")
const scriptSource = readFileSync(scriptPath, "utf8")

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
  authFailed: "令牌无效或权限不足，请核对令牌。",
  portraitUnsupported: "当前 Scriptable 版本不支持特大号竖屏，请升级到 iOS/iPadOS 27+ 的最新版本。"
}

const FAMILY_PIXELS = {
  small: [320, 320],
  medium: [688, 320],
  large: [688, 720],
  extraLargePortrait: [720, 1424],
  extraLarge: [1424, 720]
}

function makePngBase64(width, height, color = "#ff0000") {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${color}"/></svg>`
  return new Resvg(svg).render().asPng().toString("base64")
}

function makePngForFamily(family, color) {
  const [width, height] = FAMILY_PIXELS[family]
  return makePngBase64(width, height, color)
}

function makeSnapshot({ slotId, revision, family, image }) {
  return { protocol: 1, slotId, revision, family, image }
}

function collectTexts(widget) {
  const texts = []
  const visit = (node) => {
    if (!node || typeof node !== "object") return
    if (node.kind === "text") texts.push(node.text)
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child)
    }
  }
  visit(widget)
  return texts
}

function collectImages(widget) {
  const images = []
  const visit = (node) => {
    if (!node || typeof node !== "object") return
    if (node.kind === "image" && node.image) images.push(node)
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child)
    }
  }
  visit(widget)
  return images
}

function renderedImageBuffer(widget) {
  if (widget && widget.backgroundImage && widget.backgroundImage.buffer) {
    return widget.backgroundImage.buffer
  }
  const images = collectImages(widget)
  return images.length > 0 ? images[0].image.buffer : null
}

function collectRefreshButtons(widget) {
  const titles = []
  const visit = (node) => {
    if (!node || typeof node !== "object") return
    if (node.kind === "refreshButton") titles.push(node.title)
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child)
    }
  }
  visit(widget)
  return titles
}

function normalizePath(input) {
  const parts = String(input).split("/").filter(Boolean)
  return `/${parts.join("/")}`
}

function findWidgetAction(widget) {
  let found = null
  const visit = (node) => {
    if (!node || typeof node !== "object" || found) return
    if (node.action && node.action.options && typeof node.action.options.id === "string") {
      found = node.action
      return
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child)
    }
  }
  visit(widget)
  return found
}

function createScriptableHost(options = {}) {
  const keychain = new Map()
  const files = new Map()
  const directories = new Set(["/mock/Documents"])
  const requests = []
  const alerts = []
  const logs = []
  const alertResponses = []
  const host = {
    keychain,
    files,
    directories,
    requests,
    alerts,
    logs,
    alertResponses,
    widgets: [],
    widget: null,
    preview: null,
    completed: false,
    requestHandler:
      options.requestHandler ||
      (async () => {
        throw new Error("offline")
      }),
    disableInteractive: Boolean(options.disableInteractive),
    disableSetAction: Boolean(options.disableSetAction),
    disableRefreshButton: Boolean(options.disableRefreshButton),
    disablePortraitPreview: Boolean(options.disablePortraitPreview),
    failWrites: options.failWrites || null,
    queueAlert(response) {
      alertResponses.push(response)
    },
    cacheEntries() {
      const entries = []
      for (const [filePath, content] of files.entries()) {
        if (!filePath.startsWith("/mock/Documents/AgentWidgetCache/")) continue
        let parsed = null
        try {
          parsed = JSON.parse(content)
        } catch {
          parsed = null
        }
        entries.push({ path: filePath, content, parsed })
      }
      return entries
    },
    async run(runOptions = {}) {
      const runsInWidget = runOptions.runsInWidget !== false
      const runState = {
        requests: [],
        logs: [],
        alerts: [],
        widget: null,
        widgets: [],
        preview: null,
        completed: false
      }
      const runConfig = {
        runsInWidget,
        widgetFamily: runsInWidget ? runOptions.widgetFamily || "medium" : null
      }
      const runArgs = {
        widgetParameter: runOptions.widgetParameter ?? null,
        queryParameters: runOptions.queryParameters || {},
        widgetAction: runOptions.widgetAction ?? null
      }
      const context = createContext(runConfig, runArgs, runState)
      const wrapped = `(async () => {\n${scriptSource}\n})()`
      const script = new vm.Script(wrapped, { filename: "AgentWidget.js" })
      await script.runInContext(context)
      return {
        widget: runState.widget,
        preview: runState.preview,
        completed: runState.completed,
        requests: runState.requests,
        logs: runState.logs,
        alerts: runState.alerts
      }
    }
  }

  const keychainApi = {
    contains(key) {
      return keychain.has(key)
    },
    get(key) {
      if (!keychain.has(key)) throw new Error(`Keychain key not found: ${key}`)
      return keychain.get(key)
    },
    set(key, value) {
      keychain.set(key, String(value))
    },
    remove(key) {
      keychain.delete(key)
    }
  }

  class MockFileManager {
    documentsDirectory() {
      return "/mock/Documents"
    }
    joinPath(lhs, rhs) {
      return normalizePath(`${lhs}/${rhs}`)
    }
    fileExists(filePath) {
      const target = normalizePath(filePath)
      return files.has(target) || directories.has(target)
    }
    isDirectory(filePath) {
      return directories.has(normalizePath(filePath))
    }
    createDirectory(filePath, intermediateDirectories) {
      const target = normalizePath(filePath)
      if (intermediateDirectories) {
        const parts = target.split("/").filter(Boolean)
        let current = ""
        for (const part of parts) {
          current += `/${part}`
          directories.add(current)
        }
      } else {
        directories.add(target)
      }
    }
    readString(filePath) {
      const target = normalizePath(filePath)
      if (!files.has(target)) throw new Error(`File not found: ${target}`)
      return files.get(target)
    }
    writeString(filePath, content) {
      const target = normalizePath(filePath)
      if (typeof host.failWrites === "function" && host.failWrites(target)) {
        throw new Error(`Simulated write failure: ${target}`)
      }
      const parent = target.slice(0, target.lastIndexOf("/")) || "/"
      if (!directories.has(parent)) throw new Error(`Directory not found: ${parent}`)
      files.set(target, String(content))
    }
    remove(filePath) {
      const target = normalizePath(filePath)
      files.delete(target)
      directories.delete(target)
    }
    listContents(directoryPath) {
      const target = normalizePath(directoryPath)
      if (!directories.has(target)) throw new Error(`Directory not found: ${target}`)
      const prefix = target === "/" ? "/" : `${target}/`
      const names = new Set()
      for (const filePath of files.keys()) {
        if (!filePath.startsWith(prefix)) continue
        const rest = filePath.slice(prefix.length)
        if (rest && !rest.includes("/")) names.add(rest)
      }
      for (const dirPath of directories) {
        if (dirPath === target || !dirPath.startsWith(prefix)) continue
        const rest = dirPath.slice(prefix.length)
        if (rest && !rest.includes("/")) names.add(rest)
      }
      return [...names].sort()
    }
    static local() {
      return localFileManager
    }
    static iCloud() {
      throw new Error("iCloud FileManager is not mocked")
    }
  }
  const localFileManager = new MockFileManager()

  class MockAlert {
    constructor(runState) {
      this.runState = runState || null
      this.title = ""
      this.message = ""
      this.fields = []
      this.actions = []
      this.cancelActions = []
    }
    addTextField(placeholder, text) {
      const field = { placeholder, text: text == null ? "" : String(text), secure: false }
      this.fields.push(field)
      return field
    }
    addSecureTextField(placeholder, text) {
      const field = { placeholder, text: text == null ? "" : String(text), secure: true }
      this.fields.push(field)
      return field
    }
    addAction(title) {
      this.actions.push(title)
    }
    addCancelAction(title) {
      this.cancelActions.push(title)
    }
    textFieldValue(index) {
      return this.fields[index] ? this.fields[index].text : ""
    }
    async presentAlert() {
      const snapshot = {
        title: this.title,
        message: this.message,
        fields: this.fields.map((field) => ({ ...field })),
        actions: this.actions.slice(),
        cancelActions: this.cancelActions.slice()
      }
      alerts.push(snapshot)
      if (this.runState) this.runState.alerts.push(snapshot)
      let response = alertResponses.shift()
      if (typeof response === "function") response = response(snapshot)
      if (!response) throw new Error("No queued alert response")
      if (Array.isArray(response.values)) {
        response.values.forEach((value, index) => {
          if (this.fields[index]) this.fields[index].text = String(value)
        })
      }
      return typeof response.index === "number" ? response.index : 0
    }
    present() {
      return this.presentAlert()
    }
  }

  class MockSize {
    constructor(width, height) {
      this.width = width
      this.height = height
    }
  }

  class MockColor {
    constructor(hex, alpha) {
      this.hex = hex
      this.alpha = alpha
    }
    static dynamic(light, dark) {
      return { light, dark }
    }
  }

  class MockFont {
    constructor(name, size) {
      this.name = name
      this.size = size
    }
    static systemFont(size) {
      return new MockFont("system", size)
    }
    static boldSystemFont(size) {
      return new MockFont("bold", size)
    }
  }

  class MockData {
    constructor(buffer) {
      this.buffer = buffer
    }
    static fromBase64String(value) {
      if (typeof value !== "string" || value.length % 4 !== 0) return null
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null
      return new MockData(Buffer.from(value, "base64"))
    }
    getBytes() {
      return Array.from(this.buffer)
    }
    toBase64String() {
      return this.buffer.toString("base64")
    }
  }

  class MockImage {
    constructor(width, height, buffer) {
      this.size = new MockSize(width, height)
      this.buffer = buffer
    }
    static fromData(data) {
      if (!data || !data.buffer) return null
      const buffer = data.buffer
      if (buffer.length < 24) return null
      const signature = [137, 80, 78, 71, 13, 10, 26, 10]
      for (let index = 0; index < signature.length; index += 1) {
        if (buffer[index] !== signature[index]) return null
      }
      if (buffer.toString("ascii", 12, 16) !== "IHDR") return null
      if (!buffer.includes(Buffer.from("IEND"))) return null
      return new MockImage(buffer.readUInt32BE(16), buffer.readUInt32BE(20), buffer)
    }
  }

  class MockWidgetText {
    constructor(text) {
      this.kind = "text"
      this.text = String(text)
      this.font = null
      this.textColor = null
    }
    centerAlignText() {
      this.centered = true
    }
    leftAlignText() {
      this.centered = false
    }
    minimumScaleFactor(value) {
      this.minimumScaleFactor = value
    }
    lineLimit(value) {
      this.lineLimit = value
    }
  }

  class MockWidgetImage {
    constructor(image) {
      this.kind = "image"
      this.image = image
      this.imageSize = null
      this.resizable = true
      this.cornerRadius = 0
      this.filling = false
      this.fitting = false
    }
    applyFillingContentMode() {
      this.filling = true
      this.fitting = false
    }
    applyFittingContentMode() {
      this.fitting = true
      this.filling = false
    }
  }

  class MockWidgetStack {
    constructor(kind = "stack") {
      this.kind = kind
      this.children = []
      this.action = null
      this.padding = null
      this.backgroundImage = null
      this.backgroundColor = null
      this.url = null
      this.layout = "horizontal"
      this.size = new MockSize(0, 0)
      this.spacing = 0
      if (host.disableInteractive || host.disableSetAction) {
        this.setAction = undefined
      }
      if (host.disableInteractive || host.disableRefreshButton) {
        this.addRefreshButton = undefined
      }
      if (host.disablePortraitPreview && this.kind === "listWidget") {
        this.presentExtraLargePortrait = undefined
      }
    }
    addStack() {
      const stack = new MockWidgetStack()
      this.children.push(stack)
      return stack
    }
    addImage(image) {
      const element = new MockWidgetImage(image)
      this.children.push(element)
      return element
    }
    addText(text) {
      const element = new MockWidgetText(text)
      this.children.push(element)
      return element
    }
    addSpacer(length = null) {
      const element = { kind: "spacer", length }
      this.children.push(element)
      return element
    }
    setAction(title, options) {
      if (title === null || title === undefined) {
        this.action = null
        return
      }
      this.action = { title, options }
    }
    addRefreshButton(title) {
      const control = { kind: "refreshButton", title }
      this.children.push(control)
      return control
    }
    setPadding(top, leading, bottom, trailing) {
      this.padding = { top, leading, bottom, trailing }
    }
    useDefaultPadding() {
      this.padding = "default"
    }
    layoutVertically() {
      this.layout = "vertical"
    }
    layoutHorizontally() {
      this.layout = "horizontal"
    }
    centerAlignContent() {
      this.alignment = "center"
    }
    topAlignContent() {
      this.alignment = "top"
    }
    bottomAlignContent() {
      this.alignment = "bottom"
    }
  }

  class MockListWidget extends MockWidgetStack {
    constructor(runState) {
      super("listWidget")
      this.runState = runState || null
      this.refreshAfterDate = null
    }
    showPreview(family) {
      const preview = { family, widget: this }
      if (this.runState) this.runState.preview = preview
      host.preview = preview
    }
    async presentSmall() {
      this.showPreview("small")
    }
    async presentMedium() {
      this.showPreview("medium")
    }
    async presentLarge() {
      this.showPreview("large")
    }
    async presentExtraLarge() {
      this.showPreview("extraLarge")
    }
    async presentExtraLargePortrait() {
      this.showPreview("extraLargePortrait")
    }
  }

  class MockRequest {
    constructor(url, runState) {
      this.url = url
      this.runState = runState || null
      this.method = "GET"
      this.headers = {}
      this.timeoutInterval = 60
      this.response = null
    }
    async loadString() {
      const record = {
        url: this.url,
        method: this.method,
        headers: { ...this.headers },
        timeoutInterval: this.timeoutInterval
      }
      requests.push(record)
      if (this.runState) this.runState.requests.push(record)
      const response = await host.requestHandler(record)
      this.response = {
        statusCode: response.statusCode,
        headers: response.headers || {},
        url: this.url
      }
      if (typeof response.body === "string") return response.body
      return JSON.stringify(response.body ?? null)
    }
  }

  function formatLog(args) {
    return args
      .map((value) => {
        if (value instanceof Error) return value.message
        if (typeof value === "string") return value
        try {
          return JSON.stringify(value)
        } catch {
          return String(value)
        }
      })
      .join(" ")
  }

  function createContext(runConfig, runArgs, runState) {
    const log =
      (level) =>
      (...args) => {
        const line = formatLog(args)
        logs.push({ level, line })
        if (runState) runState.logs.push({ level, line })
      }
    class RunAlert extends MockAlert {
      constructor() {
        super(runState)
      }
    }
    class RunRequest extends MockRequest {
      constructor(url) {
        super(url, runState)
      }
    }
    class RunListWidget extends MockListWidget {
      constructor() {
        super(runState)
      }
    }
    const sandbox = {
      URL,
      Alert: RunAlert,
      Color: MockColor,
      Font: MockFont,
      Size: MockSize,
      Data: MockData,
      Image: MockImage,
      Keychain: keychainApi,
      FileManager: MockFileManager,
      Request: RunRequest,
      ListWidget: RunListWidget,
      Script: {
        setWidget(widget) {
          if (runState) {
            runState.widget = widget
            runState.widgets.push(widget)
          }
          host.widget = widget
          host.widgets.push(widget)
        },
        complete() {
          if (runState) runState.completed = true
          host.completed = true
        }
      },
      URLScheme: {
        forRunningScript() {
          return "scriptable:///run/AgentWidget"
        }
      },
      config: runConfig,
      args: runArgs,
      console: {
        log: log("log"),
        warn: log("warn"),
        error: log("error")
      }
    }
    return vm.createContext(sandbox)
  }

  if (options.initialKeychain) {
    for (const [key, value] of Object.entries(options.initialKeychain)) {
      keychain.set(key, value)
    }
  }
  return host
}

function configuredHost(token = "token-a", server = "https://work.example") {
  const host = createScriptableHost()
  host.keychain.set("agent-widget.server", server)
  host.keychain.set("agent-widget.token", token)
  return host
}

function snapshotResponse(snapshot) {
  return { statusCode: 200, body: JSON.stringify(snapshot) }
}

function latestCacheEntry(host) {
  const entries = host.cacheEntries().filter((entry) => entry.parsed)
  entries.sort((a, b) => b.parsed.revision - a.parsed.revision)
  return entries[0] || null
}

export {
  COPY,
  FAMILY_PIXELS,
  createScriptableHost,
  configuredHost,
  snapshotResponse,
  latestCacheEntry,
  collectTexts,
  collectImages,
  renderedImageBuffer,
  collectRefreshButtons,
  findWidgetAction,
  makePngBase64,
  makePngForFamily,
  makeSnapshot
}
