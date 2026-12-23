import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const composePath = new URL("../compose.yaml", import.meta.url)
const composeText = readFileSync(composePath, "utf8")
const docsPath = new URL("../docs/docker-compose.md", import.meta.url)
const docsText = readFileSync(docsPath, "utf8")

const serviceVolumeLine = composeText
  .split("\n")
  .find((line) => line.trim().startsWith("- ") && line.trim().endsWith(":/data"))

test("the service mounts one fixed project-scoped data volume", () => {
  assert.ok(serviceVolumeLine, "service must mount a volume at /data")
  assert.equal(
    serviceVolumeLine.trim(),
    "- agent-widget-data:/data",
    "the /data mount must use the fixed logical key agent-widget-data without interpolation"
  )
})

test("compose.yaml has no dynamic volume keys or global volume names", () => {
  assert.doesNotMatch(
    composeText,
    /AGENT_WIDGET_DATA_VOLUME|AGENT_WIDGET_VOLUME_NAME/,
    "volume selection must not depend on environment interpolation"
  )
  assert.doesNotMatch(
    composeText,
    /^\s+name:.*$/m,
    "volumes must stay project-scoped instead of fixing a global name"
  )
  assert.doesNotMatch(composeText, /^\s+external:/m, "volumes must not be declared external")
})

test("only the fixed data volume is declared", () => {
  const volumesIndex = composeText.split("\n").findIndex((line) => line === "volumes:")
  assert.ok(volumesIndex !== -1, "compose.yaml must declare its data volume")
  const declared = []
  for (const line of composeText.split("\n").slice(volumesIndex + 1)) {
    if (line.trim() === "") continue
    const match = /^ {2}([A-Za-z][A-Za-z0-9_-]*):$/.exec(line)
    if (!match) break
    declared.push(match[1])
  }
  assert.deepEqual(declared, ["agent-widget-data"], "exactly one data volume must be declared")
})

test("restore docs use an independent project instead of dynamic keys or override files", () => {
  assert.doesNotMatch(
    docsText,
    /AGENT_WIDGET_DATA_VOLUME|AGENT_WIDGET_VOLUME_NAME|compose\.restore\.yaml/,
    "restore guidance must switch by project name, not dynamic keys or override files"
  )
  assert.match(docsText, /docker compose -p .*create/, "restore must create its own project")
})

function backupFence() {
  const fences = docsText
    .split("```sh")
    .slice(1)
    .map((fence) => fence.split("```")[0])
  return fences.find((fence) => fence.includes("tar czf /backup/agent-widget-data.tar.gz"))
}

function restoreFence() {
  const fences = docsText
    .split("```sh")
    .slice(1)
    .map((fence) => fence.split("```")[0])
  return fences.find((fence) => fence.includes("agent-widget-restored create"))
}

test("backup installs the restart trap before stopping the service", () => {
  const fence = backupFence()
  assert.ok(fence, "backup block must exist")
  const trapIndex = fence.indexOf("trap ")
  const stopIndex = fence.indexOf(" stop")
  assert.ok(trapIndex !== -1, "restart trap must be installed")
  assert.ok(stopIndex !== -1, "backup must stop the service")
  assert.ok(trapIndex < stopIndex, "trap must be installed before stop so failures still restart")
})

test("backup stages to a temp file, scans credentials, and only then publishes", () => {
  const fence = backupFence()
  assert.ok(fence.includes(".tar.gz.new"), "backup must write to a staging file")
  assert.ok(fence.includes("tar tzf"), "staging file must be verified")
  assert.match(
    fence,
    /grep -q -E .*env.*local/,
    "backup must scan the listing for credential files"
  )
  assert.match(fence, /凭证文件，拒绝发布/, "credential findings must refuse publication")
  assert.ok(fence.includes("mv -f"), "publish must move the verified staging file")
  const scanIndex = fence.indexOf("grep -q -E")
  const publishIndex = fence.indexOf("mv -f")
  assert.ok(
    scanIndex !== -1 && publishIndex !== -1 && scanIndex < publishIndex,
    "credential scan must run before publish"
  )
})

test("backup scan and verify run inside the backup container, not on the host", () => {
  const fence = backupFence()
  assert.doesNotMatch(
    fence,
    /^ {2}tar tzf \/backup\//m,
    "the host has no /backup directory: scan and verify must run inside the alpine container"
  )
  assert.ok(fence.includes("sh -c"), "scan and verify must be bundled into the container shell")
})

test("backup block is a controlled subshell that restarts the service on failure", () => {
  const fence = backupFence()
  assert.ok(
    fence.trim().startsWith("( set -eu") || fence.includes("set -eu"),
    "backup must run under set -eu"
  )
  assert.ok(fence.includes("trap"), "service restart must be hooked into EXIT")
})

test("restore records pre-checks before touching the original project", () => {
  const fence = restoreFence()
  assert.ok(fence, "restore block must exist")
  assert.ok(fence.includes("ps -aq"), "restore must check the target project has no containers")
  assert.match(
    fence,
    /docker volume ls/,
    "restore must check the target project has no leftover volumes"
  )
  assert.match(
    fence,
    /grep -q -E .*env.*local/,
    "restore must scan the backup listing for credential files"
  )
  assert.match(fence, /凭证文件，拒绝恢复/, "credential findings must refuse restore")
  assert.match(fence, /State\.Running/, "restore must record the original running state")
  assert.match(fence, /restore_orig/, "restore must restore the original state on failure")
  const upIndex = fence.indexOf("up -d")
  assert.equal(upIndex, -1, "restore block must not start the target project itself")
})

test("restore refuses leftover target volumes whether empty or not", () => {
  const fence = restoreFence()
  assert.match(fence, /遗留/, "leftover volume refusal must be explicit")
  assert.match(fence, /docker volume ls/, "volume existence must be checked via docker volume ls")
})

test("restore chains the target start with && so failures never start it", () => {
  const fence = restoreFence()
  assert.doesNotMatch(
    fence,
    /^AGENT_WIDGET_PORT=3001 docker compose -p agent-widget-restored up -d$/m,
    "a bare up after the restore block would run even when the restore failed"
  )
  assert.match(
    docsText,
    /export AGENT_WIDGET_PORT=3001\n {2}docker compose -p agent-widget-restored up -d/,
    "target start must be chained with && onto the guarded restore block"
  )
})

test("upgrade pulls first, builds separately, and only then switches the container", () => {
  const fences = docsText
    .split("```sh")
    .slice(1)
    .map((fence) => fence.split("```")[0])
  const pullIdx = fences.findIndex((fence) => fence.includes("git pull"))
  const buildIdx = fences.findIndex((fence) => fence.includes("compose -p agent-widget build"))
  const upIdx = fences.findLastIndex((fence) => fence.includes("compose -p agent-widget up -d\n"))
  assert.ok(pullIdx !== -1, "upgrade must start with git pull")
  assert.ok(buildIdx !== -1, "upgrade must build in its own guarded block")
  assert.ok(upIdx !== -1, "upgrade must switch with its own guarded block")
  assert.ok(
    pullIdx < buildIdx && buildIdx < upIdx,
    "pull must precede build, which must precede up"
  )
  assert.ok(
    !fences
      .slice(pullIdx)
      .some((fence) => fence.includes("build") && fence.includes("up -d --build")),
    "build and up must not be combined into one upgrade block"
  )
})
