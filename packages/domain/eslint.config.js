import base from "../../eslint.config.base.js";

export default [
  ...base,
  {
    // The domain layer is pure: no I/O, no framework, no cloud SDKs.
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@aws-sdk/*", "next", "next/*", "react", "react-dom"], message: "domain must stay free of I/O and framework code" },
          ],
        },
      ],
    },
  },
];
