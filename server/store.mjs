import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/
const FAMILY_SET = new Set(["small", "medium", "large"])
const IMAGE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
const MAX_PARAM_LENGTH = 512
const LOCK_DIRECTORY = ".store.lock"
const LOCK_TIMEOUT_MS = 5000
const LOCK_RETRY_MS = 2

export class StoreError extends Error {
  constructor(status, code, message, options) {
    super(message, options)
    this.name = "StoreError"
    this.status = status
    this.code = code
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function codePointLength(value) {
  return Array.from(value).length
}

function compareIds(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function corrupted(message, cause) {
  return new StoreError(500, "STORE_CORRUPTED", message, cause ? { cause } : undefined)
}

function encodeStorageId(id) {
  return Buffer.from(id, "utf8").toString("hex")
}

function decodeStorageId(encoded) {
  if (
    typeof encoded !== "string" ||
    encoded.length === 0 ||
    encoded.length % 2 !== 0 ||
    !/^[0-9a-f]+$/.test(encoded)
  ) {
    throw corrupted(`Invalid storage id encoding: ${encoded}`)
  }
  const id = Buffer.from(encoded, "hex").toString("utf8")
  if (!ID_PATTERN.test(id) || encodeStorageId(id) !== encoded) {
    throw corrupted(`Invalid storage id encoding: ${encoded}`)
  }
  return id
}

function viewIsXml11(widget, family) {
  const svg =
    isPlainObject(widget.views) && typeof widget.views[family] === "string"
      ? widget.views[family]
      : ""
  const declaration = /^\s*<\?xml\b[^>]*\bversion\s*=\s*["']([^"']+)["']/i.exec(svg)
  return Boolean(declaration && declaration[1] === "1.1")
}

function isValidXmlText(value, xml11) {
  for (const character of value) {
    const code = character.codePointAt(0)
    if (code === 0x9 || code === 0xa || code === 0xd) continue
    if (code < 0x20) return false
    if (xml11) {
      if (code >= 0x7f && code <= 0x84) return false
      if (code === 0x85) continue
      if (code >= 0x86 && code <= 0x9f) return false
    }
    if (code >= 0x20 && code <= 0xd7ff) continue
    if (code >= 0xe000 && code <= 0xfffd) continue
    if (code >= 0x10000 && code <= 0x10ffff) continue
    return false
  }
  return true
}

function isParamRenderError(error) {
  return error instanceof Error && /^Invalid (?:params|SVG):/.test(error.message)
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function validateSlotId(slotId) {
  if (typeof slotId !== "string" || !ID_PATTERN.test(slotId)) {
    throw new StoreError(422, "INVALID_SLOT", "Invalid slot id")
  }
  return slotId
}

function parseSlotInput(input) {
  if (!isPlainObject(input)) {
    throw new StoreError(422, "INVALID_SLOT", "Slot payload must be an object")
  }
  const { widgetId, version, family, params, expectedRevision } = input
  if (typeof widgetId !== "string" || !ID_PATTERN.test(widgetId)) {
    throw new StoreError(422, "INVALID_SLOT", "Invalid widgetId")
  }
  if (!Number.isInteger(version) || version < 1) {
    throw new StoreError(422, "INVALID_SLOT", "Invalid widget version")
  }
  if (!FAMILY_SET.has(family)) {
    throw new StoreError(422, "INVALID_FAMILY", "Invalid widget family")
  }
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw new StoreError(422, "INVALID_REVISION", "Invalid expectedRevision")
  }
  if (params !== undefined && !isPlainObject(params)) {
    throw new StoreError(422, "INVALID_PARAMS", "Params must be an object")
  }
  return { widgetId, version, family, params: params ?? {}, expectedRevision }
}

function normalizeParams(widget, rawParams, family) {
  const defaults = widget.defaults
  if (!isPlainObject(defaults)) throw corrupted("Stored widget defaults are invalid")
  const provided = rawParams ?? {}
  if (!isPlainObject(provided)) {
    throw new StoreError(422, "INVALID_PARAMS", "Params must be an object")
  }
  const xml11 = viewIsXml11(widget, family)
  for (const [key, value] of Object.entries(provided)) {
    if (!hasOwn(defaults, key)) {
      throw new StoreError(422, "INVALID_PARAMS", `Unknown parameter: ${key}`)
    }
    if (typeof value !== "string") {
      throw new StoreError(422, "INVALID_PARAMS", `Parameter ${key} must be a string`)
    }
    if (codePointLength(value) > MAX_PARAM_LENGTH) {
      throw new StoreError(422, "INVALID_PARAMS", `Parameter ${key} exceeds 512 characters`)
    }
    if (!isValidXmlText(value, xml11)) {
      throw new StoreError(
        422,
        "INVALID_PARAMS",
        `Parameter ${key} contains characters that cannot be rendered`
      )
    }
  }
  const effective = {}
  for (const [key, defaultValue] of Object.entries(defaults)) {
    effective[key] = hasOwn(provided, key) ? provided[key] : defaultValue
  }
  return effective
}

function hasView(widget, family) {
  return isPlainObject(widget.views) && hasOwn(widget.views, family)
}

function validateWidgetInput(widget, validateWidget) {
  let validated
  try {
    validated = validateWidget(widget)
  } catch (error) {
    throw new StoreError(
      422,
      "INVALID_WIDGET",
      error instanceof Error ? error.message : "Invalid widget",
      { cause: error }
    )
  }
  if (
    !isPlainObject(validated) ||
    typeof validated.id !== "string" ||
    !ID_PATTERN.test(validated.id) ||
    !isPlainObject(validated.views) ||
    !isPlainObject(validated.defaults)
  ) {
    throw new StoreError(422, "INVALID_WIDGET", "Widget is missing storage fields")
  }
  return validated
}

function parseStoredWidget(raw, widgetId, version, filePath, validateWidget) {
  if (!isPlainObject(raw) || raw.version !== version) {
    throw corrupted(`Corrupted widget record: ${filePath}`)
  }
  if (!isPlainObject(raw.widget) || raw.widget.id !== widgetId) {
    throw corrupted(`Corrupted widget record: ${filePath}`)
  }
  try {
    const validated = validateWidget(raw.widget)
    if (!isPlainObject(validated) || validated.id !== widgetId) {
      throw new Error("validator returned an invalid widget")
    }
  } catch (error) {
    throw corrupted(`Corrupted widget record: ${filePath}`, error)
  }
  return { version, widget: raw.widget }
}

function parseStoredSlot(raw, slotId, filePath) {
  if (!isPlainObject(raw)) throw corrupted(`Corrupted slot record: ${filePath}`)
  if (raw.id !== slotId || typeof raw.id !== "string" || !ID_PATTERN.test(raw.id)) {
    throw corrupted(`Corrupted slot record: ${filePath}`)
  }
  if (typeof raw.widgetId !== "string" || !ID_PATTERN.test(raw.widgetId)) {
    throw corrupted(`Corrupted slot record: ${filePath}`)
  }
  if (!Number.isInteger(raw.version) || raw.version < 1) {
    throw corrupted(`Corrupted slot record: ${filePath}`)
  }
  if (!FAMILY_SET.has(raw.family)) throw corrupted(`Corrupted slot record: ${filePath}`)
  if (!isPlainObject(raw.params)) throw corrupted(`Corrupted slot record: ${filePath}`)
  const params = {}
  for (const [key, value] of Object.entries(raw.params)) {
    if (typeof value !== "string") throw corrupted(`Corrupted slot record: ${filePath}`)
    params[key] = value
  }
  if (!Number.isInteger(raw.revision) || raw.revision < 1) {
    throw corrupted(`Corrupted slot record: ${filePath}`)
  }
  return {
    id: raw.id,
    widgetId: raw.widgetId,
    version: raw.version,
    family: raw.family,
    params,
    revision: raw.revision
  }
}

export function createStore({ dataDir, validateWidget, renderWidget, fs: fsImpl = fs } = {}) {
  if (typeof dataDir !== "string" || dataDir.trim() === "") {
    throw new TypeError("dataDir is required")
  }
  if (typeof validateWidget !== "function") {
    throw new TypeError("validateWidget is required")
  }
  if (typeof renderWidget !== "function") {
    throw new TypeError("renderWidget is required")
  }
  if (
    !fsImpl ||
    typeof fsImpl.readFile !== "function" ||
    typeof fsImpl.readdir !== "function" ||
    typeof fsImpl.writeFile !== "function" ||
    typeof fsImpl.rename !== "function" ||
    typeof fsImpl.mkdir !== "function" ||
    typeof fsImpl.rm !== "function"
  ) {
    throw new TypeError("fs must provide readFile, readdir, writeFile, rename, mkdir, and rm")
  }

  const rootDir = path.resolve(dataDir)
  const widgetsDir = path.join(rootDir, "widgets")
  const slotsDir = path.join(rootDir, "slots")
  let writeTail = Promise.resolve()

  async function acquireStoreLock() {
    const lockPath = path.join(rootDir, LOCK_DIRECTORY)
    try {
      await fsImpl.mkdir(rootDir, { recursive: true })
    } catch (error) {
      throw new StoreError(
        500,
        "STORE_LOCK_FAILED",
        `Failed to prepare data directory: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      )
    }
    const deadline = Date.now() + LOCK_TIMEOUT_MS
    while (true) {
      try {
        await fsImpl.mkdir(lockPath, { recursive: false })
        return async () => {
          try {
            await fsImpl.rm(lockPath, { recursive: true, force: true })
          } catch (error) {
            throw new StoreError(
              500,
              "STORE_LOCK_FAILED",
              `Failed to release store lock: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error }
            )
          }
        }
      } catch (error) {
        if (!error || error.code !== "EEXIST") {
          throw new StoreError(
            500,
            "STORE_LOCK_FAILED",
            `Failed to acquire store lock: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error }
          )
        }
        if (Date.now() >= deadline) {
          throw new StoreError(500, "STORE_LOCK_TIMEOUT", "Timed out waiting for store lock")
        }
        await delay(LOCK_RETRY_MS)
      }
    }
  }

  function withWriteLock(operation) {
    const run = async () => {
      const release = await acquireStoreLock()
      let result
      let failure = null
      try {
        result = await operation()
      } catch (error) {
        failure = error
      }
      try {
        await release()
      } catch (releaseError) {
        if (failure) console.error("store: failed to release lock after error", releaseError)
        else failure = releaseError
      }
      if (failure) throw failure
      return result
    }
    const result = writeTail.then(run, run)
    writeTail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  function widgetDir(widgetId) {
    return path.join(widgetsDir, encodeStorageId(widgetId))
  }

  function widgetFilePath(widgetId, version) {
    return path.join(widgetDir(widgetId), `${version}.json`)
  }

  function slotFilePath(slotId) {
    return path.join(slotsDir, `${encodeStorageId(slotId)}.json`)
  }

  async function listDirectory(directory) {
    try {
      return await fsImpl.readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error && error.code === "ENOENT") return []
      throw new StoreError(
        500,
        "STORE_ERROR",
        `Failed to list ${directory}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      )
    }
  }

  async function readJsonFile(filePath) {
    let text
    try {
      text = await fsImpl.readFile(filePath, "utf8")
    } catch (error) {
      if (error && error.code === "ENOENT") return { missing: true }
      throw new StoreError(
        500,
        "STORE_ERROR",
        `Failed to read ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      )
    }
    try {
      return { missing: false, value: JSON.parse(text) }
    } catch (error) {
      throw corrupted(`Corrupted JSON in ${filePath}`, error)
    }
  }

  async function atomicWriteJson(filePath, value) {
    const directory = path.dirname(filePath)
    const tempPath = path.join(directory, `.tmp-${randomUUID()}-${path.basename(filePath)}`)
    const content = `${JSON.stringify(value)}\n`
    try {
      await fsImpl.mkdir(directory, { recursive: true })
      await fsImpl.writeFile(tempPath, content, { encoding: "utf8", flag: "wx" })
      await fsImpl.rename(tempPath, filePath)
    } catch (error) {
      try {
        await fsImpl.rm(tempPath, { force: true })
      } catch (cleanupError) {
        console.error("store: failed to remove temp file", tempPath, cleanupError)
      }
      if (error instanceof StoreError) throw error
      throw new StoreError(
        500,
        "STORE_WRITE_FAILED",
        `Failed to write ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      )
    }
  }

  async function listWidgetVersionNumbers(widgetId) {
    const entries = await listDirectory(widgetDir(widgetId))
    const versions = []
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      if (!entry.isFile()) {
        throw corrupted(`Unexpected entry in widget directory: ${entry.name}`)
      }
      const match = /^([1-9][0-9]*)\.json$/.exec(entry.name)
      if (!match) {
        throw corrupted(`Unexpected file in widget directory: ${entry.name}`)
      }
      versions.push(Number(match[1]))
    }
    versions.sort((left, right) => left - right)
    return versions
  }

  async function readWidgetVersion(widgetId, version) {
    const filePath = widgetFilePath(widgetId, version)
    const read = await readJsonFile(filePath)
    if (read.missing) {
      const entries = await listDirectory(widgetDir(widgetId))
      if (entries.length === 0) {
        throw new StoreError(404, "WIDGET_NOT_FOUND", `Widget not found: ${widgetId}`)
      }
      throw new StoreError(
        404,
        "WIDGET_VERSION_NOT_FOUND",
        `Widget version not found: ${widgetId}@${version}`
      )
    }
    return parseStoredWidget(read.value, widgetId, version, filePath, validateWidget)
  }

  async function readSlotFile(slotId) {
    const filePath = slotFilePath(slotId)
    const read = await readJsonFile(filePath)
    if (read.missing) return null
    return parseStoredSlot(read.value, slotId, filePath)
  }

  async function renderImage(widget, family, params, paramErrorsAs422 = false) {
    let image
    try {
      image = await renderWidget(widget, family, params)
    } catch (error) {
      if (paramErrorsAs422 && isParamRenderError(error)) {
        throw new StoreError(
          422,
          "INVALID_PARAMS",
          error instanceof Error ? error.message : "Invalid params",
          { cause: error }
        )
      }
      throw new StoreError(
        500,
        "RENDER_FAILED",
        error instanceof Error ? error.message : "Render failed",
        { cause: error }
      )
    }
    if (
      typeof image !== "string" ||
      image.length === 0 ||
      image.length % 4 !== 0 ||
      !IMAGE_BASE64.test(image) ||
      !image.startsWith("iVBORw0KGgo")
    ) {
      throw new StoreError(
        500,
        "RENDER_FAILED",
        "renderWidget must return PNG base64 without prefix"
      )
    }
    return image
  }

  async function putWidget(widget) {
    const validated = validateWidgetInput(widget, validateWidget)
    return withWriteLock(async () => {
      const versions = await listWidgetVersionNumbers(validated.id)
      const nextVersion = versions.length === 0 ? 1 : versions[versions.length - 1] + 1
      await atomicWriteJson(widgetFilePath(validated.id, nextVersion), {
        version: nextVersion,
        widget: validated
      })
      return { widget: validated, version: nextVersion }
    })
  }

  async function listWidgets() {
    const entries = await listDirectory(widgetsDir)
    const ids = []
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      if (!entry.isDirectory()) {
        throw corrupted(`Unexpected entry in widgets directory: ${entry.name}`)
      }
      ids.push(decodeStorageId(entry.name))
    }
    ids.sort(compareIds)
    const result = []
    for (const widgetId of ids) {
      const versions = await listWidgetVersionNumbers(widgetId)
      for (const version of versions) {
        const record = await readWidgetVersion(widgetId, version)
        result.push({ widget: record.widget, version: record.version })
      }
    }
    return result
  }

  async function putSlot(slotId, input) {
    validateSlotId(slotId)
    const parsed = parseSlotInput(input)
    return withWriteLock(async () => {
      const storedWidget = await readWidgetVersion(parsed.widgetId, parsed.version)
      if (!hasView(storedWidget.widget, parsed.family)) {
        throw new StoreError(
          422,
          "UNSUPPORTED_FAMILY",
          `Widget ${parsed.widgetId}@${parsed.version} does not declare view: ${parsed.family}`
        )
      }
      const effectiveParams = normalizeParams(storedWidget.widget, parsed.params, parsed.family)
      await renderImage(storedWidget.widget, parsed.family, effectiveParams, true)
      const existing = await readSlotFile(slotId)
      let revision
      if (parsed.expectedRevision === 0) {
        if (existing) {
          throw new StoreError(409, "REVISION_CONFLICT", `Slot already exists: ${slotId}`)
        }
        revision = 1
      } else {
        if (!existing) {
          throw new StoreError(404, "SLOT_NOT_FOUND", `Slot not found: ${slotId}`)
        }
        if (existing.revision !== parsed.expectedRevision) {
          throw new StoreError(
            409,
            "REVISION_CONFLICT",
            `Expected revision ${parsed.expectedRevision}, current revision is ${existing.revision}`
          )
        }
        revision = existing.revision + 1
      }
      const slot = {
        id: slotId,
        widgetId: parsed.widgetId,
        version: parsed.version,
        family: parsed.family,
        params: effectiveParams,
        revision
      }
      await atomicWriteJson(slotFilePath(slotId), slot)
      return slot
    })
  }

  async function listSlots() {
    const entries = await listDirectory(slotsDir)
    const slots = []
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        throw corrupted(`Unexpected entry in slots directory: ${entry.name}`)
      }
      const slotId = decodeStorageId(entry.name.slice(0, -5))
      const slot = await readSlotFile(slotId)
      if (!slot) throw corrupted(`Slot file disappeared: ${entry.name}`)
      slots.push(slot)
    }
    slots.sort((left, right) => compareIds(left.id, right.id))
    return slots
  }

  async function getSnapshot(slotId, family) {
    validateSlotId(slotId)
    if (!FAMILY_SET.has(family)) {
      throw new StoreError(422, "INVALID_FAMILY", "family is required")
    }
    const slot = await readSlotFile(slotId)
    if (!slot) {
      throw new StoreError(404, "SLOT_NOT_FOUND", `Slot not found: ${slotId}`)
    }
    if (slot.family !== family) {
      throw new StoreError(
        409,
        "FAMILY_MISMATCH",
        `Slot ${slotId} uses family ${slot.family}, not ${family}`
      )
    }
    const storedWidget = await readWidgetVersion(slot.widgetId, slot.version)
    if (!hasView(storedWidget.widget, slot.family)) {
      throw corrupted(`Stored slot ${slotId} references a missing view: ${slot.family}`)
    }
    let params
    try {
      params = normalizeParams(storedWidget.widget, slot.params, slot.family)
    } catch (error) {
      throw corrupted(`Stored slot ${slotId} has invalid params`, error)
    }
    const image = await renderImage(storedWidget.widget, slot.family, params)
    return {
      protocol: 1,
      slotId: slot.id,
      revision: slot.revision,
      family: slot.family,
      image
    }
  }

  async function preview(widget, family, params) {
    const validated = validateWidgetInput(widget, validateWidget)
    if (!FAMILY_SET.has(family)) {
      throw new StoreError(422, "INVALID_FAMILY", "Invalid preview family")
    }
    if (!hasView(validated, family)) {
      throw new StoreError(422, "UNSUPPORTED_FAMILY", `Widget does not declare view: ${family}`)
    }
    const effectiveParams = normalizeParams(validated, params, family)
    const image = await renderImage(validated, family, effectiveParams, true)
    return { image }
  }

  return { putWidget, listWidgets, putSlot, listSlots, getSnapshot, preview }
}
