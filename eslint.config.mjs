import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // `_name`: a parameter a signature imposes. `const { a, ...rest }`: how a field is left out.
    rules: { "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }] },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Compiled tests (`npm test`).
    ".test-dist/**",
    // Compiled scripts (`npm run prices:openai`).
    ".scripts-dist/**",
    // Veqi's bundled service (`npm run veqi:build`).
    "dist-veqi/**",
    // The macOS app (Tauri, Rust): its own checks run in .github/workflows/desktop.yml.
    "desktop/**",
    // Browser extension build output (`npm run build` in extension/).
    "extension/dist/**",
    "extension/.test-dist/**",
    // Standalone Vite prototypes, each with its own package.json.
    "labs/**",
    "oss/**",
  ]),
]);

export default eslintConfig;
