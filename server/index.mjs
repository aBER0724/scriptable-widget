import path from "node:path"
import { pathToFileURL } from "node:url"
import { createGenerator } from "./generate.mjs"
import { createHttpServer } from "./http.mjs"
import { createStore } from "./store.mjs"
import { renderWidget, validateWidget } from "../protocol/index.mjs"

const ROOT_DIR = path.resolve(import.meta.dirname, "..")
const DEFAULT_PORT = 3000
const DEFAULT_HOST = "127.0.0.1"
const TOKEN_ENV_KEYS = {
  admin: "ADMIN_TOKEN",
  agent: "AGENT_TOKEN",
  device: "DEVICE_TOKEN"
}

function validateTokens(tokens) {
  if (!tokens || typeof tokens !== "object") {
    throw new TypeError("tokens must provide admin, agent, and device")
  }
  const seen = new Set()
  for (const [role, envKey] of Object.entries(TOKEN_ENV_KEYS)) {
    const token = tokens[role]
    if (typeof token !== "string" || token.length === 0 || /\s/.test(token)) {
      throw new TypeError(`${envKey} must be a non-empty string without whitespace`)
    }
    if (seen.has(token)) {
      throw new TypeError(`${envKey} and the other token env values must be distinct`)
    }
    seen.add(token)
  }
}

function readTokens(env) {
  const tokens = {}
  for (const [role, envKey] of Object.entries(TOKEN_ENV_KEYS)) {
    const value = env?.[envKey]
    if (typeof value !== "string" || value.trim() === "") {
      throw new TypeError(`${envKey} is required`)
    }
    tokens[role] = value
  }
  validateTokens(tokens)
  return tokens
}

function parsePort(value) {
  if (value === undefined || value === null || value === "") return DEFAULT_PORT
  const text = typeof value === "number" ? String(value) : value
  if (typeof text !== "string" || !/^\d+$/.test(text.trim())) {
    throw new TypeError("PORT must be an integer between 0 and 65535")
  }
  const port = Number(text.trim())
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TypeError("PORT must be an integer between 0 and 65535")
  }
  return port
}

function parseHost(value) {
  if (value === undefined || value === null || value === "") return DEFAULT_HOST
  if (typeof value !== "string" || value.trim() === "" || /\s/.test(value.trim())) {
    throw new TypeError("HOST must be a non-empty host string")
  }
  return value.trim()
}

export async function closeServer(target) {
  const server = target && target.server ? target.server : target
  if (!server || typeof server.close !== "function") {
    throw new TypeError("server is required")
  }
  if (!server.listening) return
  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
    if (typeof server.closeIdleConnections === "function") server.closeIdleConnections()
  })
}

export async function startServer(options = {}) {
  const env = options.env ?? process.env
  const tokens = options.tokens ?? readTokens(env)
  validateTokens(tokens)
  const port = options.port !== undefined ? parsePort(options.port) : parsePort(env.PORT)
  const host = options.host !== undefined ? parseHost(options.host) : parseHost(env.HOST)
  const configuredDataDir =
    options.dataDir ??
    (typeof env.DATA_DIR === "string" && env.DATA_DIR.trim() !== "" ? env.DATA_DIR : "data")
  const dataDir = path.resolve(process.cwd(), configuredDataDir)
  const store =
    options.store ??
    createStore({
      dataDir,
      validateWidget,
      renderWidget
    })
  const generator = options.generator ?? createGenerator({ env })
  const webRoot = options.webRoot ?? path.join(ROOT_DIR, "web")
  const logger = options.logger ?? console
  const server = createHttpServer({ store, generator, tokens, webRoot, logger })
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      server.off("error", onError)
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
  })
  const address = server.address()
  const actualPort = address && typeof address === "object" ? address.port : port
  const urlHost = host.includes(":") ? `[${host}]` : host
  return {
    server,
    host,
    port: actualPort,
    url: `http://${urlHost}:${actualPort}`,
    close: () => closeServer(server)
  }
}

const isMain =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isMain) {
  startServer()
    .then((instance) => {
      console.log(`server: listening on ${instance.url}`)
      let closing = false
      const shutdown = () => {
        if (closing) return
        closing = true
        closeServer(instance).then(
          () => {
            process.exitCode = 0
          },
          (error) => {
            console.error("server: shutdown failed", error instanceof Error ? error.message : error)
            process.exitCode = 1
          }
        )
      }
      process.once("SIGINT", shutdown)
      process.once("SIGTERM", shutdown)
    })
    .catch((error) => {
      console.error("server: failed to start", error instanceof Error ? error.message : error)
      process.exitCode = 1
    })
}
