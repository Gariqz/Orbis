import { defineConfig } from "astro/config";

import { LOCALES } from "./src/i18n/locales.ts";

// Astro loads env with an empty prefix, and under `vp run` Vite+'s loadEnv then reports every
// variable to the task cache. Any env difference (TERM, VP_RAW_SUBCOMMAND, an agent's session
// vars) would rerun `astro check`. Without the runner client, loadEnv reads process.env directly;
// file tracking does not use this client.
delete process.env.VP_RUN_NODE_CLIENT_PATH;

export default defineConfig({
  site: process.env.ORBIS_SITE_URL || "https://gariqz.github.io",
  base: process.env.ORBIS_BASE_PATH || "/",
  // Hosting normalizes trailing slashes, so every internal link and canonical uses one form.
  trailingSlash: "never",
  // English stays unprefixed at `/`; see src/i18n/locales.ts for each locale's URL segment.
  i18n: {
    defaultLocale: "en",
    locales: LOCALES.map(({ code, path }) =>
      !path || path === code ? code : { path, codes: [code] },
    ),
    routing: { prefixDefaultLocale: false },
  },
  server: {
    port: Number(process.env.PORT ?? 4173),
  },
});
