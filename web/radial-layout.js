const DEFAULT_CARD_WIDTH = 160
const DEFAULT_CARD_HEIGHT = 120
const DEFAULT_GAP = 40
const SLOTS_PER_RING = 6
const RING_ANGLE_OFFSET = 15
const HIT_EPSILON = 1e-9

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value)
}

function normalizeOptions(options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("options must be an object")
  }
  const cardWidth = options.cardWidth === undefined ? DEFAULT_CARD_WIDTH : options.cardWidth
  const cardHeight = options.cardHeight === undefined ? DEFAULT_CARD_HEIGHT : options.cardHeight
  const gap = options.gap === undefined ? DEFAULT_GAP : options.gap
  const ringCount = options.ringCount

  if (!isFiniteNumber(cardWidth) || cardWidth <= 0) {
    throw new RangeError("cardWidth must be a positive finite number")
  }
  if (!isFiniteNumber(cardHeight) || cardHeight <= 0) {
    throw new RangeError("cardHeight must be a positive finite number")
  }
  if (!isFiniteNumber(gap) || gap <= 0) {
    throw new RangeError("gap must be a positive finite number")
  }
  if (ringCount !== undefined && (!Number.isInteger(ringCount) || ringCount < 1)) {
    throw new RangeError("ringCount must be a positive integer")
  }
  const cardRadius = Math.hypot(cardWidth / 2, cardHeight / 2)
  const ringStep = cardRadius * 2 + gap
  if (!Number.isFinite(ringStep)) {
    throw new RangeError("card dimensions and gap produce non-finite ring spacing")
  }
  return { cardWidth, cardHeight, gap, ringCount, ringStep }
}

export function normalizeRadialItems(items) {
  if (!Array.isArray(items)) {
    throw new TypeError("items must be an array")
  }
  const ids = []
  const seen = new Set()
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (
      item === null ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      item.id.length === 0
    ) {
      throw new TypeError(`items[${index}] must have a non-empty string id`)
    }
    if (seen.has(item.id)) {
      throw new RangeError("item ids must be unique")
    }
    seen.add(item.id)
    ids.push(item.id)
  }
  return ids
}

function totalSlots(ringCount) {
  return 1 + (SLOTS_PER_RING / 2) * ringCount * (ringCount - 1)
}

function minimumRingCount(itemCount) {
  let ringCount = 1
  while (totalSlots(ringCount) < itemCount) {
    ringCount += 1
  }
  return ringCount
}

function assertLayoutGeometry(ringStep, ringCount) {
  if (!Number.isSafeInteger(totalSlots(ringCount))) {
    throw new RangeError("options produce too many layout slots")
  }
  if (!Number.isFinite(ringStep * (ringCount - 1))) {
    throw new RangeError("options produce non-finite ring geometry")
  }
}

function normalizeDegrees(degrees) {
  const normalized = degrees % 360
  return normalized < 0 ? normalized + 360 : normalized
}

function makeInstanceId(ring, index, sourceId) {
  return `r${ring}:i${index}:${sourceId}`
}

export function getRadialRingCapacity(ring) {
  return SLOTS_PER_RING * ring
}

export function getRadialSlotAngle(ring, index) {
  return (ring - 1) * RING_ANGLE_OFFSET + (index * 360) / getRadialRingCapacity(ring)
}

export function getRadialMetrics(options = {}) {
  const { cardWidth, cardHeight, gap, ringStep } = normalizeOptions(options)
  return { cardWidth, cardHeight, gap, ringStep }
}

export function createRadialItem(sourceIds, ring, index, metrics) {
  const ordinal = ring === 0 ? 0 : 1 + (SLOTS_PER_RING / 2) * ring * (ring - 1) + index
  const sourceId = sourceIds[ordinal % sourceIds.length]
  if (ring === 0) {
    return {
      id: makeInstanceId(0, 0, sourceId),
      sourceId,
      x: 0,
      y: 0,
      width: metrics.cardWidth,
      height: metrics.cardHeight,
      rotation: 0,
      ring: 0,
      index: 0
    }
  }
  const radius = metrics.ringStep * ring
  const angleDegrees = getRadialSlotAngle(ring, index)
  const angleRadians = (angleDegrees * Math.PI) / 180
  return {
    id: makeInstanceId(ring, index, sourceId),
    sourceId,
    x: Math.cos(angleRadians) * radius,
    y: Math.sin(angleRadians) * radius,
    width: metrics.cardWidth,
    height: metrics.cardHeight,
    rotation: normalizeDegrees(angleDegrees),
    ring,
    index
  }
}

export function layoutRadialItems(items, options = {}) {
  const ids = normalizeRadialItems(items)
  const { ringCount: requestedRingCount } = normalizeOptions(options)
  const metrics = getRadialMetrics(options)
  const ringCount =
    requestedRingCount === undefined
      ? ids.length === 0
        ? 1
        : minimumRingCount(ids.length)
      : requestedRingCount
  assertLayoutGeometry(metrics.ringStep, ringCount)
  if (ids.length === 0) return []

  const laidOut = [createRadialItem(ids, 0, 0, metrics)]
  for (let ring = 1; ring < ringCount; ring += 1) {
    const capacity = SLOTS_PER_RING * ring
    for (let index = 0; index < capacity; index += 1) {
      laidOut.push(createRadialItem(ids, ring, index, metrics))
    }
  }
  return laidOut
}

function assertPoint(point, name) {
  if (
    point === null ||
    typeof point !== "object" ||
    !isFiniteNumber(point.x) ||
    !isFiniteNumber(point.y)
  ) {
    throw new TypeError(`${name} must have finite numeric x and y`)
  }
}

export function getViewportTransform(viewport = {}) {
  if (viewport === null || typeof viewport !== "object" || Array.isArray(viewport)) {
    throw new TypeError("viewport must be an object")
  }
  const scale = viewport.scale === undefined ? 1 : viewport.scale
  const offsetX = viewport.offsetX === undefined ? 0 : viewport.offsetX
  const offsetY = viewport.offsetY === undefined ? 0 : viewport.offsetY
  if (!isFiniteNumber(scale) || scale <= 0) {
    throw new RangeError("viewport scale must be a positive finite number")
  }
  if (!isFiniteNumber(offsetX) || !isFiniteNumber(offsetY)) {
    throw new RangeError("viewport offsets must be finite numbers")
  }
  return { scale, offsetX, offsetY }
}

function assertTransform(transform) {
  if (
    transform === null ||
    typeof transform !== "object" ||
    !isFiniteNumber(transform.scale) ||
    transform.scale <= 0 ||
    !isFiniteNumber(transform.offsetX) ||
    !isFiniteNumber(transform.offsetY)
  ) {
    throw new TypeError("transform must come from getViewportTransform")
  }
}

export function transformPoint(point, transform) {
  assertPoint(point, "point")
  assertTransform(transform)
  return {
    x: point.x * transform.scale + transform.offsetX,
    y: point.y * transform.scale + transform.offsetY
  }
}

export function inverseTransformPoint(point, transform) {
  assertPoint(point, "point")
  assertTransform(transform)
  return {
    x: (point.x - transform.offsetX) / transform.scale,
    y: (point.y - transform.offsetY) / transform.scale
  }
}

export function hitTestRadialItems(point, laidOut) {
  assertPoint(point, "point")
  if (!Array.isArray(laidOut)) {
    throw new TypeError("laidOut must be an array")
  }
  for (let position = laidOut.length - 1; position >= 0; position -= 1) {
    const item = laidOut[position]
    const radians = (item.rotation * Math.PI) / 180
    const cos = Math.cos(radians)
    const sin = Math.sin(radians)
    const dx = point.x - item.x
    const dy = point.y - item.y
    const localX = dx * cos + dy * sin
    const localY = -dx * sin + dy * cos
    if (
      Math.abs(localX) <= item.width / 2 + HIT_EPSILON &&
      Math.abs(localY) <= item.height / 2 + HIT_EPSILON
    ) {
      return item
    }
  }
  return null
}
