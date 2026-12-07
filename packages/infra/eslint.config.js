import appsync from "@aws-appsync/eslint-plugin";
import base from "../../eslint.config.base.js";

export default [
  ...base,
  { ignores: ["cdk.out/**"] },
  {
    // Resolvers run in the APPSYNC_JS runtime, which supports only a subset of JavaScript
    // (no try/catch, regex, classes, while loops...). The plugin needs type information.
    files: ["src/resolvers/**/*.ts"],
    ...appsync.configs.recommended,
    languageOptions: {
      ...appsync.configs.recommended.languageOptions,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
];
