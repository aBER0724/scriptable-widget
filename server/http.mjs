import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"

export const MAX_BODY_BYTES = 256 * 1024

const ROLES = ["admin", "agent", "device"]
const STATIC_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8"
}

class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message)
    this.name = "HttpError"
    this.status = status
    this.code = code
    this.headers = headers
  }
}

function validateTokens(tokens) {
  if (!tokens || typeof tokens !== "object") {
    throw new TypeError("tokens must provide admin, agent, and device")
  }
  const roleByToken = new Map()
  for (const role of ROLES) {
    const token = tokens[role]
    if (typeof token !== "string" || token.length === 0 || /\s/.test(token)) {
      throw new TypeError(`tokens.${role} must be a non-empty string without whitespace`)
    }
    if (roleByToken.has(token)) {
      throw new TypeError("tokens.admin, tokens.agent, and tokens.device must be distinct")
    }
    roleByToken.set(token, role)
  }
  return roleByToken
}

function validateStore(store) {
  const methods = ["putWidget", "listWidgets", "putSlot", "listSlots", "getSnapshot", "preview"]
  if (
    !store ||
    typeof store !== "object" ||
    methods.some((name) => typeof store[name] !== "function")
  ) {
    throw new TypeError(
      "store must provide putWidget, listWidgets, putSlot, listSlots, getSnapshot, and preview"
    )
  }
}

function validateGenerator(generator) {
  if (!generator || typeof generator.generate !== "function") {
    throw new TypeError("generator must provide generate")
  }
}

function sendJson(res, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload), "utf8")
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Length": body.length,
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...headers
  })
  res.end(body)
}

function mapError(error) {
  let mapped
  if (error instanceof HttpError) {
    mapped = {
      status: error.status,
      code: error.code,
      message: error.message,
      headers: error.headers
    }
  } else if (
    error &&
    typeof error === "object" &&
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599 &&
    typeof error.code === "string" &&
    typeof error.message === "string"
  ) {
    mapped = { status: error.status, code: error.code, message: error.message, headers: {} }
  } else {
    return { status: 500, code: "INTERNAL_ERROR", message: "Internal server error", headers: {} }
  }
  if (mapped.status === 500) mapped.message = "Internal server error"
  return mapped
}

function redactSecrets(value, secrets) {
  let text = String(value)
  for (const secret of secrets) {
    if (secret.length > 0) text = text.split(secret).join("[redacted]")
  }
  return text
}

function handleFailure(res, error, logger, secrets) {
  if (res.headersSent) {
    res.destroy(error instanceof Error ? error : undefined)
    return
  }
  const mapped = mapError(error)
  if (mapped.status >= 500) {
    const detail = redactSecrets(error instanceof Error ? error.message : String(error), secrets)
    logger.error(`server: request failed (${mapped.status} ${mapped.code}): ${detail}`)
  }
  const headers = { ...mapped.headers }
  if (mapped.status === 401) headers["WWW-Authenticate"] = "Bearer"
  sendJson(res, mapped.status, { error: { code: mapped.code, message: mapped.message } }, headers)
}

function parseUrl(req) {
  if (typeof req.url !== "string" || !req.url.startsWith("/")) {
    throw new HttpError(400, "INVALID_REQUEST", "Invalid request URL")
  }
  try {
    return new URL(req.url, "http://localhost")
  } catch {
    throw new HttpError(400, "INVALID_REQUEST", "Invalid request URL")
  }
}

function authenticate(req, roleByToken) {
  const header = req.headers.authorization
  if (typeof header !== "string") {
    throw new HttpError(401, "UNAUTHORIZED", "Authentication required")
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  if (!match) throw new HttpError(401, "UNAUTHORIZED", "Authentication required")
  const role = roleByToken.get(match[1])
  if (!role) throw new HttpError(401, "UNAUTHORIZED", "Authentication required")
  return role
}

function validateQuery(url, allowFamily) {
  const keys = Array.from(url.searchParams.keys())
  if (allowFamily) {
    if (keys.length > 1 || keys.some((key) => key !== "family")) {
      throw new HttpError(400, "INVALID_QUERY", "Invalid query parameters")
    }
    return
  }
  if (keys.length > 0) throw new HttpError(400, "INVALID_QUERY", "Invalid query parameters")
}

function decodeSlotId(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, "INVALID_REQUEST", "Invalid URL encoding")
  }
}

function readJsonBody(req) {
  const contentType = req.headers["content-type"]
  if (
    typeof contentType !== "string" ||
    !/^application\/json(?:\s*;|$)/i.test(contentType.trim())
  ) {
    return Promise.reject(
      new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json")
    )
  }
  const declared = req.headers["content-length"]
  if (declared !== undefined) {
    if (!/^\d+$/.test(declared)) {
      return Promise.reject(new HttpError(400, "INVALID_REQUEST", "Invalid Content-Length"))
    }
    if (Number(declared) > MAX_BODY_BYTES) {
      req.on("error", () => undefined)
      req.resume()
      return Promise.reject(new HttpError(413, "PAYLOAD_TOO_LARGE", "Request body is too large"))
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let settled = false
    const cleanup = () => {
      req.off("data", onData)
      req.off("end", onEnd)
      req.off("error", onError)
      req.off("aborted", onAborted)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onData = (chunk) => {
      if (settled) return
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        req.resume()
        fail(new HttpError(413, "PAYLOAD_TOO_LARGE", "Request body is too large"))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      cleanup()
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      } catch {
        reject(new HttpError(400, "INVALID_JSON", "Request body must be valid JSON"))
      }
    }
    const onError = () =>
      fail(new HttpError(400, "INVALID_REQUEST", "Request body could not be read"))
    const onAborted = () => fail(new HttpError(400, "INVALID_REQUEST", "Request was aborted"))
    req.on("data", onData)
    req.on("end", onEnd)
    req.on("error", onError)
    req.on("aborted", onAborted)
  })
}

function objectBody(body) {
  return body && typeof body === "object" && !Array.isArray(body) ? body : {}
}

async function handlePreview({ req, store }) {
  const body = objectBody(await readJsonBody(req))
  return store.preview(body.widget, body.family, body.params)
}

async function handleCreateWidget({ req, store }) {
  return store.putWidget(await readJsonBody(req))
}

async function handleListWidgets({ store }) {
  return { widgets: await store.listWidgets() }
}

async function handleListSlots({ store }) {
  return { slots: await store.listSlots() }
}

async function handlePutSlot({ req, store, params }) {
  const body = await readJsonBody(req)
  return store.putSlot(decodeSlotId(params.slotIdRaw), body)
}

async function handleSnapshot({ store, params, url }) {
  return store.getSnapshot(decodeSlotId(params.slotIdRaw), url.searchParams.get("family"))
}

async function handleGenerate({ req, generator }) {
  const body = objectBody(await readJsonBody(req))
  return generator.generate(body.prompt)
}

function matchRoute(pathname) {
  if (pathname === "/api/v1/preview") {
    return { methods: { POST: { roles: ["admin", "agent"], handler: handlePreview } } }
  }
  if (pathname === "/api/v1/widgets") {
    return {
      methods: {
        GET: { roles: ["admin"], handler: handleListWidgets },
        POST: { roles: ["admin", "agent"], handler: handleCreateWidget }
      }
    }
  }
  if (pathname === "/api/v1/slots") {
    return { methods: { GET: { roles: ["admin"], handler: handleListSlots } } }
  }
  if (pathname === "/api/v1/generate") {
    return { methods: { POST: { roles: ["admin"], handler: handleGenerate } } }
  }
  const snapshot = /^\/api\/v1\/slots\/([^/]+)\/snapshot$/.exec(pathname)
  if (snapshot) {
    return {
      params: { slotIdRaw: snapshot[1] },
      methods: {
        GET: { roles: ["admin", "device"], handler: handleSnapshot, allowFamily: true }
      }
    }
  }
  const slot = /^\/api\/v1\/slots\/([^/]+)$/.exec(pathname)
  if (slot) {
    return {
      params: { slotIdRaw: slot[1] },
      methods: { PUT: { roles: ["admin"], handler: handlePutSlot } }
    }
  }
  return null
}

async function handleApi(req, res, url, context) {
  const route = matchRoute(url.pathname)
  if (!route) throw new HttpError(404, "NOT_FOUND", "Not found")
  const method = route.methods[req.method]
  if (!method) {
    const allow = Object.keys(route.methods).join(", ")
    throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: allow })
  }
  const role = authenticate(req, context.roleByToken)
  if (!method.roles.includes(role)) throw new HttpError(403, "FORBIDDEN", "Forbidden")
  validateQuery(url, method.allowFamily === true)
  const result = await method.handler({
    req,
    url,
    params: route.params ?? {},
    store: context.store,
    generator: context.generator
  })
  sendJson(res, 200, result)
}

async function handleStatic(req, res, url, context) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, HEAD" })
  }
  let decoded
  try {
    decoded = decodeURIComponent(url.pathname)
  } catch {
    throw new HttpError(400, "INVALID_REQUEST", "Invalid URL encoding")
  }
  if (decoded.includes("\0") || decoded.includes("\\")) {
    throw new HttpError(404, "NOT_FOUND", "Not found")
  }
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "")
  const filePath = path.resolve(context.webRoot, relative)
  if (filePath !== context.webRoot && !filePath.startsWith(`${context.webRoot}${path.sep}`)) {
    throw new HttpError(404, "NOT_FOUND", "Not found")
  }
  let content
  try {
    content = await fs.readFile(filePath)
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "EISDIR" || error.code === "ENOTDIR")) {
      throw new HttpError(404, "NOT_FOUND", "Not found")
    }
    throw error
  }
  const headers = {
    "Cache-Control": "no-store",
    "Content-Length": content.length,
    "Content-Type":
      STATIC_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff"
  }
  res.writeHead(200, headers)
  res.end(req.method === "HEAD" ? undefined : content)
}

async function handleRequest(req, res, context) {
  const url = parseUrl(req)
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    await handleApi(req, res, url, context)
    return
  }
  await handleStatic(req, res, url, context)
}

export function createHttpServer({
  store,
  generator,
  tokens,
  webRoot = path.resolve(import.meta.dirname, "..", "web"),
  logger = console
} = {}) {
  validateStore(store)
  validateGenerator(generator)
  const roleByToken = validateTokens(tokens)
  if (typeof webRoot !== "string" || webRoot.length === 0) {
    throw new TypeError("webRoot must be a non-empty path")
  }
  const context = {
    store,
    generator,
    roleByToken,
    webRoot: path.resolve(webRoot),
    logger
  }
  const secrets = ROLES.map((role) => tokens[role]).sort(
    (left, right) => right.length - left.length
  )
  return http.createServer((req, res) => {
    handleRequest(req, res, context).catch((error) => {
      handleFailure(res, error, logger, secrets)
    })
  })
}
