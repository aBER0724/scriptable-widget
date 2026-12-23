import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import http from "node:http"
import net from "node:net"
import fs from "node:fs"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { pathToFileURL } from "node:url"
import { startServer } from "../server/index.mjs"
import {
  click,
  clickSegment,
  fill,
  pageState,
  selectChip,
  stripDataUrl,
  uploadFile
} from "./browser-smoke-page.mjs"

const root = path.resolve(import.meta.dirname, "..")
const examplesDir = path.join(root, "examples")
const screensDir = path.join(root, ".tmp", "browser-smoke-screens")
const runDir = path.join(root, ".tmp", `browser-smoke-${randomBytes(4).toString("hex")}`)
const dataDir = path.join(runDir, "data")
const profileDir = path.join(runDir, "chromium-profile")
const commandTimeoutMs = 30000
const SLOT_NOTICE = "槽位已保存，等待手机同步。也可点按小组件同步。"
const tokens = {
  admin: `smoke-admin-${randomBytes(12).toString("hex")}`,
  agent: `smoke-agent-${randomBytes(12).toString("hex")}`,
  device: `smoke-device-${randomBytes(12).toString("hex")}`
}

const GENERATED_WIDGET = {
  protocol: 1,
  id: "smoke-generated",
  name: "替身草稿",
  views: {
    medium:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><rect width="344" height="160" fill="#234"/><text x="24" y="88" font-family="sans-serif" font-size="28" fill="#fff">{{title}}</text></svg>'
  },
  defaults: { title: "替身标题" }
}

const CHROME_CANDIDATES = [
  path.join(
    process.env.HOME ?? "",
    ".agent-browser",
    "browsers",
    "Google Chrome for Testing.app",
    "Contents",
    "MacOS",
    "Google Chrome for Testing"
  ),
  path.join(process.env.HOME ?? "", ".agent-browser", "browsers"),
  path.join(process.env.HOME ?? "", ".cache", "puppeteer", "chrome"),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium"
]

function findChromeBinary() {
  const fromPath = (process.env.CHROME_PATH ?? "").trim()
  if (fromPath !== "") return fromPath
  const found = []
  for (const base of CHROME_CANDIDATES) {
    if (!fs.existsSync(base)) continue
    if (fs.statSync(base).isFile()) {
      found.push(base)
      continue
    }
    const macApps = fs.globSync("**/Google Chrome for Testing.app/Contents/MacOS/*", { cwd: base })
    const chromeBinaries = fs.globSync("**/chrome*/chrome", { cwd: base })
    for (const relative of [...macApps, ...chromeBinaries]) {
      const full = path.join(base, relative)
      if (fs.existsSync(full)) found.push(full)
    }
  }
  const testing = found.find((candidate) => candidate.includes("Chrome for Testing"))
  const binary = testing ?? found[0]
  if (!binary) {
    throw new Error(
      "Chromium binary not found. Set CHROME_PATH or install Chrome for Testing via `agent-browser install`."
    )
  }
  return binary
}

function reserveFreePort() {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once("error", () => resolve(null))
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

function launchChromium(port) {
  const binary = findChromeBinary()
  const child = spawn(
    binary,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--window-size=1280,900",
      "about:blank"
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  )
  const ready = new Promise((resolve) => {
    const notReady = (error) => resolve({ error })
    child.on("error", (error) => {
      notReady(new Error(`Chromium spawn failed: ${error.message}`))
    })
    child.once("exit", (code) => {
      notReady(new Error(`Chromium exited early with code ${code}`))
    })
    const timer = setTimeout(() => {
      notReady(new Error(`Chromium DevTools endpoint on port ${port} was not ready within 20000ms`))
    }, 20000)
    timer.unref?.()
    child.stderr.on("data", (chunk) => {
      const match = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+)/.exec(String(chunk))
      if (match) {
        clearTimeout(timer)
        resolve({ ws: match[1] })
      }
    })
  })
  return { child, ready }
}

class CdpPage {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.events = new Map()
    this.pageErrors = []
    this.closed = false
    this.closedAbort = new Promise((resolve) => {
      this.resolveClosed = resolve
    })
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true })
      this.ws.addEventListener("error", () => reject(new Error("CDP websocket failed")), {
        once: true
      })
    })
  }

  start() {
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id !== undefined && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id)
        this.pending.delete(message.id)
        entry.settle(message)
        return
      }
      if (message.method === "Runtime.exceptionThrown") {
        this.pageErrors.push(message.params?.exceptionDetails?.text ?? "page exception")
      }
      const handlers = this.events.get(message.method)
      if (handlers) for (const handler of [...handlers]) handler(message.params)
    })
    this.ws.addEventListener("close", () => {
      this.closed = true
      for (const entry of this.pending.values()) {
        entry.settle({ id: entry.id, error: { message: "CDP connection closed" } })
      }
      this.pending.clear()
      this.resolveClosed({ closed: true })
    })
    return Promise.all([this.send("Page.enable"), this.send("Runtime.enable")])
  }

  send(method, params = {}) {
    if (this.closed) {
      return Promise.reject(new Error(`CDP ${method} failed: connection closed`))
    }
    const id = this.nextId++
    const payload = JSON.stringify({ id, method, params })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP ${method} timed out after ${commandTimeoutMs}ms`))
      }, commandTimeoutMs)
      timer.unref?.()
      this.pending.set(id, {
        id,
        settle: (message) => {
          clearTimeout(timer)
          if (message.error) reject(new Error(`CDP ${method} failed: ${message.error.message}`))
          else resolve(message.result)
        }
      })
      this.ws.send(payload)
    })
  }

  once(method, timeoutMs = commandTimeoutMs) {
    let handler
    const event = new Promise((resolve) => {
      handler = (params) => resolve(params)
      const handlers = this.events.get(method) ?? []
      this.events.set(method, [...handlers, handler])
    })
    const timeout = new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve({ timeout: true, label: `CDP event ${method}` })
      }, timeoutMs)
      timer.unref?.()
    })
    return Promise.race([event, timeout, this.closedAbort]).then((outcome) => {
      const handlers = this.events.get(method) ?? []
      this.events.set(
        method,
        handlers.filter((item) => item !== handler)
      )
      if (outcome.timeout) {
        throw new Error(`${outcome.label} timed out after ${timeoutMs}ms`)
      }
      if (outcome.closed) {
        throw new Error(`CDP event ${method} aborted: connection closed`)
      }
      return outcome
    })
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true
    })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails
      const description = detail.exception?.description ?? detail.text ?? "unknown error"
      throw new Error(`page eval failed: ${description}`)
    }
    return result.result?.value
  }

  async navigate(url) {
    const loaded = this.once("Page.loadEventFired")
    const result = await this.send("Page.navigate", { url })
    if (result.errorText) throw new Error(`navigate to ${url} failed: ${result.errorText}`)
    await loaded
    const normalized = url.endsWith("/") ? url : `${url}/`
    await waitFor(
      this,
      `document ready for ${url}`,
      `location.href === ${JSON.stringify(normalized)} && document.readyState === "complete"`,
      30000
    )
  }

  async setViewport(width, height) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 600
    })
  }

  async screenshot(file) {
    const result = await this.send("Page.captureScreenshot", { format: "png" })
    fs.writeFileSync(file, Buffer.from(result.data, "base64"))
  }

  close() {
    this.ws.close()
  }
}

function waitFor(page, label, expression, timeoutMs = 20000) {
  const bounded = `new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(${JSON.stringify(label)})), ${timeoutMs})
    const settle = () => {
      clearTimeout(timeout)
      observer.disconnect()
      document.removeEventListener("load", check, true)
      document.removeEventListener("error", check, true)
      window.removeEventListener("resize", check)
      resolve(true)
    }
    const fail = (error) => {
      clearTimeout(timeout)
      observer.disconnect()
      reject(error)
    }
    const check = () => {
      try {
        const value = ${expression}
        if (value) settle()
      } catch (error) {
        fail(error)
      }
    }
    const observer = new MutationObserver(check)
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true })
    document.addEventListener("load", check, true)
    document.addEventListener("error", check, true)
    window.addEventListener("resize", check)
    check()
  })`
  const timeout = new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ timeout: true, label: `${label} (browser stopped responding)` })
    }, timeoutMs + 10000)
    timer.unref?.()
  })
  const pending = page.evaluate(bounded)
  pending.catch(() => undefined)
  return Promise.race([pending, timeout]).then((outcome) => {
    if (outcome && outcome.timeout) {
      throw new Error(`timed out waiting for ${outcome.label}`)
    }
  })
}

function startModelStub() {
  const requests = []
  const payload = JSON.stringify(GENERATED_WIDGET)
  const server = http.createServer((request, response) => {
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => {
      requests.push({ path: request.url, bytes: Buffer.concat(chunks).length })
      response.writeHead(200, { "Content-Type": "application/json" })
      response.end(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: payload } }] })
      )
    })
  })
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, requests, port: server.address().port })
    })
  })
}

function closeHttpServer(httpServer) {
  return new Promise((resolve) => {
    httpServer.close(() => resolve())
    httpServer.closeIdleConnections?.()
  })
}

async function fetchServerState(baseUrl, adminToken = tokens.admin) {
  const headers = { Accept: "application/json", Authorization: `Bearer ${adminToken}` }
  const [widgetsRes, slotsRes] = await Promise.all([
    fetch(`${baseUrl}/api/v1/widgets`, { headers, cache: "no-store" }),
    fetch(`${baseUrl}/api/v1/slots`, { headers, cache: "no-store" })
  ])
  assert.equal(widgetsRes.status, 200, "admin library request must succeed")
  assert.equal(slotsRes.status, 200, "admin slots request must succeed")
  return { library: await widgetsRes.json(), slots: await slotsRes.json() }
}

async function fetchSnapshot(baseUrl, slotId, family) {
  const response = await fetch(`${baseUrl}/api/v1/slots/${slotId}/snapshot?family=${family}`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${tokens.device}` },
    cache: "no-store"
  })
  assert.equal(response.status, 200, "device snapshot request must succeed")
  const body = await response.json()
  assert.equal(body.slotId, slotId)
  assert.equal(body.family, family)
  return body.image
}

export { fetchServerState }

async function main() {
  fs.rmSync(screensDir, { recursive: true, force: true })
  fs.mkdirSync(screensDir, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  const duskExample = JSON.parse(fs.readFileSync(path.join(examplesDir, "dusk.json"), "utf8"))
  const nightRunExample = JSON.parse(
    fs.readFileSync(path.join(examplesDir, "night-run.json"), "utf8")
  )

  let stub = null
  let browser = null
  let server = null
  let page = null
  try {
    stub = await startModelStub()
    const debugPort = await reserveFreePort()
    assert.ok(debugPort, "a free debug port must be available")
    const chromium = launchChromium(debugPort)
    browser = chromium.child
    const readiness = await chromium.ready
    if (readiness.error) throw readiness.error
    const newTarget = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, {
      method: "PUT"
    }).then((response) => {
      assert.equal(response.status, 200, "Chromium must create a page target via /json/new")
      return response.json()
    })
    page = new CdpPage(newTarget.webSocketDebuggerUrl)
    await page.connect()
    await page.start()
    console.log(`smoke: chromium ready via ${readiness.ws} (pid ${browser.pid})`)

    server = await startServer({
      port: 0,
      host: "127.0.0.1",
      tokens,
      dataDir,
      env: {
        OPENAI_BASE_URL: `http://127.0.0.1:${stub.port}/v1`,
        OPENAI_MODEL: "stub-model",
        OPENAI_API_KEY: "stub-key"
      }
    })
    console.log(`smoke: server ${server.url} (model stub on 127.0.0.1:${stub.port})`)

    await page.setViewport(1280, 900)
    await page.navigate(server.url)
    await waitFor(page, "auth view", "!document.getElementById('auth-view').hidden")

    console.log("smoke: phase 1 — empty library against the real server")
    await fill(page, "#token-input", tokens.admin)
    await click(page, "#connect-button")
    await waitFor(
      page,
      "workspace after connect",
      "!document.getElementById('workspace').hidden && !document.getElementById('library-empty').hidden"
    )
    let state = await pageState(page)
    assert.equal(state.chips.length, 0, "library must start empty")
    assert.ok(state.emptyText.includes("还没有作品。上传作品包，或让 Agent 生成草稿。"))
    assert.equal(state.overflow, 0, "desktop empty library must not overflow horizontally")
    const serverEmpty = await fetchServerState(server.url)
    assert.deepStrictEqual(serverEmpty, { library: { widgets: [] }, slots: { slots: [] } })

    console.log("smoke: phase 2 — upload dusk, keep it as an unsaved draft, then save")
    const beforeDuskUpload = await fetchServerState(server.url)
    await uploadFile(
      page,
      "#upload-input",
      "dusk.json",
      fs.readFileSync(path.join(examplesDir, "dusk.json"), "utf8")
    )
    await waitFor(
      page,
      "dusk draft preview",
      "document.getElementById('draft-meta').innerText.includes('暮色') && document.getElementById('preview-image').naturalWidth === 688"
    )
    state = await pageState(page)
    assert.equal(state.chips.length, 0, "uploads must stay local drafts before saving")
    assert.deepStrictEqual(
      await fetchServerState(server.url),
      beforeDuskUpload,
      "the uploaded dusk draft must not be persisted before saving"
    )
    await click(page, "#save-version-button")
    await waitFor(page, "dusk saved", "document.querySelectorAll('.version-chip').length === 1")
    const serverAfterDuskSave = await fetchServerState(server.url)
    assert.deepStrictEqual(serverAfterDuskSave, {
      library: { widgets: [{ widget: duskExample, version: 1 }] },
      slots: { slots: [] }
    })

    console.log("smoke: phase 3 — bind home-1 to dusk v1 through the UI")
    await selectChip(page, "暮色 版本 1")
    await waitFor(
      page,
      "dusk v1 selected",
      "document.getElementById('draft-meta').innerText.includes('暮色') && document.getElementById('draft-meta').innerText.includes('版本 1')"
    )
    await fill(page, "#slot-input", "home-1")
    await click(page, "#create-slot-button")
    await waitFor(
      page,
      "slot created",
      "document.querySelector('.slot-item') !== null && document.querySelector('.slot-item').innerText.includes('home-1')"
    )
    await click(page, "#apply-slot-button")
    await waitFor(
      page,
      "slot apply notice",
      `document.getElementById('slot-notice').textContent.includes(${JSON.stringify(SLOT_NOTICE)})`
    )
    const serverAfterBind = await fetchServerState(server.url)
    assert.deepStrictEqual(serverAfterBind, {
      library: { widgets: [{ widget: duskExample, version: 1 }] },
      slots: {
        slots: [
          {
            id: "home-1",
            widgetId: "dusk",
            version: 1,
            family: "medium",
            params: duskExample.defaults,
            revision: 2
          }
        ]
      }
    })

    console.log(
      "smoke: phase 4 — upload night-run against the bound slot and compare full state while unsaved"
    )
    const beforeNightUpload = await fetchServerState(server.url)
    await uploadFile(
      page,
      "#upload-input",
      "night-run.json",
      fs.readFileSync(path.join(examplesDir, "night-run.json"), "utf8")
    )
    await waitFor(
      page,
      "night-run draft preview",
      "document.getElementById('draft-meta').innerText.includes('夜跑记录') && document.getElementById('preview-image').naturalWidth === 688"
    )
    const serverAfterNightDraft = await fetchServerState(server.url)
    assert.deepStrictEqual(
      serverAfterNightDraft,
      beforeNightUpload,
      "the night-run draft must not change the bound server state before saving"
    )
    state = await pageState(page)
    assert.equal(state.chips.length, 1, "the unsaved night-run draft must not add a chip")
    await click(page, "#save-version-button")
    await waitFor(
      page,
      "night-run saved",
      "document.querySelectorAll('.version-chip').length === 2"
    )
    state = await pageState(page)
    assert.deepStrictEqual(
      state.chips,
      ["暮色 版本 1", "夜跑记录 版本 1"],
      "library chips must list saved versions in library order"
    )
    const serverAfterNightSave = await fetchServerState(server.url)
    assert.deepStrictEqual(serverAfterNightSave, {
      library: {
        widgets: [
          { widget: duskExample, version: 1 },
          { widget: nightRunExample, version: 1 }
        ]
      },
      slots: {
        slots: [
          {
            id: "home-1",
            widgetId: "dusk",
            version: 1,
            family: "medium",
            params: duskExample.defaults,
            revision: 2
          }
        ]
      }
    })

    console.log("smoke: phase 5 — generate a draft through the local model stub without persisting")
    const beforeGenerate = await fetchServerState(server.url)
    await fill(page, "#agent-prompt", "画一张冒烟测试用的日落卡片")
    await click(page, "#generate-button")
    await waitFor(
      page,
      "generated draft ready",
      "document.getElementById('draft-meta').innerText.includes('替身草稿') && document.getElementById('generate-loading').hidden && document.getElementById('preview-image').naturalWidth === 688"
    )
    state = await pageState(page)
    assert.equal(stub.requests.length, 1, "model stub must receive exactly one request")
    assert.ok(stub.requests[0].path.startsWith("/v1/chat/completions"))
    assert.equal(state.chips.length, 2, "generated drafts must not enter the library")
    assert.deepStrictEqual(
      await fetchServerState(server.url),
      beforeGenerate,
      "generation must leave the persisted library and slots untouched"
    )
    await click(page, "#save-version-button")
    await waitFor(
      page,
      "generated version saved",
      "document.querySelectorAll('.version-chip').length === 3"
    )
    const serverAfterGenerateSave = await fetchServerState(server.url)
    assert.deepStrictEqual(serverAfterGenerateSave, {
      library: {
        widgets: [
          { widget: duskExample, version: 1 },
          { widget: nightRunExample, version: 1 },
          { widget: GENERATED_WIDGET, version: 1 }
        ]
      },
      slots: {
        slots: [
          {
            id: "home-1",
            widgetId: "dusk",
            version: 1,
            family: "medium",
            params: duskExample.defaults,
            revision: 2
          }
        ]
      }
    })

    console.log("smoke: phase 6 — standalone preview run against the bound slot")
    await selectChip(page, "暮色 版本 1")
    await waitFor(
      page,
      "dusk v1 reselected",
      "document.getElementById('draft-meta').innerText.includes('版本 1') && document.getElementById('preview-image').naturalWidth === 688"
    )
    state = await pageState(page)
    const previewBefore = stripDataUrl(state.previewSrc)
    const beforePreview = await fetchServerState(server.url)
    await fill(page, ".param-input", "试画新标题")
    await click(page, "#preview-button")
    await waitFor(
      page,
      "standalone preview rerendered",
      `document.getElementById('preview-image').naturalWidth === 688 && document.getElementById('preview-image').src !== ${JSON.stringify(`data:image/png;base64,${previewBefore}`)}`
    )
    state = await pageState(page)
    const previewAfter = stripDataUrl(state.previewSrc)
    assert.notEqual(
      previewAfter,
      previewBefore,
      "the standalone preview must reflect the edited parameter"
    )
    assert.deepStrictEqual(
      await fetchServerState(server.url),
      beforePreview,
      "previewing must leave the persisted library and slots untouched"
    )

    console.log("smoke: phase 7 — switch the bound slot and compare snapshot bytes")
    await selectChip(page, "夜跑记录 版本 1")
    await waitFor(
      page,
      "night-run reselected",
      "document.getElementById('draft-meta').innerText.includes('夜跑记录') && document.getElementById('preview-image').naturalWidth === 688"
    )
    state = await pageState(page)
    const nightPreviewPng = stripDataUrl(state.previewSrc)
    await click(page, "#apply-slot-button")
    await waitFor(
      page,
      "slot switched",
      "document.querySelector('.slot-item').innerText.includes('夜跑记录')"
    )
    const serverAfterSwitch = await fetchServerState(server.url)
    assert.deepStrictEqual(serverAfterSwitch, {
      library: {
        widgets: [
          { widget: duskExample, version: 1 },
          { widget: nightRunExample, version: 1 },
          { widget: GENERATED_WIDGET, version: 1 }
        ]
      },
      slots: {
        slots: [
          {
            id: "home-1",
            widgetId: "night-run",
            version: 1,
            family: "medium",
            params: nightRunExample.defaults,
            revision: 3
          }
        ]
      }
    })
    const snapshotPng = await fetchSnapshot(server.url, "home-1", "medium")
    assert.match(snapshotPng, /^iVBORw0KGgo/)
    assert.equal(
      snapshotPng,
      nightPreviewPng,
      "device snapshot must match the workbench preview after the slot switch"
    )
    state = await pageState(page)
    assert.ok(state.slotText.includes("版本 1") && state.slotText.includes("中号"))

    await page.screenshot(path.join(screensDir, "desktop.png"))

    console.log("smoke: phase 8 — refresh keeps page and server state consistent")
    const beforeRefresh = await pageState(page)
    await click(page, "#refresh-button")
    await waitFor(
      page,
      "refresh settled",
      "document.getElementById('workspace-loading').hidden && document.querySelectorAll('.version-chip').length === 3"
    )
    state = await pageState(page)
    assert.deepStrictEqual(state.chips, beforeRefresh.chips)
    assert.equal(state.slotText, beforeRefresh.slotText)
    assert.equal(state.previewSrc, beforeRefresh.previewSrc)
    assert.equal(state.draft, beforeRefresh.draft)
    assert.deepStrictEqual(
      await fetchServerState(server.url),
      serverAfterSwitch,
      "refresh must not change the persisted library or slots"
    )

    console.log("smoke: phase 9 — desktop and 320px layouts without horizontal overflow")
    assert.equal(state.overflow, 0, "desktop workspace must not overflow horizontally")
    await click(page, "#library-view-toggle")
    await waitFor(
      page,
      "desktop radial view open",
      "!document.getElementById('radial-stage').hidden && document.querySelectorAll('.radial-card').length > 1"
    )
    const radialState = await pageState(page)
    assert.ok(radialState.radialCards > 1)
    assert.equal(radialState.overflow, 0, "desktop radial view must not overflow horizontally")
    await click(page, "#library-view-toggle")
    await waitFor(
      page,
      "desktop radial view closed",
      "document.getElementById('radial-stage').hidden"
    )

    await page.setViewport(320, 844)
    await waitFor(page, "mobile layout applied", "window.innerWidth === 320")
    const mobileList = await pageState(page)
    assert.equal(mobileList.overflow, 0, "320px list view must not overflow horizontally")
    assert.ok(
      await page.evaluate(
        "document.getElementById('library-view-toggle').getBoundingClientRect().right <= window.innerWidth"
      )
    )
    await page.screenshot(path.join(screensDir, "mobile-list.png"))

    await click(page, "#library-view-toggle")
    await waitFor(
      page,
      "mobile radial view open",
      "!document.getElementById('radial-stage').hidden && document.querySelectorAll('.radial-card').length > 1"
    )
    const mobileRadial = await pageState(page)
    assert.equal(mobileRadial.overflow, 0, "320px radial view must not overflow horizontally")
    await page.screenshot(path.join(screensDir, "mobile-radial.png"))

    await click(page, "#library-view-toggle")
    await waitFor(page, "back to list on mobile", "document.getElementById('radial-stage').hidden")
    assert.equal((await pageState(page)).overflow, 0)
    assert.equal(page.pageErrors.length, 0, "the walkthrough must not throw page errors")

    console.log(
      "smoke: phase 10 — editor size switching covers extraLarge and disables it for legacy packs"
    )
    await page.setViewport(1280, 900)
    await waitFor(page, "desktop restored", "window.innerWidth === 1280")
    const uploadWideOnly = {
      protocol: 1,
      id: "smoke-wide-only",
      name: "冒烟横幅",
      views: {
        extraLarge:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 712 360"><rect width="712" height="360" fill="#1b2440"/><text x="28" y="70" font-family="sans-serif" font-size="44" font-weight="700" fill="#f4f7ff">{{title}}</text></svg>'
      },
      defaults: { title: "横向横幅" }
    }
    const beforeWideUpload = await fetchServerState(server.url)
    const wideJson = JSON.stringify(uploadWideOnly, null, 2)
    await uploadFile(page, "#upload-input", "smoke-wide-only.json", wideJson)
    await waitFor(
      page,
      "wide-only draft preview",
      "document.getElementById('draft-meta').innerText.includes('冒烟横幅') && document.getElementById('preview-image').naturalWidth === 1424"
    )
    assert.deepStrictEqual(
      await fetchServerState(server.url),
      beforeWideUpload,
      "the wide-only draft must not be persisted before saving"
    )
    state = await pageState(page)
    assert.equal(state.previewWidth, 1424)
    assert.equal(state.previewHeight, 720)
    assert.ok(state.familyButtons.extraLarge, "the 特大号 segment must exist")
    assert.equal(state.familyButtons.extraLarge.pressed, true)
    assert.equal(
      state.familyButtons.small.disabled,
      true,
      "legacy sizes must stay disabled for extraLarge-only packs"
    )
    assert.equal(state.familyButtons.large.disabled, true)
    await click(page, "#save-version-button")
    await waitFor(
      page,
      "wide-only saved",
      "document.querySelectorAll('.version-chip').length === 4"
    )
    const serverAfterWideSave = await fetchServerState(server.url)
    assert.equal(serverAfterWideSave.library.widgets.at(-1).widget.id, "smoke-wide-only")

    const widePreviewPng = stripDataUrl((await pageState(page)).previewSrc)
    await fill(page, "#slot-input", "wide-screen")
    await click(page, "#create-slot-button")
    await waitFor(
      page,
      "wide slot created",
      "[...document.querySelectorAll('.slot-item')].some((item) => item.innerText.includes('wide-screen') && item.innerText.includes('特大号'))"
    )
    await click(page, "#apply-slot-button")
    await waitFor(
      page,
      "wide slot applied",
      `document.getElementById('slot-notice').textContent.includes(${JSON.stringify(SLOT_NOTICE)})`
    )
    const wideSnapshotPng = await fetchSnapshot(server.url, "wide-screen", "extraLarge")
    assert.match(wideSnapshotPng, /^iVBORw0KGgo/)
    assert.equal(
      wideSnapshotPng,
      widePreviewPng,
      "extraLarge device snapshot must match the workbench preview bytes"
    )
    const serverWideState = await fetchServerState(server.url)
    const wideSlot = serverWideState.slots.slots.find((slot) => slot.id === "wide-screen")
    assert.equal(wideSlot.family, "extraLarge")
    assert.equal(wideSlot.revision, 2)
    assert.deepEqual(wideSlot.params, uploadWideOnly.defaults)

    await selectChip(page, "暮色 版本 1")
    await waitFor(
      page,
      "dusk reselected with four sizes",
      "[...document.querySelectorAll('.segment')].filter((button) => !button.disabled).length === 4"
    )
    await clickSegment(page, "extraLarge")
    await waitFor(
      page,
      "extraLarge preview shown",
      "document.getElementById('preview-image').naturalWidth === 1424"
    )
    state = await pageState(page)
    assert.equal(state.familyButtons.extraLarge.pressed, true)
    assert.equal(state.overflow, 0, "the extraLarge editor preview must fit the desktop layout")
    await fill(page, ".param-input", "SMOKE XL 42")
    await click(page, "#preview-button")
    await waitFor(
      page,
      "extraLarge preview rerendered",
      "document.getElementById('preview-image').naturalWidth === 1424"
    )
    const duskExtraLargePng = stripDataUrl((await pageState(page)).previewSrc)
    const directExtraLarge = await fetch(`${server.url}/api/v1/preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.admin}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        widget: duskExample,
        family: "extraLarge",
        params: { title: "SMOKE XL 42" }
      })
    })
    assert.equal(directExtraLarge.status, 200)
    assert.equal(
      (await directExtraLarge.json()).image,
      duskExtraLargePng,
      "the extraLarge studio preview must match a direct HTTP preview byte for byte"
    )
    await page.screenshot(path.join(screensDir, "desktop-extra-large.png"))

    console.log(
      "smoke: phase 11 — the legacy three-size pack keeps the fourth size disabled and 320px editor stays usable"
    )
    await selectChip(page, "冒烟横幅 版本 1")
    await waitFor(
      page,
      "wide-only reselected",
      "document.getElementById('preview-image').naturalWidth === 1424"
    )
    await selectChip(page, "暮色 版本 1")
    await waitFor(
      page,
      "dusk reselected keeps extraLarge view",
      "document.getElementById('preview-image').naturalWidth === 1424"
    )
    await clickSegment(page, "medium")
    await waitFor(
      page,
      "dusk medium preview shown",
      "document.getElementById('preview-image').naturalWidth === 688"
    )
    const duskSegmentStates = await page.evaluate(
      "[...document.querySelectorAll('.segment')].map((b) => ({ family: b.dataset.family, disabled: b.disabled }))"
    )
    assert.deepEqual(
      duskSegmentStates.filter((segment) => segment.disabled),
      [],
      "the four-view pack must keep every size enabled"
    )
    await page.setViewport(320, 844)
    await waitFor(page, "mobile editor layout", "window.innerWidth === 320")
    const editorMobile = await pageState(page)
    assert.ok(
      editorMobile.overflow <= 0,
      `320px editor must not overflow horizontally (scrollWidth delta ${editorMobile.overflow})`
    )
    assert.equal(editorMobile.familyButtons.medium.pressed, true)
    assert.equal(editorMobile.familyButtons.extraLarge.disabled, false)
    const segments = await page.evaluate(
      "[...document.querySelectorAll('.segment')].map((button) => ({ family: button.dataset.family, right: button.getBoundingClientRect().right, disabled: button.disabled }))"
    )
    for (const segment of segments) {
      assert.ok(
        segment.right <= 320,
        `segment ${segment.family} must stay inside the 320px viewport (right=${segment.right})`
      )
    }
    const legacyPack = {
      protocol: 1,
      id: "smoke-legacy-pack",
      name: "冒烟旧包",
      views: {
        small:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#234"/></svg>',
        medium:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><rect width="344" height="160" fill="#345"/></svg>',
        large:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 360"><rect width="344" height="360" fill="#456"/></svg>'
      },
      defaults: { title: "旧三尺寸" }
    }
    await uploadFile(page, "#upload-input", "smoke-legacy-pack.json", JSON.stringify(legacyPack))
    await waitFor(
      page,
      "legacy pack draft preview",
      "document.getElementById('draft-meta').innerText.includes('冒烟旧包')"
    )
    const legacySegments = await page.evaluate(
      "[...document.querySelectorAll('.segment')].map((b) => ({ family: b.dataset.family, disabled: b.disabled }))"
    )
    const extraLargeSegment = legacySegments.find((segment) => segment.family === "extraLarge")
    assert.ok(extraLargeSegment, "the 特大号 segment must exist for legacy packs")
    assert.equal(
      extraLargeSegment.disabled,
      true,
      "the 特大号 segment must stay disabled for a legacy three-size pack"
    )
    await page.screenshot(path.join(screensDir, "mobile-editor-sizes.png"))

    console.log("smoke: passed — server, stub and browser will be cleaned up")
  } finally {
    let cleanupError = null
    try {
      page?.close()
      if (browser) {
        browser.kill()
        await new Promise((resolve) => {
          browser.once("exit", resolve)
          setTimeout(resolve, 5000).unref?.()
        })
      }
      if (server) await server.close()
      if (stub) await closeHttpServer(stub.server)
      fs.rmSync(runDir, { recursive: true, force: true, maxBusyTries: 10 })
    } catch (error) {
      cleanupError = error
    }
    if (cleanupError) {
      console.error(
        "smoke: cleanup failed",
        cleanupError instanceof Error ? cleanupError.message : cleanupError
      )
      if (!process.exitCode) process.exitCode = 1
    }
  }
}

const isMain =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isMain) {
  main()
    .then(() => {
      console.log(`smoke: screenshots in ${screensDir}`)
      console.log("smoke: browser walkthrough passed")
    })
    .catch((error) => {
      console.error("smoke: failed", error instanceof Error ? error.stack : error)
      process.exitCode = 1
    })
}
