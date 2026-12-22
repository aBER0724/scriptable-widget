import js from "@eslint/js"
import globals from "globals"

const scriptableGlobals = {
  Alert: "readonly",
  CallbackURL: "readonly",
  Color: "readonly",
  Device: "readonly",
  Data: "readonly",
  DrawContext: "readonly",
  FileManager: "readonly",
  Font: "readonly",
  Image: "readonly",
  Keychain: "readonly",
  LinearGradient: "readonly",
  ListWidget: "readonly",
  Notification: "readonly",
  Path: "readonly",
  Pasteboard: "readonly",
  Photos: "readonly",
  Point: "readonly",
  QuickLook: "readonly",
  Rect: "readonly",
  Request: "readonly",
  Safari: "readonly",
  Script: "readonly",
  ShareSheet: "readonly",
  Size: "readonly",
  Speech: "readonly",
  Timer: "readonly",
  URL: "readonly",
  URLScheme: "readonly",
  WebView: "readonly",
  args: "readonly",
  config: "readonly",
  console: "readonly"
}

export default [
  { ignores: ["**/node_modules/**", "**/.git/**", "**/.cindy-worktrees/**"] },
  js.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module"
    },
    rules: {
      "no-unused-vars": ["error", { vars: "all", args: "all", caughtErrors: "none" }],
      "max-lines": ["error", { max: 1000, skipBlankLines: false, skipComments: false }]
    }
  },
  {
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs" }
  },
  {
    files: [
      "scripts/**/*.{js,mjs,cjs}",
      "server/**/*.{js,mjs,cjs}",
      "protocol/**/*.{js,mjs,cjs}",
      "test/**/*.{js,mjs,cjs}",
      "*.{js,mjs,cjs}"
    ],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    files: ["web/**/*.{js,mjs,cjs}"],
    languageOptions: { globals: { ...globals.browser } }
  },
  {
    files: ["year-progress/**/*.{js,mjs,cjs}", "scriptable/**/*.{js,mjs,cjs}"],
    languageOptions: { globals: { ...scriptableGlobals } }
  }
]
