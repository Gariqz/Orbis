import type { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_PROJECT_MEMORY,
  MAX_PROJECT_MEMORY_INSTRUCTION_FILES,
  MAX_PROJECT_MEMORY_VAULT_PATH_LENGTH,
  type ProjectMemoryConfig,
} from "@t3tools/contracts/settings";
import { BookOpenIcon, PlusIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import { T, useGT } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

function arraysEqual(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

export function ProjectMemorySettings({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null;
} = {}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (targetEnvironmentId === null) {
    return (
      <SettingsSection
        id="project-memory"
        title={gt`Project memory`}
        icon={<BookOpenIcon className="size-4 text-muted-foreground" aria-hidden />}
      >
        <SettingsRow
          title={gt`Project memory unavailable`}
          description={gt`Connect an environment to configure Obsidian vault sync and project instruction files.`}
        />
      </SettingsSection>
    );
  }

  return <ProjectMemorySettingsContent environmentId={targetEnvironmentId} />;
}

function ProjectMemorySettingsContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const config = settings.projectMemory ?? DEFAULT_PROJECT_MEMORY;
  const vaultPathEdited = useRef(false);
  const [newInstructionFile, setNewInstructionFile] = useState("");

  const updateProjectMemory = (patch: Partial<ProjectMemoryConfig>) => {
    updateSettings({
      projectMemory: {
        ...config,
        ...patch,
      },
    });
  };

  const trimmedNewFile = newInstructionFile.trim();
  const canAddInstructionFile =
    trimmedNewFile.length > 0 &&
    !config.instructionFiles.includes(trimmedNewFile) &&
    config.instructionFiles.length < MAX_PROJECT_MEMORY_INSTRUCTION_FILES;

  const handleAddInstructionFile = () => {
    if (!canAddInstructionFile) return;
    updateProjectMemory({
      instructionFiles: [...config.instructionFiles, trimmedNewFile],
    });
    setNewInstructionFile("");
  };

  const handleRemoveInstructionFile = (fileToRemove: string) => {
    updateProjectMemory({
      instructionFiles: config.instructionFiles.filter((file) => file !== fileToRemove),
    });
  };

  const instructionFilesMatchDefault = arraysEqual(
    config.instructionFiles,
    DEFAULT_PROJECT_MEMORY.instructionFiles,
  );

  return (
    <SettingsSection
      id="project-memory"
      title={gt`Project memory`}
      icon={<BookOpenIcon className="size-4 text-muted-foreground" aria-hidden />}
    >
      <SettingsRow
        title={gt`Enable project memory`}
        description={gt`Allow threads to reference workspace instruction files and Obsidian project memory notes.`}
        control={
          <Switch
            checked={config.enabled}
            onCheckedChange={(checked) => updateProjectMemory({ enabled: Boolean(checked) })}
            aria-label={gt`Enable project memory`}
          />
        }
      />
      <SettingsRow
        title={gt`Auto-inject on new threads`}
        description={gt`Prepend a compact project memory hint to the first prompt of new threads.`}
        control={
          <Switch
            checked={config.autoInjectOnNewThread}
            onCheckedChange={(checked) =>
              updateProjectMemory({ autoInjectOnNewThread: Boolean(checked) })
            }
            aria-label={gt`Auto-inject project memory on new threads`}
          />
        }
      />
      <SettingsRow
        title={gt`Obsidian vault path`}
        description={gt`Path to your Obsidian vault root. Project notes resolve under Projects/<project>.`}
        resetAction={
          config.obsidianVaultPath !== DEFAULT_PROJECT_MEMORY.obsidianVaultPath ? (
            <SettingResetButton
              ariaLabel={gt`Reset Obsidian vault path to default`}
              onClick={() => updateProjectMemory({ obsidianVaultPath: "" })}
            />
          ) : null
        }
      >
        <div className="mt-2.5 max-w-xl pb-2">
          <Input
            key={config.obsidianVaultPath}
            aria-label={gt`Obsidian vault path`}
            autoCapitalize="none"
            spellCheck={false}
            maxLength={MAX_PROJECT_MEMORY_VAULT_PATH_LENGTH}
            placeholder={gt`/Users/you/Documents/Obsidian Vault`}
            defaultValue={config.obsidianVaultPath}
            onChange={() => {
              vaultPathEdited.current = true;
            }}
            onBlur={(event) => {
              const next = event.target.value.trim().slice(0, MAX_PROJECT_MEMORY_VAULT_PATH_LENGTH);
              if (vaultPathEdited.current && next !== config.obsidianVaultPath) {
                updateProjectMemory({ obsidianVaultPath: next });
              }
              vaultPathEdited.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt`Instruction files`}
        description={gt`Workspace files checked for project rules (up to ${{ max: MAX_PROJECT_MEMORY_INSTRUCTION_FILES }} files).`}
        resetAction={
          !instructionFilesMatchDefault ? (
            <SettingResetButton
              ariaLabel={gt`Reset instruction files to default`}
              onClick={() =>
                updateProjectMemory({
                  instructionFiles: [...DEFAULT_PROJECT_MEMORY.instructionFiles],
                })
              }
            />
          ) : null
        }
      >
        <div className="mt-2.5 space-y-2.5 pb-2">
          {config.instructionFiles.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {config.instructionFiles.map((file) => (
                <Badge key={file} variant="outline" size="control">
                  <span className="font-mono text-xs">{file}</span>
                  <Button
                    size="icon-tiny"
                    variant="ghost-muted"
                    aria-label={gt`Remove ${{ file }}`}
                    onClick={() => handleRemoveInstructionFile(file)}
                  >
                    <XIcon className="size-3" aria-hidden />
                  </Button>
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>No instruction files configured.</T>
            </p>
          )}
          <div className="flex max-w-md items-center gap-2">
            <Input
              size="sm"
              aria-label={gt`Add instruction file`}
              autoCapitalize="none"
              spellCheck={false}
              placeholder={gt`e.g. AGENTS.md`}
              value={newInstructionFile}
              disabled={config.instructionFiles.length >= MAX_PROJECT_MEMORY_INSTRUCTION_FILES}
              onChange={(event) => setNewInstructionFile(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleAddInstructionFile();
                }
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!canAddInstructionFile}
              onClick={handleAddInstructionFile}
            >
              <PlusIcon className="size-3.5" aria-hidden />
              <T>Add</T>
            </Button>
          </div>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
