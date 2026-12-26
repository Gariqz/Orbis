import { classifyChangedFile, isTestChangedFile } from "./changedFileKind.ts";
import { quoteGitPatchPath, unquoteGitPatchPath } from "./gitPatchPath.ts";

export type DiffFileRisk = "high" | "medium" | "low";

export type DiffFileIntent =
  | "security_and_data"
  | "core_logic"
  | "ui_and_copy"
  | "tests_and_docs"
  | "config_and_ci";

export type DiffFileChangeType = "change" | "new" | "deleted" | "rename-pure" | "rename-changed";

export const DIFF_FILE_INTENT_ORDER: ReadonlyArray<DiffFileIntent> = [
  "security_and_data",
  "core_logic",
  "ui_and_copy",
  "config_and_ci",
  "tests_and_docs",
];

export const DIFF_FILE_RISK_ORDER: ReadonlyArray<DiffFileRisk> = ["high", "medium", "low"];

export interface DiffFileTriageInput {
  readonly path: string;
  readonly status?: string | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
}

const HIGH_RISK_PATH_PATTERN =
  /(^|\/)(\.github\/workflows|workflows?|auth|security|crypto|secrets?|tokens?|oauth|permissions?|rbac|acl|polic(y|ies)|signing|firewall|sandbox|migrations?|prisma|drizzle|contracts?)(\/|$|\.)/i;

const HIGH_RISK_FILE_PATTERN =
  /(\.sql$|\.pem$|\.key$|\.crt$|^\.env(\.|$)|\/\.env(\.|$)|clientRpcPermissions\.|RpcAuthorization\.)/i;

const SECURITY_DATA_INTENT_PATTERN =
  /(^|\/)(auth|security|crypto|secrets?|tokens?|oauth|permissions?|rbac|acl|polic(y|ies)|signing|firewall|sandbox|migrations?|database|db|sql|sqlite|schema|prisma|drizzle|contracts?|privacy)(\/|$|\.)|\.sql$/i;

const CONFIG_CI_INTENT_PATTERN =
  /(^|\/)(\.github|\.gitlab-ci|scripts|native|config|configs)(\/|$)|(^|\/)(Dockerfile|docker-compose.*|package\.json|pnpm-workspace\.yaml|tsconfig.*\.json|vite\.config\..*|vitest\.config\..*|oxlint.*\.json|eslint.*|prettier.*|knip\.jsonc?|\.env.*|\.npmrc|\.nvmrc)$|\.(ya?ml|toml|ini|conf|lock)$/i;

const UI_COPY_INTENT_PATTERN =
  /(^|\/)(apps\/web|apps\/mobile|apps\/desktop|apps\/marketing|components|routes|pages|views|styles|i18n|translations|locales?)(\/|$)|\.(tsx|jsx|css|scss|sass|less|styl|html|svg|png|jpe?g|gif|webp|avif|ico)$/i;

const LOW_RISK_EXTRA_PATTERN =
  /(^|\/)(i18n|translations|locales?|styles?)(\/|$)|\.(css|scss|sass|less|styl|po|pot|xlf|xliff|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav|ogg|pdf)$/i;

const DOCS_BASENAME_PATTERN =
  /^(readme|changelog|license|contributing|trademark|security)(\.[^.]+)?$/i;

function normalizePathForClassification(rawPath: string): string {
  return rawPath.trim().replaceAll("\\", "/");
}

export function classifyDiffFileIntent(path: string): DiffFileIntent {
  const normalized = normalizePathForClassification(path);
  const basename = normalized.split("/").at(-1) ?? normalized;
  const changedKind = classifyChangedFile(normalized);

  if (SECURITY_DATA_INTENT_PATTERN.test(normalized)) {
    return "security_and_data";
  }
  if (
    changedKind === "tests" ||
    changedKind === "mocks" ||
    changedKind === "docs" ||
    DOCS_BASENAME_PATTERN.test(basename)
  ) {
    return "tests_and_docs";
  }
  if (changedKind === "generated" || CONFIG_CI_INTENT_PATTERN.test(normalized)) {
    return "config_and_ci";
  }
  if (UI_COPY_INTENT_PATTERN.test(normalized)) {
    return "ui_and_copy";
  }
  return "core_logic";
}

export function classifyDiffFileRisk(input: DiffFileTriageInput): DiffFileRisk {
  const normalized = normalizePathForClassification(input.path);
  const additions = input.additions ?? 0;
  const deletions = input.deletions ?? 0;
  const changedKind = classifyChangedFile(normalized);

  if (HIGH_RISK_PATH_PATTERN.test(normalized) || HIGH_RISK_FILE_PATTERN.test(normalized)) {
    return "high";
  }

  const isLowCategory =
    isTestChangedFile(normalized) ||
    changedKind === "docs" ||
    changedKind === "generated" ||
    LOW_RISK_EXTRA_PATTERN.test(normalized);

  if (isLowCategory) {
    return "low";
  }

  const isDeleteHeavy =
    input.status === "deleted" ||
    deletions >= 100 ||
    (deletions >= 40 && deletions > additions * 2);

  if (isDeleteHeavy) {
    return "high";
  }

  return "medium";
}

export interface SingleHunkFileHeader {
  readonly oldPath: string;
  readonly newPath: string;
  readonly changeType?: DiffFileChangeType | undefined;
  readonly mode?: string | undefined;
  readonly prevMode?: string | undefined;
}

export interface SingleHunkPatchInput {
  readonly deletionStart: number;
  readonly deletionCount: number;
  readonly additionStart: number;
  readonly additionCount: number;
  readonly hunkContext?: string | undefined;
  readonly lines: ReadonlyArray<string>;
}

const NO_NEWLINE_MARKER = "\\ No newline at end of file";

function validateSafeGitRelativePath(rawPath: string): string {
  if (rawPath.length === 0 || rawPath.trim().length === 0) {
    throw new Error("Git patch path must not be empty.");
  }
  if (/[\0\r\n]/.test(rawPath)) {
    throw new Error("Git patch path contains invalid control characters.");
  }
  if (rawPath.startsWith("/") || rawPath.startsWith("\\") || /^[A-Za-z]:/.test(rawPath)) {
    throw new Error(`Git patch path must be relative: ${rawPath}`);
  }
  if (/(^|[\\/])\.\.([\\/]|$)/.test(rawPath)) {
    throw new Error(`Git patch path must not contain traversal segments: ${rawPath}`);
  }
  const segments = rawPath.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === ".." || segment.toLowerCase() === ".git") {
      throw new Error(`Git patch path contains unsafe segment: ${rawPath}`);
    }
  }
  return rawPath;
}

export function buildSingleHunkPatch(
  fileHeader: SingleHunkFileHeader,
  hunk: SingleHunkPatchInput,
): string {
  const changeType = fileHeader.changeType ?? "change";
  if (changeType === "rename-pure") {
    throw new Error("Cannot build a single-hunk patch for a pure rename without content changes.");
  }

  if (
    !Number.isInteger(hunk.deletionStart) ||
    !Number.isInteger(hunk.deletionCount) ||
    !Number.isInteger(hunk.additionStart) ||
    !Number.isInteger(hunk.additionCount) ||
    hunk.deletionStart < 0 ||
    hunk.deletionCount < 0 ||
    hunk.additionStart < 0 ||
    hunk.additionCount < 0
  ) {
    throw new Error("Hunk line coordinates must be non-negative integers.");
  }

  if (hunk.lines.length === 0) {
    throw new Error("Hunk must contain at least one line.");
  }

  let hasChangeLine = false;
  let actualDeletionCount = 0;
  let actualAdditionCount = 0;

  for (const line of hunk.lines) {
    if (line === NO_NEWLINE_MARKER) {
      continue;
    }
    const prefix = line[0];
    if (prefix === " ") {
      actualDeletionCount += 1;
      actualAdditionCount += 1;
    } else if (prefix === "-") {
      hasChangeLine = true;
      actualDeletionCount += 1;
    } else if (prefix === "+") {
      hasChangeLine = true;
      actualAdditionCount += 1;
    } else {
      throw new Error(`Invalid unified diff line prefix in hunk: ${JSON.stringify(line)}`);
    }
  }

  if (!hasChangeLine) {
    throw new Error("Hunk must contain at least one added or deleted line.");
  }
  if (actualDeletionCount !== hunk.deletionCount || actualAdditionCount !== hunk.additionCount) {
    throw new Error(
      `Hunk line counts (${actualDeletionCount}/${actualAdditionCount}) do not match header (${hunk.deletionCount}/${hunk.additionCount}).`,
    );
  }

  const isNew = changeType === "new";
  const isDeleted = changeType === "deleted";
  const resolvedNewPath = isDeleted
    ? validateSafeGitRelativePath(fileHeader.oldPath)
    : validateSafeGitRelativePath(fileHeader.newPath);
  const resolvedOldPath = isNew ? resolvedNewPath : validateSafeGitRelativePath(fileHeader.oldPath);

  const aPath = quoteGitPatchPath(`a/${resolvedOldPath}`);
  const bPath = quoteGitPatchPath(`b/${resolvedNewPath}`);

  const lines: string[] = [`diff --git ${aPath} ${bPath}`];

  if (isNew) {
    lines.push(`new file mode ${fileHeader.mode ?? "100644"}`);
    lines.push("--- /dev/null");
    lines.push(`+++ ${bPath}`);
  } else if (isDeleted) {
    lines.push(`deleted file mode ${fileHeader.prevMode ?? fileHeader.mode ?? "100644"}`);
    lines.push(`--- ${aPath}`);
    lines.push("+++ /dev/null");
  } else {
    if (resolvedOldPath !== resolvedNewPath) {
      lines.push(`rename from ${quoteGitPatchPath(resolvedOldPath)}`);
      lines.push(`rename to ${quoteGitPatchPath(resolvedNewPath)}`);
    }
    lines.push(`--- ${aPath}`);
    lines.push(`+++ ${bPath}`);
  }

  const contextSuffix = hunk.hunkContext ? ` ${hunk.hunkContext.replace(/[\r\n]/g, "")}` : "";
  lines.push(
    `@@ -${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount} @@${contextSuffix}`,
  );
  lines.push(...hunk.lines);

  return `${lines.join("\n")}\n`;
}

function stripPatchSidePrefix(rawToken: string, side: "a/" | "b/"): string {
  const unquoted = unquoteGitPatchPath(rawToken.trim());
  return unquoted.startsWith(side) ? unquoted.slice(side.length) : unquoted;
}

export function validateUnifiedHunkPatch(
  patch: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (patch.trim().length === 0) {
    return { ok: false, reason: "Patch must not be empty." };
  }
  const lines = patch.split("\n");
  let sawHunkHeader = false;
  let sawDiffHeader = false;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      sawDiffHeader = true;
      continue;
    }
    if (line.startsWith("--- ")) {
      const target = line.slice(4).replace(/\t$/, "");
      if (target !== "/dev/null") {
        try {
          validateSafeGitRelativePath(stripPatchSidePrefix(target, "a/"));
        } catch (error) {
          return {
            ok: false,
            reason: error instanceof Error ? error.message : "Invalid patch source path.",
          };
        }
      }
      continue;
    }
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).replace(/\t$/, "");
      if (target !== "/dev/null") {
        try {
          validateSafeGitRelativePath(stripPatchSidePrefix(target, "b/"));
        } catch (error) {
          return {
            ok: false,
            reason: error instanceof Error ? error.message : "Invalid patch target path.",
          };
        }
      }
      continue;
    }
    if (line.startsWith("rename from ") || line.startsWith("rename to ")) {
      const target = line.replace(/^rename (from|to) /, "").replace(/\t$/, "");
      try {
        validateSafeGitRelativePath(unquoteGitPatchPath(target));
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof Error ? error.message : "Invalid patch rename path.",
        };
      }
      continue;
    }
    if (line.startsWith("@@ ")) {
      sawHunkHeader = true;
    }
  }

  if (!sawDiffHeader || !sawHunkHeader) {
    return { ok: false, reason: "Patch must include a git diff header and at least one hunk." };
  }
  return { ok: true };
}

export interface DiffReviewProgress {
  readonly viewed: number;
  readonly total: number;
  readonly remaining: number;
}

export function countViewedFiles(
  filePaths: ReadonlyArray<string>,
  viewedPaths: ReadonlySet<string>,
): DiffReviewProgress {
  const uniquePaths = new Set(filePaths);
  let viewed = 0;
  for (const path of uniquePaths) {
    if (viewedPaths.has(path)) {
      viewed += 1;
    }
  }
  const total = uniquePaths.size;
  return {
    viewed,
    total,
    remaining: Math.max(0, total - viewed),
  };
}

export function nextUnviewedFile(
  filePaths: ReadonlyArray<string>,
  viewedPaths: ReadonlySet<string>,
  currentPath: string | null,
): string | null {
  if (filePaths.length === 0) return null;
  const currentIndex = currentPath === null ? -1 : filePaths.indexOf(currentPath);
  const startIndex = currentIndex >= 0 ? currentIndex + 1 : 0;
  for (let offset = 0; offset < filePaths.length; offset += 1) {
    const candidate = filePaths[(startIndex + offset) % filePaths.length]!;
    if (!viewedPaths.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function prevUnviewedFile(
  filePaths: ReadonlyArray<string>,
  viewedPaths: ReadonlySet<string>,
  currentPath: string | null,
): string | null {
  if (filePaths.length === 0) return null;
  const currentIndex = currentPath === null ? 0 : filePaths.indexOf(currentPath);
  const startIndex = currentIndex >= 0 ? currentIndex - 1 : filePaths.length - 1;
  for (let offset = 0; offset < filePaths.length; offset += 1) {
    const index = (startIndex - offset + filePaths.length * 2) % filePaths.length;
    const candidate = filePaths[index]!;
    if (!viewedPaths.has(candidate)) {
      return candidate;
    }
  }
  return null;
}
