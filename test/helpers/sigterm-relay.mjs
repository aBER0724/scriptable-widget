import { pathToFileURL } from "node:url"

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href !== import.meta.url) {
  process.on("message", (message) => {
    if (!message || message.kind !== "deliver-signal") return
    if (process.channel && typeof process.disconnect === "function") process.disconnect()
    process.emit("SIGTERM")
  })
}
