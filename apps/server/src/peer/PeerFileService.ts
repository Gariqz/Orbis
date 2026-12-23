// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  PEER_FILES_READ_DEFAULT_MAX_BYTES,
  PEER_FILES_READ_MAX_BYTES,
  PEER_FILES_SEARCH_DEFAULT_LIMIT,
  PEER_FILES_SEARCH_MAX_LIMIT,
  PeerFileError,
  type PeerFileEntry,
  type PeerFilesListInput,
  type PeerFilesListResult,
  type PeerFilesReadInput,
  type PeerFilesReadResult,
  type PeerFilesSearchInput,
  type PeerFilesSearchResult,
  type PeerFilesTransferInput,
  type PeerFilesTransferResult,
  type ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { isResolvedPathInsideRoot } from "../../../../packages/shared/src/autonomyPolicy.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

const MAX_PEER_TRANSFER_BYTES = 25 * 1024 * 1024;
const MAX_COLLISION_ATTEMPTS = 10_000;
const CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f]/;
const SKIP_SEARCH_DIRS = new Set(["node_modules", ".git", "dist", "target", ".repos"]);

function isGitMetadataName(segment: string): boolean {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return name === ".GIT" || name === "GIT~1";
}

export function isSensitivePeerFilePath(relativePath: string): boolean {
  const normalized = relativePath
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .toLowerCase();
  if (normalized.length === 0) return false;
  const segments = normalized.split("/").filter((seg) => seg.length > 0);
  if (segments.length === 0) return false;
  if (segments.some((seg) => isGitMetadataName(seg))) return true;
  if (segments[0] === "secrets") return true;
  const base = segments.at(-1)!;
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (base.includes("id_rsa") || base.includes("id_ed25519")) return true;
  if (
    base.endsWith(".pem") ||
    base.endsWith(".key") ||
    base.endsWith(".p12") ||
    base.endsWith(".pfx")
  ) {
    return true;
  }
  if (base.startsWith("credentials")) return true;
  if (base.startsWith("statev2.sqlite")) return true;
  return false;
}

const isPeerFileError = Schema.is(PeerFileError);

function toPeerFileError(fallback: string, cause: unknown): PeerFileError {
  if (isPeerFileError(cause)) return cause;
  return new PeerFileError({ message: fallback, cause });
}

function validateRelativeSegments(
  rawPath: string | undefined,
  options: { readonly allowEmpty: boolean; readonly fieldName: string },
): ReadonlyArray<string> {
  if (rawPath === undefined) {
    if (options.allowEmpty) return [];
    throw new PeerFileError({ message: `${options.fieldName} is required.` });
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || trimmed === ".") {
    if (options.allowEmpty) return [];
    throw new PeerFileError({ message: `${options.fieldName} must not be empty.` });
  }
  if (CONTROL_CHARS_PATTERN.test(trimmed)) {
    throw new PeerFileError({
      message: `${options.fieldName} must not contain control characters.`,
    });
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[a-zA-Z]:/.test(trimmed)) {
    throw new PeerFileError({
      message: `${options.fieldName} must be a relative path inside the project.`,
    });
  }
  const segments = trimmed.replace(/[/\\]+$/, "").split(/[/\\]/);
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new PeerFileError({
        message: `${options.fieldName} must not contain traversal or empty segments.`,
      });
    }
    if (isGitMetadataName(seg)) {
      throw new PeerFileError({ message: "Access to .git is denied." });
    }
  }
  return segments;
}

async function lstatOrNull(targetPath: string): Promise<NodeFS.Stats | null> {
  try {
    return await NodeFSP.lstat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function resolveSafeTargetDirectory(
  path: Path.Path,
  realRoot: string,
  segments: ReadonlyArray<string>,
): Promise<string> {
  let current = realRoot;
  let index = 0;
  for (; index < segments.length; index += 1) {
    const seg = segments[index]!;
    const candidate = path.join(current, seg);
    const stat = await lstatOrNull(candidate);
    if (stat === null) {
      break;
    }
    let resolved: string;
    try {
      resolved = await NodeFSP.realpath(candidate);
    } catch {
      throw new PeerFileError({
        message: "Target directory contains an unresolvable symbolic link.",
      });
    }
    if (!isResolvedPathInsideRoot(resolved, realRoot, { allowEqual: false })) {
      throw new PeerFileError({
        message: "Target directory resolves outside the project root.",
      });
    }
    const resolvedRel = path.relative(realRoot, resolved).replaceAll(path.sep, "/");
    if (isSensitivePeerFilePath(resolvedRel)) {
      throw new PeerFileError({ message: "Target directory is inside a protected path." });
    }
    const resolvedStat = stat.isSymbolicLink() ? await NodeFSP.stat(resolved) : stat;
    if (!resolvedStat.isDirectory()) {
      throw new PeerFileError({ message: `Path segment '${seg}' is not a directory.` });
    }
    current = resolved;
  }
  return path.join(current, ...segments.slice(index));
}

async function chooseTargetFileName(
  path: Path.Path,
  targetDir: string,
  fileName: string,
  overwrite: boolean,
): Promise<string> {
  const initialPath = path.join(targetDir, fileName);
  const existing = await lstatOrNull(initialPath);
  if (existing === null) {
    return fileName;
  }
  if (overwrite) {
    if (existing.isSymbolicLink()) {
      throw new PeerFileError({ message: "Cannot overwrite a symbolic link." });
    }
    if (existing.isDirectory()) {
      throw new PeerFileError({ message: "Cannot overwrite a directory." });
    }
    return fileName;
  }
  const ext = path.extname(fileName);
  const stem = ext.length > 0 ? fileName.slice(0, -ext.length) : fileName;
  for (let i = 1; i <= MAX_COLLISION_ATTEMPTS; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if ((await lstatOrNull(path.join(targetDir, candidate))) === null) {
      return candidate;
    }
  }
  throw new PeerFileError({ message: "Too many colliding files in target directory." });
}

function toPeerFileEntry(
  projectId: ProjectId,
  name: string,
  relativePath: string,
  stat: NodeFS.Stats,
): PeerFileEntry {
  const isDirectory = stat.isDirectory();
  return {
    name,
    relativePath,
    projectId,
    isDirectory,
    sizeBytes: isDirectory ? 0 : Math.max(0, Math.trunc(stat.size)),
    modifiedAt: stat.mtime ? stat.mtime.toISOString() : null,
  };
}

export interface PeerFileServiceTestOptions {
  readonly projectStore?: ProjectStore.ProjectStoreV2["Service"];
}

export class PeerFileService extends Context.Service<
  PeerFileService,
  {
    readonly list: (input: PeerFilesListInput) => Effect.Effect<PeerFilesListResult, PeerFileError>;
    readonly search: (
      input: PeerFilesSearchInput,
    ) => Effect.Effect<PeerFilesSearchResult, PeerFileError>;
    readonly read: (input: PeerFilesReadInput) => Effect.Effect<PeerFilesReadResult, PeerFileError>;
    readonly transfer: (
      input: PeerFilesTransferInput,
    ) => Effect.Effect<PeerFilesTransferResult, PeerFileError>;
  }
>()("t3/peer/PeerFileService") {}

const makeLayer = (options?: PeerFileServiceTestOptions) =>
  Layer.effect(
    PeerFileService,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const secureRandom = yield* SecureRandom.SecureRandom;
      const maybeProjectStore = options?.projectStore
        ? Option.some(options.projectStore)
        : yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);

      const getProjectStore = () =>
        Effect.fromOption(maybeProjectStore).pipe(
          Effect.mapError(
            () => new PeerFileError({ message: "ProjectStore service is unavailable." }),
          ),
        );

      const resolveProjectRoot = Effect.fn("PeerFileService.resolveProjectRoot")(function* (
        projectId: ProjectId,
      ) {
        const store = yield* getProjectStore();
        const projectOpt = yield* store
          .get(projectId)
          .pipe(
            Effect.mapError((cause) =>
              toPeerFileError(`Failed to look up project '${projectId}'.`, cause),
            ),
          );
        if (Option.isNone(projectOpt)) {
          return yield* new PeerFileError({ message: `Project '${projectId}' was not found.` });
        }
        const realRoot = yield* Effect.tryPromise({
          try: async () => {
            const resolved = await NodeFSP.realpath(path.resolve(projectOpt.value.workspaceRoot));
            const stat = await NodeFSP.stat(resolved);
            if (!stat.isDirectory()) {
              throw new PeerFileError({
                message: `Project '${projectId}' workspace root is not a directory.`,
              });
            }
            return resolved;
          },
          catch: (cause) =>
            toPeerFileError(
              `Workspace root for project '${projectId}' could not be accessed.`,
              cause,
            ),
        });
        return realRoot;
      });

      const list: PeerFileService["Service"]["list"] = Effect.fn("PeerFileService.list")(
        function* (input) {
          const segments = yield* Effect.try({
            try: () =>
              validateRelativeSegments(input.relativeDir, {
                allowEmpty: true,
                fieldName: "relativeDir",
              }),
            catch: (cause) => toPeerFileError("Invalid relativeDir.", cause),
          });
          const relativeDir = segments.join("/");
          if (relativeDir.length > 0 && isSensitivePeerFilePath(relativeDir)) {
            return yield* new PeerFileError({
              message: `Access to protected path '${relativeDir}' is denied.`,
            });
          }

          const realRoot = yield* resolveProjectRoot(input.projectId);
          const entries = yield* Effect.tryPromise({
            try: async () => {
              const targetPath = path.join(realRoot, ...segments);
              let realDir: string;
              try {
                realDir = await NodeFSP.realpath(targetPath);
              } catch {
                throw new PeerFileError({
                  message: `Directory '${relativeDir || "."}' does not exist.`,
                });
              }
              if (!isResolvedPathInsideRoot(realDir, realRoot, { allowEqual: true })) {
                throw new PeerFileError({
                  message: `Path '${relativeDir}' resolves outside the project root.`,
                });
              }
              const realRelDir = path.relative(realRoot, realDir).replaceAll(path.sep, "/");
              if (realRelDir.length > 0 && isSensitivePeerFilePath(realRelDir)) {
                throw new PeerFileError({
                  message: `Access to protected path '${relativeDir}' is denied.`,
                });
              }
              const dirStat = await NodeFSP.stat(realDir);
              if (!dirStat.isDirectory()) {
                throw new PeerFileError({
                  message: `Path '${relativeDir || "."}' is not a directory.`,
                });
              }

              const dirents = await NodeFSP.readdir(realDir, { withFileTypes: true });
              const result: Array<PeerFileEntry> = [];
              for (const dirent of dirents) {
                const entryRel = relativeDir ? `${relativeDir}/${dirent.name}` : dirent.name;
                if (isSensitivePeerFilePath(entryRel)) continue;
                const fullPath = path.join(realDir, dirent.name);
                let resolvedEntryPath = fullPath;
                if (dirent.isSymbolicLink()) {
                  try {
                    resolvedEntryPath = await NodeFSP.realpath(fullPath);
                  } catch {
                    continue;
                  }
                  if (
                    !isResolvedPathInsideRoot(resolvedEntryPath, realRoot, { allowEqual: false })
                  ) {
                    continue;
                  }
                  const resolvedRel = path
                    .relative(realRoot, resolvedEntryPath)
                    .replaceAll(path.sep, "/");
                  if (isSensitivePeerFilePath(resolvedRel)) continue;
                }
                let st: NodeFS.Stats;
                try {
                  st = await NodeFSP.stat(resolvedEntryPath);
                } catch {
                  continue;
                }
                if (!st.isFile() && !st.isDirectory()) continue;
                result.push(toPeerFileEntry(input.projectId, dirent.name, entryRel, st));
              }
              result.sort((a, b) => {
                if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
                return a.name.localeCompare(b.name);
              });
              return result;
            },
            catch: (cause) => toPeerFileError("Failed to list project files.", cause),
          });

          return {
            projectId: input.projectId,
            relativeDir,
            entries,
          };
        },
      );

      const search: PeerFileService["Service"]["search"] = Effect.fn("PeerFileService.search")(
        function* (input) {
          const needle = input.query.trim().toLowerCase();
          if (needle.length === 0) {
            return yield* new PeerFileError({ message: "Search query must not be empty." });
          }
          const limit = Math.min(
            Math.max(1, input.limit ?? PEER_FILES_SEARCH_DEFAULT_LIMIT),
            PEER_FILES_SEARCH_MAX_LIMIT,
          );

          const store = yield* getProjectStore();
          const roots: Array<{ readonly projectId: ProjectId; readonly realRoot: string }> = [];
          if (input.projectId !== undefined) {
            const realRoot = yield* resolveProjectRoot(input.projectId);
            roots.push({ projectId: input.projectId, realRoot });
          } else {
            const rows = yield* store
              .list()
              .pipe(Effect.mapError((cause) => toPeerFileError("Failed to list projects.", cause)));
            for (const row of rows) {
              const resolved = yield* Effect.tryPromise({
                try: async () => {
                  const real = await NodeFSP.realpath(path.resolve(row.workspaceRoot));
                  const st = await NodeFSP.stat(real);
                  return st.isDirectory() ? real : null;
                },
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null));
              if (resolved !== null) {
                roots.push({ projectId: row.projectId, realRoot: resolved });
              }
            }
          }

          return yield* Effect.tryPromise({
            try: async () => {
              const entries: Array<PeerFileEntry> = [];
              let truncated = false;

              for (const root of roots) {
                if (truncated) break;
                const visited = new Set<string>([root.realRoot]);
                const queue: Array<{ readonly dirPath: string; readonly relPrefix: string }> = [
                  { dirPath: root.realRoot, relPrefix: "" },
                ];

                while (queue.length > 0 && !truncated) {
                  const current = queue.shift()!;
                  let dirents: Array<NodeFS.Dirent>;
                  try {
                    dirents = await NodeFSP.readdir(current.dirPath, { withFileTypes: true });
                  } catch {
                    continue;
                  }
                  dirents.sort((a, b) => a.name.localeCompare(b.name));

                  for (const dirent of dirents) {
                    if (SKIP_SEARCH_DIRS.has(dirent.name) || isGitMetadataName(dirent.name)) {
                      continue;
                    }
                    const entryRel = current.relPrefix
                      ? `${current.relPrefix}/${dirent.name}`
                      : dirent.name;
                    if (isSensitivePeerFilePath(entryRel)) continue;

                    const fullPath = path.join(current.dirPath, dirent.name);
                    let resolvedPath = fullPath;
                    if (dirent.isSymbolicLink()) {
                      try {
                        resolvedPath = await NodeFSP.realpath(fullPath);
                      } catch {
                        continue;
                      }
                      if (
                        !isResolvedPathInsideRoot(resolvedPath, root.realRoot, {
                          allowEqual: false,
                        })
                      ) {
                        continue;
                      }
                      const resolvedRel = path
                        .relative(root.realRoot, resolvedPath)
                        .replaceAll(path.sep, "/");
                      if (isSensitivePeerFilePath(resolvedRel)) continue;
                    }

                    let st: NodeFS.Stats;
                    try {
                      st = await NodeFSP.stat(resolvedPath);
                    } catch {
                      continue;
                    }
                    if (!st.isFile() && !st.isDirectory()) continue;

                    if (entryRel.toLowerCase().includes(needle)) {
                      if (entries.length >= limit) {
                        truncated = true;
                        break;
                      }
                      entries.push(toPeerFileEntry(root.projectId, dirent.name, entryRel, st));
                    }

                    if (st.isDirectory() && !visited.has(resolvedPath)) {
                      visited.add(resolvedPath);
                      queue.push({ dirPath: resolvedPath, relPrefix: entryRel });
                    }
                  }
                }
              }

              return { entries, truncated };
            },
            catch: (cause) => toPeerFileError("Failed to search project files.", cause),
          });
        },
      );

      const read: PeerFileService["Service"]["read"] = Effect.fn("PeerFileService.read")(
        function* (input) {
          const segments = yield* Effect.try({
            try: () =>
              validateRelativeSegments(input.relativePath, {
                allowEmpty: false,
                fieldName: "relativePath",
              }),
            catch: (cause) => toPeerFileError("Invalid relativePath.", cause),
          });
          const relativePath = segments.join("/");
          if (isSensitivePeerFilePath(relativePath)) {
            return yield* new PeerFileError({
              message: `Access to sensitive file '${relativePath}' is denied.`,
            });
          }

          const maxBytes = Math.min(
            Math.max(1, input.maxBytes ?? PEER_FILES_READ_DEFAULT_MAX_BYTES),
            PEER_FILES_READ_MAX_BYTES,
          );
          const realRoot = yield* resolveProjectRoot(input.projectId);

          return yield* Effect.tryPromise({
            try: async () => {
              const targetPath = path.join(realRoot, ...segments);
              let realTarget: string;
              try {
                realTarget = await NodeFSP.realpath(targetPath);
              } catch {
                throw new PeerFileError({
                  message: `File '${relativePath}' was not found.`,
                });
              }
              if (!isResolvedPathInsideRoot(realTarget, realRoot, { allowEqual: false })) {
                throw new PeerFileError({
                  message: `File '${relativePath}' resolves outside the project root.`,
                });
              }
              const realRel = path.relative(realRoot, realTarget).replaceAll(path.sep, "/");
              if (isSensitivePeerFilePath(realRel)) {
                throw new PeerFileError({
                  message: `Access to sensitive file '${relativePath}' is denied.`,
                });
              }

              const handle = await NodeFSP.open(
                realTarget,
                NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NONBLOCK ?? 0),
              );
              try {
                const stat = await handle.stat();
                if (!stat.isFile()) {
                  throw new PeerFileError({
                    message: `Path '${relativePath}' is not a regular file.`,
                  });
                }
                const bytesToRead = Math.min(stat.size, maxBytes);
                const buffer = Buffer.alloc(bytesToRead);
                let offset = 0;
                while (offset < bytesToRead) {
                  const { bytesRead } = await handle.read(
                    buffer,
                    offset,
                    bytesToRead - offset,
                    offset,
                  );
                  if (bytesRead <= 0) break;
                  offset += bytesRead;
                }
                const slice = buffer.subarray(0, offset);
                if (slice.includes(0)) {
                  throw new PeerFileError({
                    message: `File '${relativePath}' appears to be binary and cannot be read as UTF-8.`,
                  });
                }
                const truncated = stat.size > maxBytes;
                let content: string;
                try {
                  content = new TextDecoder("utf-8", { fatal: true }).decode(slice, {
                    stream: truncated,
                  });
                } catch {
                  throw new PeerFileError({
                    message: `File '${relativePath}' is not valid UTF-8 text.`,
                  });
                }
                return {
                  projectId: input.projectId,
                  relativePath,
                  content,
                  sizeBytes: Math.max(0, Math.trunc(stat.size)),
                  truncated,
                };
              } finally {
                await handle.close();
              }
            },
            catch: (cause) => toPeerFileError(`Failed to read file '${relativePath}'.`, cause),
          });
        },
      );

      const transfer: PeerFileService["Service"]["transfer"] = Effect.fn(
        "PeerFileService.transfer",
      )(function* (input) {
        const sourceSegments = yield* Effect.try({
          try: () =>
            validateRelativeSegments(input.sourceRelativePath, {
              allowEmpty: false,
              fieldName: "sourceRelativePath",
            }),
          catch: (cause) => toPeerFileError("Invalid sourceRelativePath.", cause),
        });
        const sourceRelativePath = sourceSegments.join("/");
        if (isSensitivePeerFilePath(sourceRelativePath)) {
          return yield* new PeerFileError({
            message: `Transfer of sensitive file '${sourceRelativePath}' is denied.`,
          });
        }

        const targetDirSegments = yield* Effect.try({
          try: () =>
            validateRelativeSegments(input.targetRelativeDir, {
              allowEmpty: true,
              fieldName: "targetRelativeDir",
            }),
          catch: (cause) => toPeerFileError("Invalid targetRelativeDir.", cause),
        });
        const targetDirRel = targetDirSegments.join("/");
        if (targetDirRel.length > 0 && isSensitivePeerFilePath(targetDirRel)) {
          return yield* new PeerFileError({
            message: `Transfer into protected path '${targetDirRel}' is denied.`,
          });
        }

        const fileName = sourceSegments.at(-1)!;
        const proposedTargetRel =
          targetDirRel.length > 0 ? `${targetDirRel}/${fileName}` : fileName;
        if (isSensitivePeerFilePath(proposedTargetRel)) {
          return yield* new PeerFileError({
            message: `Transfer target '${proposedTargetRel}' is a protected path.`,
          });
        }

        const [realSourceRoot, realTargetRoot] = yield* Effect.all([
          resolveProjectRoot(input.sourceProjectId),
          resolveProjectRoot(input.targetProjectId),
        ]);

        const sourceInfo = yield* Effect.tryPromise({
          try: async () => {
            const candidate = path.join(realSourceRoot, ...sourceSegments);
            let realSource: string;
            try {
              realSource = await NodeFSP.realpath(candidate);
            } catch {
              throw new PeerFileError({
                message: `Source file '${sourceRelativePath}' was not found.`,
              });
            }
            if (!isResolvedPathInsideRoot(realSource, realSourceRoot, { allowEqual: false })) {
              throw new PeerFileError({
                message: `Source file '${sourceRelativePath}' resolves outside the project root.`,
              });
            }
            const realSourceRel = path
              .relative(realSourceRoot, realSource)
              .replaceAll(path.sep, "/");
            if (isSensitivePeerFilePath(realSourceRel)) {
              throw new PeerFileError({
                message: `Transfer of sensitive file '${sourceRelativePath}' is denied.`,
              });
            }
            const stat = await NodeFSP.stat(realSource);
            if (!stat.isFile()) {
              throw new PeerFileError({
                message: `Source path '${sourceRelativePath}' is not a regular file.`,
              });
            }
            if (stat.size > MAX_PEER_TRANSFER_BYTES) {
              throw new PeerFileError({
                message: `Source file '${sourceRelativePath}' exceeds the 25 MiB transfer limit.`,
              });
            }
            return { realSource, sizeBytes: Math.max(0, Math.trunc(stat.size)) };
          },
          catch: (cause) =>
            toPeerFileError(`Failed to access source file '${sourceRelativePath}'.`, cause),
        });

        const plannedTargetDir = yield* Effect.tryPromise({
          try: () => resolveSafeTargetDirectory(path, realTargetRoot, targetDirSegments),
          catch: (cause) => toPeerFileError("Invalid target directory.", cause),
        });
        if (!isResolvedPathInsideRoot(plannedTargetDir, realTargetRoot, { allowEqual: true })) {
          return yield* new PeerFileError({
            message: "Target directory resolves outside the target project root.",
          });
        }

        yield* fs
          .makeDirectory(plannedTargetDir, { recursive: true })
          .pipe(
            Effect.mapError((cause) =>
              toPeerFileError("Failed to create target directory.", cause),
            ),
          );

        const realTargetDir = yield* Effect.tryPromise({
          try: () => NodeFSP.realpath(plannedTargetDir),
          catch: (cause) => toPeerFileError("Failed to resolve target directory.", cause),
        });
        if (!isResolvedPathInsideRoot(realTargetDir, realTargetRoot, { allowEqual: true })) {
          return yield* new PeerFileError({
            message: "Target directory resolves outside the target project root.",
          });
        }

        const finalName = yield* Effect.tryPromise({
          try: () => chooseTargetFileName(path, realTargetDir, fileName, input.overwrite === true),
          catch: (cause) => toPeerFileError("Failed to resolve target file name.", cause),
        });
        const finalTargetPath = path.join(realTargetDir, finalName);
        const tempToken = (yield* secureRandom.uuidV4()).slice(0, 8);
        const tempPath = path.join(realTargetDir, `.orbis-transfer-${tempToken}.tmp`);

        yield* fs.copyFile(sourceInfo.realSource, tempPath).pipe(
          Effect.andThen(fs.rename(tempPath, finalTargetPath)),
          Effect.onError(() => fs.remove(tempPath, { force: true }).pipe(Effect.ignore)),
          Effect.mapError((cause) => toPeerFileError("Failed to write transferred file.", cause)),
        );

        const targetRelativePath =
          targetDirRel.length > 0 ? `${targetDirRel}/${finalName}` : finalName;

        return {
          targetProjectId: input.targetProjectId,
          targetRelativePath,
          sizeBytes: sourceInfo.sizeBytes,
        };
      });

      return PeerFileService.of({
        list,
        search,
        read,
        transfer,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = (options?: PeerFileServiceTestOptions) => makeLayer(options);
