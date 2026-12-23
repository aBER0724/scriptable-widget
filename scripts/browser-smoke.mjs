import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import http from "node:http"
import net from "node:net"
import fs from "node:fs"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { startServer } from "../server/index.mjs"

const root = path.resolve(import.meta.dirname, "..")
const examplesDir = path.join(root, "examples")
const screensDir = path.join(root, ".tmp", "browser-smoke-screens")
const runDir = path.join(root, ".tmp", `browser-smoke-${randomBytes(4).toString("hex")}`)
const dataDir = path.join(runDir, "data")
const profileDir = path.join(runDir, "chromium-profile")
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
  if (fromPath !== "" && fs.existsSync(fromPath)) return fromPath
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
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
  child.stderr.on("data", () => {})
  return child
}

class CdpPage {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.events = new Map()
    this.pageErrors = []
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
        if (message.error) entry.reject(message.error)
        else entry.resolve(message.result)
        return
      }
      if (message.method === "Runtime.exceptionThrown") {
        this.pageErrors.push(message.params?.exceptionDetails?.text ?? "page exception")
      }
      const handlers = this.events.get(message.method)
      if (handlers) for (const handler of handlers) handler(message.params)
    })
    return Promise.all([this.send("Page.enable"), this.send("Runtime.enable")])
  }

  send(method, params = {}) {
    const id = this.nextId++
    const payload = JSON.stringify({ id, method, params })
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve,
        reject: (error) => reject(new Error(`CDP ${method} failed: ${error.message}`)),
        value: null
      })
      this.ws.send(payload)
    })
  }

  once(method) {
    return new Promise((resolve) => {
      const handlers = this.events.get(method) ?? []
      this.events.set(method, [...handlers, resolve])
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
    await waitFor(
      this,
      `document ready for ${url}`,
      async () => {
        const ready = await this.evaluate(
          "JSON.stringify({ href: location.href, ready: document.readyState })"
        )
        const parsed = JSON.parse(ready)
        const normalized = url.endsWith("/") ? url : `${url}/`
        return parsed.href === normalized && parsed.ready === "complete" ? true : parsed
      },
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

async function waitFor(page, label, probe, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  let lastValue = null
  while (Date.now() < deadline) {
    try {
      lastValue = await probe()
      if (lastValue === true) return
    } catch (error) {
      lastValue = error
    }
    await sleep(250)
  }
  throw new Error(
    `timed out waiting for ${label} (last: ${lastValue instanceof Error ? lastValue.message : JSON.stringify(lastValue)})`
  )
}
async function pageState(page) {
  return JSON.parse(
    await page.evaluate(`(() => {
    const image = document.getElementById("preview-image")
    const slot = document.querySelector(".slot-item")
    return JSON.stringify({
      workspaceHidden: document.getElementById("workspace").hidden,
      emptyHidden: document.getElementById("library-empty").hidden,
      emptyText: document.getElementById("library-empty").textContent.trim(),
      chips: [...document.querySelectorAll(".version-chip")].map((chip) => chip.getAttribute("aria-label")),
      draft: document.getElementById("draft-meta").innerText.replace(/\\n/g, " | "),
      previewSrc: image.src,
      previewWidth: image.naturalWidth,
      previewHeight: image.naturalHeight,
      slotText: slot ? slot.innerText.replace(/\\n/g, " | ") : null,
      slotNotice: document.getElementById("slot-notice").textContent.trim(),
      radialHidden: document.getElementById("radial-stage").hidden,
      radialCards: document.querySelectorAll(".radial-card").length,
      generatingHidden: document.getElementById("generate-loading").hidden,
      loadingHidden: document.getElementById("workspace-loading").hidden,
      overflow: document.documentElement.scrollWidth - window.innerWidth
    })
  })()`)
  )
}

const click = (page, selector) =>
  page.evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)})
    target.click()
  })()`)

const fill = (page, selector, value) =>
  page.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    field.value = ${JSON.stringify(value)}
    field.dispatchEvent(new Event("input", { bubbles: true }))
  })()`)

const uploadFile = (page, selector, fileName, content) =>
  page.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    const file = new File([${JSON.stringify(content)}], ${JSON.stringify(fileName)}, {
      type: "application/json"
    })
    const transfer = new DataTransfer()
    transfer.items.add(file)
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
  })()`)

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

function stripDataUrl(src) {
  assert.match(src, /^data:image\/png;base64,/, "workbench preview must be a base64 PNG")
  return src.slice("data:image/png;base64,".length)
}

async function main() {
  fs.rmSync(screensDir, { recursive: true, force: true })
  fs.mkdirSync(screensDir, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })

  const stub = await startModelStub()
  const debugPort = await reserveFreePort()
  const browser = launchChromium(debugPort)
  let server = null
  let page = null
  try {
    const devtools = `http://127.0.0.1:${debugPort}/json/version`
    let version = null
    for (let attempt = 0; attempt < 40 && !version; attempt += 1) {
      try {
        version = await fetch(devtools).then((response) => response.json())
      } catch {
        await sleep(250)
      }
    }
    assert.ok(version, "Chromium remote debugging endpoint must respond")
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) =>
      response.json()
    )
    const pageTarget = targets.find((target) => target.type === "page")
    assert.ok(pageTarget, "a page target must be available")
    page = new CdpPage(pageTarget.webSocketDebuggerUrl)
    await page.connect()
    await page.start()
    console.log(`smoke: chromium ${version.Browser} on 127.0.0.1:${debugPort}`)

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
    await waitFor(page, "auth view", async () =>
      page.evaluate("!document.getElementById('auth-view').hidden")
    )

    console.log("smoke: phase 1 — empty library")
    await fill(page, "#token-input", tokens.admin)
    await click(page, "#connect-button")
    await waitFor(page, "workspace after connect", async () => {
      const state = await pageState(page)
      return state.workspaceHidden === false && state.emptyHidden === false
    })
    let state = await pageState(page)
    assert.equal(state.chips.length, 0, "library must start empty")
    assert.ok(state.emptyText.includes("还没有作品。上传作品包，或让 Agent 生成草稿。"))
    assert.equal(state.overflow, 0, "desktop empty library must not overflow horizontally")

    console.log("smoke: phase 2 — upload dusk and night-run, save versions")
    await uploadFile(
      page,
      "#upload-input",
      "dusk.json",
      fs.readFileSync(path.join(examplesDir, "dusk.json"), "utf8")
    )
    await waitFor(page, "dusk draft preview", async () => {
      const current = await pageState(page)
      return current.draft.includes("暮色") && current.previewWidth === 688
    })
    state = await pageState(page)
    assert.equal(state.chips.length, 0, "uploads must stay local drafts before saving")
    await click(page, "#save-version-button")
    await waitFor(page, "dusk saved", async () => (await pageState(page)).chips.length === 1)

    await uploadFile(
      page,
      "#upload-input",
      "night-run.json",
      fs.readFileSync(path.join(examplesDir, "night-run.json"), "utf8")
    )
    await waitFor(page, "night-run draft preview", async () =>
      (await pageState(page)).draft.includes("夜跑记录")
    )
    await click(page, "#save-version-button")
    await waitFor(page, "night-run saved", async () => (await pageState(page)).chips.length === 2)
    state = await pageState(page)
    assert.deepEqual(
      state.chips,
      ["暮色 版本 1", "夜跑记录 版本 1"],
      "library chips must list saved versions in library order"
    )

    console.log("smoke: phase 3 — generate a draft through the local model stub")
    await fill(page, "#agent-prompt", "画一张冒烟测试用的日落卡片")
    await click(page, "#generate-button")
    await waitFor(page, "generated draft", async () =>
      (await pageState(page)).draft.includes("替身草稿")
    )
    await waitFor(page, "generation spinner gone", async () => {
      const current = await pageState(page)
      return current.generatingHidden === true
    })
    state = await pageState(page)
    assert.equal(stub.requests.length, 1, "model stub must receive exactly one request")
    assert.ok(stub.requests[0].path.startsWith("/v1/chat/completions"))
    assert.equal(state.chips.length, 2, "generated drafts must not enter the library")
    assert.equal(state.previewWidth, 688, "generated draft preview must render medium PNG")
    await click(page, "#save-version-button")
    await waitFor(page, "generated version saved", async () => {
      const current = await pageState(page)
      return current.chips.length === 3
    })

    console.log(
      "smoke: phase 4 — create slot, apply dusk, switch to night-run and compare snapshot"
    )
    await page.evaluate(
      `[...document.querySelectorAll(".version-chip")]
        .find((chip) => chip.getAttribute("aria-label") === "暮色 版本 1")
        .click()`
    )
    await waitFor(page, "dusk v1 selected", async () =>
      (await pageState(page)).draft.includes("暮色 | dusk | 版本 1")
    )
    await fill(page, "#slot-input", "home-1")
    await click(page, "#create-slot-button")
    await waitFor(page, "slot created", async () => (await pageState(page)).slotText !== null)
    await click(page, "#apply-slot-button")
    await waitFor(page, "slot apply notice", async () =>
      (await pageState(page)).slotNotice.includes("槽位已保存，等待手机同步。也可点按小组件同步。")
    )
    state = await pageState(page)
    const duskPreviewPng = stripDataUrl(state.previewSrc)

    await page.evaluate(
      `[...document.querySelectorAll(".version-chip")]
        .find((chip) => chip.getAttribute("aria-label") === "夜跑记录 版本 1")
        .click()`
    )
    await waitFor(page, "night-run selected", async () =>
      (await pageState(page)).draft.includes("夜跑记录 | night-run | 版本 1")
    )
    const nightState = await pageState(page)
    const nightPreviewPng = stripDataUrl(nightState.previewSrc)
    assert.notEqual(nightPreviewPng, duskPreviewPng, "different widgets must render different PNGs")
    await click(page, "#apply-slot-button")
    await waitFor(page, "slot switched", async () =>
      (await pageState(page)).slotText.includes("夜跑记录")
    )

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

    console.log("smoke: phase 5 — refresh keeps library, slot and preview consistent")
    const beforeRefresh = await pageState(page)
    await click(page, "#refresh-button")
    await waitFor(page, "refresh settled", async () => {
      const current = await pageState(page)
      return current.loadingHidden === true && current.chips.length === 3
    })
    state = await pageState(page)
    assert.deepEqual(state.chips, beforeRefresh.chips)
    assert.equal(state.slotText, beforeRefresh.slotText)
    assert.equal(state.previewSrc, beforeRefresh.previewSrc)
    assert.equal(state.draft, beforeRefresh.draft)

    console.log("smoke: phase 6 — desktop and 320px layouts without horizontal overflow")
    assert.equal(state.overflow, 0, "desktop workspace must not overflow horizontally")
    await click(page, "#library-view-toggle")
    await waitFor(
      page,
      "radial view open",
      async () => (await pageState(page)).radialHidden === false
    )
    const radialState = await pageState(page)
    assert.ok(radialState.radialCards > 1)
    assert.equal(radialState.overflow, 0, "desktop radial view must not overflow horizontally")
    await click(page, "#library-view-toggle")
    await waitFor(page, "desktop radial view closed", async () => {
      const current = await pageState(page)
      return current.radialHidden === true
    })

    await page.setViewport(320, 844)
    await waitFor(page, "mobile layout applied", async () => {
      const width = await page.evaluate("window.innerWidth")
      return width === 320
    })
    const mobileList = await pageState(page)
    assert.equal(mobileList.overflow, 0, "320px list view must not overflow horizontally")
    assert.ok(
      await page.evaluate(
        "document.getElementById('library-view-toggle').getBoundingClientRect().right <= window.innerWidth"
      )
    )
    await page.screenshot(path.join(screensDir, "mobile-list.png"))

    await click(page, "#library-view-toggle")
    await waitFor(page, "mobile radial view open", async () => {
      const current = await pageState(page)
      return current.radialHidden === false && current.radialCards > 1
    })
    const mobileRadial = await pageState(page)
    assert.equal(mobileRadial.overflow, 0, "320px radial view must not overflow horizontally")
    await page.screenshot(path.join(screensDir, "mobile-radial.png"))

    await click(page, "#library-view-toggle")
    await waitFor(page, "back to list on mobile", async () => (await pageState(page)).radialHidden)
    assert.equal((await pageState(page)).overflow, 0)
    assert.equal(page.pageErrors.length, 0, "the walkthrough must not throw page errors")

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
      await closeHttpServer(stub.server)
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

main()
  .then(() => {
    console.log(`smoke: screenshots in ${screensDir}`)
    console.log("smoke: browser walkthrough passed")
  })
  .catch((error) => {
    console.error("smoke: failed", error instanceof Error ? error.stack : error)
    process.exitCode = 1
  })
