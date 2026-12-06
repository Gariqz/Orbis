import type { EnvironmentId } from "@t3tools/contracts";
import {
  exportHarnessPack,
  mergeHarnessPackIntoSettings,
  parseHarnessPackJson,
} from "@t3tools/shared/harnessPacks";
import { msg, T, useGT, Var } from "gt-react";
import { CheckIcon, CopyIcon, DownloadIcon, PackageIcon, UploadIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const HARNESS_PACK_FILENAME = "orbis-harness-pack.json";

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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [packName, setPackName] = useState("Orbis Harness Pack");
  const [rawJson, setRawJson] = useState("");
  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");
  const [fileError, setFileError] = useState<string | null>(null);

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

  const buildSerializedExport = () => {
    const pack = exportHarnessPack({
      name: packName,
      settings: {
        agentRoles: settings.agentRoles,
        verificationGates: settings.verificationGates,
        planBuildModelPair: settings.planBuildModelPair,
        projectMemory: settings.projectMemory,
        costBudget: settings.costBudget,
        approvalGateway: settings.approvalGateway,
      },
    });
    return JSON.stringify(pack, null, 2);
  };

  const handleDownloadPack = () => {
    const serialized = buildSerializedExport();
    const blob = new Blob([serialized], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = HARNESS_PACK_FILENAME;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toastManager.add({
      type: "success",
      title: gt`Downloaded ${HARNESS_PACK_FILENAME}`,
      description: gt`Local vault paths and secrets were omitted from the exported file.`,
    });
  };

  const handleCopyPack = () => {
    copyToClipboard(buildSerializedExport(), undefined);
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const content = await file.text();
      setFileError(null);
      setRawJson(content);
    } catch {
      setFileError(gt`Could not read the selected JSON file.`);
    }
  };

  const trimmedInput = rawJson.trim();
  const parsedResult = trimmedInput.length > 0 ? parseHarnessPackJson(trimmedInput) : null;

  const handleApplyPack = () => {
    if (!parsedResult?.ok) return;
    const patch = mergeHarnessPackIntoSettings({
      currentSettings: {
        agentRoles: settings.agentRoles,
        verificationGates: settings.verificationGates,
        planBuildModelPair: settings.planBuildModelPair,
        projectMemory: settings.projectMemory,
        costBudget: settings.costBudget,
        approvalGateway: settings.approvalGateway,
      },
      pack: parsedResult.pack,
      mode: importMode,
    });
    const appliedName = parsedResult.pack.name;
    updateSettings(patch, {
      onSaved: () => {
        setRawJson("");
        setFileError(null);
        toastManager.add({
          type: "success",
          title:
            importMode === "merge"
              ? gt`Merged "${appliedName}" into settings`
              : gt`Replaced settings with "${appliedName}"`,
          description: gt`Your local Obsidian vault path was preserved.`,
        });
      },
    });
  };

  return (
    <SettingsSection
      id="harness-packs"
      title={gt`Harness packs`}
      icon={<PackageIcon className="size-4 text-muted-foreground" aria-hidden />}
    >
      <SettingsRow
        title={gt`Export harness pack`}
        description={gt`Share agent roles, verification gates, plan/build model pair, and instruction files. Local Obsidian vault paths and secrets are never included.`}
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
              <T>Download</T>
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
        ]}
        title={gt`Import harness pack`}
        description={gt`Upload a .json pack file or paste JSON below to preview and merge or replace your harness configuration.`}
        control={
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(event) => {
                void handleFileChange(event);
              }}
            />
            <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
              <UploadIcon className="size-3.5" aria-hidden />
              <T>Upload .json</T>
            </Button>
          </div>
        }
      >
        <div className="mt-2.5 space-y-3 pb-2">
          <Textarea
            size="sm"
            rows={5}
            aria-label={gt`Harness pack JSON`}
            spellCheck={false}
            placeholder={gt`Paste harness pack JSON here...`}
            value={rawJson}
            onChange={(event) => {
              setFileError(null);
              setRawJson(event.target.value);
            }}
          />

          {fileError ? <p className="text-xs text-destructive-foreground">{fileError}</p> : null}

          {parsedResult && !parsedResult.ok ? (
            <p className="text-xs text-destructive-foreground">{parsedResult.error}</p>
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
                    }}
                  >
                    <T>Clear</T>
                  </Button>
                  <Button size="sm" variant="default" onClick={handleApplyPack}>
                    <T>Apply pack</T>
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
