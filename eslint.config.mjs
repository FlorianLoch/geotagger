import js from "@eslint/js"
import solid from "eslint-plugin-solid/configs/v2"
import { defineConfig, globalIgnores } from "eslint/config"
import globals from "globals"
import tseslint from "typescript-eslint"

export default defineConfig(
  globalIgnores([".serena/", "dist/", "public/", "playwright-report/", "test-results/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["**/*.mjs", "*.config.ts", "src/server/**/*.ts", "src/**/*.test.ts", "tests/**/*.ts"],
    languageOptions: { globals: { ...globals.node, ...globals.bunBuiltin } },
  },
  {
    files: ["src/web/**/*.{ts,tsx}"],
    extends: [solid],
    languageOptions: { globals: globals.browser },
  }
)
