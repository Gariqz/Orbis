import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import {
  BUILTIN_STARTER_PACKS,
  exportHarnessPack,
  mergeHarnessPackIntoSettings,
  parseHarnessPackJson,
  validateRemoteHarnessPackUrl,
  type HarnessPack,
  type HarnessPackSettingsSlice,
} from "@t3tools/shared/harnessPacks";
import { msg, T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  GlobeIcon,
  LayersIcon,
  PackageIcon,
  UploadIcon,
} from "lucide-react";
import { type DragEvent, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const MAX_PACK_FILE_BYTES = 512_000;
const REMOTE_FETCH_TIMEOUT_MS = 15_000;

async function fetchRemoteHarnessPackResponse(url: string): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: "GET",
      credentials: "omit",
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timeoutId);
  }
}

interface PendingPackConfirmation {
  readonly pack: HarnessPack;
  readonly mode: "merge" | "replace";
  readonly clearEditor: boolean;
  readonly changedCommands: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly command: string;
    readonly kind?: string | undefined;
  }>;
  readonly changedRoleInstructions: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly instructions: string;
  }>;
  readonly autoApplyMemory: boolean;
}

function detectSensitivePackChanges(
  currentSettings: HarnessPackSettingsSlice,
  pack: HarnessPack,
  mode: "merge" | "replace",
): Omit<PendingPackConfirmation, "pack" | "mode" | "clearEditor"> {
  const nextPatch = mergeHarnessPackIntoSettings({
    currentSettings,
    pack,
    mode,
  });

  const existingGates = currentSettings.verificationGates.commands;
  const nextGates = nextPatch.verificationGates?.commands ?? [];
  const changedCommands = nextGates
    .filter((gate) => {
      const existingById = existingGates.find(
        (candidate) => candidate.id.trim().toLowerCase() === gate.id.trim().toLowerCase(),
      );
      if (existingById === undefined) {
        return !existingGates.some(
          (candidate) =>
            candidate.command.trim().replace(/\s+/g, " ").toLowerCase() ===
            gate.command.trim().replace(/\s+/g, " ").toLowerCase(),
        );
      }
      return (
        existingById.command !== gate.command ||
        existingById.kind !== gate.kind ||
        existingById.enabled !== gate.enabled
      );
    })
    .map((gate) => ({
      id: gate.id,
      label: gate.label,
      command: gate.command,
      kind: gate.kind,
    }));

  const existingRoles = currentSettings.agentRoles;
  const nextRoles = nextPatch.agentRoles ?? [];
  const changedRoleInstructions = nextRoles
    .filter((role) => {
      const trimmedInstructions = role.instructions.trim();
      if (trimmedInstructions.length === 0) return false;
      const existingById = existingRoles.find(
        (candidate) => candidate.id.trim().toLowerCase() === role.id.trim().toLowerCase(),
      );
      if (existingById === undefined) return true;
      return existingById.instructions.trim() !== trimmedInstructions;
    })
    .map((role) => ({
      id: role.id,
      name: role.name,
      instructions: role.instructions,
    }));

  return {
    changedCommands,
    changedRoleInstructions,
    autoApplyMemory: pack.projectMemoryOptions?.selfImproveMode === "auto-apply",
  };
}

function buildPackFilename(packName: string): string {
  const slug = packName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `${slug || "orbis-harness-pack"}.orbis-pack.json`;
}

export function HarnessPackManager({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
} = {}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (resolvedEnvironmentId === null) {
    return (
      <SettingsSection
        id="harness-packs"
        title={gt`Harness packs`}
        icon={<PackageIcon className="size-4 text-muted-foreground" aria-hidden />}
      >
        <SettingsRow
          title={gt`Harness packs unavailable`}
          description={gt`Connect an environment to export or import shareable harness packs.`}
        />
      </SettingsSection>
    );
  }

  return <HarnessPackManagerContent environmentId={resolvedEnvironmentId} />;
}

function HarnessPackManagerContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [packName, setPackName] = useState("Orbis Harness Pack");
  const [rawJson, setRawJson] = useState("");
  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");
  const [fileError, setFileError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [isFetchingUrl, setIsFetchingUrl] = useState(false);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingPackConfirmation | null>(
    null,
  );

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "harness pack JSON",
      unavailableMessage: msg("Clipboard API is unavailable while copying harness pack."),
      failureMessage: msg("Failed to copy harness pack to the clipboard."),
    },
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: gt`Harness pack copied`,
        description: gt`Formatted JSON copied to clipboard without local vault paths or secrets.`,
      });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy harness pack`,
        description: error.message,
      });
    },
  });

  const currentPackSlice = {
    agentRoles: settings.agentRoles,
    verificationGates: settings.verificationGates,
    planBuildModelPair: settings.planBuildModelPair,
    projectMemory: settings.projectMemory,
    costBudget: settings.costBudget,
    approvalGateway: settings.approvalGateway,
    messagingGateways: settings.messagingGateways,
  };

  const buildSerializedExport = () => {
    const pack = exportHarnessPack({
      name: packName,
      settings: currentPackSlice,
    });
    return JSON.stringify(pack, null, 2);
  };

  const handleDownloadPack = () => {
    const filename = buildPackFilename(packName);
    const serialized = buildSerializedExport();
    const blob = new Blob([serialized], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toastManager.add({
      type: "success",
      title: gt`Downloaded ${filename}`,
      description: gt`Local vault paths, tokens, and channel bindings were omitted from the exported file.`,
    });
  };

  const handleCopyPack = () => {
    copyToClipboard(buildSerializedExport(), undefined);
  };

  const loadPackFile = async (file: File) => {
    if (file.size > MAX_PACK_FILE_BYTES) {
      setFileError(gt`Selected file exceeds the 500 KB harness pack limit.`);
      return;
    }
    try {
      const content = await file.text();
      setFileError(null);
      setUrlError(null);
      setRawJson(content);
    } catch {
      setFileError(gt`Could not read the selected JSON file.`);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await loadPackFile(file);
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!isDragging) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setIsDragging(false);
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files[0];
    if (!file) return;
    await loadPackFile(file);
  };

  const handleFetchRemoteUrl = async () => {
    if (isFetchingUrl) return;
    const validation = validateRemoteHarnessPackUrl(remoteUrl);
    if (!validation.ok) {
      setUrlError(validation.error);
      return;
    }

    setIsFetchingUrl(true);
    setUrlError(null);
    setFileError(null);

    try {
      const response = await fetchRemoteHarnessPackResponse(validation.url);

      if (response.url) {
        const finalUrlCheck = validateRemoteHarnessPackUrl(response.url);
        if (!finalUrlCheck.ok) {
          setUrlError(finalUrlCheck.error);
          setIsFetchingUrl(false);
          return;
        }
      }

      if (!response.ok) {
        setUrlError(gt`Failed to fetch pack (HTTP ${response.status}).`);
        setIsFetchingUrl(false);
        return;
      }

      const contentLengthHeader = response.headers.get("content-length");
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : Number.NaN;
      if (Number.isFinite(contentLength) && contentLength > MAX_PACK_FILE_BYTES) {
        setUrlError(gt`Remote harness pack exceeds the 500 KB maximum size.`);
        setIsFetchingUrl(false);
        return;
      }

      const content = await response.text();
      const parsed = parseHarnessPackJson(content);
      if (!parsed.ok) {
        setUrlError(parsed.error);
        setIsFetchingUrl(false);
        return;
      }

      setRawJson(JSON.stringify(parsed.pack, null, 2));
      toastManager.add({
        type: "success",
        title: gt`Loaded "${parsed.pack.name}"`,
        description: gt`Review the pack summary below and choose Merge or Replace to apply.`,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setUrlError(gt`Request timed out while fetching the remote harness pack.`);
      } else {
        setUrlError(
          gt`Could not fetch the remote URL. Ensure CORS is allowed and the URL serves raw JSON.`,
        );
      }
    }
    setIsFetchingUrl(false);
  };

  const applyPack = (pack: HarnessPack, mode: "merge" | "replace", clearEditor: boolean) => {
    if (!canWriteSettings) return;
    const patch = mergeHarnessPackIntoSettings({
      currentSettings: currentPackSlice,
      pack,
      mode,
    });
    updateSettings(patch, {
      onSaved: () => {
        if (clearEditor) {
          setRawJson("");
          setFileError(null);
          setUrlError(null);
        }
        toastManager.add({
          type: "success",
          title:
            mode === "merge"
              ? gt`Merged "${pack.name}" into settings`
              : gt`Replaced settings with "${pack.name}"`,
          description: gt`Your local Obsidian vault path, tokens, and channel bindings were preserved.`,
        });
      },
    });
  };

  const requestApplyImportedPack = (
    pack: HarnessPack,
    mode: "merge" | "replace",
    clearEditor: boolean,
  ) => {
    if (!canWriteSettings) return;
    const changes = detectSensitivePackChanges(currentPackSlice, pack, mode);
    if (
      changes.changedCommands.length > 0 ||
      changes.changedRoleInstructions.length > 0 ||
      changes.autoApplyMemory
    ) {
      setPendingConfirmation({
        pack,
        mode,
        clearEditor,
        ...changes,
      });
      return;
    }
    applyPack(pack, mode, clearEditor);
  };

  const trimmedInput = rawJson.trim();
  const parsedResult = trimmedInput.length > 0 ? parseHarnessPackJson(trimmedInput) : null;

  return (
    <SettingsSection
      id="harness-packs"
      title={gt`Harness packs`}
      icon={<PackageIcon className="size-4 text-muted-foreground" aria-hidden />}
    >
      <SettingsRow
        serverScoped
        settingKeys={[
          "agentRoles",
          "verificationGates",
          "planBuildModelPair",
          "projectMemory",
          "costBudget",
          "approvalGateway",
          "messagingGateways",
        ]}
        title={gt`Starter packs`}
        description={gt`Apply a curated, secret-free starter pack in one click to merge roles, gates, and memory defaults.`}
      >
        <div className="mt-2.5 grid grid-cols-1 gap-2.5 pb-1 sm:grid-cols-2">
          {BUILTIN_STARTER_PACKS.map((starter) => {
            const recipeCount = starter.automationRecipes?.length ?? 0;
            return (
              <div
                key={starter.name}
                className="flex flex-col justify-between gap-2.5 rounded-lg border border-border/80 bg-background/60 p-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                      <LayersIcon className="size-3.5 text-muted-foreground" aria-hidden />
                      {starter.name}
                    </span>
                    {starter.costBudget?.enforceHardLimit ? (
                      <Badge variant="warning" size="sm">
                        <T>Hard cap</T>
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {starter.description}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" size="sm">
                      <T>
                        <Var>{starter.agentRoles.length}</Var> roles
                      </T>
                    </Badge>
                    <Badge variant="outline" size="sm">
                      <T>
                        <Var>{starter.verificationGates.commands.length}</Var> gates
                      </T>
                    </Badge>
                    {recipeCount > 0 ? (
                      <Badge variant="info" size="sm">
                        <T>
                          <Var>{recipeCount}</Var> recipes
                        </T>
                      </Badge>
                    ) : null}
                  </div>

                  <div className="flex items-center justify-end gap-1.5 border-t border-border/50 pt-2">
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => {
                        setFileError(null);
                        setUrlError(null);
                        setRawJson(JSON.stringify(starter, null, 2));
                      }}
                    >
                      <EyeIcon className="size-3" aria-hidden />
                      <T>Preview</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canWriteSettings}
                      onClick={() => applyPack(starter, "merge", false)}
                    >
                      <T>Apply pack</T>
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </SettingsRow>

      <SettingsRow
        title={gt`Export harness pack`}
        description={gt`Share agent roles, verification gates, plan/build model pair, and instruction files. Local vault paths, secrets, and channel bindings are never included.`}
        control={
          <div className="flex flex-wrap items-center gap-2">
            {isCopied ? (
              <Badge variant="success" size="default">
                <CheckIcon aria-hidden />
                <T>Copied</T>
              </Badge>
            ) : null}
            <Button size="sm" variant="outline" onClick={handleCopyPack}>
              <CopyIcon className="size-3.5" aria-hidden />
              <T>Copy JSON</T>
            </Button>
            <Button size="sm" variant="default" onClick={handleDownloadPack}>
              <DownloadIcon className="size-3.5" aria-hidden />
              <T>Download .orbis-pack.json</T>
            </Button>
          </div>
        }
      >
        <div className="mt-2.5 max-w-sm space-y-1.5 pb-1">
          <Label htmlFor="harness-pack-name">
            <T>Pack name</T>
          </Label>
          <Input
            id="harness-pack-name"
            size="sm"
            maxLength={120}
            value={packName}
            placeholder={gt`Orbis Harness Pack`}
            onChange={(event) => setPackName(event.target.value)}
          />
        </div>
      </SettingsRow>

      <SettingsRow
        serverScoped
        settingKeys={[
          "agentRoles",
          "verificationGates",
          "planBuildModelPair",
          "projectMemory",
          "costBudget",
          "approvalGateway",
          "messagingGateways",
        ]}
        title={gt`Import harness pack`}
        description={gt`Drop or upload a .orbis-pack.json file, fetch a public HTTPS or GitHub Gist raw URL, or paste JSON below.`}
        control={
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.orbis-pack.json,application/json"
              className="hidden"
              onChange={(event) => {
                void handleFileChange(event);
              }}
            />
            <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
              <UploadIcon className="size-3.5" aria-hidden />
              <T>Upload .orbis-pack.json</T>
            </Button>
          </div>
        }
      >
        <div className="mt-2.5 space-y-3 pb-2">
          <div
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={(event) => {
              void handleDrop(event);
            }}
            className={cn(
              "space-y-2 rounded-lg border border-dashed p-2.5 transition-colors",
              isDragging ? "border-primary bg-primary/5" : "border-border/70 bg-muted/15",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <UploadIcon className="size-3.5 shrink-0" aria-hidden />
                {isDragging ? (
                  <T>Drop pack file to load JSON</T>
                ) : (
                  <T>Drag and drop a .orbis-pack.json or .json file here, or paste JSON below.</T>
                )}
              </span>
              <Button size="xs" variant="ghost-muted" onClick={() => fileInputRef.current?.click()}>
                <T>Choose file</T>
              </Button>
            </div>

            <Textarea
              size="sm"
              rows={5}
              aria-label={gt`Harness pack JSON`}
              spellCheck={false}
              placeholder={gt`Paste harness pack JSON here...`}
              value={rawJson}
              onChange={(event) => {
                setFileError(null);
                setUrlError(null);
                setRawJson(event.target.value);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="harness-pack-remote-url">
              <T>Import from HTTPS or GitHub Gist raw URL</T>
            </Label>
            <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <Input
                id="harness-pack-remote-url"
                size="sm"
                type="url"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://gist.githubusercontent.com/.../raw/pack.orbis-pack.json"
                value={remoteUrl}
                onChange={(event) => {
                  setUrlError(null);
                  setRemoteUrl(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleFetchRemoteUrl();
                  }
                }}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={remoteUrl.trim().length === 0 || isFetchingUrl}
                onClick={() => void handleFetchRemoteUrl()}
              >
                <GlobeIcon className="size-3.5" aria-hidden />
                {isFetchingUrl ? <T>Fetching...</T> : <T>Fetch URL</T>}
              </Button>
            </div>
          </div>

          {fileError ? (
            <p role="status" className="text-xs text-destructive-foreground">
              {fileError}
            </p>
          ) : null}

          {urlError ? (
            <p role="status" className="text-xs text-destructive-foreground">
              {urlError}
            </p>
          ) : null}

          {parsedResult && !parsedResult.ok ? (
            <p role="status" className="text-xs text-destructive-foreground">
              {parsedResult.error}
            </p>
          ) : null}

          {parsedResult?.ok ? (
            <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">
                    {parsedResult.pack.name}
                  </p>
                  {parsedResult.pack.description ? (
                    <p className="truncate text-xs text-muted-foreground">
                      {parsedResult.pack.description}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" size="default">
                    <T>
                      <Var>{parsedResult.pack.agentRoles.length}</Var> roles
                    </T>
                  </Badge>
                  <Badge variant="outline" size="default">
                    <T>
                      <Var>{parsedResult.pack.verificationGates.commands.length}</Var> gates
                    </T>
                  </Badge>
                  <Badge variant="outline" size="default">
                    <T>
                      <Var>{parsedResult.pack.projectMemoryInstructionFiles.length}</Var>{" "}
                      instruction files
                    </T>
                  </Badge>
                  {parsedResult.pack.automationRecipes &&
                  parsedResult.pack.automationRecipes.length > 0 ? (
                    <Badge variant="info" size="default">
                      <T>
                        <Var>{parsedResult.pack.automationRecipes.length}</Var> recipes
                      </T>
                    </Badge>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <ToggleGroup
                    aria-label={gt`Import mode`}
                    variant="segmented"
                    value={[importMode]}
                    onValueChange={(next) => {
                      const chosen = next[0];
                      if (chosen === "merge" || chosen === "replace") {
                        setImportMode(chosen);
                      }
                    }}
                  >
                    <Toggle value="merge">
                      <T>Merge</T>
                    </Toggle>
                    <Toggle value="replace">
                      <T>Replace</T>
                    </Toggle>
                  </ToggleGroup>
                  <span className="text-xs text-muted-foreground">
                    {importMode === "merge" ? (
                      <T>Appends non-duplicate roles, gates, and files.</T>
                    ) : (
                      <T>
                        Replaces roles, gates, model pair, and files while keeping local vault path.
                      </T>
                    )}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRawJson("");
                      setFileError(null);
                      setUrlError(null);
                    }}
                  >
                    <T>Clear</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="default"
                    disabled={!canWriteSettings}
                    onClick={() => requestApplyImportedPack(parsedResult.pack, importMode, true)}
                  >
                    <T>Apply pack</T>
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </SettingsRow>

      <AlertDialog
        open={pendingConfirmation !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingConfirmation(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Confirm imported harness pack changes</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This pack updates execution commands, agent instructions, or automatic memory rules.
                Review the exact changes below before applying.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pendingConfirmation ? (
            <div className="max-h-72 space-y-3 overflow-y-auto px-6 pb-4 text-xs">
              {pendingConfirmation.changedCommands.length > 0 ? (
                <div className="space-y-1.5">
                  <p className="font-medium text-foreground">
                    <T>Verification gate commands</T>
                  </p>
                  <ul className="space-y-1.5">
                    {pendingConfirmation.changedCommands.map((gate) => (
                      <li
                        key={`${gate.id}:${gate.command}`}
                        className="rounded-md border border-border/80 bg-muted/30 p-2"
                      >
                        <div className="font-medium text-foreground">
                          {gate.label} ({gate.kind ?? "shell"})
                        </div>
                        <code className="mt-1 block break-all font-mono text-2xs text-muted-foreground">
                          {gate.command}
                        </code>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {pendingConfirmation.changedRoleInstructions.length > 0 ? (
                <div className="space-y-1.5">
                  <p className="font-medium text-foreground">
                    <T>Agent role instructions</T>
                  </p>
                  <ul className="space-y-1.5">
                    {pendingConfirmation.changedRoleInstructions.map((role) => (
                      <li
                        key={role.id}
                        className="rounded-md border border-border/80 bg-muted/30 p-2"
                      >
                        <div className="font-medium text-foreground">
                          {role.name} ({role.id})
                        </div>
                        <pre className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words font-mono text-2xs text-muted-foreground">
                          {role.instructions}
                        </pre>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {pendingConfirmation.autoApplyMemory ? (
                <div className="rounded-md border border-warning/30 bg-warning/8 p-2.5 text-warning-foreground dark:bg-warning/16">
                  <p className="font-medium">
                    <T>Project memory self-improve mode: auto-apply</T>
                  </p>
                  <p className="mt-0.5 text-2xs opacity-90">
                    <T>
                      Extracted memory updates will be written automatically without manual review.
                    </T>
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={!canWriteSettings || pendingConfirmation === null}
              onClick={() => {
                if (pendingConfirmation === null) return;
                const { pack, mode, clearEditor } = pendingConfirmation;
                setPendingConfirmation(null);
                applyPack(pack, mode, clearEditor);
              }}
            >
              <T>Confirm and apply pack</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}
