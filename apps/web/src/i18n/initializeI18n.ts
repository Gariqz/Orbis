import { initializeGT } from "gt-react";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

const TRANSLATION_LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  de: () => import("./translations/de.json"),
  es: () => import("./translations/es.json"),
  fr: () => import("./translations/fr.json"),
  ja: () => import("./translations/ja.json"),
  ko: () => import("./translations/ko.json"),
  pl: () => import("./translations/pl.json"),
  "pt-BR": () => import("./translations/pt-BR.json"),
  ru: () => import("./translations/ru.json"),
  sv: () => import("./translations/sv.json"),
  zh: () => import("./translations/zh.json"),
};

// English is the source text, so it never loads a chunk.
async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const loader = Object.hasOwn(TRANSLATION_LOADERS, locale)
    ? TRANSLATION_LOADERS[locale]
    : undefined;
  if (!loader) return {};
  const module = await loader();
  return module.default;
}

/** Sets up GT's singletons. `<I18nProvider>` names the locale and GT loads its catalog. */
export function initializeI18n(): void {
  initializeGT({
    defaultLocale: DEFAULT_LOCALE,
    locales: [...SUPPORTED_LOCALES],
    loadTranslations,
  });
}
