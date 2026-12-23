import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const composeText = readFileSync(new URL("../compose.yaml", import.meta.url), "utf8")
const docsText = readFileSync(new URL("../docs/docker-compose.md", import.meta.url), "utf8")

const EXPECTED_COMPOSE = [
  "services:",
  "  agent-widget:",
  "    build: .",
  "    restart: unless-stopped",
  "    ports:",
  '      - "${AGENT_WIDGET_BIND:-127.0.0.1}:${AGENT_WIDGET_PORT:-3000}:3000"',
  "    env_file:",
  "      - .env.local",
  "    environment:",
  "      HOST: 0.0.0.0",
  "      PORT: 3000",
  "      DATA_DIR: /data",
  "    volumes:",
  "      - agent-widget-data:/data",
  "",
  "volumes:",
  "  agent-widget-data:"
].join("\n")

const EXPECTED_BACKUP = [
  "(",
  "  set -eu",
  '  VOLUME="$(docker inspect "$(docker compose -p agent-widget ps -aq agent-widget)" --format \'{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}\')"',
  '  test -n "$VOLUME" || { echo "\u672a\u627e\u5230\u6570\u636e\u5377" >&2; exit 1; }',
  '  echo "\u6570\u636e\u5377\uff1a$VOLUME"',
  '  ORIG_RUNNING="$(docker inspect -f \'{{.State.Running}}\' "$(docker compose -p agent-widget ps -aq agent-widget)" 2>/dev/null || echo false)"',
  '  echo "\u539f\u9879\u76ee\u72b6\u6001\uff1arunning=$ORIG_RUNNING"',
  "  restore_orig() {",
  '    if [ "$ORIG_RUNNING" = "true" ]; then',
  "      docker compose -p agent-widget start > /dev/null",
  "    fi",
  "  }",
  '  mkdir -p "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}"',
  '  STAGING="${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data.tar.gz.new"',
  '  trap \'rc=$?; restore_orig || { echo "\u6062\u590d\u539f\u9879\u76ee\u8fd0\u884c\u72b6\u6001\u5931\u8d25\uff0c\u8bf7\u624b\u52a8\u68c0\u67e5" >&2; [ "$rc" -eq 0 ] && rc=1; }; exit "$rc"\' EXIT',
  "  docker compose -p agent-widget stop",
  '  docker run --rm -v "$VOLUME":/data:ro -v "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}":/backup alpine sh -c \'',
  "    tar czf /backup/agent-widget-data.tar.gz.new -C /data .",
  '    if tar tzf /backup/agent-widget-data.tar.gz.new | grep -q -E "(^|/)\\.env\\.local$"; then',
  '      echo "\u5907\u4efd\u5305\u542b\u51ed\u8bc1\u6587\u4ef6\uff0c\u62d2\u7edd\u53d1\u5e03" >&2',
  "      exit 1",
  "    fi",
  "    tar tzf /backup/agent-widget-data.tar.gz.new > /dev/null",
  "  '",
  '  mv -f "$STAGING" "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data.tar.gz"',
  ")"
].join("\n")

const EXPECTED_RESTORE = [
  "(",
  "  set -eu",
  "  export AGENT_WIDGET_PORT=3001",
  '  ORIG_RUNNING="$(docker inspect -f \'{{.State.Running}}\' "$(docker compose -p agent-widget ps -aq agent-widget)" 2>/dev/null || echo false)"',
  '  ORIG_IMAGE="$(docker inspect -f \'{{.Image}}\' "$(docker compose -p agent-widget ps -aq agent-widget)" 2>/dev/null || echo unknown)"',
  '  echo "\u539f\u9879\u76ee\u72b6\u6001\uff1arunning=$ORIG_RUNNING image=$ORIG_IMAGE"',
  "  TARGET_CREATED=false",
  "  cleanup_target() {",
  '    if [ "$TARGET_CREATED" = "true" ]; then',
  "      docker compose -p agent-widget-restored down -v > /dev/null",
  "    fi",
  "  }",
  "  restore_orig() {",
  '    if [ "$ORIG_RUNNING" = "true" ]; then',
  "      docker compose -p agent-widget start > /dev/null",
  "    fi",
  "  }",
  '  trap \'rc=$?; if [ "$rc" -ne 0 ]; then cleanup_target || echo "\u6e05\u7406\u6062\u590d\u76ee\u6807\u5931\u8d25\uff0c\u8bf7\u624b\u52a8\u68c0\u67e5" >&2; restore_orig || echo "\u6062\u590d\u539f\u9879\u76ee\u8fd0\u884c\u72b6\u6001\u5931\u8d25\uff0c\u8bf7\u624b\u52a8\u68c0\u67e5" >&2; fi; exit "$rc"\' EXIT',
  '  BACKUP_FILE="${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data.tar.gz"',
  '  test -f "$BACKUP_FILE" || { echo "\u5907\u4efd\u4e0d\u5b58\u5728" >&2; exit 1; }',
  '  tar tzf "$BACKUP_FILE" > /dev/null',
  "  if tar tzf \"$BACKUP_FILE\" | grep -q -E '(^|/)\\.env\\.local$'; then",
  '    echo "\u5907\u4efd\u5305\u542b\u51ed\u8bc1\u6587\u4ef6\uff0c\u62d2\u7edd\u6062\u590d" >&2',
  "    exit 1",
  "  fi",
  '  test -z "$(docker compose -p agent-widget-restored ps -aq)" || { echo "\u76ee\u6807\u9879\u76ee\u5df2\u6709\u5bb9\u5668\uff0c\u62d2\u7edd\u6062\u590d" >&2; exit 1; }',
  "  test -z \"$(docker volume ls --format '{{.Name}}' | grep -x 'agent-widget-restored_agent-widget-data')\" || { echo \"\u76ee\u6807\u9879\u76ee\u5df2\u6709\u9057\u7559\u6570\u636e\u5377\uff08\u7a7a\u6216\u975e\u7a7a\u90fd\u89c6\u4e3a\u9057\u7559\uff09\uff0c\u8bf7\u5148\u624b\u5de5\u6e05\u7406\u540e\u518d\u6062\u590d\" >&2; exit 1; }",
  "  docker compose -p agent-widget stop",
  "  TARGET_CREATED=true",
  "  docker compose -p agent-widget-restored create",
  '  VOLUME="$(docker inspect "$(docker compose -p agent-widget-restored ps -aq agent-widget)" --format \'{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}\')"',
  '  test -n "$VOLUME" || { echo "\u672a\u627e\u5230\u6570\u636e\u5377" >&2; exit 1; }',
  '  echo "\u6062\u590d\u76ee\u6807\u5377\uff1a$VOLUME"',
  '  docker run --rm -v "$VOLUME":/data -v "$BACKUP_FILE":/backup/agent-widget-data.tar.gz:ro alpine sh -c \'',
  "    set -eu",
  "    test -f /backup/agent-widget-data.tar.gz",
  "    tar tzf /backup/agent-widget-data.tar.gz > /dev/null",
  '    [ -z "$(ls -A /data)" ] || { echo "\u76ee\u6807\u5377\u975e\u7a7a\uff0c\u62d2\u7edd\u6062\u590d" >&2; exit 1; }',
  "    tar xzf /backup/agent-widget-data.tar.gz -C /data",
  "    chown -R 1000:1000 /data",
  "  '",
  "  docker compose -p agent-widget-restored up -d",
  '  docker inspect "$(docker compose -p agent-widget-restored ps -q agent-widget)" --format \'{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}\'',
  ")"
].join("\n")

const EXPECTED_REBACKUP = [
  "(",
  "  set -eu",
  "  export AGENT_WIDGET_PORT=3001",
  '  ORIG_RUNNING="$(docker inspect -f \'{{.State.Running}}\' "$(docker compose -p agent-widget-restored ps -aq agent-widget)" 2>/dev/null || echo false)"',
  '  echo "\u6062\u590d\u9879\u76ee\u72b6\u6001\uff1arunning=$ORIG_RUNNING"',
  "  restore_original() {",
  '    if [ "$ORIG_RUNNING" = "true" ]; then',
  "      docker compose -p agent-widget-restored start > /dev/null",
  "    fi",
  "  }",
  '  VOLUME="$(docker inspect "$(docker compose -p agent-widget-restored ps -aq agent-widget)" --format \'{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}\')"',
  '  test -n "$VOLUME" || { echo "\u672a\u627e\u5230\u6570\u636e\u5377" >&2; exit 1; }',
  '  mkdir -p "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}"',
  '  STAGING="${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data-restored.tar.gz.new"',
  '  trap \'rc=$?; restore_original || { echo "\u6062\u590d\u6062\u590d\u9879\u76ee\u8fd0\u884c\u72b6\u6001\u5931\u8d25\uff0c\u8bf7\u624b\u52a8\u68c0\u67e5" >&2; [ "$rc" -eq 0 ] && rc=1; }; exit "$rc"\' EXIT',
  "  docker compose -p agent-widget-restored stop",
  '  docker run --rm -v "$VOLUME":/data:ro -v "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}":/backup alpine sh -c \'',
  "    tar czf /backup/agent-widget-data-restored.tar.gz.new -C /data .",
  '    if tar tzf /backup/agent-widget-data-restored.tar.gz.new | grep -q -E "(^|/)\\.env\\.local$"; then',
  '      echo "\u5907\u4efd\u5305\u542b\u51ed\u8bc1\u6587\u4ef6\uff0c\u62d2\u7edd\u53d1\u5e03" >&2',
  "      exit 1",
  "    fi",
  "    tar tzf /backup/agent-widget-data-restored.tar.gz.new > /dev/null",
  "  '",
  '  mv -f "$STAGING" "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data-restored.tar.gz"',
  ")"
].join("\n")

test("compose.yaml is the fixed project-scoped data volume definition", () => {
  assert.equal(composeText, EXPECTED_COMPOSE + "\n")
})

test("docs and compose do not contain dynamic volume keys, global names, or override files", () => {
  for (const forbidden of [
    "AGENT_WIDGET_DATA_VOLUME",
    "AGENT_WIDGET_VOLUME_NAME",
    "compose.restore.yaml",
    "RESTORE_DIR",
    "external: true",
    "!override"
  ]) {
    assert.equal(docsText.includes(forbidden), false, `docs must not contain ${forbidden}`)
  }
  for (const forbidden of ["AGENT_WIDGET_DATA_VOLUME", "AGENT_WIDGET_VOLUME_NAME", "external:"]) {
    assert.equal(composeText.includes(forbidden), false, `compose must not contain ${forbidden}`)
  }
})

test("backup block records original running state and installs trap before stop", () => {
  assert.ok(docsText.includes(EXPECTED_BACKUP), "docs must contain the exact guarded backup block")
  assert.ok(
    EXPECTED_BACKUP.indexOf("ORIG_RUNNING=") !== -1 &&
      EXPECTED_BACKUP.indexOf("ORIG_RUNNING=") < EXPECTED_BACKUP.indexOf("trap ") &&
      EXPECTED_BACKUP.indexOf("trap ") <
        EXPECTED_BACKUP.indexOf("docker compose -p agent-widget stop"),
    "backup must record running state, install trap, then stop"
  )
  assert.ok(EXPECTED_BACKUP.includes("agent-widget-data.tar.gz.new"))
  assert.ok(EXPECTED_BACKUP.includes("grep -q -E"))
  assert.ok(EXPECTED_BACKUP.includes('if [ "$ORIG_RUNNING" = "true" ]'))
})

test("restore block pre-checks and rolls back target while restoring original state", () => {
  assert.ok(docsText.includes(EXPECTED_RESTORE), "docs must contain the exact atomic restore block")
  assert.ok(EXPECTED_RESTORE.includes("ORIG_RUNNING="))
  assert.ok(EXPECTED_RESTORE.includes("ORIG_IMAGE="))
  assert.ok(EXPECTED_RESTORE.includes("State.Running"))
  assert.ok(EXPECTED_RESTORE.includes("cleanup_target"))
  assert.ok(EXPECTED_RESTORE.includes("docker compose -p agent-widget-restored down -v"))
  assert.ok(EXPECTED_RESTORE.includes("TARGET_CREATED=false"))
  assert.ok(EXPECTED_RESTORE.includes("TARGET_CREATED=true"))
  assert.ok(EXPECTED_RESTORE.includes("ps -aq"))
  assert.ok(EXPECTED_RESTORE.includes("docker volume ls"))
  assert.ok(EXPECTED_RESTORE.includes("遗留"))
  assert.ok(EXPECTED_RESTORE.includes("grep -q -E"))
  assert.ok(EXPECTED_RESTORE.includes("agent-widget stop"))
  assert.ok(EXPECTED_RESTORE.includes("trap "))
  assert.ok(
    EXPECTED_RESTORE.indexOf("trap ") <
      EXPECTED_RESTORE.indexOf("docker compose -p agent-widget stop")
  )
  assert.ok(EXPECTED_RESTORE.includes("agent-widget-restored up -d"))
  assert.ok(
    EXPECTED_RESTORE.indexOf("tar xzf") < EXPECTED_RESTORE.indexOf("agent-widget-restored up -d")
  )
})

test("re-backup of restored project records state and installs trap before stop", () => {
  assert.ok(
    docsText.includes(EXPECTED_REBACKUP),
    "docs must contain the exact guarded re-backup block"
  )
  assert.ok(EXPECTED_REBACKUP.includes("ORIG_RUNNING="))
  assert.ok(EXPECTED_REBACKUP.includes('if [ "$ORIG_RUNNING" = "true" ]'))
  assert.ok(EXPECTED_REBACKUP.includes("agent-widget-data-restored.tar.gz.new"))
  assert.ok(EXPECTED_REBACKUP.includes("trap "))
  assert.ok(EXPECTED_REBACKUP.includes("grep -q -E"))
  assert.ok(
    EXPECTED_REBACKUP.indexOf("trap ") <
      EXPECTED_REBACKUP.indexOf("docker compose -p agent-widget-restored stop"),
    "re-backup trap must be installed before stop"
  )
})

test("upgrade blocks remain separate pull, build, and up steps", () => {
  assert.ok(docsText.includes("```sh\ngit pull\n```"))
  assert.ok(
    docsText.includes("```sh\n(\n  set -eu\n  docker compose -p agent-widget build\n)\n```")
  )
  assert.ok(
    docsText.includes("```sh\n(\n  set -eu\n  docker compose -p agent-widget up -d\n)\n```")
  )
  assert.ok(
    docsText.includes(
      "```sh\n(\n  set -eu\n  export AGENT_WIDGET_PORT=3001\n  docker compose -p agent-widget-restored build\n)\n```"
    )
  )
  assert.ok(
    docsText.includes(
      "```sh\n(\n  set -eu\n  export AGENT_WIDGET_PORT=3001\n  docker compose -p agent-widget-restored up -d\n)\n```"
    )
  )
})
