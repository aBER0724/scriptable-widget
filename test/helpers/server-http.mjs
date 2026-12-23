import assert from "node:assert/strict"
import http from "node:http"

export async function request(
  baseUrl,
  pathname,
  { method = "GET", token, body, headers = {} } = {}
) {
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

export async function expectError(promise, status, code) {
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

export function pngDimensions(base64) {
  assert.match(base64, /^iVBORw0KGgo/)
  const bytes = Buffer.from(base64, "base64")
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

export function rawChunkedRequest(baseUrl, pathname, token, chunks) {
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
