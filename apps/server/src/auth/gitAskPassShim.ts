import * as HostProcess from "@t3tools/shared/HostProcess";
import { parseUrl } from "@t3tools/shared/url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

const CONTROL_OR_WHITESPACE_PATTERN = /[\u0000-\u001f\u007f\s]/u;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

export class GitAskPassShimError extends Schema.TaggedError<
  GitAskPassShimError,
  { readonly brand: unique symbol }
>()("GitAskPassShimError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Git askpass shim error (${this.reason}).`;
  }
}

const isGitAskPassShimError = Schema.is(GitAskPassShimError);

export interface CreateGitAskPassShimInput {
  readonly proxyUrl: string;
  readonly leaseToken: string;
}

export type GitAskPassShimEnv = {
  readonly GIT_ASKPASS: string;
  readonly GIT_TERMINAL_PROMPT: "0";
  readonly ORBIS_CRED_PROXY_URL: string;
  readonly ORBIS_CRED_PROXY_LEASE_TOKEN: string;
};

export interface GitAskPassShim {
  readonly directory: string;
  readonly scriptPath: string;
  readonly shimPath: string;
  readonly env: GitAskPassShimEnv;
  readonly cleanup: () => Effect.Effect<void, GitAskPassShimError>;
}

function parseLoopbackProxyUrl(rawUrl: string): string | null {
  if (
    typeof rawUrl !== "string" ||
    rawUrl.length === 0 ||
    CONTROL_OR_WHITESPACE_PATTERN.test(rawUrl)
  ) {
    return null;
  }
  const parsed = parseUrl(rawUrl);
  if (parsed === null) {
    return null;
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    (parsed.pathname !== "" && parsed.pathname !== "/") ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !/^\d+$/u.test(parsed.port)
  ) {
    return null;
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return null;
  }
  return `http://127.0.0.1:${port}`;
}

export const validateLoopbackProxyUrl = Effect.fn("gitAskPassShim.validateLoopbackProxyUrl")(
  function* (rawUrl: string) {
    const normalized = parseLoopbackProxyUrl(rawUrl);
    if (normalized === null) {
      return yield* new GitAskPassShimError({ reason: "invalid_proxy_url" });
    }
    return normalized;
  },
);

const ASKPASS_NODE_SCRIPT = `"use strict";
const http = require("node:http");

const CONTROL_PATTERN = /[\\u0000-\\u001f\\u007f]/;
const WHITESPACE_OR_CONTROL_PATTERN = /[\\u0000-\\u001f\\u007f\\s]/;

function fail(message) {
  process.stderr.write(message + "\\n");
  process.exit(1);
}

function parseStrictLoopbackProxyUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || WHITESPACE_OR_CONTROL_PATTERN.test(rawUrl)) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    (parsed.pathname !== "" && parsed.pathname !== "/") ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !/^\\d+$/.test(parsed.port)
  ) {
    return null;
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return port;
}

function resolveRequestedField(prompt) {
  if (typeof prompt !== "string" || prompt.trim().length === 0 || CONTROL_PATTERN.test(prompt)) {
    return null;
  }
  if (/^\\s*username\\b/i.test(prompt)) {
    return "username";
  }
  if (/^\\s*(?:password|passphrase|token)\\b/i.test(prompt) || /\\b(?:password|passphrase)\\b/i.test(prompt)) {
    return "secret";
  }
  return null;
}

function extractTargetUrl(prompt) {
  const quotedMatch = /'([^']+)'/.exec(prompt);
  const candidate = quotedMatch ? quotedMatch[1] : (/(https?:\\/\\/[^\\s'"]+)/i.exec(prompt)?.[1] ?? "");
  if (!candidate || CONTROL_PATTERN.test(candidate)) {
    return null;
  }
  return candidate;
}

const proxyPort = parseStrictLoopbackProxyUrl(process.env.ORBIS_CRED_PROXY_URL || "");
if (proxyPort === null) {
  fail("git-askpass: invalid ORBIS_CRED_PROXY_URL.");
}

const leaseToken = process.env.ORBIS_CRED_PROXY_LEASE_TOKEN || "";
if (!leaseToken || WHITESPACE_OR_CONTROL_PATTERN.test(leaseToken)) {
  fail("git-askpass: missing or invalid ORBIS_CRED_PROXY_LEASE_TOKEN.");
}

// Single-executable Windows builds preload this file via NODE_OPTIONS=--require so git's prompt arrives at argv[1].
const prompt = require.main === module ? (process.argv[2] || "") : (process.argv[1] || "");
const field = resolveRequestedField(prompt);
if (field === null) {
  fail("git-askpass: unsupported prompt.");
}

const targetUrl = extractTargetUrl(prompt);
if (targetUrl === null) {
  fail("git-askpass: missing target URL in prompt.");
}

const body = Buffer.from(JSON.stringify({ url: targetUrl }), "utf8");
const req = http.request(
  {
    host: "127.0.0.1",
    port: proxyPort,
    path: "/git-credentials",
    method: "POST",
    timeout: 5000,
    headers: {
      authorization: "Bearer " + leaseToken,
      "content-type": "application/json",
      "content-length": body.length,
    },
  },
  (res) => {
    const chunks = [];
    let total = 0;
    res.on("data", (chunk) => {
      total += chunk.length;
      if (total > 64 * 1024) {
        req.destroy();
        fail("git-askpass: proxy response exceeded size limit.");
        return;
      }
      chunks.push(chunk);
    });
    res.on("end", () => {
      if (res.statusCode !== 200) {
        fail("git-askpass: proxy rejected credential request (" + String(res.statusCode || 0) + ").");
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
      } catch {
        fail("git-askpass: invalid proxy response.");
        return;
      }
      const value = parsed && typeof parsed === "object" ? parsed[field] : undefined;
      if (typeof value !== "string" || CONTROL_PATTERN.test(value)) {
        fail("git-askpass: missing credential value.");
        return;
      }
      if (field === "secret" && value.length === 0) {
        fail("git-askpass: empty secret returned.");
        return;
      }
      process.stdout.write(value + "\\n", () => process.exit(0));
    });
  },
);

req.on("timeout", () => {
  req.destroy();
  fail("git-askpass: proxy request timed out.");
});
req.on("error", () => {
  fail("git-askpass: failed to reach credential proxy.");
});
req.end(body);
`;

function quotePosixShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildPosixLauncherScript(input: {
  readonly execPath: string;
  readonly scriptPath: string;
  readonly isExecutable: boolean;
}): string {
  if (input.isExecutable) {
    const requireOption = `--require "${input.scriptPath.replaceAll('"', '\\"')}"`;
    return `#!/bin/sh
exec env ELECTRON_RUN_AS_NODE=1 NODE_OPTIONS=${quotePosixShell(requireOption)} ${quotePosixShell(input.execPath)} "$@"
`;
  }
  return `#!/bin/sh
exec env ELECTRON_RUN_AS_NODE=1 ${quotePosixShell(input.execPath)} ${quotePosixShell(input.scriptPath)} "$@"
`;
}

function buildWindowsLauncherScript(input: {
  readonly execPath: string;
  readonly scriptPath: string;
  readonly isExecutable: boolean;
}): string {
  if (input.isExecutable) {
    const forwardScriptPath = input.scriptPath.replaceAll("\\", "/");
    return `@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\nset NODE_OPTIONS=--require "${forwardScriptPath}"\r\n"${input.execPath}" %*\r\n`;
  }
  return `@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${input.execPath}" "${input.scriptPath}" %*\r\n`;
}

function joinPlatformPath(
  pathService: Path.Path,
  directory: string,
  fileName: string,
  platform: NodeJS.Platform,
): string {
  if (platform === "win32") {
    return `${directory.replace(/[\\/]+$/u, "")}\\${fileName}`;
  }
  return pathService.join(directory, fileName);
}

export const createGitAskPassShim = Effect.fn("gitAskPassShim.create")(function* (
  input: CreateGitAskPassShimInput,
): Effect.fn.Return<GitAskPassShim, GitAskPassShimError, FileSystem.FileSystem | Path.Path> {
  const normalizedProxyUrl = yield* validateLoopbackProxyUrl(input.proxyUrl);
  if (
    typeof input.leaseToken !== "string" ||
    input.leaseToken.length === 0 ||
    CONTROL_OR_WHITESPACE_PATTERN.test(input.leaseToken)
  ) {
    return yield* new GitAskPassShimError({ reason: "invalid_lease_token" });
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const execPath = yield* HostProcess.ExecutablePath;
  const isExecutable = yield* HostProcess.IsExecutable;

  if (CONTROL_CHAR_PATTERN.test(execPath)) {
    return yield* new GitAskPassShimError({ reason: "invalid_executable_path" });
  }

  const directory = yield* fs
    .makeTempDirectory({ prefix: "orbis-git-askpass-" })
    .pipe(
      Effect.mapError((cause) => new GitAskPassShimError({ reason: "temp_dir_failed", cause })),
    );

  const cleanup = () =>
    fs
      .remove(directory, { recursive: true, force: true })
      .pipe(
        Effect.mapError((cause) => new GitAskPassShimError({ reason: "cleanup_failed", cause })),
      );

  return yield* Effect.gen(function* () {
    if (platform !== "win32") {
      yield* fs.chmod(directory, 0o700);
    }

    const scriptPath = joinPlatformPath(path, directory, "git-askpass.cjs", platform);
    yield* fs.writeFileString(scriptPath, ASKPASS_NODE_SCRIPT);

    const shimPath =
      platform === "win32"
        ? joinPlatformPath(path, directory, "git-askpass.cmd", platform)
        : joinPlatformPath(path, directory, "git-askpass.sh", platform);

    const launcherContents =
      platform === "win32"
        ? buildWindowsLauncherScript({ execPath, scriptPath, isExecutable })
        : buildPosixLauncherScript({ execPath, scriptPath, isExecutable });

    yield* fs.writeFileString(shimPath, launcherContents);

    if (platform !== "win32") {
      yield* fs.chmod(scriptPath, 0o700);
      yield* fs.chmod(shimPath, 0o700);
    }

    return {
      directory,
      scriptPath,
      shimPath,
      env: {
        GIT_ASKPASS: shimPath,
        GIT_TERMINAL_PROMPT: "0" as const,
        ORBIS_CRED_PROXY_URL: normalizedProxyUrl,
        ORBIS_CRED_PROXY_LEASE_TOKEN: input.leaseToken,
      },
      cleanup,
    };
  }).pipe(
    Effect.catch((cause) =>
      Effect.ignore(cleanup()).pipe(
        Effect.andThen(
          Effect.fail(
            isGitAskPassShimError(cause)
              ? cause
              : new GitAskPassShimError({ reason: "write_failed", cause }),
          ),
        ),
      ),
    ),
  );
});

export const acquireGitAskPassShim = Effect.fn("gitAskPassShim.acquire")(function* (
  input: CreateGitAskPassShimInput,
): Effect.fn.Return<
  GitAskPassShim,
  GitAskPassShimError,
  Scope.Scope | FileSystem.FileSystem | Path.Path
> {
  return yield* Effect.acquireRelease(createGitAskPassShim(input), (shim) =>
    Effect.ignore(shim.cleanup()),
  );
});
