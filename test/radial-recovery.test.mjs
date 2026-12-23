import test from "node:test"
import assert from "node:assert/strict"
import { IMAGE, flush, makeWidget } from "./helpers/web-host.mjs"
import { bootApp, connectApp, toggleView } from "./helpers/radial-view-dom.mjs"

test("failed radial previews recover when the user refreshes", async () => {
  const entries = [
    { widget: makeWidget("alpha", { name: "Alpha" }), version: 1 },
    { widget: makeWidget("beta", { name: "Beta" }), version: 1 }
  ]
  let betaDown = true
  const app = await bootApp({
    widgets: entries,
    viewport: { left: 12, top: 18, width: 900, height: 600 },
    imageFor: (widget) => {
      if (widget.id === "beta" && betaDown) throw new Error("preview offline")
      return widget.id === "beta" ? "iVBORw0KGgoBBB=" : IMAGE
    }
  })
  await connectApp(app)
  toggleView(app)
  await flush()
  await flush()
  await flush()

  const world = app.byId("radial-world")
  const imageOf = (card) =>
    card.children.find((child) => child.classList.contains("radial-card-image"))
  const previewRequests = () => app.requests.filter((request) => request.url === "/api/v1/preview")
  const betaCards = () => [...world.children].filter((card) => card.dataset.sourceId === "beta@1")
  assert.ok(betaCards().length > 0)
  assert.ok(betaCards().every((card) => imageOf(card).hidden))
  assert.equal(previewRequests().length, 3)
  assert.equal(
    previewRequests().filter((request) => request.body.widget.id === "beta").length,
    1,
    "the failed beta preview must not be retried automatically"
  )

  betaDown = false
  app.byId("refresh-button").emit("click")
  await flush()
  await flush()
  await flush()

  console.error("REQS", JSON.stringify(previewRequests().map((r) => r.body.widget.id)))
  assert.equal(previewRequests().length, 4)
  assert.equal(
    previewRequests().filter((request) => request.body.widget.id === "beta").length,
    2,
    "the beta preview must be retried exactly once after the refresh"
  )
  assert.ok(betaCards().every((card) => !imageOf(card).hidden))
  assert.ok(
    betaCards().every((card) => imageOf(card).src === "data:image/png;base64,iVBORw0KGgoBBB=")
  )
  assert.ok(
    [...world.children]
      .filter((card) => card.dataset.sourceId === "alpha@1")
      .every((card) => !imageOf(card).hidden)
  )
})

test("re-entering the canvas retries previews that failed earlier", async () => {
  const entries = [
    { widget: makeWidget("alpha", { name: "Alpha" }), version: 1 },
    { widget: makeWidget("beta", { name: "Beta" }), version: 1 }
  ]
  let betaDown = true
  const app = await bootApp({
    widgets: entries,
    viewport: { left: 12, top: 18, width: 900, height: 600 },
    imageFor: (widget) => {
      if (widget.id === "beta" && betaDown) throw new Error("preview offline")
      return widget.id === "beta" ? "iVBORw0KGgoBBB=" : IMAGE
    }
  })
  await connectApp(app)
  toggleView(app)
  await flush()
  await flush()
  await flush()

  const world = app.byId("radial-world")
  const imageOf = (card) =>
    card.children.find((child) => child.classList.contains("radial-card-image"))
  const previewRequests = () => app.requests.filter((request) => request.url === "/api/v1/preview")
  const betaCards = () => [...world.children].filter((card) => card.dataset.sourceId === "beta@1")
  assert.ok(betaCards().length > 0)
  assert.ok(betaCards().every((card) => imageOf(card).hidden))
  assert.equal(previewRequests().length, 3)

  toggleView(app)
  assert.equal(app.byId("radial-stage").hidden, true)
  betaDown = false
  toggleView(app)
  await flush()
  await flush()

  assert.equal(app.byId("radial-stage").hidden, false)
  assert.equal(previewRequests().length, 4)
  assert.ok(betaCards().every((card) => !imageOf(card).hidden))
  assert.ok(
    betaCards().every((card) => imageOf(card).src === "data:image/png;base64,iVBORw0KGgoBBB=")
  )
})
