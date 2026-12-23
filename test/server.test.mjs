import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import { readFileSync } from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import http from "node:http"
import { createStore } from "../server/store.mjs"
import { createGenerator } from "../server/generate.mjs"
import { createHttpServer, MAX_BODY_BYTES } from "../server/http.mjs"
import { closeServer, startServer } from "../server/index.mjs"
import { renderWidget, validateWidget } from "../protocol/index.mjs"

const DUSK = JSON.parse(readFileSync(new URL("../examples/dusk.json", import.meta.url), "utf8"))
const TOKENS = {
  admin: "test-admin-token",
  agent: "test-agent-token",
  device: "test-device-token"
}
const BASE_ENV = {
  ADMIN_TOKEN: TOKENS.admin,
  AGENT_TOKEN: TOKENS.agent,
  DEVICE_TOKEN: TOKENS.device
}
const PACKAGE_JSON = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const ROOT_DIR = path.resolve(import.meta.dirname, "..")
const SERVER_ENTRY = path.join(ROOT_DIR, "server", "index.mjs")
const SIGTERM_RELAY = new URL("./helpers/sigterm-relay.mjs", import.meta.url).href

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function makeWidget(id = "dusk", overrides = {}) {
  const widget = clone(DUSK)
  widget.id = id
  return { ...widget, ...overrides }
}

async function makeDataDir(t) {
  const tempRoot = path.join(ROOT_DIR, ".tmp")
  await fs.mkdir(tempRoot, { recursive: true })
  const dataDir = await fs.mkdtemp(path.join(tempRoot, "server-test-"))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  return dataDir
}

async function createRealServer(
  t,
  { env = {}, generator, start = {}, store: injectedStore, logger } = {}
) {
  const dataDir = await makeDataDir(t)
  const store =
    injectedStore ??
    createStore({
      dataDir,
      validateWidget,
      renderWidget
    })
  const realGenerator = generator ?? createGenerator({ env: {} })
  const instance = await startServer({
    env: { ...BASE_ENV, ...env },
    store,
    generator: realGenerator,
    dataDir,
    port: 0,
    logger,
    ...start
  })
  t.after(() => closeServer(instance))
  return { instance, store, dataDir, generator: realGenerator, baseUrl: instance.url }
}

async function request(baseUrl, pathname, { method = "GET", token, body, headers = {} } = {}) {
  const requestHeaders = { ...headers }
  if (token !== undefined) requestHeaders.Authorization = `Bearer ${token}`
  let payload
  if (body !== undefined) {
    if (!Object.keys(requestHeaders).some((key) => key.toLowerCase() === "content-type")) {
      requestHeaders["Content-Type"] = "application/json"
    }
    payload = typeof body === "string" ? body : JSON.stringify(body)
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: requestHeaders,
    body: payload
  })
  const text = await response.text()
  let json
  try {
    json = text === "" ? null : JSON.parse(text)
  } catch {
    json = undefined
  }
  return { status: response.status, headers: response.headers, text, json }
}

async function expectError(promise, status, code) {
  const response = await promise
  assert.equal(response.status, status)
  assert.deepEqual(Object.keys(response.json), ["error"])
  assert.equal(typeof response.json.error.code, "string")
  assert.equal(typeof response.json.error.message, "string")
  assert.ok(response.json.error.message.length > 0)
  if (code !== undefined) assert.equal(response.json.error.code, code)
  assert.deepEqual(Object.keys(response.json.error).sort(), ["code", "message"])
  if (status === 401) assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer$/i)
  return response
}

function pngDimensions(base64) {
  assert.match(base64, /^iVBORw0KGgo/)
  const bytes = Buffer.from(base64, "base64")
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function rawChunkedRequest(baseUrl, pathname, token, chunks) {
  const url = new URL(pathname, baseUrl)
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Transfer-Encoding": "chunked"
        }
      },
      (res) => {
        const parts = []
        res.on("data", (chunk) => parts.push(chunk))
        res.on("end", () => {
          const text = Buffer.concat(parts).toString("utf8")
          resolve({ status: res.statusCode, text, json: JSON.parse(text) })
        })
      }
    )
    req.on("error", reject)
    for (const chunk of chunks) req.write(chunk)
    req.end()
  })
}

test("startServer validates env config and binds loopback by default", async (t) => {
  assert.equal(PACKAGE_JSON.scripts.start, "node server/index.mjs")
  await assert.rejects(
    startServer({ env: { AGENT_TOKEN: TOKENS.agent, DEVICE_TOKEN: TOKENS.device } }),
    /ADMIN_TOKEN/
  )
  await assert.rejects(startServer({ env: { ...BASE_ENV, AGENT_TOKEN: TOKENS.admin } }), /distinct/)
  await assert.rejects(startServer({ env: { ...BASE_ENV, DEVICE_TOKEN: " " } }), /DEVICE_TOKEN/)
  await assert.rejects(
    startServer({ env: { ...BASE_ENV, PORT: "abc" }, tokens: TOKENS, store: {}, generator: {} }),
    /PORT/
  )
  assert.throws(
    () => createHttpServer({ store: {}, generator: {}, tokens: TOKENS }),
    /store|generator/i
  )

  const dataDir = await makeDataDir(t)
  const store = createStore({ dataDir, validateWidget, renderWidget })
  const instance = await startServer({
    env: { ...BASE_ENV, PORT: "0" },
    store,
    generator: createGenerator({ env: {} }),
    dataDir
  })
  t.after(() => closeServer(instance))
  assert.equal(instance.host, "127.0.0.1")
  assert.ok(instance.port > 0)
  assert.equal(instance.url, `http://127.0.0.1:${instance.port}`)
  assert.equal(instance.server.address().address, "127.0.0.1")
  const stopped = await closeServer(instance)
  assert.equal(stopped, undefined)
  assert.equal(instance.server.listening, false)
})

test("static web root serves web assets and rejects traversal and non-GET methods", async (t) => {
  const { baseUrl } = await createRealServer(t)
  const index = await request(baseUrl, "/")
  assert.equal(index.status, 200)
  assert.match(index.headers.get("content-type"), /^text\/html/)
  assert.match(index.text, /<title>Agent Widget<\/title>/)
  const script = await request(baseUrl, "/app.js")
  assert.equal(script.status, 200)
  assert.match(script.headers.get("content-type"), /^text\/javascript/)
  assert.match(script.text, /createStudio/)
  const api = await request(baseUrl, "/api.js")
  assert.equal(api.status, 200)
  assert.match(api.text, /createApi/)
  const css = await request(baseUrl, "/styles.css")
  assert.equal(css.status, 200)
  assert.match(css.headers.get("content-type"), /^text\/css/)
  assert.equal((await request(baseUrl, "/styles-tail.css")).status, 200)
  const head = await request(baseUrl, "/", { method: "HEAD" })
  assert.equal(head.status, 200)
  assert.equal(head.text, "")
  assert.ok(Number(head.headers.get("content-length")) > 0)
  await expectError(request(baseUrl, "/missing.js"), 404, "NOT_FOUND")
  await expectError(request(baseUrl, "/%2e%2e/server/store.mjs"), 404, "NOT_FOUND")
  const traversal = await request(baseUrl, "/..%2fserver%2fstore.mjs")
  assert.ok(traversal.status === 400 || traversal.status === 404)
  assert.doesNotMatch(traversal.text, /createStore/)
  const badMethod = await expectError(
    request(baseUrl, "/", { method: "POST", token: TOKENS.admin }),
    405,
    "METHOD_NOT_ALLOWED"
  )
  assert.match(badMethod.headers.get("allow"), /GET/)
})

test("API routes enforce exact methods and query restrictions", async (t) => {
  const { baseUrl } = await createRealServer(t)
  const methodCases = [
    ["GET", "/api/v1/preview", "POST"],
    ["PUT", "/api/v1/widgets", "GET, POST"],
    ["GET", "/api/v1/slots/home-1", "PUT"],
    ["POST", "/api/v1/slots/home-1/snapshot", "GET"],
    ["GET", "/api/v1/generate", "POST"],
    ["DELETE", "/api/v1/widgets", "GET, POST"]
  ]
  for (const [method, pathname, allow] of methodCases) {
    const response = await expectError(
      request(baseUrl, pathname, { method, token: TOKENS.admin }),
      405,
      "METHOD_NOT_ALLOWED"
    )
    assert.ok(
      response.headers
        .get("allow")
        .split(",")
        .map((value) => value.trim())
        .includes(allow.split(",")[0].trim())
    )
  }
  await expectError(request(baseUrl, "/api/v1/nope", { token: TOKENS.admin }), 404, "NOT_FOUND")
  await expectError(
    request(baseUrl, "/api/v1/nope", { method: "POST", token: TOKENS.admin, body: {} }),
    404,
    "NOT_FOUND"
  )
  await expectError(request(baseUrl, "/api/unknown", { token: TOKENS.admin }), 404, "NOT_FOUND")
  for (const pathname of [
    "/api/v1/widgets?x=1",
    "/api/v1/slots?family=small",
    "/api/v1/slots/home-1/snapshot?family=medium&extra=1",
    "/api/v1/slots/home-1/snapshot?family=small&family=large"
  ]) {
    await expectError(request(baseUrl, pathname, { token: TOKENS.admin }), 400, "INVALID_QUERY")
  }
  await expectError(
    request(baseUrl, "/api/v1/preview?x=1", { method: "POST", token: TOKENS.admin, body: {} }),
    400,
    "INVALID_QUERY"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1/snapshot?family=medium", { token: TOKENS.admin }),
    404,
    "SLOT_NOT_FOUND"
  )
})

test("Bearer auth and role permissions enforce minimal privileges", async (t) => {
  const { baseUrl } = await createRealServer(t)
  await expectError(request(baseUrl, "/api/v1/widgets"), 401, "UNAUTHORIZED")
  await expectError(
    request(baseUrl, "/api/v1/widgets", { headers: { Authorization: "Basic abc" } }),
    401,
    "UNAUTHORIZED"
  )
  await expectError(
    request(baseUrl, "/api/v1/widgets", { token: "not-a-token" }),
    401,
    "UNAUTHORIZED"
  )
  await expectError(
    request(baseUrl, "/api/v1/widgets", { headers: { Authorization: "Bearer" } }),
    401,
    "UNAUTHORIZED"
  )

  const matrix = [
    {
      name: "preview",
      method: "POST",
      path: "/api/v1/preview",
      body: {},
      admin: [422, "INVALID_WIDGET"],
      agent: [422, "INVALID_WIDGET"],
      device: [403, "FORBIDDEN"]
    },
    {
      name: "widgets upload",
      method: "POST",
      path: "/api/v1/widgets",
      body: {},
      admin: [422, "INVALID_WIDGET"],
      agent: [422, "INVALID_WIDGET"],
      device: [403, "FORBIDDEN"]
    },
    {
      name: "widgets list",
      method: "GET",
      path: "/api/v1/widgets",
      admin: [200],
      agent: [403, "FORBIDDEN"],
      device: [403, "FORBIDDEN"]
    },
    {
      name: "slots list",
      method: "GET",
      path: "/api/v1/slots",
      admin: [200],
      agent: [403, "FORBIDDEN"],
      device: [403, "FORBIDDEN"]
    },
    {
      name: "slot put",
      method: "PUT",
      path: "/api/v1/slots/slot-1",
      body: {},
      admin: [422, "INVALID_SLOT"],
      agent: [403, "FORBIDDEN"],
      device: [403, "FORBIDDEN"]
    },
    {
      name: "snapshot",
      method: "GET",
      path: "/api/v1/slots/slot-1/snapshot?family=medium",
      admin: [404, "SLOT_NOT_FOUND"],
      agent: [403, "FORBIDDEN"],
      device: [404, "SLOT_NOT_FOUND"]
    },
    {
      name: "generate",
      method: "POST",
      path: "/api/v1/generate",
      body: { prompt: "draw" },
      admin: [503, "MODEL_UNAVAILABLE"],
      agent: [403, "FORBIDDEN"],
      device: [403, "FORBIDDEN"]
    }
  ]

  for (const entry of matrix) {
    for (const role of ["admin", "agent", "device"]) {
      const response = await request(baseUrl, entry.path, {
        method: entry.method,
        token: TOKENS[role],
        body: entry.body
      })
      assert.equal(response.status, entry[role][0], `${entry.name} ${role} status`)
      if (entry[role][1]) assert.equal(response.json.error.code, entry[role][1])
      for (const secret of Object.values(TOKENS)) {
        assert.equal(response.text.includes(secret), false)
      }
    }
    await expectError(
      request(baseUrl, entry.path, { method: entry.method, body: entry.body }),
      401,
      "UNAUTHORIZED"
    )
  }
})

test("widget upload, history and preview use the real store and protocol renderer", async (t) => {
  const { baseUrl } = await createRealServer(t)
  assert.deepEqual((await request(baseUrl, "/api/v1/widgets", { token: TOKENS.admin })).json, {
    widgets: []
  })
  assert.deepEqual((await request(baseUrl, "/api/v1/slots", { token: TOKENS.admin })).json, {
    slots: []
  })

  const first = await request(baseUrl, "/api/v1/widgets", {
    method: "POST",
    token: TOKENS.admin,
    body: DUSK
  })
  assert.equal(first.status, 200)
  assert.deepEqual(first.json, { widget: DUSK, version: 1 })

  const secondWidget = makeWidget("dusk", { name: "暮色 v2" })
  const second = await request(baseUrl, "/api/v1/widgets", {
    method: "POST",
    token: TOKENS.agent,
    body: secondWidget
  })
  assert.equal(second.status, 200)
  assert.deepEqual(second.json, { widget: secondWidget, version: 2 })

  const listed = await request(baseUrl, "/api/v1/widgets", { token: TOKENS.admin })
  assert.equal(listed.status, 200)
  assert.deepEqual(
    listed.json.widgets.map((entry) => [entry.widget.id, entry.version]),
    [
      ["dusk", 1],
      ["dusk", 2]
    ]
  )

  const preview = await request(baseUrl, "/api/v1/preview", {
    method: "POST",
    token: TOKENS.agent,
    body: { widget: DUSK, family: "small", params: { title: "新标题" } }
  })
  assert.equal(preview.status, 200)
  assert.deepEqual(Object.keys(preview.json), ["image"])
  assert.deepEqual(pngDimensions(preview.json.image), { width: 320, height: 320 })

  const large = await request(baseUrl, "/api/v1/preview", {
    method: "POST",
    token: TOKENS.admin,
    body: { widget: DUSK, family: "large" }
  })
  assert.equal(large.status, 200)
  assert.deepEqual(pngDimensions(large.json.image), { width: 688, height: 720 })

  await expectError(
    request(baseUrl, "/api/v1/preview", {
      method: "POST",
      token: TOKENS.agent,
      body: { widget: DUSK, family: "small", params: { missing: "x" } }
    }),
    422,
    "INVALID_PARAMS"
  )
  await expectError(
    request(baseUrl, "/api/v1/preview", {
      method: "POST",
      token: TOKENS.agent,
      body: { widget: DUSK, family: "huge" }
    }),
    422,
    "INVALID_FAMILY"
  )
  const partial = makeWidget("partial")
  delete partial.views.large
  await expectError(
    request(baseUrl, "/api/v1/preview", {
      method: "POST",
      token: TOKENS.agent,
      body: { widget: partial, family: "large" }
    }),
    422,
    "UNSUPPORTED_FAMILY"
  )
  await expectError(
    request(baseUrl, "/api/v1/preview", {
      method: "POST",
      token: TOKENS.agent,
      body: { widget: { ...DUSK, views: {} }, family: "small" }
    }),
    422,
    "INVALID_WIDGET"
  )
  await expectError(
    request(baseUrl, "/api/v1/widgets", {
      method: "POST",
      token: TOKENS.agent,
      body: { ...DUSK, id: "bad id" }
    }),
    422,
    "INVALID_WIDGET"
  )
  assert.equal(
    (await request(baseUrl, "/api/v1/widgets", { token: TOKENS.admin })).json.widgets.length,
    2
  )
})

test("slot lifecycle handles CAS conflicts, validation and snapshots", async (t) => {
  const { baseUrl } = await createRealServer(t)
  await request(baseUrl, "/api/v1/widgets", { method: "POST", token: TOKENS.admin, body: DUSK })
  const partial = makeWidget("partial")
  delete partial.views.medium
  delete partial.views.large
  await request(baseUrl, "/api/v1/widgets", {
    method: "POST",
    token: TOKENS.admin,
    body: partial
  })

  const created = await request(baseUrl, "/api/v1/slots/home-1", {
    method: "PUT",
    token: TOKENS.admin,
    body: {
      widgetId: "dusk",
      version: 1,
      family: "medium",
      params: { title: "早" },
      expectedRevision: 0
    }
  })
  assert.equal(created.status, 200)
  assert.deepEqual(created.json, {
    id: "home-1",
    widgetId: "dusk",
    version: 1,
    family: "medium",
    params: { title: "早", subtitle: "今日日落", time: "18:42" },
    revision: 1
  })
  assert.deepEqual((await request(baseUrl, "/api/v1/slots", { token: TOKENS.admin })).json, {
    slots: [created.json]
  })

  const snapshot = await request(baseUrl, "/api/v1/slots/home-1/snapshot?family=medium", {
    token: TOKENS.device
  })
  assert.equal(snapshot.status, 200)
  assert.deepEqual(Object.keys(snapshot.json).sort(), [
    "family",
    "image",
    "protocol",
    "revision",
    "slotId"
  ])
  assert.equal(snapshot.json.protocol, 1)
  assert.equal(snapshot.json.slotId, "home-1")
  assert.equal(snapshot.json.revision, 1)
  assert.equal(snapshot.json.family, "medium")
  assert.deepEqual(pngDimensions(snapshot.json.image), { width: 688, height: 320 })
  const adminSnapshot = await request(baseUrl, "/api/v1/slots/home-1/snapshot?family=medium", {
    token: TOKENS.admin
  })
  assert.equal(adminSnapshot.status, 200)
  assert.equal(adminSnapshot.json.image, snapshot.json.image)

  const updated = await request(baseUrl, "/api/v1/slots/home-1", {
    method: "PUT",
    token: TOKENS.admin,
    body: {
      widgetId: "dusk",
      version: 1,
      family: "small",
      params: { subtitle: "晚" },
      expectedRevision: 1
    }
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.json.revision, 2)
  assert.equal(updated.json.family, "small")
  assert.deepEqual(updated.json.params, { title: "暮色", subtitle: "晚", time: "18:42" })
  assert.deepEqual(
    pngDimensions(
      (
        await request(baseUrl, "/api/v1/slots/home-1/snapshot?family=small", {
          token: TOKENS.device
        })
      ).json.image
    ),
    { width: 320, height: 320 }
  )

  const baseSlot = {
    widgetId: "dusk",
    version: 1,
    family: "small",
    params: {},
    expectedRevision: 2
  }
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, expectedRevision: 1 }
    }),
    409,
    "REVISION_CONFLICT"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, expectedRevision: 0 }
    }),
    409,
    "REVISION_CONFLICT"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/missing-slot", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, expectedRevision: 1 }
    }),
    404,
    "SLOT_NOT_FOUND"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, widgetId: "missing" }
    }),
    404,
    "WIDGET_NOT_FOUND"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, version: 99 }
    }),
    404,
    "WIDGET_VERSION_NOT_FOUND"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/partial-slot", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, widgetId: "partial", family: "large", expectedRevision: 0 }
    }),
    422,
    "UNSUPPORTED_FAMILY"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, family: "huge" }
    }),
    422,
    "INVALID_FAMILY"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, expectedRevision: -1 }
    }),
    422,
    "INVALID_REVISION"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, params: { unknown: "x" } }
    }),
    422,
    "INVALID_PARAMS"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, params: { title: 1 } }
    }),
    422,
    "INVALID_PARAMS"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/bad%20id", {
      method: "PUT",
      token: TOKENS.admin,
      body: { ...baseSlot, expectedRevision: 0 }
    }),
    422,
    "INVALID_SLOT"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1", {
      method: "PUT",
      token: TOKENS.admin,
      body: []
    }),
    422,
    "INVALID_SLOT"
  )

  await expectError(
    request(baseUrl, "/api/v1/slots/home-1/snapshot?family=medium", {
      token: TOKENS.device
    }),
    409,
    "FAMILY_MISMATCH"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1/snapshot", { token: TOKENS.device }),
    422,
    "INVALID_FAMILY"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/home-1/snapshot?family=huge", { token: TOKENS.device }),
    422,
    "INVALID_FAMILY"
  )
  await expectError(
    request(baseUrl, "/api/v1/slots/missing/snapshot?family=small", { token: TOKENS.device }),
    404,
    "SLOT_NOT_FOUND"
  )
})

test("JSON restrictions enforce media type, parse errors and body size limits", async (t) => {
  const { baseUrl } = await createRealServer(t)
  await expectError(
    request(baseUrl, "/api/v1/widgets", {
      method: "POST",
      token: TOKENS.admin,
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(DUSK)
    }),
    415,
    "UNSUPPORTED_MEDIA_TYPE"
  )
  await expectError(
    request(baseUrl, "/api/v1/widgets", {
      method: "POST",
      token: TOKENS.admin,
      headers: { "Content-Type": "application/json" },
      body: ""
    }),
    400,
    "INVALID_JSON"
  )
  await expectError(
    request(baseUrl, "/api/v1/widgets", {
      method: "POST",
      token: TOKENS.admin,
      body: "{broken"
    }),
    400,
    "INVALID_JSON"
  )
  await expectError(
    request(baseUrl, "/api/v1/widgets", {
      method: "POST",
      token: TOKENS.admin,
      body: "null"
    }),
    422,
    "INVALID_WIDGET"
  )
  await expectError(
    request(baseUrl, "/api/v1/widgets", {
      method: "POST",
      token: TOKENS.admin,
      body: []
    }),
    422,
    "INVALID_WIDGET"
  )
  const oversized = JSON.stringify({ ...DUSK, name: "x".repeat(MAX_BODY_BYTES + 100) })
  await expectError(
    request(baseUrl, "/api/v1/widgets", {
      method: "POST",
      token: TOKENS.admin,
      body: oversized
    }),
    413,
    "PAYLOAD_TOO_LARGE"
  )
  const chunked = await rawChunkedRequest(
    baseUrl,
    "/api/v1/widgets",
    TOKENS.admin,
    Array.from({ length: 5 }, () => "x".repeat(Math.ceil(MAX_BODY_BYTES / 4)))
  )
  await expectError(Promise.resolve(chunked), 413, "PAYLOAD_TOO_LARGE")
  assert.deepEqual((await request(baseUrl, "/api/v1/widgets", { token: TOKENS.admin })).json, {
    widgets: []
  })
})

test("generate returns drafts without persisting and maps generator errors", async (t) => {
  const unconfigured = await createRealServer(t)
  await expectError(
    request(unconfigured.baseUrl, "/api/v1/generate", {
      method: "POST",
      token: TOKENS.admin,
      body: { prompt: "画一张日落卡片" }
    }),
    503,
    "MODEL_UNAVAILABLE"
  )

  const calls = []
  let responseBody = JSON.stringify({
    choices: [{ message: { content: JSON.stringify(makeWidget("draft-1")) } }]
  })
  let responseStatus = 200
  const generator = createGenerator({
    env: {
      OPENAI_BASE_URL: "http://127.0.0.1:9/v1",
      OPENAI_MODEL: "local-model",
      OPENAI_API_KEY: "local-key"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers })
      return new Response(responseBody, {
        status: responseStatus,
        headers: { "Content-Type": "application/json" }
      })
    }
  })
  const configured = await createRealServer(t, { generator })
  const generated = await request(configured.baseUrl, "/api/v1/generate", {
    method: "POST",
    token: TOKENS.admin,
    body: { prompt: "画一张日落卡片" }
  })
  assert.equal(generated.status, 200)
  assert.deepEqual(generated.json, { widget: makeWidget("draft-1") })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, "POST")
  assert.equal(calls[0].url, "http://127.0.0.1:9/v1/chat/completions")
  assert.deepEqual(
    (await request(configured.baseUrl, "/api/v1/widgets", { token: TOKENS.admin })).json,
    {
      widgets: []
    }
  )
  await expectError(
    request(configured.baseUrl, "/api/v1/generate", {
      method: "POST",
      token: TOKENS.admin,
      body: { prompt: "   " }
    }),
    400,
    "INVALID_PROMPT"
  )
  responseStatus = 500
  responseBody = "upstream failed"
  await expectError(
    request(configured.baseUrl, "/api/v1/generate", {
      method: "POST",
      token: TOKENS.admin,
      body: { prompt: "画一张" }
    }),
    502,
    "MODEL_HTTP_ERROR"
  )
})

test("store corruption maps to a unified 500 error without crashing", async (t) => {
  const logs = []
  const logger = { error: (...args) => logs.push(args.map(String).join(" ")) }
  const { baseUrl, dataDir } = await createRealServer(t, { logger })
  await request(baseUrl, "/api/v1/widgets", { method: "POST", token: TOKENS.admin, body: DUSK })
  const encoded = Buffer.from("dusk", "utf8").toString("hex")
  await fs.writeFile(path.join(dataDir, "widgets", encoded, "1.json"), "{broken", "utf8")
  const failed = await request(baseUrl, "/api/v1/widgets", { token: TOKENS.admin })
  assert.equal(failed.status, 500)
  assert.deepEqual(Object.keys(failed.json), ["error"])
  assert.equal(failed.json.error.code, "STORE_CORRUPTED")
  assert.deepEqual(Object.keys(failed.json.error).sort(), ["code", "message"])
  assert.equal(failed.json.error.message, "Internal server error")
  assert.equal(failed.text.includes(dataDir), false)
  assert.equal(failed.text.includes("Corrupted JSON"), false)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /STORE_CORRUPTED/)
  assert.match(logs[0], /Corrupted JSON/)
  for (const secret of Object.values(TOKENS)) assert.equal(logs[0].includes(secret), false)
  for (const forbidden of [DUSK.name, DUSK.id, DUSK.defaults.title, DUSK.views.small]) {
    assert.equal(logs[0].includes(forbidden), false)
  }
  assert.equal((await request(baseUrl, "/")).status, 200)
})

test("createHttpServer requires injected store and generator objects", () => {
  assert.throws(
    () =>
      createHttpServer({ store: {}, generator: { generate: async () => ({}) }, tokens: TOKENS }),
    TypeError
  )
  assert.throws(() => createHttpServer({ store: {}, generator: null, tokens: TOKENS }), TypeError)
  assert.throws(
    () =>
      createHttpServer({
        store: {
          preview() {},
          putWidget() {},
          listWidgets() {},
          putSlot() {},
          listSlots() {},
          getSnapshot() {}
        },
        generator: { generate() {} },
        tokens: { ...TOKENS, device: TOKENS.admin }
      }),
    /distinct/
  )
})

async function startEntryServer(t, dataDir, preload) {
  const nodeArgs = preload ? ["--import", preload, SERVER_ENTRY] : [SERVER_ENTRY]
  const child = spawn(process.execPath, nodeArgs, {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      ...BASE_ENV,
      PORT: "0",
      DATA_DIR: dataDir
    },
    stdio: preload ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"]
  })
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  })
  let stdout = ""
  let stderr = ""
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${stderr}`)), 10000)
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString()
      const match = /server: listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString()
    })
    child.once("exit", (code) => {
      clearTimeout(timer)
      reject(new Error(`server exited before listening: ${code} ${stderr}`))
    })
    child.once("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
  assert.equal((await request(url, "/")).status, 200)
  assert.deepEqual((await request(url, "/api/v1/widgets", { token: TOKENS.admin })).json, {
    widgets: []
  })
  for (const secret of Object.values(TOKENS)) {
    assert.equal(stdout.includes(secret), false)
    assert.equal(stderr.includes(secret), false)
  }
  return child
}

async function awaitCleanExit(child, timeoutError) {
  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      reject(new Error(timeoutError))
    }, 10000)
    const onExit = (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    }
    child.once("exit", onExit)
  })
  assert.equal(exit.code, 0)
  assert.equal(exit.signal, null)
  return exit
}

test("node server/index.mjs starts from env, serves requests and shuts down cleanly", async (t) => {
  const dataDir = await makeDataDir(t)
  const child = await startEntryServer(t, dataDir, SIGTERM_RELAY)
  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      reject(new Error("server did not shut down after IPC SIGTERM relay"))
    }, 10000)
    const onExit = (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    }
    child.once("exit", onExit)
    child.send({ kind: "deliver-signal" })
  })
  assert.equal(exit.code, 0)
  assert.equal(exit.signal, null)
})

test(
  "node server/index.mjs shuts down cleanly on POSIX SIGTERM",
  { skip: process.platform === "win32" },
  async (t) => {
    const dataDir = await makeDataDir(t)
    const child = await startEntryServer(t, dataDir, null)
    child.kill("SIGTERM")
    await awaitCleanExit(child, "server did not shut down after real SIGTERM")
  }
)
