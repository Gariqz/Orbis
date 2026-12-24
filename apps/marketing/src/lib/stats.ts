import { GITHUB_REPO, ORBIS_RELEASE_FALLBACK_VERSION } from "./site";

const REPO_API_URL = `https://api.github.com/repos/${GITHUB_REPO}`;
const LATEST_RELEASE_API_URL = `${REPO_API_URL}/releases/latest`;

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

async function fetchLatestTag(): Promise<string> {
  try {
    const response = await fetch(LATEST_RELEASE_API_URL, {
      headers: githubHeaders(),
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
    const data = (await response.json()) as { tag_name?: unknown };
    if (typeof data.tag_name === "string" && data.tag_name.trim().length > 0) {
      return data.tag_name.trim();
    }
    return ORBIS_RELEASE_FALLBACK_VERSION;
  } catch (error) {
    console.warn("Could not fetch Orbis latest release tag; using fallback", error);
    return ORBIS_RELEASE_FALLBACK_VERSION;
  }
}

const [repoStats, latestTag] = await Promise.all([fetchRepoStats(), fetchLatestTag()]);

export const MARKETING_STATS = {
  githubStars: repoStats.githubStars,
  starCount: repoStats.starCount,
  latestTag,
} as const;
