import { GITHUB_REPO } from "./site";

const REPO = GITHUB_REPO;

export const RELEASES_URL = `https://github.com/${REPO}/releases`;
export const NIGHTLY_RELEASES_URL = `${RELEASES_URL}?q=nightly&expanded=true`;

const LATEST_API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
// GitHub's latest endpoint excludes prereleases; the newest nightly comes from the ordered release list.
const LIST_API_URL = `https://api.github.com/repos/${REPO}/releases?per_page=10`;

export type ReleaseChannel = "stable" | "nightly";

export type ReleaseAssetKind =
  | "mac-arm64"
  | "win-x64"
  | "win-arm64"
  | "linux-appimage"
  | "linux-deb"
  | "android-apk"
  | "checksums";

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface Release {
  tag_name: string;
  html_url: string;
  published_at: string;
  assets: ReleaseAsset[];
}

export const RELEASE_CACHE_TTL_MS = 2 * 60 * 1000;

interface CachedReleaseEnvelope {
  fetchedAt: number;
  data: Release;
}

function cacheKey(channel: ReleaseChannel) {
  return `orbis-${channel}-release`;
}

function readCachedRelease(key: string, nowMs: number): Release | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedReleaseEnvelope>;
    if (
      typeof parsed?.fetchedAt === "number" &&
      Number.isFinite(parsed.fetchedAt) &&
      nowMs - parsed.fetchedAt >= 0 &&
      nowMs - parsed.fetchedAt < RELEASE_CACHE_TTL_MS &&
      parsed.data &&
      Array.isArray(parsed.data.assets)
    ) {
      return parsed.data;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
  return response.json();
}

async function fetchStable(): Promise<Release> {
  return fetchJson(LATEST_API_URL);
}

async function fetchNightly(): Promise<Release> {
  const list = await fetchJson<Release[]>(LIST_API_URL);
  const nightly = Array.isArray(list)
    ? list.find((release) => release.tag_name?.includes("-nightly."))
    : undefined;
  if (!nightly) throw new Error("No nightly release in the latest page");
  return nightly;
}

export async function fetchLatestRelease(channel: ReleaseChannel = "stable"): Promise<Release> {
  const key = cacheKey(channel);
  const nowMs = Date.now();
  const cached = readCachedRelease(key, nowMs);
  if (cached) return cached;

  const data = channel === "nightly" ? await fetchNightly() : await fetchStable();

  if (data?.assets) {
    try {
      const envelope: CachedReleaseEnvelope = { fetchedAt: nowMs, data };
      sessionStorage.setItem(key, JSON.stringify(envelope));
    } catch {}
  }

  return data;
}

export function formatBytes(bytes?: number): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return null;
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

const ASSET_MATCHERS: Record<ReleaseAssetKind, ReadonlyArray<RegExp>> = {
  "mac-arm64": [/^Orbis-Rust-.*-arm64\.dmg$/i, /-arm64\.dmg$/i, /[_-]aarch64\.dmg$/i],
  "win-x64": [/^Orbis-Rust-.*-x64-setup\.exe$/i, /-x64.*\.exe$/i],
  "win-arm64": [/^Orbis-Rust-.*-arm64-setup\.exe$/i, /-arm64.*\.exe$/i],
  "linux-appimage": [/\.AppImage$/i],
  "linux-deb": [/\.deb$/i],
  "android-apk": [/\.apk$/i],
  checksums: [/^SHA256SUMS\.txt$/i],
};

export function findReleaseAsset(
  assets: ReadonlyArray<ReleaseAsset>,
  kind: ReleaseAssetKind,
): ReleaseAsset | undefined {
  for (const pattern of ASSET_MATCHERS[kind]) {
    const match = assets.find((asset) => pattern.test(asset.name));
    if (match) return match;
  }
  return undefined;
}
