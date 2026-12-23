import { validateWidget as protocolValidateWidget } from "../protocol/index.mjs"

const DEFAULT_TIMEOUT_MS = 15000
const MAX_PROMPT_LENGTH = 2000
const MAX_OUTPUT_TOKENS = 4096
const MAX_RESPONSE_BYTES = 256 * 1024

const SYSTEM_PROMPT =
  "You generate one Agent Widget v1 package. Reply with only a single JSON object, no markdown, no code fences, and no extra text. " +
  'The JSON schema is {"protocol":1,"id":"a-zA-Z0-9_- up to 64 chars","name":"non-empty string","views":{"small"?:SVG,"medium"?:SVG,"large"?:SVG,"extraLargePortrait"?:SVG,"extraLarge"?:SVG},"defaults":{"param":"string"}} with no extra top-level fields. ' +
  'views must contain at least one of small (viewBox="0 0 160 160"), medium (viewBox="0 0 344 160"), large (viewBox="0 0 344 360"), extraLargePortrait (viewBox="0 0 360 712", the phone portrait extra-large size, iOS/iPadOS 27+), or extraLarge (viewBox="0 0 712 360", the iPad landscape extra-large size, including iOS/iPadOS 27+); each value is a complete static SVG with xmlns="http://www.w3.org/2000/svg" and the exact viewBox for that size. ' +
  "Text bindings: {{key}} placeholders are allowed only inside <text> or <tspan> text content, must match a key declared in defaults, and are replaced as escaped text; placeholders in attributes are forbidden. defaults values are strings up to 512 characters. " +
  "Static SVG safety: no scripts, event attributes, style attributes, <style>, class, external resources, <image>, <foreignObject>, <use>, <a>, href, data:, DOCTYPE/entities, comments, CDATA, animation, or unsupported elements/attributes; use system fonts only and define every url(#id) target in the same view. " +
  "The visual style, palette, composition, and typography are completely free; there is no template."

export class GenerateError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = "GenerateError"
    this.status = status
    this.code = code
  }
}

function readEnv(env, name) {
  const value = env?.[name]
  return typeof value === "string" ? value.trim() : ""
}

function endpointFor(baseUrl) {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`
}

function releaseFailedResponse(response, controller) {
  try {
    const cancellation = response.body?.cancel?.()
    if (cancellation && typeof cancellation.catch === "function") {
      cancellation.catch(() => undefined)
    }
  } catch {
    // Cleanup failure must not replace the upstream HTTP error.
  }
  controller.abort()
}

async function readLimitedText(response, timeoutPromise, controller) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await Promise.race([response.text(), timeoutPromise])
    if (typeof text !== "string") {
      throw new GenerateError(502, "MODEL_PARSE_ERROR", "Model response body is not text")
    }
    if (new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) {
      controller.abort()
      throw new GenerateError(
        502,
        "MODEL_RESPONSE_TOO_LARGE",
        `Model response exceeds ${MAX_RESPONSE_BYTES} bytes`
      )
    }
    return text
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ""
  let finished = false
  try {
    while (true) {
      const chunk = await Promise.race([reader.read(), timeoutPromise])
      if (chunk.done) {
        finished = true
        break
      }
      total += chunk.value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        controller.abort()
        throw new GenerateError(
          502,
          "MODEL_RESPONSE_TOO_LARGE",
          `Model response exceeds ${MAX_RESPONSE_BYTES} bytes`
        )
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    if (finished) {
      reader.releaseLock()
    } else {
      controller.abort()
      reader.cancel().catch(() => undefined)
    }
  }
}

export function createGenerator(options = {}) {
  const env = options.env ?? process.env
  const baseUrl = readEnv(env, "OPENAI_BASE_URL")
  const model = readEnv(env, "OPENAI_MODEL")
  const apiKey = readEnv(env, "OPENAI_API_KEY")
  const configured = baseUrl.length > 0 && model.length > 0 && apiKey.length > 0
  const fetchImpl = options.fetchImpl ?? options.transport ?? globalThis.fetch
  const validateWidget = options.validateWidget ?? protocolValidateWidget
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("timeoutMs must be a positive finite number")
  }
  const endpoint = configured ? endpointFor(baseUrl) : null

  async function generate(prompt) {
    if (!configured) {
      throw new GenerateError(503, "MODEL_UNAVAILABLE", "Agent generation is not configured")
    }
    if (typeof prompt !== "string") {
      throw new GenerateError(400, "INVALID_PROMPT", "Prompt must be a non-empty string")
    }
    const userPrompt = prompt.trim()
    if (userPrompt.length === 0) {
      throw new GenerateError(400, "INVALID_PROMPT", "Prompt must be a non-empty string")
    }
    if (Array.from(userPrompt).length > MAX_PROMPT_LENGTH) {
      throw new GenerateError(
        400,
        "INVALID_PROMPT",
        `Prompt exceeds ${MAX_PROMPT_LENGTH} characters`
      )
    }
    if (typeof fetchImpl !== "function") {
      throw new GenerateError(502, "MODEL_REQUEST_FAILED", "Model transport is unavailable")
    }

    const controller = new AbortController()
    let timedOutError = null
    let timer
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => {
        timedOutError = new GenerateError(
          504,
          "GENERATE_TIMEOUT",
          `Model request timed out after ${timeoutMs} ms`
        )
        controller.abort()
        resolve(Promise.reject(timedOutError))
      }, timeoutMs)
    })
    const requestBody = {
      model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt }
      ],
      max_tokens: MAX_OUTPUT_TOKENS
    }

    try {
      const response = await Promise.race([
        fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal
        }),
        timeoutPromise
      ])
      if (!response || typeof response !== "object") {
        throw new GenerateError(502, "MODEL_REQUEST_FAILED", "Model transport returned no response")
      }
      if (!response.ok) {
        releaseFailedResponse(response, controller)
        throw new GenerateError(
          502,
          "MODEL_HTTP_ERROR",
          `Model endpoint returned HTTP ${response.status}`
        )
      }
      const text = await readLimitedText(response, timeoutPromise, controller)
      let envelope
      try {
        envelope = JSON.parse(text)
      } catch {
        throw new GenerateError(502, "MODEL_PARSE_ERROR", "Model response was not valid JSON")
      }
      const content =
        envelope && typeof envelope === "object"
          ? envelope.choices?.[0]?.message?.content
          : undefined
      if (typeof content !== "string") {
        throw new GenerateError(
          502,
          "MODEL_PARSE_ERROR",
          "Model response did not contain message content"
        )
      }
      let widget
      try {
        widget = JSON.parse(content.trim())
      } catch {
        throw new GenerateError(
          502,
          "MODEL_PARSE_ERROR",
          "Model message content was not valid JSON"
        )
      }
      try {
        await validateWidget(widget)
      } catch {
        throw new GenerateError(
          502,
          "MODEL_INVALID_WIDGET",
          "Model returned an invalid widget package"
        )
      }
      return { widget }
    } catch (error) {
      if (error instanceof GenerateError) throw error
      if (timedOutError) throw timedOutError
      if (error?.name === "AbortError" || error?.name === "TimeoutError") {
        throw new GenerateError(
          504,
          "GENERATE_TIMEOUT",
          `Model request timed out after ${timeoutMs} ms`
        )
      }
      throw new GenerateError(502, "MODEL_REQUEST_FAILED", "Model request failed")
    } finally {
      clearTimeout(timer)
    }
  }

  return { generate }
}
