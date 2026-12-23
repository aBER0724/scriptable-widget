import assert from "node:assert/strict"
import {
  COPY,
  createScriptableHost,
  makePngForFamily,
  makeSnapshot,
  snapshotResponse,
  collectTexts,
  collectImages
} from "./scriptable-host.mjs"

export { COPY, makePngForFamily, makeSnapshot }

// Simulates an older Scriptable runtime whose ListWidget has no
// presentExtraLargePortrait() API (pre iOS/iPadOS 27+).
export function createPortraitFailureHost(options = {}) {
  return createScriptableHost({ disablePortraitPreview: true, ...options })
}

export function portraitFailureResponse(slotId = "slot-a") {
  return snapshotResponse(
    makeSnapshot({
      slotId,
      revision: 1,
      family: "extraLargePortrait",
      image: makePngForFamily("extraLargePortrait")
    })
  )
}

export function assertPortraitUnsupported(result) {
  assert.ok(
    collectTexts(result.widget).includes(COPY.portraitUnsupported),
    `expected unsupported copy, got ${JSON.stringify(collectTexts(result.widget))}`
  )
  assert.equal(result.requests.length, 0, "unsupported portrait must issue zero network requests")
  assert.equal(result.preview, null, "unsupported portrait must not call any preview method")
  assert.equal(
    collectImages(result.widget).length,
    0,
    "unsupported portrait must not render artwork"
  )
  assert.equal(
    result.widget.backgroundImage ?? null,
    null,
    "unsupported portrait must not fall back to other sizes"
  )
}
