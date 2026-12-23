import test from "node:test"
import assert from "node:assert/strict"
import { layoutVisibleBentoItems, familyAspect } from "../web/radial-view.js"

const PORTRAIT_ASPECT = 360 / 712

test("extraLargePortrait previews get portrait slots in mixed and portrait-only rows", () => {
  const portraitAspect = 360 / 712
  const items = [
    { id: "portrait@1", aspect: portraitAspect },
    { id: "landscape@1", aspect: 344 / 160 },
    { id: "beta@1", aspect: 344 / 360 }
  ]
  const plan = { rowHeight: 108, gap: 6, centerScale: 1.15 }
  const originRect = { x: -450, y: -300, width: 900, height: 600 }
  const origin = layoutVisibleBentoItems(items, originRect, plan)

  for (const card of origin) {
    const aspect = items.find((item) => item.id === card.sourceId).aspect
    assert.ok(
      Math.abs(card.width / card.height - aspect) < 1e-6,
      `card ${card.id} must match its item aspect (${aspect})`
    )
    assert.ok(card.height >= plan.rowHeight, "cards must not shrink below the row height")
  }

  const portrait = origin.find((card) => card.sourceId === "portrait@1")
  assert.ok(portrait, "the portrait preview must be present")
  assert.ok(
    Math.abs(portrait.width / portrait.height - portraitAspect) < 1e-6,
    "a portrait-only preview must occupy a portrait slot, not a landscape slot"
  )

  const portraitOnly = layoutVisibleBentoItems(
    [{ id: "solo", aspect: portraitAspect }],
    originRect,
    plan
  )
  for (const card of portraitOnly) {
    assert.ok(
      Math.abs(card.width / card.height - portraitAspect) < 1e-6,
      "portrait-only libraries must keep portrait slots"
    )
  }
  assert.equal(new Set(portraitOnly.map((card) => card.id)).size, portraitOnly.length)
})

test("familyAspect maps every family including extraLargePortrait", () => {
  assert.equal(familyAspect("extraLargePortrait"), 360 / 712)
  assert.equal(familyAspect("medium"), 344 / 160)
  assert.equal(familyAspect("small"), 1)
  assert.equal(familyAspect("large"), 344 / 360)
  assert.equal(familyAspect("extraLarge"), 1424 / 720)
  assert.equal(familyAspect("unknown"), 344 / 160)
})

test("familyAspect maps every family including extraLargePortrait", () => {
  assert.equal(familyAspect("extraLargePortrait"), PORTRAIT_ASPECT)
  assert.equal(familyAspect("medium"), 344 / 160)
  assert.equal(familyAspect("small"), 1)
  assert.equal(familyAspect("large"), 344 / 360)
  assert.equal(familyAspect("extraLarge"), 1424 / 720)
  assert.equal(familyAspect("unknown"), 344 / 160)
})
