// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthInvalidError,
  EnvironmentInternalError,
  EnvironmentScopeRequiredError,
  ProjectId,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  Multipart,
} from "effect/http";

import { isResolvedPathInsideRoot } from "../../../../packages/shared/src/autonomyPolicy.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

export const MAX_WORKSPACE_UPLOAD_BYTES = 50 * 1024 * 1024;
const MULTIPART_MAX_OVERHEAD_BYTES = 1024 * 1024;
const MAX_COLLISION_ATTEMPTS = 10_000;

const UPLOAD_MULTIPART_LIMITS = Multipart.limitsServices({
  maxParts: 64,
  maxFileSize: MAX_WORKSPACE_UPLOAD_BYTES,
  maxTotalSize: MAX_WORKSPACE_UPLOAD_BYTES + MULTIPART_MAX_OVERHEAD_BYTES,
  fieldMimeTypes: [],
});

const CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f]/;

function isGitMetadataName(segment: string): boolean {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return name === ".GIT" || name === "GIT~1";
}

function normalizeContentType(header: string | undefined): string {
  if (!header) return "";
  return header.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function optionalTrimmedField(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseOverwriteFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

function isBodyTooLargeError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const reason = (error as { readonly reason?: { readonly _tag?: string } }).reason;
  if (
    reason?._tag === "TooLarge" ||
    reason?._tag === "BodyTooLarge" ||
    reason?._tag === "FileTooLarge" ||
    reason?._tag === "FieldTooLarge" ||
    reason?._tag === "MaxBodySize" ||
    reason?._tag === "TooManyParts"
  ) {
    return true;
  }
  const message = (error as { readonly message?: unknown }).message;
  return typeof message === "string" && /max(?:imum)?\s*body\s*size|too\s*large/i.test(message);
}

class UploadBadRequestError {
  readonly _tag = "UploadBadRequestError" as const;
  readonly code: string;
  readonly status: number;
  readonly message: string;

  constructor(code: string, message: string, status = 400) {
    this.code = code;
    this.message = message;
    this.status = status;
  }
}

class UploadTooLargeError {
  readonly _tag = "UploadTooLargeError" as const;
  readonly message: string;

  constructor(message = "Upload payload exceeds the 50 MiB limit.") {
    this.message = message;
  }
}

function validateRelativeDirSegments(rawDir: string | undefined): ReadonlyArray<string> {
  if (rawDir === undefined) return [];
  const trimmed = rawDir.trim();
  if (trimmed.length === 0 || trimmed === ".") return [];
  if (CONTROL_CHARS_PATTERN.test(trimmed)) {
    throw new UploadBadRequestError("invalid_path", "relativeDir contains control characters.");
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[a-zA-Z]:/.test(trimmed)) {
    throw new UploadBadRequestError("invalid_path", "relativeDir must be a relative path.");
  }
  const segments = trimmed.replace(/[/\\]+$/, "").split(/[/\\]/);
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new UploadBadRequestError(
        "invalid_path",
        "relativeDir must not contain traversal or empty path segments.",
      );
    }
    if (isGitMetadataName(seg)) {
      throw new UploadBadRequestError("invalid_path", "Uploading into .git is not permitted.");
    }
  }
  return segments;
}

function validateUploadFileName(rawName: string | undefined): string {
  if (rawName === undefined) {
    throw new UploadBadRequestError("missing_file_name", "A file name is required.");
  }
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    throw new UploadBadRequestError("missing_file_name", "File name must not be empty.");
  }
  if (CONTROL_CHARS_PATTERN.test(trimmed)) {
    throw new UploadBadRequestError("invalid_path", "File name contains control characters.");
  }
  if (trimmed.includes("/") || trimmed.includes("\\") || /^[a-zA-Z]:/.test(trimmed)) {
    throw new UploadBadRequestError(
      "invalid_path",
      "File name must not include directory separators or absolute prefixes.",
    );
  }
  if (trimmed === "." || trimmed === "..") {
    throw new UploadBadRequestError("invalid_path", "Invalid file name.");
  }
  if (isGitMetadataName(trimmed)) {
    throw new UploadBadRequestError("invalid_path", "Uploading .git entries is not permitted.");
  }
  return trimmed;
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
    let stat: NodeFS.Stats;
    try {
      stat = await NodeFSP.lstat(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        break;
      }
      throw new UploadBadRequestError("invalid_path", "Failed to inspect target directory.");
    }
    let resolved: string;
    try {
      resolved = await NodeFSP.realpath(candidate);
    } catch {
      throw new UploadBadRequestError(
        "invalid_path",
        "Target directory contains an unresolvable symlink.",
      );
    }
    if (!isResolvedPathInsideRoot(resolved, realRoot, { allowEqual: false })) {
      throw new UploadBadRequestError(
        "path_escape",
        "Target directory resolves outside the project root.",
      );
    }
    const resolvedRel = path.relative(realRoot, resolved);
    if (resolvedRel.split(path.sep).some(isGitMetadataName)) {
      throw new UploadBadRequestError("invalid_path", "Uploading into .git is not permitted.");
    }
    const resolvedStat = stat.isSymbolicLink() ? await NodeFSP.stat(resolved) : stat;
    if (!resolvedStat.isDirectory()) {
      throw new UploadBadRequestError("invalid_path", `Path segment '${seg}' is not a directory.`);
    }
    current = resolved;
  }
  return path.join(current, ...segments.slice(index));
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
      throw new UploadBadRequestError("invalid_path", "Cannot overwrite a symbolic link.");
    }
    if (existing.isDirectory()) {
      throw new UploadBadRequestError("invalid_path", "Cannot overwrite a directory.");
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
  throw new UploadBadRequestError(
    "collision_limit",
    "Too many colliding files in target directory.",
  );
}

const authenticate = Effect.fn("workspace.upload.authenticate")(function* (
  requiredScope: AuthEnvironmentScope,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(requiredScope)) {
    return yield* failEnvironmentScopeRequired(requiredScope);
  }
  return session;
});

type UploadRouteError =
  | EnvironmentAuthInvalidError
  | EnvironmentInternalError
  | EnvironmentScopeRequiredError
  | UploadBadRequestError
  | UploadTooLargeError
  | PlatformError.PlatformError;

const mapUploadErrors = <R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, UploadRouteError, R>,
) =>
  effect.pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
      UploadTooLargeError: (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: "payload_too_large", message: error.message },
            { status: 413 },
          ),
        ),
      UploadBadRequestError: (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: error.code, message: error.message },
            { status: error.status },
          ),
        ),
    }),
    Effect.catch((error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: String(error) }, { status: 500 })),
    ),
  );

interface PendingUploadItem {
  readonly fileName: string;
  readonly sourcePath?: string;
  readonly bytes?: Uint8Array;
}

const uploadRoute = HttpRouter.add(
  "POST",
  "/api/projects/upload",
  Effect.gen(function* () {
    yield* authenticate(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const secureRandom = yield* SecureRandom.SecureRandom;

    const contentType = normalizeContentType(request.headers["content-type"]);

    let projectIdRaw: string | undefined;
    let relativeDirRaw: string | undefined;
    let overwrite = false;
    const items: Array<PendingUploadItem> = [];

    if (contentType === "multipart/form-data") {
      const contentLength = Number(request.headers["content-length"] ?? "0");
      if (
        Number.isFinite(contentLength) &&
        contentLength > MAX_WORKSPACE_UPLOAD_BYTES + MULTIPART_MAX_OVERHEAD_BYTES
      ) {
        return yield* Effect.fail(new UploadTooLargeError());
      }
      const parts = yield* request.multipart.pipe(
        Effect.provideContext(UPLOAD_MULTIPART_LIMITS),
        Effect.provideService(
          HttpIncomingMessage.MaxBodySize,
          ByteSize.bytes(MAX_WORKSPACE_UPLOAD_BYTES + MULTIPART_MAX_OVERHEAD_BYTES),
        ),
        Effect.mapError((error) =>
          isBodyTooLargeError(error)
            ? new UploadTooLargeError()
            : new UploadBadRequestError("invalid_multipart", "Invalid multipart form payload."),
        ),
      );
      projectIdRaw = optionalTrimmedField(parts.projectId);
      relativeDirRaw = optionalTrimmedField(parts.relativeDir);
      overwrite = parseOverwriteFlag(optionalTrimmedField(parts.overwrite));
      const fileParts = Array.isArray(parts.file)
        ? parts.file.filter(Multipart.isPersistedFile)
        : [];
      if (fileParts.length === 0) {
        return yield* Effect.fail(
          new UploadBadRequestError(
            "missing_file",
            "Multipart request must include at least one 'file' part.",
          ),
        );
      }
      for (const part of fileParts) {
        items.push({ fileName: part.name, sourcePath: part.path });
      }
    } else {
      const contentLength = Number(request.headers["content-length"] ?? "0");
      if (Number.isFinite(contentLength) && contentLength > MAX_WORKSPACE_UPLOAD_BYTES) {
        return yield* Effect.fail(new UploadTooLargeError());
      }
      const buffer = yield* request.arrayBuffer.pipe(
        Effect.provideService(
          HttpIncomingMessage.MaxBodySize,
          ByteSize.bytes(MAX_WORKSPACE_UPLOAD_BYTES),
        ),
        Effect.mapError((error) =>
          isBodyTooLargeError(error)
            ? new UploadTooLargeError()
            : new UploadBadRequestError("invalid_body", "Failed to read upload body."),
        ),
      );
      projectIdRaw = optionalTrimmedField(request.headers["x-orbis-project-id"]);
      relativeDirRaw = optionalTrimmedField(request.headers["x-orbis-relative-dir"]);
      overwrite = parseOverwriteFlag(optionalTrimmedField(request.headers["x-orbis-overwrite"]));
      items.push({
        fileName: optionalTrimmedField(request.headers["x-orbis-file-name"]) ?? "",
        bytes: new Uint8Array(buffer),
      });
    }

    if (!projectIdRaw) {
      return yield* Effect.fail(
        new UploadBadRequestError("missing_project_id", "projectId is required."),
      );
    }

    const dirSegments = yield* Effect.try({
      try: () => validateRelativeDirSegments(relativeDirRaw),
      catch: (error) =>
        error instanceof UploadBadRequestError
          ? error
          : new UploadBadRequestError("invalid_path", String(error)),
    });

    const validatedItems = yield* Effect.try({
      try: () =>
        items.map((item) => ({
          ...item,
          fileName: validateUploadFileName(item.fileName),
        })),
      catch: (error) =>
        error instanceof UploadBadRequestError
          ? error
          : new UploadBadRequestError("invalid_path", String(error)),
    });

    const projectId = ProjectId.make(projectIdRaw);
    const projectOpt = yield* projectStore
      .get(projectId)
      .pipe(
        Effect.mapError(
          () =>
            new UploadBadRequestError("project_lookup_failed", "Failed to look up project.", 500),
        ),
      );
    if (Option.isNone(projectOpt)) {
      return yield* Effect.fail(
        new UploadBadRequestError(
          "project_not_found",
          `Project '${projectId}' was not found.`,
          404,
        ),
      );
    }

    const realRoot = yield* Effect.tryPromise({
      try: async () => {
        const resolved = await NodeFSP.realpath(path.resolve(projectOpt.value.workspaceRoot));
        const stat = await NodeFSP.stat(resolved);
        if (!stat.isDirectory()) {
          throw new UploadBadRequestError(
            "invalid_project_root",
            "Project workspace root is not a directory.",
          );
        }
        return resolved;
      },
      catch: (error) =>
        error instanceof UploadBadRequestError
          ? error
          : new UploadBadRequestError(
              "invalid_project_root",
              "Project workspace root does not exist.",
            ),
    });

    const plannedTargetDir = yield* Effect.tryPromise({
      try: () => resolveSafeTargetDirectory(path, realRoot, dirSegments),
      catch: (error) =>
        error instanceof UploadBadRequestError
          ? error
          : new UploadBadRequestError("invalid_path", String(error)),
    });

    if (!isResolvedPathInsideRoot(plannedTargetDir, realRoot)) {
      return yield* Effect.fail(
        new UploadBadRequestError(
          "path_escape",
          "Target directory resolves outside the project root.",
        ),
      );
    }

    yield* fs.makeDirectory(plannedTargetDir, { recursive: true });
    const realTargetDir = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(plannedTargetDir),
      catch: () => new UploadBadRequestError("invalid_path", "Failed to resolve target directory."),
    });
    if (!isResolvedPathInsideRoot(realTargetDir, realRoot)) {
      return yield* Effect.fail(
        new UploadBadRequestError(
          "path_escape",
          "Target directory resolves outside the project root.",
        ),
      );
    }

    const uploadedFiles: Array<{ readonly relativePath: string; readonly sizeBytes: number }> = [];
    const relPrefix = dirSegments.join("/");

    for (const item of validatedItems) {
      const finalName = yield* Effect.tryPromise({
        try: () => chooseTargetFileName(path, realTargetDir, item.fileName, overwrite),
        catch: (error) =>
          error instanceof UploadBadRequestError
            ? error
            : new UploadBadRequestError("invalid_path", String(error)),
      });
      const finalPath = path.join(realTargetDir, finalName);
      const tempToken = (yield* secureRandom.uuidV4()).slice(0, 8);
      const tempPath = path.join(realTargetDir, `.orbis-upload-${tempToken}.tmp`);

      let sizeBytes = 0;
      yield* Effect.gen(function* () {
        if (item.sourcePath !== undefined) {
          yield* fs.copyFile(item.sourcePath, tempPath);
          const st = yield* fs.stat(tempPath);
          sizeBytes = Number(st.size);
        } else {
          const bytes = item.bytes ?? new Uint8Array(0);
          sizeBytes = bytes.byteLength;
          yield* Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* fs.open(tempPath, { flag: "w" });
              yield* handle.writeAll(bytes);
              yield* handle.sync;
            }),
          );
        }
        yield* fs.rename(tempPath, finalPath);
      }).pipe(Effect.onError(() => fs.remove(tempPath, { force: true }).pipe(Effect.ignore)));

      const relativePath = relPrefix.length > 0 ? `${relPrefix}/${finalName}` : finalName;
      uploadedFiles.push({ relativePath, sizeBytes });
    }

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        projectId,
        files: uploadedFiles,
      },
      { status: 200 },
    );
  }).pipe(mapUploadErrors),
);

export const layer = Layer.mergeAll(uploadRoute);
