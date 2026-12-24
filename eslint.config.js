import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["web/dist/", "node_modules/", ".claude/", ".venv/"] },
  ...tseslint.configs.recommended,
  { rules: { "@typescript-eslint/no-non-null-assertion": "off", eqeqeq: "off", "no-console": ["error", { allow: ["error"] }] } },
);
