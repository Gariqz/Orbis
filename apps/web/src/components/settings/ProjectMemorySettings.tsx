import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  MemoryProposal,
  MemoryProposalAction,
  MemoryProposalKind,
  MemoryRetrieveResult,
} from "@t3tools/contracts";
import {
  DEFAULT_PROJECT_MEMORY,
  DEFAULT_PROJECT_MEMORY_MAX_RETRIEVED_CHARS,
  DEFAULT_PROJECT_MEMORY_MIN_TURNS_BEFORE_CONSOLIDATE,
  DEFAULT_PROJECT_MEMORY_SELF_IMPROVE_MODE,
  MAX_PROJECT_MEMORY_INSTRUCTION_FILES,
  MAX_PROJECT_MEMORY_VAULT_PATH_LENGTH,
  type ProjectMemoryConfig,
  type ProjectMemorySelfImproveMode,
} from "@t3tools/contracts/settings";
import { T, useGT, useMessages, Var } from "gt-react";
import { BookOpenIcon, CheckIcon, PlusIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

const SELF_IMPROVE_MODES: ReadonlyArray<ProjectMemorySelfImproveMode> = [
  "off",
  "review-queue",
  "auto-apply",
];

function clampInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function proposalKindBadgeVariant(
  kind: MemoryProposalKind,
): "info" | "warning" | "success" | "outline" {
  switch (kind) {
    case "preference":
      return "info";
    case "decision":
      return "success";
    case "pitfall":
      return "warning";
    case "journal":
      return "outline";
    case "skill":
      return "info";
  }
}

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
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canRetrieve = useAtomValue(serverEnvironment.memoryRetrieve.permissionAtom(environmentId));
  const canListProposals = useAtomValue(
    serverEnvironment.memoryListProposals.permissionAtom(environmentId),
  );
  const canResolveProposal = useAtomValue(
    serverEnvironment.memoryResolveProposal.permissionAtom(environmentId),
  );
  const memoryRetrieve = useAtomCommand(serverEnvironment.memoryRetrieve, {
    reportFailure: false,
  });
  const listProposals = useAtomCommand(serverEnvironment.memoryListProposals, {
    reportFailure: false,
  });
  const resolveProposal = useAtomCommand(serverEnvironment.memoryResolveProposal, {
    reportFailure: false,
  });

  const config = settings.projectMemory ?? DEFAULT_PROJECT_MEMORY;
  const selfImproveMode = config.selfImproveMode ?? DEFAULT_PROJECT_MEMORY_SELF_IMPROVE_MODE;
  const autoRetrieveContext = config.autoRetrieveContext ?? true;
  const redactSecrets = config.redactSecrets ?? true;
  const maxRetrievedChars = config.maxRetrievedChars ?? DEFAULT_PROJECT_MEMORY_MAX_RETRIEVED_CHARS;
  const minTurnsBeforeConsolidate =
    config.minTurnsBeforeConsolidate ?? DEFAULT_PROJECT_MEMORY_MIN_TURNS_BEFORE_CONSOLIDATE;

  const vaultPathEdited = useRef(false);
  const [newInstructionFile, setNewInstructionFile] = useState("");
  const [maxCharsDraft, setMaxCharsDraft] = useState<string | null>(null);
  const [minTurnsDraft, setMinTurnsDraft] = useState<string | null>(null);

  const [recallQuery, setRecallQuery] = useState("");
  const [recalling, setRecalling] = useState(false);
  const [recallResult, setRecallResult] = useState<MemoryRetrieveResult | null>(null);
  const [recallError, setRecallError] = useState<string | null>(null);

  const [proposals, setProposals] = useState<ReadonlyArray<MemoryProposal>>([]);
  const [proposalsLoaded, setProposalsLoaded] = useState(false);
  const [loadingProposals, setLoadingProposals] = useState(false);
  const [resolvingProposalId, setResolvingProposalId] = useState<string | null>(null);
  const [proposalsError, setProposalsError] = useState<string | null>(null);
  const [proposalFeedback, setProposalFeedback] = useState<string | null>(null);

  const selfImproveLabels: Readonly<Record<ProjectMemorySelfImproveMode, string>> = {
    off: gt`Off`,
    "review-queue": gt`Review queue`,
    "auto-apply": gt`Auto-apply`,
  };

  const proposalKindLabels: Readonly<Record<MemoryProposalKind, string>> = {
    preference: gt`Preference`,
    decision: gt`Decision`,
    pitfall: gt`Pitfall`,
    journal: gt`Journal`,
    skill: gt`Skill`,
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches pending Obsidian memory proposals from the server on settings mount.
  useEffect(() => {
    if (!canListProposals) return;
    let cancelled = false;
    void (async () => {
      const result = await listProposals({ environmentId, input: {} });
      if (cancelled) return;
      setProposalsLoaded(true);
      if (result._tag === "Success") {
        setProposals(result.value.proposals);
        setProposalsError(null);
      } else {
        const failure = squashAtomCommandFailure(result);
        setProposalsError(
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load pending memory proposals.`,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canListProposals, environmentId, gt, listProposals, m]);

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

  const handleSearchNotes = async () => {
    const query = recallQuery.trim();
    if (!canRetrieve || recalling || query.length === 0) return;
    setRecalling(true);
    setRecallError(null);
    const result = await memoryRetrieve({
      environmentId,
      input: {
        projectName: "Workspace",
        query,
        maxChars: maxRetrievedChars,
      },
    });
    setRecalling(false);
    if (result._tag === "Success") {
      setRecallResult(result.value);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setRecallResult(null);
    setRecallError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to search Obsidian memory notes.`,
    );
  };

  const handleRefreshProposals = async () => {
    if (!canListProposals || loadingProposals) return;
    setLoadingProposals(true);
    setProposalsError(null);
    setProposalFeedback(null);
    const result = await listProposals({ environmentId, input: {} });
    setLoadingProposals(false);
    setProposalsLoaded(true);
    if (result._tag === "Success") {
      setProposals(result.value.proposals);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setProposalsError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to load pending memory proposals.`,
    );
  };

  const handleResolveProposal = async (proposalId: string, action: MemoryProposalAction) => {
    if (!canResolveProposal || resolvingProposalId !== null) return;
    setResolvingProposalId(proposalId);
    setProposalsError(null);
    setProposalFeedback(null);
    const result = await resolveProposal({
      environmentId,
      input: { proposalId, action },
    });
    setResolvingProposalId(null);
    if (result._tag === "Success") {
      setProposals((prev) => prev.filter((proposal) => proposal.id !== proposalId));
      if (action === "approve" && result.value.writtenFile) {
        setProposalFeedback(
          gt`Saved approved memory note to ${{ file: result.value.writtenFile }}.`,
        );
      } else if (action === "dismiss") {
        setProposalFeedback(gt`Dismissed memory proposal.`);
      }
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setProposalsError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to resolve memory proposal.`,
    );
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

      <SettingsRow
        serverScoped
        settingKeys={["projectMemory"]}
        title={gt`Self-improving mode`}
        description={gt`Automatically extract preferences, decisions, and pitfalls into Obsidian notes after completed turns.`}
        control={
          <div className="w-44 shrink-0">
            <Select
              value={selfImproveMode}
              onValueChange={(next) => {
                if (next === "off" || next === "review-queue" || next === "auto-apply") {
                  updateProjectMemory({ selfImproveMode: next });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Self-improving mode`}>
                <SelectValue>{selfImproveLabels[selfImproveMode]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {SELF_IMPROVE_MODES.map((modeOption) => (
                  <SelectItem key={modeOption} value={modeOption}>
                    {selfImproveLabels[modeOption]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["projectMemory"]}
        title={gt`Auto-retrieve relevant notes`}
        description={gt`Search your Obsidian project notes and attach relevant snippets when starting threads.`}
        control={
          <Switch
            checked={autoRetrieveContext}
            onCheckedChange={(checked) =>
              updateProjectMemory({ autoRetrieveContext: Boolean(checked) })
            }
            aria-label={gt`Auto-retrieve relevant notes`}
          />
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["projectMemory"]}
        title={gt`Redact secrets before writing`}
        description={gt`Scrub API keys, tokens, and credentials from extracted memory notes before saving to Obsidian.`}
        control={
          <Switch
            checked={redactSecrets}
            onCheckedChange={(checked) => updateProjectMemory({ redactSecrets: Boolean(checked) })}
            aria-label={gt`Redact secrets before writing`}
          />
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["projectMemory"]}
        title={gt`Memory consolidation limits`}
        description={gt`Control maximum retrieved note context size and minimum turns before consolidation runs.`}
      >
        <div className="mt-2.5 grid max-w-xl gap-3 pb-2 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="project-memory-max-chars">
              <T>Max retrieved chars</T>
            </Label>
            <Input
              id="project-memory-max-chars"
              size="sm"
              type="number"
              min={500}
              max={8000}
              value={maxCharsDraft ?? String(maxRetrievedChars)}
              onChange={(event) => setMaxCharsDraft(event.target.value)}
              onBlur={(event) => {
                const next = clampInt(event.target.value, maxRetrievedChars, 500, 8000);
                setMaxCharsDraft(null);
                if (next !== maxRetrievedChars) {
                  updateProjectMemory({ maxRetrievedChars: next });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="project-memory-min-turns">
              <T>Min turns before consolidate</T>
            </Label>
            <Input
              id="project-memory-min-turns"
              size="sm"
              type="number"
              min={1}
              max={20}
              value={minTurnsDraft ?? String(minTurnsBeforeConsolidate)}
              onChange={(event) => setMinTurnsDraft(event.target.value)}
              onBlur={(event) => {
                const next = clampInt(event.target.value, minTurnsBeforeConsolidate, 1, 20);
                setMinTurnsDraft(null);
                if (next !== minTurnsBeforeConsolidate) {
                  updateProjectMemory({ minTurnsBeforeConsolidate: next });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
          </div>
        </div>
      </SettingsRow>

      <SettingsRow
        title={gt`Test memory recall`}
        description={gt`Run a live search against your Obsidian vault notes to preview retrieved snippets.`}
      >
        <div className="mt-2.5 space-y-2.5 pb-2">
          <div className="flex max-w-xl items-center gap-2">
            <Input
              size="sm"
              aria-label={gt`Memory recall query`}
              placeholder={gt`e.g. deployment steps or preferred test runner`}
              value={recallQuery}
              onChange={(event) => {
                setRecallQuery(event.target.value);
                setRecallError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleSearchNotes();
                }
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!canRetrieve || recalling || recallQuery.trim().length === 0}
              onClick={() => void handleSearchNotes()}
            >
              <SearchIcon className="size-3.5" aria-hidden />
              {recalling ? <T>Searching…</T> : <T>Search notes</T>}
            </Button>
          </div>

          {recallError ? (
            <p role="status" className="text-xs text-destructive">
              {recallError}
            </p>
          ) : null}

          {recallResult ? (
            !recallResult.vaultAvailable ? (
              <p className="text-xs text-muted-foreground">
                <T>Obsidian vault path is not configured or could not be read on this host.</T>
              </p>
            ) : (
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">
                  <T>
                    Matched <Var>{recallResult.snippets.length}</Var> note snippets
                  </T>
                </p>
                {recallResult.snippets.length > 0 ? (
                  <ul className="space-y-1">
                    {recallResult.snippets.map((snippet) => (
                      <li
                        key={`${snippet.relativePath}:${snippet.sectionTitle}`}
                        className="rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs"
                      >
                        <div className="font-mono text-foreground">
                          {snippet.sectionTitle
                            ? `${snippet.relativePath}: ${snippet.sectionTitle}`
                            : snippet.relativePath}
                        </div>
                        {snippet.excerpt ? (
                          <p className="mt-0.5 line-clamp-2 text-muted-foreground">
                            {snippet.excerpt}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )
          ) : null}
        </div>
      </SettingsRow>

      <SettingsRow
        title={gt`Pending memory proposals`}
        description={gt`Review extracted project memory updates queued when self-improving mode is set to Review queue.`}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={!canListProposals || loadingProposals}
            onClick={() => void handleRefreshProposals()}
          >
            <RefreshCwIcon className="size-3.5" aria-hidden />
            {loadingProposals ? <T>Loading…</T> : <T>Refresh</T>}
          </Button>
        }
      >
        <div className="mt-2.5 space-y-2 pb-2">
          {proposalsError ? (
            <p role="status" className="text-xs text-destructive">
              {proposalsError}
            </p>
          ) : null}
          {proposalFeedback ? (
            <p role="status" className="text-xs text-success-foreground">
              {proposalFeedback}
            </p>
          ) : null}
          {proposals.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {proposalsLoaded ? (
                <T>No pending memory proposals in the review queue.</T>
              ) : (
                <T>Loading pending memory proposals…</T>
              )}
            </p>
          ) : (
            <div className="space-y-2">
              {proposals.map((proposal) => {
                const isResolving = resolvingProposalId === proposal.id;
                return (
                  <div
                    key={proposal.id}
                    className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={proposalKindBadgeVariant(proposal.kind)} size="sm">
                            {proposalKindLabels[proposal.kind]}
                          </Badge>
                          <span className="truncate font-mono text-xs text-muted-foreground">
                            {proposal.targetFile}
                          </span>
                        </div>
                        {proposal.title ? (
                          <p className="text-xs font-medium text-foreground">{proposal.title}</p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!canResolveProposal || resolvingProposalId !== null}
                          onClick={() => void handleResolveProposal(proposal.id, "approve")}
                        >
                          <CheckIcon className="size-3" aria-hidden />
                          {isResolving ? <T>Saving…</T> : <T>Approve</T>}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost-muted"
                          disabled={!canResolveProposal || resolvingProposalId !== null}
                          onClick={() => void handleResolveProposal(proposal.id, "dismiss")}
                        >
                          <XIcon className="size-3" aria-hidden />
                          <T>Dismiss</T>
                        </Button>
                      </div>
                    </div>
                    <p className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">
                      {proposal.content}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
