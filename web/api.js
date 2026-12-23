const API_BASE = "/api/v1"
const FAMILIES = ["small", "medium", "large", "extraLargePortrait", "extraLarge"]
const FAMILY_SET = new Set(FAMILIES)
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/
const IMAGE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export class ApiError extends Error {
  constructor(status, code, message, options) {
    super(message, options)
    this.name = "ApiError"
    this.status = status
    this.code = code
  }
}

function invalidResponse(status = 200) {
  return new ApiError(status, "INVALID_RESPONSE", "Invalid API response")
}

export function parseWidget(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  if (raw.protocol !== 1) return null
  if (typeof raw.id !== "string" || !ID_PATTERN.test(raw.id)) return null
  if (typeof raw.name !== "string" || raw.name.length === 0) return null
  if (!raw.views || typeof raw.views !== "object" || Array.isArray(raw.views)) return null
  const viewKeys = Object.keys(raw.views)
  if (viewKeys.length === 0) return null
  const views = {}
  for (const family of FAMILIES) {
    if (!Object.prototype.hasOwnProperty.call(raw.views, family)) continue
    const svg = raw.views[family]
    if (typeof svg !== "string" || svg.trim() === "") return null
    views[family] = svg
  }
  if (Object.keys(views).length !== viewKeys.length) return null
  if (!raw.defaults || typeof raw.defaults !== "object" || Array.isArray(raw.defaults)) return null
  const defaults = {}
  for (const [key, value] of Object.entries(raw.defaults)) {
    if (typeof value !== "string") return null
    defaults[key] = value
  }
  return { protocol: 1, id: raw.id, name: raw.name, views, defaults }
}

export function parseSlot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  if (typeof raw.id !== "string" || !ID_PATTERN.test(raw.id)) return null
  if (typeof raw.widgetId !== "string" || !ID_PATTERN.test(raw.widgetId)) return null
  if (!Number.isInteger(raw.version) || raw.version < 1) return null
  if (!FAMILY_SET.has(raw.family)) return null
  if (!raw.params || typeof raw.params !== "object" || Array.isArray(raw.params)) return null
  const params = {}
  for (const [key, value] of Object.entries(raw.params)) {
    if (typeof value !== "string") return null
    params[key] = value
  }
  if (!Number.isInteger(raw.revision) || raw.revision < 1) return null
  return {
    id: raw.id,
    widgetId: raw.widgetId,
    version: raw.version,
    family: raw.family,
    params,
    revision: raw.revision
  }
}

function parseStoredWidget(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const widget = parseWidget(raw.widget)
  if (!widget || !Number.isInteger(raw.version) || raw.version < 1) return null
  return { widget, version: raw.version }
}

function parseImage(value) {
  if (typeof value !== "string" || !IMAGE_BASE64.test(value) || !value.startsWith("iVBORw0KGgo"))
    return null
  return value
}

export function createApi({
  fetchImpl = globalThis.fetch?.bind(globalThis),
  baseUrl = API_BASE
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required")

  async function request(path, { method = "GET", token, body } = {}) {
    const headers = { Accept: "application/json" }
    if (token) headers.Authorization = `Bearer ${token}`
    const init = { method, headers, cache: "no-store" }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      init.body = JSON.stringify(body)
    }

    let response
    try {
      response = await fetchImpl(`${baseUrl}${path}`, init)
    } catch (cause) {
      throw new ApiError(0, "NETWORK_ERROR", "Network request failed", { cause })
    }

    let text
    try {
      text = await response.text()
    } catch (cause) {
      throw new ApiError(0, "NETWORK_ERROR", "Response body could not be read", { cause })
    }

    let payload = null
    if (text.trim() !== "") {
      try {
        payload = JSON.parse(text)
      } catch {
        payload = null
      }
    }

    if (!response.ok) {
      const code =
        typeof payload?.error?.code === "string" ? payload.error.code : `HTTP_${response.status}`
      const message =
        typeof payload?.error?.message === "string"
          ? payload.error.message
          : `HTTP ${response.status}`
      throw new ApiError(response.status, code, message)
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw invalidResponse(response.status)
    }
    return payload
  }

  return {
    async listWidgets(token) {
      const data = await request("/widgets", { token })
      if (!Array.isArray(data.widgets)) throw invalidResponse()
      return data.widgets.map((entry) => {
        const stored = parseStoredWidget(entry)
        if (!stored) throw invalidResponse()
        return stored
      })
    },

    async putWidget(token, widget) {
      const normalized = parseWidget(widget)
      if (!normalized) throw new ApiError(0, "INVALID_WIDGET", "Invalid widget package")
      const data = await request("/widgets", { method: "POST", token, body: normalized })
      const stored = parseStoredWidget(data)
      if (!stored) throw invalidResponse()
      return stored
    },

    async preview(token, widget, family, params) {
      if (!FAMILY_SET.has(family))
        throw new ApiError(0, "INVALID_REQUEST", "Invalid preview family")
      const data = await request("/preview", {
        method: "POST",
        token,
        body: { widget, family, params }
      })
      const image = parseImage(data.image)
      if (!image) throw invalidResponse()
      return { image }
    },

    async listSlots(token) {
      const data = await request("/slots", { token })
      if (!Array.isArray(data.slots)) throw invalidResponse()
      return data.slots.map((entry) => {
        const slot = parseSlot(entry)
        if (!slot) throw invalidResponse()
        return slot
      })
    },

    async putSlot(token, id, slot) {
      if (typeof id !== "string" || !ID_PATTERN.test(id)) {
        throw new ApiError(0, "INVALID_REQUEST", "Invalid slot id")
      }
      const data = await request(`/slots/${encodeURIComponent(id)}`, {
        method: "PUT",
        token,
        body: slot
      })
      const stored = parseSlot(data)
      if (!stored) throw invalidResponse()
      return stored
    },

    async generate(token, prompt) {
      return request("/generate", { method: "POST", token, body: { prompt } })
    }
  }
}
