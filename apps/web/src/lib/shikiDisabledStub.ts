const SHIKI_DISABLED_MESSAGE =
  'Shiki highlighter backend is disabled in production builds; use "highlights" instead.';

function shikiDisabledError(): never {
  throw new Error(SHIKI_DISABLED_MESSAGE);
}

/**
 * Production stub for `@pierre/diffs/dist/highlighter/backends/shiki.js`
 * (and `shiki` / `@shikijs/*`) so Shiki grammars, themes, and WASM are not bundled.
 */
export class ShikiHighlighter {
  static async create(_name?: string): Promise<never> {
    return shikiDisabledError();
  }

  constructor(_name?: string, _raw?: unknown) {
    shikiDisabledError();
  }

  getTheme(_themeName: string): never {
    return shikiDisabledError();
  }

  codeToTokens(_code: string, _options?: unknown): never {
    return shikiDisabledError();
  }

  createEditorTokenizer(_options?: unknown): never {
    return shikiDisabledError();
  }

  createStreamTokenizer(_options?: unknown): never {
    return shikiDisabledError();
  }

  async loadLanguages(_languages: readonly string[]): Promise<void> {
    return shikiDisabledError();
  }

  hasLoadedLanguages(_languages: readonly string[]): boolean {
    return false;
  }

  attachLanguages(_languages: readonly unknown[]): void {
    shikiDisabledError();
  }

  protected releaseResources(): void {}
}

export const bundledLanguages: Record<string, never> = {};

export function createHighlighterCore(): never {
  return shikiDisabledError();
}

export function createCssVariablesTheme(): never {
  return shikiDisabledError();
}

export function normalizeTheme(): never {
  return shikiDisabledError();
}

export function createOnigurumaEngine(): never {
  return shikiDisabledError();
}

export function createJavaScriptRegexEngine(): never {
  return shikiDisabledError();
}

export const INITIAL = 0;
export const EncodedTokenMetadata = {};

export default {};
