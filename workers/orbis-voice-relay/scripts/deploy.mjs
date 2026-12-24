#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

const WORKER_ROOT = NodePath.resolve(import.meta.dirname, "..");
const WORKERS_DEV_URL_PATTERN = /https:\/\/[a-z0-9.-]+\.workers\.dev/gi;
const HEALTH_TIMEOUT_MS = 10_000;
const HEALTH_RETRY_DELAY_MS = 2_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone deploy script outside Effect runtime
    const isWindows = process.platform === "win32";
    const child = NodeChildProcess.spawn(command, args, {
      cwd: WORKER_ROOT,
      stdio: ["inherit", "pipe", "pipe"],
      env: process.env,
      shell: isWindows,
    });

    let output = "";
    child.stdout?.on("data", (chunk) => {
      process.stdout.write(chunk);
      output += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      process.stderr.write(chunk);
      output += chunk.toString("utf8");
    });

    child.on("error", (error) => {
      reject(error);
    });
    child.on("close", (code, signal) => {
      if (code !== 0) {
        reject(
          new Error(
            `${command} deploy failed (${signal ? `signal ${signal}` : `exit ${code ?? "unknown"}`}).`,
          ),
        );
        return;
      }
      resolve(output);
    });
  });
}

async function runWranglerDeploy() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone deploy script outside Effect runtime
  const isWindows = process.platform === "win32";
  try {
    return await runCommand(isWindows ? "pnpm.cmd" : "pnpm", [
      "--allow-build=esbuild",
      "--allow-build=workerd",
      "dlx",
      "wrangler@4",
      "deploy",
    ]);
  } catch (pnpmError) {
    console.warn(
      `pnpm dlx wrangler failed (${pnpmError instanceof Error ? pnpmError.message : String(pnpmError)}); falling back to npx...`,
    );
    return await runCommand(isWindows ? "npx.cmd" : "npx", ["--yes", "wrangler@4", "deploy"]);
  }
}

function extractDeployedUrl(wranglerOutput) {
  const matches = wranglerOutput.match(WORKERS_DEV_URL_PATTERN);
  return matches?.at(-1) ?? null;
}

async function probeHealthOnce(healthUrl) {
  const response = await fetch(healthUrl, {
    method: "GET",
    signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Health check returned HTTP ${response.status} from ${healthUrl}`);
  }
  const payload = await response.json();
  if (payload?.ok !== true) {
    throw new Error(`Health check returned unexpected payload from ${healthUrl}`);
  }
}

async function verifyHealthWithRetry(deployedUrl) {
  const healthUrl = `${deployedUrl}/health`;
  try {
    await probeHealthOnce(healthUrl);
    return;
  } catch (firstError) {
    console.warn(
      `Health probe failed (${firstError instanceof Error ? firstError.message : String(firstError)}); retrying in ${HEALTH_RETRY_DELAY_MS / 1000}s...`,
    );
    await sleep(HEALTH_RETRY_DELAY_MS);
    await probeHealthOnce(healthUrl);
  }
}

async function main() {
  const output = await runWranglerDeploy();
  const deployedUrl = extractDeployedUrl(output);
  if (!deployedUrl) {
    throw new Error(
      "Could not parse a https://<worker>.workers.dev URL from wrangler deploy output.",
    );
  }

  await verifyHealthWithRetry(deployedUrl);
  console.log(`ORBIS_VOICE_RELAY_URL=${deployedUrl}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
