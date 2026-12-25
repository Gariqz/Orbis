import type { ReleaseAsset } from "./releases";
import { GITHUB_REPO, ORBIS_RELEASE_FALLBACK_VERSION, RELEASES_LATEST_URL } from "./site";

const REPO_API_URL = `https://api.github.com/repos/${GITHUB_REPO}`;
const LATEST_RELEASE_API_URL = `${REPO_API_URL}/releases/latest`;

interface LatestReleaseInfo {
  readonly tagName: string;
  readonly htmlUrl: string;
  readonly publishedAt: string | null;
  readonly assets: ReadonlyArray<ReleaseAsset>;
}

const FALLBACK_LATEST_RELEASE: LatestReleaseInfo = {
  tagName: ORBIS_RELEASE_FALLBACK_VERSION,
  htmlUrl: RELEASES_LATEST_URL,
  publishedAt: null,
  assets: [],
};

function githubHeaders(): Record<string, string> {
  const token = process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "Orbis-Marketing-Build",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function formatStars(stars: number): string {
  if (!Number.isFinite(stars) || stars < 0) return "--";
  if (stars < 1000) return String(stars);
  return `${(stars / 1000).toFixed(1).replace(/\.0$/, "")}k+`;
}

// Runs at build time; offline or rate-limited environments fall back cleanly without failing deploys.
async function fetchRepoStats(): Promise<{ githubStars: string; starCount: number | null }> {
  try {
    const response = await fetch(REPO_API_URL, {
      headers: githubHeaders(),
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
    const data = (await response.json()) as { stargazers_count?: unknown };
    const stars = typeof data.stargazers_count === "number" ? data.stargazers_count : null;
    return {
      githubStars: stars === null ? "--" : formatStars(stars),
      starCount: stars,
    };
  } catch (error) {
    console.warn("Could not fetch Orbis GitHub stars; using build-time fallback", error);
    return { githubStars: "--", starCount: null };
  }
}

async function fetchLatestReleaseInfo(): Promise<LatestReleaseInfo> {
  try {
    const response = await fetch(LATEST_RELEASE_API_URL, {
      headers: githubHeaders(),
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
    const data = (await response.json()) as {
      tag_name?: unknown;
      html_url?: unknown;
      published_at?: unknown;
      assets?: unknown;
    };
    const tagName =
      typeof data.tag_name === "string" && data.tag_name.trim().length > 0
        ? data.tag_name.trim()
        : ORBIS_RELEASE_FALLBACK_VERSION;
    const htmlUrl =
      typeof data.html_url === "string" && data.html_url.trim().length > 0
        ? data.html_url.trim()
        : RELEASES_LATEST_URL;
    const publishedAt =
      typeof data.published_at === "string" && data.published_at.trim().length > 0
        ? data.published_at.trim()
        : null;
    const assets: ReleaseAsset[] = Array.isArray(data.assets)
      ? data.assets.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const entry = item as {
            name?: unknown;
            browser_download_url?: unknown;
            size?: unknown;
          };
          if (typeof entry.name !== "string" || typeof entry.browser_download_url !== "string") {
            return [];
          }
          return [
            {
              name: entry.name,
              browser_download_url: entry.browser_download_url,
              ...(typeof entry.size === "number" ? { size: entry.size } : {}),
            },
          ];
        })
      : [];
    return { tagName, htmlUrl, publishedAt, assets };
  } catch (error) {
    console.warn("Could not fetch Orbis latest release metadata; using fallback", error);
    return FALLBACK_LATEST_RELEASE;
  }
}

const [repoStats, latestRelease] = await Promise.all([fetchRepoStats(), fetchLatestReleaseInfo()]);

export const MARKETING_STATS = {
  githubStars: repoStats.githubStars,
  starCount: repoStats.starCount,
  latestTag: latestRelease.tagName,
  latestReleaseUrl: latestRelease.htmlUrl,
  latestPublishedAt: latestRelease.publishedAt,
  latestAssets: latestRelease.assets,
} as const;
