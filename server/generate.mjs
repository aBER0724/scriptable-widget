const DEFAULT_TIMEOUT_MS = 15000
const MAX_PROMPT_LENGTH = 2000
const MAX_OUTPUT_TOKENS = 4096
const MAX_RESPONSE_BYTES = 256 * 1024
// Lazy path keeps the adapter importable while the protocol module is merged separately.
const PROTOCOL_MODULE = ["..", "protocol", "index.mjs"].join("/")

const SYSTEM_PROMPT =
  "You generate one Agent Widget v1 package. Reply with only a single JSON object, no markdown, no code fences, and no extra text. " +
  'The JSON schema is {"protocol":1,"id":"a-zA-Z0-9_- up to 64 chars","name":"non-empty string","views":{"small"?:SVG,"medium"?:SVG,"large"?:SVG},"defaults":{"param":"string"}} with no extra top-level fields. ' +
  'views must contain at least one of small, medium, or large; each SVG must be a complete static SVG with viewBox="0 0 160 160" for small, "0 0 344 160" for medium, or "0 0 344 360" for large, and must not contain scripts, styles, event attributes, or external resources. ' +
  "Parameter placeholders {{key}} may appear only in text content and must be declared in defaults."

export class GenerateError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = "GenerateError"
    this.status = status
    this.code = code
  }
}

async function validateWithProtocol(widget) {
  let protocol
  try {
    protocol = await import(PROTOCOL_MODULE)
  } catch {
    throw new GenerateError(500, "VALIDATOR_UNAVAILABLE", "Widget validator is unavailable")
  }
  return protocol.validateWidget(widget)
}

function readEnv(env, name) {
  const value = env?.[name]
  return typeof value === "string" ? value.trim() : ""
}

function endpointFor(baseUrl) {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`
}

export function createGenerator(options = {}) {
  const env = options.env ?? process.env
  const baseUrl = readEnv(env, "OPENAI_BASE_URL")
  const model = readEnv(env, "OPENAI_MODEL")
  const apiKey = readEnv(env, "OPENAI_API_KEY")
  const configured = baseUrl.length > 0 && model.length > 0 && apiKey.length > 0
  const fetchImpl = options.fetchImpl ?? options.transport ?? globalThis.fetch
  const validateWidget = options.validateWidget ?? validateWithProtocol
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
        throw new GenerateError(
          502,
          "MODEL_HTTP_ERROR",
          `Model endpoint returned HTTP ${response.status}`
        )
      }
      const text = await Promise.race([response.text(), timeoutPromise])
      if (typeof text !== "string") {
        throw new GenerateError(502, "MODEL_PARSE_ERROR", "Model response body is not text")
      }
      if (new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) {
        throw new GenerateError(
          502,
          "MODEL_RESPONSE_TOO_LARGE",
          `Model response exceeds ${MAX_RESPONSE_BYTES} bytes`
        )
      }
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
      } catch (error) {
        if (error instanceof GenerateError) throw error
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
