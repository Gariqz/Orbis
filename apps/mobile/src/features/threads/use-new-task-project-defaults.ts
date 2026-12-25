import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ProjectReadFileResult } from "@t3tools/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  ORBIS_PROJECT_FILE_NAME,
  T3_PROJECT_FILE_NAME,
} from "@t3tools/contracts";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";

import { m } from "../../i18n/messages";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useProjectHasThreads } from "../../state/project-has-threads";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";

/**
 * A project's new-task defaults: server settings merged with its t3.json. The
 * new-task flow and the home pending-drafts list both read the default
 * workspace mode here, so a draft that never picked one shows what it sends.
 * Every read is a shared per-environment or per-project atom.
 */
export function useNewTaskProjectDefaults(project: EnvironmentProject | null) {
  const serverConfig = useEnvironmentServerConfig(project?.environmentId ?? null);
  const isScratch =
    project !== null && isScratchProject(project, serverConfig?.scratchWorkspaceRoot);
  const hasWorkspace = project !== null && project.workspaceRoot !== "";
  const fileAccessSession = useEnvironmentQuery(
    hasWorkspace ? environmentSession.sessionStateAtom(project.environmentId) : null,
  );
  const fileEnvironment = useEnvironmentPresentation(project?.environmentId ?? null);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: fileEnvironment.isReady,
      connection: fileEnvironment.presentation?.connection ?? null,
      session: fileAccessSession.data,
      sessionError: fileAccessSession.error,
    },
    m,
  );
  const fileAccessPending = hasWorkspace && fileAccess.isPending;
  const canReadProjectFile = fileAccess.canReadFiles && hasWorkspace;
  const orbisProjectFileQuery = useEnvironmentQuery(
    canReadProjectFile
      ? projectEnvironment.readFile({
          environmentId: project.environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: ORBIS_PROJECT_FILE_NAME,
            allowMissing: true,
          },
        })
      : null,
  );
  const orbisProjectFileData = orbisProjectFileQuery.data as ProjectReadFileResult | null;
  const orbisProjectFileMissing =
    !orbisProjectFileQuery.isPending &&
    (orbisProjectFileData === null || orbisProjectFileData.exists === false);
  const shouldReadLegacyProjectFile = canReadProjectFile && orbisProjectFileMissing;
  const t3ProjectFileQuery = useEnvironmentQuery(
    shouldReadLegacyProjectFile
      ? projectEnvironment.readFile({
          environmentId: project.environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: T3_PROJECT_FILE_NAME,
            allowMissing: true,
          },
        })
      : null,
  );
  const t3ProjectFileData = t3ProjectFileQuery.data as ProjectReadFileResult | null;
  const activeProjectFileData =
    orbisProjectFileData !== null && orbisProjectFileData.exists !== false
      ? orbisProjectFileData
      : orbisProjectFileMissing
        ? t3ProjectFileData
        : null;
  const t3ProjectFile =
    activeProjectFileData === null ||
    activeProjectFileData.exists === false ||
    activeProjectFileData.truncated
      ? null
      : parseT3ProjectFile(activeProjectFileData.contents);
  const projectSettings = resolveProjectSettings(
    serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    project?.id ?? null,
    project,
    t3ProjectFile,
  );
  const projectHasThreads = useProjectHasThreads(project);
  const defaultWorkspaceMode = isScratch
    ? "local"
    : resolveNewThreadEnvMode({
        projectSettings,
        workspaceRoot: project?.workspaceRoot ?? null,
        newProjectsRoot: serverConfig?.newProjectsRoot,
        projectHasThreads,
      });
  // While orbis.json/t3.json loads, the environment default is provisional; the project file may replace it.
  const defaultWorkspaceModeSettled =
    projectSettings.sources.defaultThreadEnvMode !== "environment" ||
    (!fileAccessPending &&
      !orbisProjectFileQuery.isPending &&
      (!shouldReadLegacyProjectFile || !t3ProjectFileQuery.isPending));
  return {
    serverConfig,
    isScratch,
    projectSettings,
    defaultWorkspaceMode,
    defaultWorkspaceModeSettled,
  };
}
