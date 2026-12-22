import {
  createRadialItem,
  getRadialMetrics,
  getRadialRingCapacity,
  getRadialSlotAngle,
  getViewportTransform,
  inverseTransformPoint,
  normalizeRadialItems
} from "./radial-layout.js"

export const RADIAL_DISPLAY_OPTIONS = Object.freeze({
  cardWidth: 258,
  cardHeight: 120,
  gap: 40,
  centerScale: 1.15
})

const MIN_INITIAL_SCALE = 0.55
const FIT_PADDING = 24
const ANGLE_EPSILON = 1e-9

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value)
}

function normalizeViewportSize(viewportSize) {
  if (
    viewportSize === null ||
    typeof viewportSize !== "object" ||
    !isFiniteNumber(viewportSize.width) ||
    !isFiniteNumber(viewportSize.height) ||
    viewportSize.width <= 0 ||
    viewportSize.height <= 0
  ) {
    throw new RangeError("viewportSize must have positive finite width and height")
  }
  return { width: viewportSize.width, height: viewportSize.height }
}

function normalizeCanvasRect(rect) {
  if (
    rect === null ||
    typeof rect !== "object" ||
    !isFiniteNumber(rect.x) ||
    !isFiniteNumber(rect.y) ||
    !isFiniteNumber(rect.width) ||
    !isFiniteNumber(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    throw new RangeError("viewport rect must have finite x, y and positive width and height")
  }
  return rect
}

function normalizeDisplayOptions(options = RADIAL_DISPLAY_OPTIONS) {
  const centerScale = options.centerScale === undefined ? 1.15 : options.centerScale
  if (!isFiniteNumber(centerScale) || centerScale <= 0) {
    throw new RangeError("centerScale must be a positive finite number")
  }
  return { metrics: getRadialMetrics(options), centerScale }
}

function normalizeDegrees(degrees) {
  const normalized = degrees % 360
  return normalized < 0 ? normalized + 360 : normalized
}

export function getRadialViewportRect(viewportSize, viewportState = {}) {
  const { width, height } = normalizeViewportSize(viewportSize)
  const transform = getViewportTransform(viewportState)
  const topLeft = inverseTransformPoint({ x: 0, y: 0 }, transform)
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: width / transform.scale,
    height: height / transform.scale
  }
}

export function getInitialRadialScale(viewportSize, options = RADIAL_DISPLAY_OPTIONS) {
  const { width, height } = normalizeViewportSize(viewportSize)
  const { metrics, centerScale } = normalizeDisplayOptions(options)
  const baseRadius = Math.hypot(metrics.cardWidth / 2, metrics.cardHeight / 2)
  const cardRadius = baseRadius * Math.max(1, centerScale)
  const extent = metrics.ringStep + cardRadius
  const fit = Math.min(width, height) / (2 * (extent + FIT_PADDING))
  return Math.min(1, Math.max(MIN_INITIAL_SCALE, fit))
}

function rectangularArc(minX, minY, maxX, maxY) {
  if (minX <= 0 && maxX >= 0 && minY <= 0 && maxY >= 0) {
    return { start: 0, span: 360 }
  }
  const angles = [
    [minX, minY],
    [minX, maxY],
    [maxX, minY],
    [maxX, maxY]
  ]
    .map(([x, y]) => normalizeDegrees((Math.atan2(y, x) * 180) / Math.PI))
    .sort((a, b) => a - b)
  let largestGap = -Infinity
  let gapIndex = 0
  for (let index = 0; index < angles.length; index += 1) {
    const next = index === angles.length - 1 ? angles[0] + 360 : angles[index + 1]
    const gap = next - angles[index]
    if (gap > largestGap) {
      largestGap = gap
      gapIndex = index
    }
  }
  return {
    start: angles[(gapIndex + 1) % angles.length],
    span: 360 - largestGap
  }
}

function candidateSlotIndices(ring, arc) {
  const capacity = getRadialRingCapacity(ring)
  if (arc.span >= 360 - ANGLE_EPSILON) {
    const indices = []
    for (let index = 0; index < capacity; index += 1) indices.push(index)
    return indices
  }
  const offset = getRadialSlotAngle(ring, 0)
  const slotAngle = 360 / capacity
  const first = Math.floor(normalizeDegrees(arc.start - offset) / slotAngle)
  const maxCount = Math.min(capacity, Math.ceil(arc.span / slotAngle) + 4)
  const indices = new Set()
  for (let step = -1; step <= maxCount; step += 1) {
    const raw = first + step
    const index = ((raw % capacity) + capacity) % capacity
    const angle = normalizeDegrees(offset + index * slotAngle)
    const delta = normalizeDegrees(angle - arc.start)
    if (delta <= arc.span + ANGLE_EPSILON) indices.add(index)
  }
  return [...indices].sort((a, b) => a - b)
}

export function layoutVisibleRadialItems(items, viewport, options = RADIAL_DISPLAY_OPTIONS) {
  const sourceIds = normalizeRadialItems(items)
  const { metrics, centerScale } = normalizeDisplayOptions(options)
  const rect = normalizeCanvasRect(viewport)
  if (sourceIds.length === 0) return []

  const baseRadius = Math.hypot(metrics.cardWidth / 2, metrics.cardHeight / 2)
  const margin = baseRadius * Math.max(1, centerScale)
  const minX = rect.x - margin
  const maxX = rect.x + rect.width + margin
  const minY = rect.y - margin
  const maxY = rect.y + rect.height + margin
  const minDx = minX > 0 ? minX : maxX < 0 ? -maxX : 0
  const minDy = minY > 0 ? minY : maxY < 0 ? -maxY : 0
  const minDistance = Math.hypot(minDx, minDy)
  const maxDistance = Math.max(
    Math.hypot(minX, minY),
    Math.hypot(minX, maxY),
    Math.hypot(maxX, minY),
    Math.hypot(maxX, maxY)
  )
  const kMin = Math.max(1, Math.ceil(minDistance / metrics.ringStep - ANGLE_EPSILON))
  const kMax = Math.floor(maxDistance / metrics.ringStep + ANGLE_EPSILON)
  const arc = rectangularArc(minX, minY, maxX, maxY)
  const visible = []

  if (minX <= 0 && maxX >= 0 && minY <= 0 && maxY >= 0) {
    const center = createRadialItem(sourceIds, 0, 0, metrics)
    visible.push({
      ...center,
      width: center.width * centerScale,
      height: center.height * centerScale,
      rotation: 0
    })
  }

  for (let ring = kMin; ring <= kMax; ring += 1) {
    for (const index of candidateSlotIndices(ring, arc)) {
      const item = createRadialItem(sourceIds, ring, index, metrics)
      if (item.x < minX || item.x > maxX || item.y < minY || item.y > maxY) continue
      visible.push({ ...item, rotation: 0 })
    }
  }
  return visible
}
