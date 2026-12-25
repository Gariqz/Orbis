import {
  PROJECT_FILE_NAMES,
  type EnvironmentId,
  type ProjectReadFileResult,
  type T3ProjectFile,
} from "@t3tools/contracts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

// Matches the destination read bound used when a draft changes project or machine.
const REFRESH_WAIT_MS = 5_000;

async function readProjectFileCandidate(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  relativePath: string,
  signal?: AbortSignal,
): Promise<ProjectReadFileResult | null> {
  const query = getProjectFileQueryAtom(environmentId, workspaceRoot, relativePath);
  // A refresh that fails, or stalls on a reconnecting host, keeps the last file read.
  const lastRead = Option.getOrNull(AsyncResult.value(appAtomRegistry.get(query)));
  const refreshWait = AbortSignal.timeout(REFRESH_WAIT_MS);
  const result = await executeAtomQuery(appAtomRegistry, query, {
    reportDefect: false,
    reportFailure: false,
    signal:
      lastRead === null ? signal : AbortSignal.any(signal ? [signal, refreshWait] : [refreshWait]),
  });
  return resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    relativePath,
    result._tag === "Success" ? result.value : lastRead,
  );
}

export async function readT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<T3ProjectFile | null> {
  for (const fileName of PROJECT_FILE_NAMES) {
    const data = await readProjectFileCandidate(environmentId, workspaceRoot, fileName, signal);
    if (data !== null && data.exists !== false) {
      return data.truncated ? null : parseT3ProjectFile(data.contents);
    }
  }
  return null;
}

/** The project's settled orbis.json (or t3.json), or `undefined` while none has loaded or a refresh is in flight. */
export function peekT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): T3ProjectFile | null | undefined {
  for (const fileName of PROJECT_FILE_NAMES) {
    const result = appAtomRegistry.get(
      getProjectFileQueryAtom(environmentId, workspaceRoot, fileName),
    );
    if (!AsyncResult.isSuccess(result) || result.waiting) {
      return undefined;
    }
    const data = resolveProjectFileQueryData(environmentId, workspaceRoot, fileName, result.value);
    if (data !== null && data.exists !== false) {
      return data.truncated ? null : parseT3ProjectFile(data.contents);
    }
  }
  return null;
}
