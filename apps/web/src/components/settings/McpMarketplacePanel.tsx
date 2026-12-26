import {
  AuthProvidersManageScope,
  mcpServerTransportSummary,
  type EnvironmentId,
  type McpServerConfig,
  type McpServerName,
  type McpServerVariable,
} from "@t3tools/contracts";
import {
  buildMcpServerConfigFromEntry,
  filterMcpRegistryEntries,
  MCP_REGISTRY_CATEGORIES,
  MCP_REGISTRY_ENTRIES,
  type McpRegistryCategory,
  type McpRegistryEntry,
} from "@t3tools/shared/mcpRegistry";
import { T, useGT, Var } from "gt-react";
import {
  BlocksIcon,
  CheckIcon,
  ExternalLinkIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SecretInput } from "./SecretInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

type CategoryFilter = McpRegistryCategory | "all";

function categoryLabel(category: CategoryFilter, gt: ReturnType<typeof useGT>): string {
  switch (category) {
    case "all":
      return gt`All`;
    case "code":
      return gt`Code`;
    case "issues":
      return gt`Issues`;
    case "monitoring":
      return gt`Monitoring`;
    case "browser":
      return gt`Browser`;
    case "data":
      return gt`Data`;
    case "docs":
      return gt`Docs`;
    case "communication":
      return gt`Communication`;
    case "design":
      return gt`Design`;
    case "core":
      return gt`Core`;
  }
}

function entryTransportPreview(entry: McpRegistryEntry): string {
  return entry.transport.type === "stdio"
    ? [entry.transport.command, ...entry.transport.args].join(" ")
    : entry.transport.url;
}

function existingVariableMap(config: McpServerConfig | undefined): Map<string, McpServerVariable> {
  const map = new Map<string, McpServerVariable>();
  if (config === undefined) return map;
  const list = config.transport.type === "stdio" ? config.transport.env : config.transport.headers;
  for (const variable of list) {
    map.set(variable.name, variable);
  }
  return map;
}

function initialFieldValues(
  entry: McpRegistryEntry,
  installed: McpServerConfig | undefined,
): Record<string, string> {
  const values: Record<string, string> = {};
  const existingVars = existingVariableMap(installed);
  for (const field of entry.fields) {
    if (field.kind === "arg") {
      const existingArgs =
        installed?.transport.type === "stdio"
          ? installed.transport.args.slice(
              entry.transport.type === "stdio" ? entry.transport.args.length : 0,
            )
          : [];
      const argIndex = entry.fields
        .filter((candidate) => candidate.kind === "arg")
        .findIndex((candidate) => candidate.key === field.key);
      values[field.key] = existingArgs[argIndex] ?? field.defaultValue ?? "";
      continue;
    }
    const existingVar = existingVars.get(field.key);
    values[field.key] =
      existingVar !== undefined && existingVar.valueRedacted !== true
        ? existingVar.value
        : (field.defaultValue ?? "");
  }
  return values;
}

export function McpMarketplacePanel({
  environmentId,
  readOnly = false,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly readOnly?: boolean;
} = {}) {
  const gt = useGT();
  const { scope, environment } = useSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId =
    environmentId ??
    (environment?.connection.phase === "connected" ? environment.environmentId : null) ??
    primaryEnvironmentId;
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";

  if (resolvedEnvironmentId === null) {
    return (
      <SettingsSection
        id="mcp-marketplace"
        title={gt`MCP server marketplace`}
        icon={<BlocksIcon className="size-4 text-muted-foreground" aria-hidden />}
      >
        <SettingsRow
          title={gt`MCP marketplace unavailable`}
          description={gt`Connect an environment to install and manage curated MCP servers.`}
        />
      </SettingsSection>
    );
  }

  return (
    <McpMarketplaceContent
      environmentId={resolvedEnvironmentId}
      readOnly={readOnly || projectScoped}
      projectScoped={projectScoped}
    />
  );
}

function McpMarketplaceContent({
  environmentId,
  readOnly,
  projectScoped,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
  readonly projectScoped: boolean;
}) {
  const gt = useGT();
  const mcpServers = useEnvironmentSettings(environmentId, (settings) => settings.mcpServers);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const editable = !readOnly && canManageProviders;

  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>("all");
  const [dialogState, setDialogState] = useState<{
    readonly entry: McpRegistryEntry;
    readonly fieldValues: Record<string, string>;
    readonly enabled: boolean;
    readonly validationError: string | null;
  } | null>(null);

  const filteredEntries = filterMcpRegistryEntries({
    query,
    category: selectedCategory,
    entries: MCP_REGISTRY_ENTRIES,
  });
  const installedCount = Object.keys(mcpServers).length;
  const catalogById = new Map(MCP_REGISTRY_ENTRIES.map((entry) => [entry.id, entry]));
  const installedEntries = Object.entries(mcpServers).sort(([left], [right]) =>
    left.localeCompare(right),
  );

  const saveServerConfig = (
    serverName: McpServerName,
    displayName: string,
    config: McpServerConfig | null,
    onSaved?: () => void,
  ) => {
    updateSettings(
      { mcpServers: { [serverName]: config } },
      {
        onSaved: () => {
          toastManager.add({
            type: "success",
            title:
              config === null
                ? gt`Removed ${{ name: displayName }}`
                : gt`Saved ${{ name: displayName }}`,
          });
          onSaved?.();
        },
      },
    );
  };

  const openConfigureDialog = (entry: McpRegistryEntry) => {
    const installed = mcpServers[entry.id];
    setDialogState({
      entry,
      fieldValues: initialFieldValues(entry, installed),
      enabled: installed?.enabled ?? true,
      validationError: null,
    });
  };

  const handleQuickAdd = (entry: McpRegistryEntry) => {
    if (!editable) return;
    if (entry.fields.length > 0 || mcpServers[entry.id] !== undefined) {
      openConfigureDialog(entry);
      return;
    }
    const config = buildMcpServerConfigFromEntry(entry);
    saveServerConfig(entry.id, entry.name, config);
  };

  const handleSaveDialog = () => {
    if (!dialogState || !editable) return;
    const { entry, fieldValues, enabled } = dialogState;
    const installed = mcpServers[entry.id];
    const existingVars = existingVariableMap(installed);

    // Preserve redacted secrets when the user leaves the replacement field blank.
    const preservedRedactedKeys = new Set<string>();
    const valuesForBuild: Record<string, string> = { ...fieldValues };
    for (const field of entry.fields) {
      const currentValue = (valuesForBuild[field.key] ?? "").trim();
      const existingVar = existingVars.get(field.key);
      if (
        field.kind !== "arg" &&
        field.sensitive &&
        currentValue.length === 0 &&
        existingVar?.valueRedacted === true
      ) {
        preservedRedactedKeys.add(field.key);
        valuesForBuild[field.key] = "__PRESERVE_REDACTED__";
      }
    }

    let built: McpServerConfig;
    try {
      built = buildMcpServerConfigFromEntry(entry, valuesForBuild, { enabled });
    } catch (error) {
      setDialogState((prev) =>
        prev
          ? {
              ...prev,
              validationError:
                error instanceof Error ? error.message : gt`Check required configuration fields.`,
            }
          : null,
      );
      return;
    }

    const restoreRedacted = (variables: ReadonlyArray<McpServerVariable>): McpServerVariable[] =>
      variables.map((variable) =>
        preservedRedactedKeys.has(variable.name)
          ? { name: variable.name, value: "", sensitive: true, valueRedacted: true }
          : variable,
      );

    const finalConfig: McpServerConfig =
      built.transport.type === "stdio"
        ? {
            ...built,
            transport: {
              ...built.transport,
              env: restoreRedacted(built.transport.env),
            },
          }
        : {
            ...built,
            transport: {
              ...built.transport,
              headers: restoreRedacted(built.transport.headers),
            },
          };

    saveServerConfig(entry.id, entry.name, finalConfig, () => setDialogState(null));
  };

  const activeInstalled = dialogState ? mcpServers[dialogState.entry.id] : undefined;
  const activeExistingVars = existingVariableMap(activeInstalled);

  return (
    <div className="space-y-8">
      <SettingsSection
        id="mcp-configured"
        title={gt`Configured MCP servers`}
        icon={<BlocksIcon className="size-4 text-muted-foreground" aria-hidden />}
        headerAction={
          <Badge variant="secondary" size="sm">
            {gt`${{ count: installedCount }} installed`}
          </Badge>
        }
      >
        {projectScoped ? (
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            <T>Environment-wide setting. Select an environment to add or edit MCP servers.</T>
          </p>
        ) : !canManageProviders ? (
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            <T>This connection lacks permission to modify MCP server configuration.</T>
          </p>
        ) : null}

        {installedEntries.length === 0 ? (
          <SettingsRow
            title={gt`No MCP servers installed`}
            description={gt`Add any curated server below in one click to make its tools available across agents.`}
          />
        ) : (
          installedEntries.map(([name, config]) => {
            const catalogEntry = catalogById.get(name as McpServerName);
            const displayName = catalogEntry?.name ?? name;
            return (
              <SettingsRow
                key={name}
                title={
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>{displayName}</span>
                    <Badge variant="outline" size="sm">
                      {config.transport.type}
                    </Badge>
                    <Badge variant={config.enabled ? "success" : "secondary"} size="sm">
                      {config.enabled ? gt`Enabled` : gt`Paused`}
                    </Badge>
                  </span>
                }
                description={
                  <span className="block truncate font-mono text-xs">
                    {mcpServerTransportSummary(config.transport)}
                  </span>
                }
                control={
                  <div className="flex items-center gap-2">
                    <Switch
                      aria-label={gt`Toggle ${{ name: displayName }}`}
                      checked={config.enabled}
                      disabled={!editable}
                      onCheckedChange={(nextEnabled) => {
                        saveServerConfig(name as McpServerName, displayName, {
                          ...config,
                          enabled: Boolean(nextEnabled),
                        });
                      }}
                    />
                    {catalogEntry ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={!editable}
                        onClick={() => openConfigureDialog(catalogEntry)}
                      >
                        <Settings2Icon className="size-3" aria-hidden />
                        <T>Configure</T>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-label={gt`Remove ${{ name: displayName }}`}
                      disabled={!editable}
                      onClick={() => saveServerConfig(name as McpServerName, displayName, null)}
                    >
                      <Trash2Icon className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                }
              />
            );
          })
        )}
      </SettingsSection>

      <SettingsSection
        id="mcp-marketplace"
        title={gt`Curated MCP registry`}
        icon={<PlusIcon className="size-4 text-muted-foreground" aria-hidden />}
        headerAction={
          <span className="text-xs text-muted-foreground">
            {gt`${{ count: MCP_REGISTRY_ENTRIES.length }} verified servers`}
          </span>
        }
      >
        <div className="space-y-4 p-4">
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              placeholder={gt`Search GitHub, Linear, Sentry, Playwright...`}
              aria-label={gt`Search MCP registry`}
              onChange={(event) => setQuery(event.target.value)}
            />
          </InputGroup>

          <div
            role="group"
            aria-label={gt`Filter MCP servers by category`}
            className="flex flex-wrap items-center gap-1.5"
          >
            {(["all", ...MCP_REGISTRY_CATEGORIES] as const).map((category) => {
              const selected = selectedCategory === category;
              return (
                <Button
                  key={category}
                  type="button"
                  size="xs"
                  variant={selected ? "default" : "outline"}
                  aria-pressed={selected}
                  onClick={() => setSelectedCategory(category)}
                >
                  {categoryLabel(category, gt)}
                </Button>
              );
            })}
          </div>

          {filteredEntries.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/80 px-4 py-8 text-center">
              <p className="text-sm font-medium text-foreground">
                <T>No matching MCP servers</T>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                <T>Try clearing your search or choosing a different category.</T>
              </p>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {filteredEntries.map((entry) => {
                const installed = mcpServers[entry.id];
                const isInstalled = installed !== undefined;
                const needsConfig = entry.fields.length > 0;
                return (
                  <div
                    key={entry.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border/75 bg-background/80 p-3.5"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-semibold text-foreground">
                              {entry.name}
                            </span>
                            <Badge variant="outline" size="sm">
                              {categoryLabel(entry.category, gt)}
                            </Badge>
                            <Badge variant="secondary" size="sm">
                              {entry.transport.type}
                            </Badge>
                          </div>
                        </div>
                        {isInstalled ? (
                          <Badge variant={installed.enabled ? "success" : "secondary"} size="sm">
                            <CheckIcon className="size-3" aria-hidden />
                            {installed.enabled ? gt`Installed` : gt`Paused`}
                          </Badge>
                        ) : null}
                      </div>

                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {entry.description}
                      </p>

                      <p className="truncate font-mono text-2xs text-muted-foreground/90">
                        {entryTransportPreview(entry)}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <a
                        href={entry.docsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <T>Docs</T>
                        <ExternalLinkIcon className="size-3" aria-hidden />
                      </a>
                      <Button
                        type="button"
                        size="xs"
                        variant={isInstalled ? "outline" : "default"}
                        disabled={!editable}
                        onClick={() => handleQuickAdd(entry)}
                      >
                        {isInstalled ? (
                          <>
                            <Settings2Icon className="size-3" aria-hidden />
                            <T>Configure</T>
                          </>
                        ) : needsConfig ? (
                          <>
                            <PlusIcon className="size-3" aria-hidden />
                            <T>Configure & Add</T>
                          </>
                        ) : (
                          <>
                            <PlusIcon className="size-3" aria-hidden />
                            <T>1-Click Add</T>
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SettingsSection>

      <Dialog
        open={dialogState !== null}
        onOpenChange={(open) => {
          if (!open) setDialogState(null);
        }}
      >
        <DialogPopup>
          {dialogState ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {activeInstalled ? (
                    <T>
                      Configure <Var>{dialogState.entry.name}</Var>
                    </T>
                  ) : (
                    <T>
                      Add <Var>{dialogState.entry.name}</Var>
                    </T>
                  )}
                </DialogTitle>
                <DialogDescription>{dialogState.entry.description}</DialogDescription>
              </DialogHeader>

              <DialogPanel>
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/75 bg-muted/30 px-3 py-2.5">
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-foreground">
                      <T>Enable server</T>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <T>Inject this MCP server into new provider sessions.</T>
                    </p>
                  </div>
                  <Switch
                    aria-label={gt`Enable ${{ name: dialogState.entry.name }}`}
                    checked={dialogState.enabled}
                    onCheckedChange={(checked) =>
                      setDialogState((prev) =>
                        prev ? { ...prev, enabled: Boolean(checked) } : null,
                      )
                    }
                  />
                </div>

                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    <T>Transport</T>
                  </p>
                  <p className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 font-mono text-xs text-foreground">
                    {entryTransportPreview(dialogState.entry)}
                  </p>
                </div>

                {dialogState.entry.fields.map((field) => {
                  const inputId = `mcp-field-${dialogState.entry.id}-${field.key}`;
                  const value = dialogState.fieldValues[field.key] ?? "";
                  const isStoredSecret =
                    field.sensitive && activeExistingVars.get(field.key)?.valueRedacted === true;
                  return (
                    <div key={field.key} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label htmlFor={inputId}>
                          {field.label}
                          {field.required ? <span className="ms-1 text-destructive">*</span> : null}
                        </Label>
                        <span className="font-mono text-2xs text-muted-foreground">
                          {field.key}
                        </span>
                      </div>
                      {field.sensitive ? (
                        <SecretInput
                          id={inputId}
                          configured={isStoredSecret}
                          value={value}
                          placeholder={field.placeholder}
                          onChange={(event) => {
                            const nextValue = event.target.value;
                            setDialogState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    validationError: null,
                                    fieldValues: {
                                      ...prev.fieldValues,
                                      [field.key]: nextValue,
                                    },
                                  }
                                : null,
                            );
                          }}
                        />
                      ) : (
                        <Input
                          id={inputId}
                          value={value}
                          placeholder={field.placeholder}
                          onChange={(event) => {
                            const nextValue = event.target.value;
                            setDialogState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    validationError: null,
                                    fieldValues: {
                                      ...prev.fieldValues,
                                      [field.key]: nextValue,
                                    },
                                  }
                                : null,
                            );
                          }}
                        />
                      )}
                      <p className="text-xs text-muted-foreground">{field.description}</p>
                    </div>
                  );
                })}

                {dialogState.validationError ? (
                  <p className="text-xs text-destructive">{dialogState.validationError}</p>
                ) : null}
              </DialogPanel>

              <DialogFooter>
                {activeInstalled ? (
                  <Button
                    type="button"
                    variant="destructive-outline"
                    className="sm:me-auto"
                    onClick={() =>
                      saveServerConfig(dialogState.entry.id, dialogState.entry.name, null, () =>
                        setDialogState(null),
                      )
                    }
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                    <T>Remove</T>
                  </Button>
                ) : null}
                <DialogClose render={<Button type="button" variant="outline" />}>
                  <T>Cancel</T>
                </DialogClose>
                <Button type="button" onClick={handleSaveDialog}>
                  {activeInstalled ? <T>Save changes</T> : <T>Add server</T>}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogPopup>
      </Dialog>
    </div>
  );
}
