import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * Agency CLIs run under Node `--experimental-strip-types` (strip-only).
 * Ban syntax Node cannot strip — notably constructor parameter properties.
 */
export default tseslint.config(
  {
    ignores: ["node_modules/**", "dist/**", "gitlab-overlay/overlay/**"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    ignores: ["node_modules/**", "dist/**"],
    rules: {
      "@typescript-eslint/parameter-properties": "error",
      // Prefer explicit types at boundaries; keep noise low for agents/tools.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/ban-ts-comment": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
);
