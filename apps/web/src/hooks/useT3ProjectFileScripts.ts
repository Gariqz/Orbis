import {
  ORBIS_PROJECT_FILE_NAME,
  T3_PROJECT_FILE_NAME,
  type EnvironmentId,
  type T3ProjectFile,
  type T3ProjectFileScript,
} from "@t3tools/contracts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<T3ProjectFileScript> = [];

export interface T3ProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: T3ProjectFile | null;
  scripts: ReadonlyArray<T3ProjectFileScript>;
  refresh: () => void;
}

function resolveProjectFileState(
  contents: string | null,
  isPending: boolean,
  refresh: () => void,
): T3ProjectFileState {
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseT3ProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}

export function useT3ProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): T3ProjectFileState {
  const orbisQuery = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    ORBIS_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const orbisExists = orbisQuery.data !== null;
  const shouldCheckLegacy = cwd !== null && !orbisQuery.isPending && !orbisExists;
  const t3Query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    T3_PROJECT_FILE_NAME,
    shouldCheckLegacy,
  );
  const refresh = () => {
    orbisQuery.refresh();
    t3Query.refresh();
  };

  if (orbisExists) {
    return resolveProjectFileState(
      !orbisQuery.data.truncated ? orbisQuery.data.contents : null,
      orbisQuery.isPending,
      refresh,
    );
  }
  if (cwd !== null && orbisQuery.isPending) {
    return resolveProjectFileState(null, true, refresh);
  }
  return resolveProjectFileState(
    t3Query.data && !t3Query.data.truncated ? t3Query.data.contents : null,
    t3Query.isPending,
    refresh,
  );
}
