// @effect-diagnostics nodeBuiltinImport:off -- Uses node:fs/promises and node:child_process for lstat no-follow checks, verbatim recursive cp fallback, and shell-free argv execution.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class CheckoutCloneError extends Schema.TaggedError<CheckoutCloneError>()(
  "CheckoutCloneError",
  {
    source: Schema.String,
    destination: Schema.String,
    errno: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not clone ${this.source} to ${this.destination}${this.errno === undefined ? "" : ` (errno ${this.errno})`}.`;
  }
}

/**
 * Copies a file or a whole folder copy-on-write in one call, sharing data blocks until either
 * copy changes. The destination must not exist. Undefined where the platform has no such call.
 */
export const CheckoutCloner = Context.Reference<
  ((source: string, destination: string) => Effect.Effect<void, CheckoutCloneError>) | undefined
>("t3/vcs/CheckoutCloner", { defaultValue: () => undefined });

// A single-executable server resolves packages on disk only through `require`.
const requireForFfi = NodeModule.createRequire(import.meta.url);

/** macOS `clonefile(2)`, which clones a folder hierarchy in the kernel; elsewhere nothing. */
export const layer = Layer.effect(
  CheckoutCloner,
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) !== "darwin") return undefined;
    const loadClonefile = yield* Effect.cached(
      Effect.try({
        try: () => {
          const { DataType, load, open } = requireForFfi("ffi-rs") as typeof import("ffi-rs");
          open({ library: "t3-libsystem", path: "/usr/lib/libSystem.B.dylib" });
          return (source: string, destination: string) =>
            load({
              library: "t3-libsystem",
              funcName: "clonefile",
              retType: DataType.I32,
              paramsType: [DataType.String, DataType.String, DataType.I32],
              // CLONE_NOFOLLOW: clone a symlink itself rather than its target.
              paramsValue: [source, destination, 0x0001],
              errno: true,
              // A large folder takes hundreds of milliseconds; keep it off the event loop.
              runInNewThread: true,
            });
        },
        catch: (cause) =>
          new CheckoutCloneError({ source: "ffi-rs", destination: "clonefile", cause }),
      }),
    );
    return Effect.fn("CheckoutCloner.clonefile")(function* (source: string, destination: string) {
      const clonefile = yield* loadClonefile.pipe(
        Effect.mapError(
          (error) => new CheckoutCloneError({ source, destination, cause: error.cause }),
        ),
      );
      const result = yield* Effect.tryPromise({
        try: () => clonefile(source, destination),
        catch: (cause) => new CheckoutCloneError({ source, destination, cause }),
      });
      // ffi-rs types the errno form as a union with the plain return value.
      if (typeof result === "number" || result.value !== 0) {
        return yield* new CheckoutCloneError({
          source,
          destination,
          ...(typeof result === "number" ? {} : { errno: result.errnoCode }),
        });
      }
    });
  }),
);

export const DEFAULT_WORKTREE_SEED_DEPENDENCY_DIRS = ["node_modules", ".venv", "target"] as const;

export type CowCloneStrategy = "apfs-cp" | "reflink-cp" | "robocopy" | "fs-cp";

export interface CowCloneCommand {
  readonly strategy: CowCloneStrategy;
  readonly command: string | null;
  readonly args: ReadonlyArray<string>;
}

export interface CloneDirectoryCowOptions {
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: (
    command: string,
    args: ReadonlyArray<string>,
  ) => Effect.Effect<{ readonly exitCode: number; readonly stderr: string }, CheckoutCloneError>;
}

const COW_UNSUPPORTED_CODES = new Set([
  "ENOTSUP",
  "EOPNOTSUPP",
  "EXDEV",
  "EINVAL",
  "ENOSYS",
  "ENOENT",
]);

const COW_UNSUPPORTED_STDERR =
  /not supported|operation not supported|cross-device|invalid argument|illegal option|unrecognized option|reflink|clonefile|exdev|enotsup|eopnotsupp/i;

function posixCpArgs(flag: string, source: string, destination: string): ReadonlyArray<string> {
  return source.startsWith("-") || destination.startsWith("-")
    ? [flag, "--", source, destination]
    : [flag, source, destination];
}

/** Pure strategy selector for cross-platform Copy-on-Write directory cloning. */
export function resolveCowCloneCommand(
  platform: NodeJS.Platform,
  source: string,
  destination: string,
): CowCloneCommand {
  switch (platform) {
    case "darwin":
      return {
        strategy: "apfs-cp",
        command: "cp",
        args: posixCpArgs("-cR", source, destination),
      };
    case "linux":
      return {
        strategy: "reflink-cp",
        command: "cp",
        args: ["-a", ...posixCpArgs("--reflink=auto", source, destination)],
      };
    case "win32":
      return {
        strategy: "robocopy",
        command: "robocopy",
        args: [
          source,
          destination,
          "/E",
          "/SL",
          "/COPY:DAT",
          "/DCOPY:T",
          "/R:0",
          "/W:0",
          "/NFL",
          "/NDL",
          "/NJH",
          "/NJS",
          "/NP",
        ],
      };
    default:
      return {
        strategy: "fs-cp",
        command: null,
        args: [],
      };
  }
}

function isCommandSuccess(strategy: CowCloneStrategy, exitCode: number): boolean {
  // Robocopy uses exit codes 0..7 for non-error outcomes (1 = files copied, etc.).
  return strategy === "robocopy" ? exitCode >= 0 && exitCode < 8 : exitCode === 0;
}

function extractErrorCode(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function extractErrno(cause: unknown): number | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  const errno = (cause as { errno?: unknown }).errno;
  return typeof errno === "number" ? errno : undefined;
}

function isCowUnsupportedError(cause: unknown, stderr = ""): boolean {
  const code = extractErrorCode(cause);
  if (code !== undefined && COW_UNSUPPORTED_CODES.has(code)) return true;
  if (cause instanceof Error && COW_UNSUPPORTED_STDERR.test(cause.message)) return true;
  return COW_UNSUPPORTED_STDERR.test(stderr);
}

function defaultRunCowCommand(
  command: string,
  args: ReadonlyArray<string>,
  source: string,
  destination: string,
): Effect.Effect<{ readonly exitCode: number; readonly stderr: string }, CheckoutCloneError> {
  return Effect.callback<
    { readonly exitCode: number; readonly stderr: string },
    CheckoutCloneError
  >((resume) => {
    let settled = false;
    let child: NodeChildProcess.ChildProcess | undefined;
    try {
      // Never invoke a shell: pass argv array directly.
      child = NodeChildProcess.execFile(
        command,
        [...args],
        { windowsHide: true, maxBuffer: 1024 * 1024 },
        (error, _stdout, stderr) => {
          if (settled) return;
          settled = true;
          if (error === null) {
            resume(Effect.succeed({ exitCode: 0, stderr }));
            return;
          }
          const exitCode = (error as { code?: unknown }).code;
          if (typeof exitCode === "number") {
            resume(Effect.succeed({ exitCode, stderr }));
            return;
          }
          const errno = extractErrno(error);
          resume(
            Effect.fail(
              new CheckoutCloneError({
                source,
                destination,
                ...(errno === undefined ? {} : { errno }),
                cause: error,
              }),
            ),
          );
        },
      );
    } catch (cause) {
      settled = true;
      const errno = extractErrno(cause);
      resume(
        Effect.fail(
          new CheckoutCloneError({
            source,
            destination,
            ...(errno === undefined ? {} : { errno }),
            cause,
          }),
        ),
      );
      return;
    }
    return Effect.sync(() => {
      if (!settled && child !== undefined) {
        settled = true;
        child.kill("SIGKILL");
      }
    });
  });
}

const removeDirectoryQuietly = (target: string) =>
  Effect.tryPromise({
    try: () => NodeFSP.rm(target, { recursive: true, force: true }),
    catch: () => undefined,
  }).pipe(Effect.ignore);

/**
 * Clones a directory using the platform's Copy-on-Write command when available, falling back to
 * recursive `fs.cp` if CoW flags are unsupported on the filesystem. Clones via an atomic staging
 * path in the destination's parent so failures never leave partial destinations behind.
 */
export const cloneDirectoryCow = Effect.fn("CheckoutCloner.cloneDirectoryCow")(function* (
  source: string,
  destination: string,
  options?: CloneDirectoryCowOptions,
): Effect.fn.Return<CowCloneStrategy, CheckoutCloneError> {
  const resolvedSource = NodePath.resolve(source);
  const resolvedDestination = NodePath.resolve(destination);

  const sourceStat = yield* Effect.tryPromise({
    try: () => NodeFSP.lstat(resolvedSource),
    catch: (cause) => {
      const errno = extractErrno(cause);
      return new CheckoutCloneError({
        source: resolvedSource,
        destination: resolvedDestination,
        ...(errno === undefined ? {} : { errno }),
        cause,
      });
    },
  });
  if (!sourceStat.isDirectory()) {
    return yield* new CheckoutCloneError({
      source: resolvedSource,
      destination: resolvedDestination,
      cause: new Error("Source path is not a directory."),
    });
  }

  const destinationExists = yield* Effect.tryPromise({
    try: async () => {
      try {
        await NodeFSP.lstat(resolvedDestination);
        return true;
      } catch (cause) {
        if (extractErrorCode(cause) === "ENOENT") return false;
        throw cause;
      }
    },
    catch: (cause) => {
      const errno = extractErrno(cause);
      return new CheckoutCloneError({
        source: resolvedSource,
        destination: resolvedDestination,
        ...(errno === undefined ? {} : { errno }),
        cause,
      });
    },
  });
  if (destinationExists) {
    return yield* new CheckoutCloneError({
      source: resolvedSource,
      destination: resolvedDestination,
      errno: 17,
      cause: new Error("Destination path already exists."),
    });
  }

  const parentDir = NodePath.dirname(resolvedDestination);
  yield* Effect.tryPromise({
    try: () => NodeFSP.mkdir(parentDir, { recursive: true }),
    catch: (cause) => {
      const errno = extractErrno(cause);
      return new CheckoutCloneError({
        source: resolvedSource,
        destination: resolvedDestination,
        ...(errno === undefined ? {} : { errno }),
        cause,
      });
    },
  });

  const staging = NodePath.join(parentDir, `.t3-cow-${NodeCrypto.randomUUID()}`);
  const platform = options?.platform ?? (yield* HostProcess.Platform);
  const plan = resolveCowCloneCommand(platform, resolvedSource, staging);
  const runCommand =
    options?.runCommand ??
    ((command: string, args: ReadonlyArray<string>) =>
      defaultRunCowCommand(command, args, resolvedSource, resolvedDestination));

  return yield* Effect.gen(function* () {
    let strategy = plan.strategy;
    let needsFallback = plan.command === null;

    if (plan.command !== null) {
      const outcome = yield* runCommand(plan.command, plan.args).pipe(
        Effect.map((result) => ({ ok: true as const, result })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      );
      if (outcome.ok) {
        if (!isCommandSuccess(plan.strategy, outcome.result.exitCode)) {
          if (isCowUnsupportedError(undefined, outcome.result.stderr)) {
            yield* removeDirectoryQuietly(staging);
            needsFallback = true;
          } else {
            return yield* new CheckoutCloneError({
              source: resolvedSource,
              destination: resolvedDestination,
              cause: new Error(
                outcome.result.stderr.trim() ||
                  `CoW clone command failed with exit code ${outcome.result.exitCode}`,
              ),
            });
          }
        }
      } else if (isCowUnsupportedError(outcome.error.cause)) {
        yield* removeDirectoryQuietly(staging);
        needsFallback = true;
      } else {
        return yield* outcome.error;
      }
    }

    if (needsFallback) {
      strategy = "fs-cp";
      yield* Effect.tryPromise({
        try: () =>
          NodeFSP.cp(resolvedSource, staging, {
            recursive: true,
            verbatimSymlinks: true,
            force: false,
            errorOnExist: true,
          }),
        catch: (cause) => {
          const errno = extractErrno(cause);
          return new CheckoutCloneError({
            source: resolvedSource,
            destination: resolvedDestination,
            ...(errno === undefined ? {} : { errno }),
            cause,
          });
        },
      });
    }

    yield* Effect.tryPromise({
      try: () => NodeFSP.rename(staging, resolvedDestination),
      catch: (cause) => {
        const errno = extractErrno(cause);
        return new CheckoutCloneError({
          source: resolvedSource,
          destination: resolvedDestination,
          ...(errno === undefined ? {} : { errno }),
          cause,
        });
      },
    });
    return strategy;
  }).pipe(Effect.ensuring(removeDirectoryQuietly(staging)));
});
