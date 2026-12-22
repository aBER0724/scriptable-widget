import path from "node:path"
import * as html from "prettier/plugins/html"

function getAttribute(node, name) {
  return node.attrs?.find((attribute) => attribute.name === name)?.value
}

function toImportSpecifier(src, filename) {
  const clean = src.trim().split(/[?#]/, 1)[0]
  if (!clean || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(clean)) return null
  if (!clean.startsWith("/")) return clean.startsWith(".") ? clean : `./${clean}`
  const htmlDir = path.posix.dirname(filename.split(path.sep).join("/"))
  const relative = path.posix.relative(htmlDir, path.posix.join(htmlDir, clean.slice(1)))
  return relative.startsWith(".") ? relative : `./${relative}`
}

function compileHtml(text, filename) {
  const ast = html.parsers.html.parse(text, {}, {})
  const outputs = []
  function visit(node) {
    if (node?.kind === "element" && node.name === "script") {
      const type = getAttribute(node, "type")?.toLowerCase()
      const isJavaScript =
        !type ||
        type === "module" ||
        type === "text/javascript" ||
        type === "application/javascript"
      if (isJavaScript) {
        const src = getAttribute(node, "src")
        if (src) {
          const specifier = toImportSpecifier(src, filename)
          if (specifier) outputs.push(`new URL(${JSON.stringify(specifier)}, import.meta.url)`)
        } else if (Array.isArray(node.children)) {
          const body = node.children
            .filter((child) => child.kind === "text")
            .map((child) => child.value)
            .join("\n")
          if (body) outputs.push(body)
        }
      }
    }
    if (Array.isArray(node?.children)) for (const child of node.children) visit(child)
  }
  visit(ast)
  return outputs.join("\n")
}

export default {
  entry: [
    "*.{js,mjs,cjs}",
    "scripts/*.{js,mjs,cjs}",
    "!scripts/gate-files.mjs",
    "year-progress/*.{js,mjs,cjs}",
    "scriptable/*.{js,mjs,cjs}",
    "protocol/*.{js,mjs,cjs}",
    "web/**/*.html",
    "test/**/*.test.{js,mjs,cjs}",
    "server/index.{js,mjs,cjs}"
  ],
  project: ["**/*.{js,mjs,cjs}", "web/**/*.html"],
  ignoreDependencies: ["@resvg/resvg-js", "ajv", "saxes"],
  ignoreExportsUsedInFile: true,
  compilers: { html: compileHtml }
}
