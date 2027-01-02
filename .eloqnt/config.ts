import { defineConfig } from "@eloqnt/cli";

const NESTED_TRANSLATION_ROOTS = ["pages", "email", "admin"] as const;

const nestedMessagePaths = new Set<string>();
for (const root of NESTED_TRANSLATION_ROOTS) {
  for (const file of new Bun.Glob(
    `translations/${root}/**/*.json`,
  ).scanSync()) {
    const dir = file.slice(0, file.lastIndexOf("/"));
    nestedMessagePaths.add(`./${dir}/{locale}`);
  }
}

export default defineConfig({
  srcPath: ["./app", "./components", "./lib"],
  messages: {
    path: ["./translations/{namespace}/{locale}", ...nestedMessagePaths],
    locales: "infer",
    sourceLocale: "en",
    format: "json",
  },
  lint: {
    overrides: [
      {
        keys: [
          "email.*",
          "auth.*",
          "uploads.errors.invalidPath",
          "uploads.errors.emptyPathname",
          "pages.*",
        ],
        rules: {
          "orphan-message": "off",
        },
      },
    ],
  },
});
