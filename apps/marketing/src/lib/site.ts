export const GITHUB_REPO = "Gariqz/Orbis";
export const GITHUB_REPOSITORY_URL = "https://github.com/Gariqz/Orbis";
export const RELEASES_URL = "https://github.com/Gariqz/Orbis/releases";
export const RELEASES_LATEST_URL = "https://github.com/Gariqz/Orbis/releases/latest";

export const MACOS_INSTALL_CMD =
  "curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash";

export function withBase(path: string): string {
  const rawBase = import.meta.env?.BASE_URL ?? "/";
  const cleanBase = rawBase === "/" ? "" : rawBase.replace(/\/+$/, "");
  if (!path || path === "/") return cleanBase ? `${cleanBase}/` : "/";
  if (path.startsWith("#")) return cleanBase ? `${cleanBase}/${path}` : `/${path}`;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (cleanBase && (normalized === cleanBase || normalized.startsWith(`${cleanBase}/`))) {
    return normalized;
  }
  return `${cleanBase}${normalized}`;
}

export const ORBIS_PAPER_PDF_URL = withBase("/papers/Orbis-Systems-Benchmark-2026.pdf");
export const ORBIS_RELEASE_FALLBACK_VERSION = "v0.5.2";
export const ORBIS_SITE_ORIGIN = "https://gariqz.github.io/Orbis";
