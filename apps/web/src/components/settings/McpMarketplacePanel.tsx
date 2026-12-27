import {
  AuthProvidersManageScope,
  McpServerConfig,
  McpServerName,
  mcpServerTransportSummary,
  type EnvironmentId,
  type McpServerOAuth,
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
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BlocksIcon,
  CheckIcon,
  ExternalLinkIcon,
  LockIcon,
  LockOpenIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
  Trash2Icon,
  XIcon,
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

const decodeMcpServerName = Schema.decodeUnknownOption(McpServerName);
const decodeMcpServerConfig = Schema.decodeUnknownOption(McpServerConfig);
const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;
const RESERVED_MCP_SERVER_NAMES = new Set(["t3-code", "t3-code-direct"]);

type McpDiagnosticsStatus = "invalid" | "config_valid_unprobed";

interface McpConnectionDiagnostics {
  readonly status: McpDiagnosticsStatus;
  readonly latencyMs: number;
  readonly detail: string;
  readonly errors: ReadonlyArray<string>;
  readonly discoveredTools: ReadonlyArray<string>;
  readonly checkedAtLabel: string;
}

interface CustomVariableDraftRow {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  readonly valueRedacted: boolean;
  readonly storedVariableName?: string | undefined;
}

interface CustomArgDraftRow {
  readonly id: string;
  readonly value: string;
}

interface CustomServerDialogState {
  readonly mode: "create" | "edit";
  readonly originalName: McpServerName | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly transportType: "stdio" | "http";
  readonly command: string;
  readonly args: ReadonlyArray<CustomArgDraftRow>;
  readonly url: string;
  readonly envRows: ReadonlyArray<CustomVariableDraftRow>;
  readonly headerRows: ReadonlyArray<CustomVariableDraftRow>;
  readonly existingOAuth: McpServerOAuth | undefined;
  readonly validationError: string | null;
  readonly diagnostics: McpConnectionDiagnostics | null;
}

let nextVariableRowCounter = 0;

function createArgRow(value = ""): CustomArgDraftRow {
  nextVariableRowCounter += 1;
  return {
    id: `mcp-arg-${nextVariableRowCounter}`,
    value,
  };
}

function createVariableRow(seed?: Partial<CustomVariableDraftRow>): CustomVariableDraftRow {
  nextVariableRowCounter += 1;
  return {
    id: `mcp-var-${nextVariableRowCounter}`,
    name: seed?.name ?? "",
    value: seed?.value ?? "",
    sensitive: seed?.sensitive ?? false,
    valueRedacted: seed?.valueRedacted ?? false,
    storedVariableName: seed?.storedVariableName,
  };
}

function toVariableDraftRows(
  variables: ReadonlyArray<McpServerVariable>,
): ReadonlyArray<CustomVariableDraftRow> {
  return variables.map((variable) =>
    createVariableRow({
      name: variable.name,
      value: variable.valueRedacted === true ? "" : variable.value,
      sensitive: variable.sensitive,
      valueRedacted: variable.valueRedacted === true,
      storedVariableName: variable.name,
    }),
  );
}

function validateServerNameInput(
  rawName: string,
  gt: ReturnType<typeof useGT>,
): { readonly serverName: McpServerName } | { readonly error: string } {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return { error: gt`Server name is required.` };
  }
  if (trimmed.length > 48) {
    return { error: gt`Server name must be 48 characters or fewer.` };
  }
  if (RESERVED_MCP_SERVER_NAMES.has(trimmed)) {
    return { error: gt`"${{ name: trimmed }}" is reserved for T3 Code.` };
  }
  if (!MCP_SERVER_NAME_PATTERN.test(trimmed)) {
    return {
      error: gt`Server name must start with a lowercase letter and use only lowercase letters, digits, '-', or '_'.`,
    };
  }
  const decoded = decodeMcpServerName(trimmed);
  if (Option.isNone(decoded)) {
    return { error: gt`Enter a valid MCP server name.` };
  }
  return { serverName: decoded.value };
}

function buildVariablesFromRows(
  rows: ReadonlyArray<CustomVariableDraftRow>,
  options: {
    readonly originalServerName: McpServerName | null;
    readonly nextServerName: McpServerName | null;
    readonly kindLabel: string;
  },
  gt: ReturnType<typeof useGT>,
): { readonly variables: ReadonlyArray<McpServerVariable> } | { readonly error: string } {
  const seen = new Set<string>();
  const variables: McpServerVariable[] = [];
  const isRenamed =
    options.originalServerName !== null &&
    options.nextServerName !== null &&
    options.originalServerName !== options.nextServerName;

  for (const row of rows) {
    const trimmedName = row.name.trim();
    const hasPayload = row.value.length > 0 || row.valueRedacted;
    if (trimmedName.length === 0 && !hasPayload) {
      continue;
    }
    if (trimmedName.length === 0) {
      return {
        error: gt`Each ${{ kind: options.kindLabel }} entry requires a key name.`,
      };
    }
    if (seen.has(trimmedName)) {
      return {
        error: gt`Duplicate ${{ kind: options.kindLabel }} key "${{ key: trimmedName }}".`,
      };
    }
    seen.add(trimmedName);

    const preserveRedacted = row.sensitive && row.valueRedacted && row.value.length === 0;
    if (preserveRedacted) {
      const storedVariable = row.storedVariableName ?? trimmedName;
      variables.push({
        name: trimmedName as McpServerVariable["name"],
        value: "",
        sensitive: true,
        valueRedacted: true,
        ...(isRenamed && options.originalServerName !== null
          ? {
              storedAs: {
                server: options.originalServerName,
                variable: storedVariable as McpServerVariable["name"],
              },
            }
          : {}),
      });
    } else {
      variables.push({
        name: trimmedName as McpServerVariable["name"],
        value: row.value,
        sensitive: row.sensitive,
      });
    }
  }

  return { variables };
}

function buildCustomServerPayload(
  draft: CustomServerDialogState,
  existingServers: Readonly<Record<string, McpServerConfig>>,
  gt: ReturnType<typeof useGT>,
):
  | { readonly serverName: McpServerName; readonly config: McpServerConfig }
  | { readonly error: string } {
  const nameCheck = validateServerNameInput(draft.name, gt);
  if ("error" in nameCheck) {
    return nameCheck;
  }
  const { serverName } = nameCheck;
  const isNewOrRenamed =
    draft.mode === "create" || (draft.originalName !== null && draft.originalName !== serverName);
  if (isNewOrRenamed && Object.hasOwn(existingServers, serverName)) {
    return { error: gt`An MCP server named "${{ name: serverName }}" already exists.` };
  }

  if (draft.transportType === "stdio") {
    const command = draft.command.trim();
    if (command.length === 0) {
      return { error: gt`Command is required for stdio MCP servers.` };
    }
    const envResult = buildVariablesFromRows(
      draft.envRows,
      {
        originalServerName: draft.originalName,
        nextServerName: serverName,
        kindLabel: gt`environment variable`,
      },
      gt,
    );
    if ("error" in envResult) {
      return envResult;
    }
    const candidate: McpServerConfig = {
      enabled: draft.enabled,
      transport: {
        type: "stdio",
        command: command as McpServerConfig["transport"] extends { readonly command: infer C }
          ? C
          : never,
        args: draft.args.map((arg) => arg.value.trim()).filter((arg) => arg.length > 0),
        env: [...envResult.variables],
      },
    };
    const decoded = decodeMcpServerConfig(candidate);
    if (Option.isNone(decoded)) {
      return { error: gt`Invalid stdio MCP server configuration.` };
    }
    return { serverName, config: decoded.value };
  }

  const url = draft.url.trim();
  if (url.length === 0) {
    return { error: gt`Endpoint URL is required for HTTP MCP servers.` };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { error: gt`Enter a valid HTTP or HTTPS endpoint URL.` };
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return { error: gt`Endpoint URL must start with http:// or https://.` };
  }
  const headersResult = buildVariablesFromRows(
    draft.headerRows,
    {
      originalServerName: draft.originalName,
      nextServerName: serverName,
      kindLabel: gt`HTTP header`,
    },
    gt,
  );
  if ("error" in headersResult) {
    return headersResult;
  }
  const candidate: McpServerConfig = {
    enabled: draft.enabled,
    transport: {
      type: "http",
      url: url as McpServerConfig["transport"] extends { readonly url: infer U } ? U : never,
      headers: [...headersResult.variables],
      ...(draft.existingOAuth !== undefined ? { oauth: draft.existingOAuth } : {}),
    },
  };
  const decoded = decodeMcpServerConfig(candidate);
  if (Option.isNone(decoded)) {
    return { error: gt`Invalid HTTP MCP server configuration.` };
  }
  return { serverName, config: decoded.value };
}

function runMcpConfigDiagnostics(
  input: {
    readonly serverName: string;
    readonly config: McpServerConfig | null;
    readonly preflightErrors?: ReadonlyArray<string>;
    readonly isSaved: boolean;
  },
  gt: ReturnType<typeof useGT>,
): McpConnectionDiagnostics {
  const startedAt = performance.now();
  const errors: string[] = [...(input.preflightErrors ?? [])];

  const nameCheck = validateServerNameInput(input.serverName, gt);
  if ("error" in nameCheck) {
    errors.push(nameCheck.error);
  }

  let validatedConfig: McpServerConfig | null = null;
  if (input.config !== null) {
    const decoded = decodeMcpServerConfig(input.config);
    if (Option.isNone(decoded)) {
      errors.push(gt`Configuration does not match the McpServerConfig schema.`);
    } else {
      validatedConfig = decoded.value;
      if (decoded.value.transport.type === "http") {
        try {
          const parsed = new URL(decoded.value.transport.url);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            errors.push(gt`HTTP endpoint URL must use http:// or https://.`);
          }
        } catch {
          errors.push(gt`HTTP endpoint URL is malformed.`);
        }
      } else if (decoded.value.transport.command.trim().length === 0) {
        errors.push(gt`stdio command cannot be empty.`);
      }
    }
  }

  const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
  const checkedAtLabel = new Date().toLocaleTimeString();

  if (errors.length > 0 || validatedConfig === null) {
    return {
      status: "invalid",
      latencyMs,
      detail: gt`Configuration failed validation. Fix the errors below before launching sessions with this MCP server.`,
      errors,
      discoveredTools: [],
      checkedAtLabel,
    };
  }

  const variableList =
    validatedConfig.transport.type === "stdio"
      ? validatedConfig.transport.env
      : validatedConfig.transport.headers;
  const redactedCount = variableList.filter((item) => item.valueRedacted === true).length;
  const stateNote = input.isSaved
    ? validatedConfig.enabled
      ? gt`Saved & enabled in environment settings.`
      : gt`Saved in environment settings (currently paused).`
    : gt`Draft validated (not yet saved).`;
  const probeNote =
    validatedConfig.transport.type === "stdio"
      ? gt`No live server MCP probe RPC is available to spawn stdio processes from the browser. Tools will be discovered when a provider session starts.`
      : gt`No live server MCP probe RPC is available to perform a remote HTTP handshake with host-stored secrets. Tools will be discovered when a provider session starts.`;
  const secretNote =
    redactedCount > 0
      ? gt`${{ count: redactedCount }} secret value(s) are stored encrypted on the host.`
      : "";

  return {
    status: "config_valid_unprobed",
    latencyMs,
    detail: [stateNote, probeNote, secretNote].filter((part) => part.length > 0).join(" "),
    errors: [],
    discoveredTools: [],
    checkedAtLabel,
  };
}

function McpDiagnosticsCard({
  diagnostics,
  onRetest,
  onDismiss,
}: {
  readonly diagnostics: McpConnectionDiagnostics;
  readonly onRetest?: () => void;
  readonly onDismiss?: () => void;
}) {
  const gt = useGT();
  const isInvalid = diagnostics.status === "invalid";
  return (
    <div
      role="status"
      className="mt-2 mb-2 rounded-lg border border-border/75 bg-muted/25 p-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={isInvalid ? "error" : "warning"} size="sm">
            {isInvalid ? (
              <AlertTriangleIcon className="size-3" aria-hidden />
            ) : (
              <ActivityIcon className="size-3" aria-hidden />
            )}
            {isInvalid ? gt`Invalid configuration` : gt`Config valid · Live probe unavailable`}
          </Badge>
          <span className="font-mono text-2xs text-muted-foreground">
            {gt`Check: ${{ ms: diagnostics.latencyMs }} ms · Probe: N/A`}
          </span>
          <span className="text-2xs text-muted-foreground">{diagnostics.checkedAtLabel}</span>
        </div>
        <div className="flex items-center gap-1">
          {onRetest ? (
            <Button type="button" size="xs" variant="ghost" onClick={onRetest}>
              <T>Re-test</T>
            </Button>
          ) : null}
          {onDismiss ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Dismiss diagnostics`}
              onClick={onDismiss}
            >
              <XIcon aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>

      <p className="mt-2 leading-relaxed text-muted-foreground">{diagnostics.detail}</p>

      {diagnostics.errors.length > 0 ? (
        <ul className="mt-2 list-disc space-y-1 pl-4 font-mono text-2xs text-destructive">
          {diagnostics.errors.map((err) => (
            <li key={err}>{err}</li>
          ))}
        </ul>
      ) : null}

      <div className="mt-2 border-t border-border/50 pt-2">
        <p className="text-2xs font-medium text-foreground">
          <T>
            Discovered tools (<Var>{diagnostics.discoveredTools.length}</Var>)
          </T>
        </p>
        {diagnostics.discoveredTools.length === 0 ? (
          <p className="mt-0.5 text-2xs text-muted-foreground">
            <T>
              No tools discovered yet: live tool discovery requires a server MCP probe RPC or an
              active provider session.
            </T>
          </p>
        ) : (
          <div className="mt-1 flex flex-wrap gap-1">
            {diagnostics.discoveredTools.map((toolName) => (
              <Badge key={toolName} variant="outline" size="sm">
                {toolName}
              </Badge>
            ))}
          </div>
        )}
      </div>
    </div>
  );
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
    readonly diagnostics: McpConnectionDiagnostics | null;
  } | null>(null);
  const [customDialogState, setCustomDialogState] = useState<CustomServerDialogState | null>(null);
  const [diagnosticsByServer, setDiagnosticsByServer] = useState<
    Readonly<Record<string, McpConnectionDiagnostics>>
  >({});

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
          setDiagnosticsByServer((prev) => {
            if (!Object.hasOwn(prev, serverName)) return prev;
            const next = { ...prev };
            delete next[serverName];
            return next;
          });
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
      diagnostics: null,
    });
  };

  const openNewCustomDialog = () => {
    setCustomDialogState({
      mode: "create",
      originalName: null,
      name: "",
      enabled: true,
      transportType: "stdio",
      command: "",
      args: [],
      url: "",
      envRows: [],
      headerRows: [],
      existingOAuth: undefined,
      validationError: null,
      diagnostics: null,
    });
  };

  const openEditCustomDialog = (serverName: McpServerName, config: McpServerConfig) => {
    if (config.transport.type === "stdio") {
      setCustomDialogState({
        mode: "edit",
        originalName: serverName,
        name: serverName,
        enabled: config.enabled,
        transportType: "stdio",
        command: config.transport.command,
        args: config.transport.args.map((value) => createArgRow(value)),
        url: "",
        envRows: toVariableDraftRows(config.transport.env),
        headerRows: [],
        existingOAuth: undefined,
        validationError: null,
        diagnostics: null,
      });
      return;
    }

    setCustomDialogState({
      mode: "edit",
      originalName: serverName,
      name: serverName,
      enabled: config.enabled,
      transportType: "http",
      command: "",
      args: [],
      url: config.transport.url,
      envRows: [],
      headerRows: toVariableDraftRows(config.transport.headers),
      existingOAuth: config.transport.oauth,
      validationError: null,
      diagnostics: null,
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

  const buildCuratedDialogConfig = (
    state: NonNullable<typeof dialogState>,
  ): { readonly config: McpServerConfig } | { readonly error: string } => {
    const { entry, fieldValues, enabled } = state;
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
      return {
        error: error instanceof Error ? error.message : gt`Check required configuration fields.`,
      };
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

    return { config: finalConfig };
  };

  const handleSaveDialog = () => {
    if (!dialogState || !editable) return;
    const built = buildCuratedDialogConfig(dialogState);
    if ("error" in built) {
      setDialogState((prev) => (prev ? { ...prev, validationError: built.error } : null));
      return;
    }

    saveServerConfig(dialogState.entry.id, dialogState.entry.name, built.config, () =>
      setDialogState(null),
    );
  };

  const handleTestCuratedDialog = () => {
    if (!dialogState) return;
    const built = buildCuratedDialogConfig(dialogState);
    const diagnostics =
      "error" in built
        ? runMcpConfigDiagnostics(
            {
              serverName: dialogState.entry.id,
              config: null,
              preflightErrors: [built.error],
              isSaved: mcpServers[dialogState.entry.id] !== undefined,
            },
            gt,
          )
        : runMcpConfigDiagnostics(
            {
              serverName: dialogState.entry.id,
              config: built.config,
              isSaved: mcpServers[dialogState.entry.id] !== undefined,
            },
            gt,
          );
    setDialogState((prev) => (prev ? { ...prev, diagnostics } : null));
  };

  const handleTestConfiguredRow = (serverName: string, config: McpServerConfig) => {
    const diagnostics = runMcpConfigDiagnostics(
      {
        serverName,
        config,
        isSaved: true,
      },
      gt,
    );
    setDiagnosticsByServer((prev) => ({
      ...prev,
      [serverName]: diagnostics,
    }));
  };

  const handleTestCustomDialog = () => {
    if (!customDialogState) return;
    const built = buildCustomServerPayload(customDialogState, mcpServers, gt);
    const diagnostics =
      "error" in built
        ? runMcpConfigDiagnostics(
            {
              serverName: customDialogState.name,
              config: null,
              preflightErrors: [built.error],
              isSaved: false,
            },
            gt,
          )
        : runMcpConfigDiagnostics(
            {
              serverName: built.serverName,
              config: built.config,
              isSaved:
                customDialogState.mode === "edit" &&
                customDialogState.originalName === built.serverName,
            },
            gt,
          );
    setCustomDialogState((prev) => (prev ? { ...prev, diagnostics } : null));
  };

  const handleSaveCustomDialog = () => {
    if (!customDialogState || !editable) return;
    const built = buildCustomServerPayload(customDialogState, mcpServers, gt);
    if ("error" in built) {
      setCustomDialogState((prev) => (prev ? { ...prev, validationError: built.error } : null));
      return;
    }

    const { serverName, config } = built;
    const { originalName, mode } = customDialogState;
    if (mode === "edit" && originalName !== null && originalName !== serverName) {
      updateSettings(
        {
          mcpServers: {
            [originalName]: null,
            [serverName]: config,
          },
        },
        {
          onSaved: () => {
            setDiagnosticsByServer((prev) => {
              if (!Object.hasOwn(prev, originalName) && !Object.hasOwn(prev, serverName)) {
                return prev;
              }
              const next = { ...prev };
              delete next[originalName];
              delete next[serverName];
              return next;
            });
            toastManager.add({
              type: "success",
              title: gt`Saved ${{ name: serverName }}`,
            });
            setCustomDialogState(null);
          },
        },
      );
      return;
    }

    saveServerConfig(serverName, serverName, config, () => setCustomDialogState(null));
  };

  const activeInstalled = dialogState ? mcpServers[dialogState.entry.id] : undefined;
  const activeExistingVars = existingVariableMap(activeInstalled);
  const customVariableRows = customDialogState
    ? customDialogState.transportType === "stdio"
      ? customDialogState.envRows
      : customDialogState.headerRows
    : [];

  const updateCustomVariableRows = (
    updater: (rows: ReadonlyArray<CustomVariableDraftRow>) => ReadonlyArray<CustomVariableDraftRow>,
  ) => {
    setCustomDialogState((prev) => {
      if (!prev) return null;
      return prev.transportType === "stdio"
        ? {
            ...prev,
            validationError: null,
            diagnostics: null,
            envRows: updater(prev.envRows),
          }
        : {
            ...prev,
            validationError: null,
            diagnostics: null,
            headerRows: updater(prev.headerRows),
          };
    });
  };

  return (
    <div className="space-y-8">
      <SettingsSection
        id="mcp-configured"
        title={gt`Configured MCP servers`}
        icon={<BlocksIcon className="size-4 text-muted-foreground" aria-hidden />}
        headerAction={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" size="sm">
              {gt`${{ count: installedCount }} installed`}
            </Badge>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!editable}
              onClick={openNewCustomDialog}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>Add Custom MCP Server</T>
            </Button>
          </div>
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
            description={gt`Add a custom MCP server above or install any curated server below to make its tools available across agents.`}
          />
        ) : (
          installedEntries.map(([name, config]) => {
            const catalogEntry = catalogById.get(name as McpServerName);
            const displayName = catalogEntry?.name ?? name;
            const rowDiagnostics = diagnosticsByServer[name];
            return (
              <SettingsRow
                key={name}
                title={
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>{displayName}</span>
                    {!catalogEntry ? (
                      <Badge variant="secondary" size="sm">
                        <T>Custom</T>
                      </Badge>
                    ) : null}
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
                  <div className="flex flex-wrap items-center gap-2">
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
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => handleTestConfiguredRow(name, config)}
                    >
                      <ActivityIcon className="size-3" aria-hidden />
                      <T>Test Connection</T>
                    </Button>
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
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={!editable}
                        onClick={() => openEditCustomDialog(name as McpServerName, config)}
                      >
                        <PencilIcon className="size-3" aria-hidden />
                        <T>Edit</T>
                      </Button>
                    )}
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
              >
                {rowDiagnostics ? (
                  <McpDiagnosticsCard
                    diagnostics={rowDiagnostics}
                    onRetest={() => handleTestConfiguredRow(name, config)}
                    onDismiss={() =>
                      setDiagnosticsByServer((prev) => {
                        const next = { ...prev };
                        delete next[name];
                        return next;
                      })
                    }
                  />
                ) : null}
              </SettingsRow>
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

                {dialogState.diagnostics ? (
                  <McpDiagnosticsCard
                    diagnostics={dialogState.diagnostics}
                    onRetest={handleTestCuratedDialog}
                    onDismiss={() =>
                      setDialogState((prev) => (prev ? { ...prev, diagnostics: null } : null))
                    }
                  />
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
                <Button type="button" variant="outline" onClick={handleTestCuratedDialog}>
                  <ActivityIcon className="size-3.5" aria-hidden />
                  <T>Test Connection</T>
                </Button>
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

      <Dialog
        open={customDialogState !== null}
        onOpenChange={(open) => {
          if (!open) setCustomDialogState(null);
        }}
      >
        <DialogPopup className="max-w-xl">
          {customDialogState ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {customDialogState.mode === "edit" ? (
                    <T>
                      Edit custom MCP server <Var>{customDialogState.originalName ?? ""}</Var>
                    </T>
                  ) : (
                    <T>Add custom MCP server</T>
                  )}
                </DialogTitle>
                <DialogDescription>
                  <T>
                    Configure a local stdio process or remote HTTP MCP server to inject into
                    provider sessions.
                  </T>
                </DialogDescription>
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
                    aria-label={gt`Enable custom MCP server`}
                    checked={customDialogState.enabled}
                    onCheckedChange={(checked) =>
                      setCustomDialogState((prev) =>
                        prev ? { ...prev, enabled: Boolean(checked), diagnostics: null } : null,
                      )
                    }
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="custom-mcp-server-name">
                    <T>Server name</T>
                    <span className="ms-1 text-destructive">*</span>
                  </Label>
                  <Input
                    id="custom-mcp-server-name"
                    value={customDialogState.name}
                    placeholder={gt`e.g. my_custom_mcp`}
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(event) => {
                      const nextName = event.target.value;
                      setCustomDialogState((prev) =>
                        prev
                          ? {
                              ...prev,
                              name: nextName,
                              validationError: null,
                              diagnostics: null,
                            }
                          : null,
                      );
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Lowercase letters, digits, hyphens, or underscores starting with a letter.
                    </T>
                  </p>
                </div>

                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">
                    <T>Transport type</T>
                  </p>
                  <div
                    role="group"
                    aria-label={gt`MCP transport type`}
                    className="flex flex-wrap gap-2"
                  >
                    <Button
                      type="button"
                      size="xs"
                      variant={customDialogState.transportType === "stdio" ? "default" : "outline"}
                      aria-pressed={customDialogState.transportType === "stdio"}
                      onClick={() =>
                        setCustomDialogState((prev) =>
                          prev
                            ? {
                                ...prev,
                                transportType: "stdio",
                                validationError: null,
                                diagnostics: null,
                              }
                            : null,
                        )
                      }
                    >
                      <T>stdio (local command)</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant={customDialogState.transportType === "http" ? "default" : "outline"}
                      aria-pressed={customDialogState.transportType === "http"}
                      onClick={() =>
                        setCustomDialogState((prev) =>
                          prev
                            ? {
                                ...prev,
                                transportType: "http",
                                validationError: null,
                                diagnostics: null,
                              }
                            : null,
                        )
                      }
                    >
                      <T>http (remote URL)</T>
                    </Button>
                  </div>
                </div>

                {customDialogState.transportType === "stdio" ? (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="custom-mcp-command">
                        <T>Command</T>
                        <span className="ms-1 text-destructive">*</span>
                      </Label>
                      <Input
                        id="custom-mcp-command"
                        value={customDialogState.command}
                        placeholder={gt`e.g. npx`}
                        autoCapitalize="none"
                        spellCheck={false}
                        onChange={(event) => {
                          const nextCommand = event.target.value;
                          setCustomDialogState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  command: nextCommand,
                                  validationError: null,
                                  diagnostics: null,
                                }
                              : null,
                          );
                        }}
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <Label>
                          <T>Arguments</T>
                        </Label>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            setCustomDialogState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    args: [...prev.args, createArgRow()],
                                    validationError: null,
                                    diagnostics: null,
                                  }
                                : null,
                            )
                          }
                        >
                          <PlusIcon className="size-3" aria-hidden />
                          <T>Add argument</T>
                        </Button>
                      </div>
                      {customDialogState.args.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          <T>No arguments configured.</T>
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {customDialogState.args.map((arg, index) => (
                            <div key={arg.id} className="flex items-center gap-2">
                              <Input
                                aria-label={gt`Argument ${{ index: index + 1 }}`}
                                value={arg.value}
                                placeholder={gt`e.g. -y`}
                                autoCapitalize="none"
                                spellCheck={false}
                                onChange={(event) => {
                                  const nextValue = event.target.value;
                                  setCustomDialogState((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          args: prev.args.map((item) =>
                                            item.id === arg.id
                                              ? { ...item, value: nextValue }
                                              : item,
                                          ),
                                          validationError: null,
                                          diagnostics: null,
                                        }
                                      : null,
                                  );
                                }}
                              />
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Remove argument ${{ index: index + 1 }}`}
                                onClick={() =>
                                  setCustomDialogState((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          args: prev.args.filter((item) => item.id !== arg.id),
                                          validationError: null,
                                          diagnostics: null,
                                        }
                                      : null,
                                  )
                                }
                              >
                                <Trash2Icon className="size-3.5" aria-hidden />
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="custom-mcp-url">
                      <T>Endpoint URL</T>
                      <span className="ms-1 text-destructive">*</span>
                    </Label>
                    <Input
                      id="custom-mcp-url"
                      value={customDialogState.url}
                      placeholder={gt`https://mcp.example.com/mcp`}
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={(event) => {
                        const nextUrl = event.target.value;
                        setCustomDialogState((prev) =>
                          prev
                            ? {
                                ...prev,
                                url: nextUrl,
                                validationError: null,
                                diagnostics: null,
                              }
                            : null,
                        );
                      }}
                    />
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label>
                      {customDialogState.transportType === "stdio" ? (
                        <T>Environment variables</T>
                      ) : (
                        <T>HTTP headers</T>
                      )}
                    </Label>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        updateCustomVariableRows((rows) => [...rows, createVariableRow()])
                      }
                    >
                      <PlusIcon className="size-3" aria-hidden />
                      {customDialogState.transportType === "stdio" ? (
                        <T>Add variable</T>
                      ) : (
                        <T>Add header</T>
                      )}
                    </Button>
                  </div>
                  {customVariableRows.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {customDialogState.transportType === "stdio" ? (
                        <T>No environment variables configured.</T>
                      ) : (
                        <T>No HTTP headers configured.</T>
                      )}
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {customVariableRows.map((row, index) => {
                        const rowNum = index + 1;
                        const isStdio = customDialogState.transportType === "stdio";
                        return (
                          <div
                            key={row.id}
                            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] items-center gap-2"
                          >
                            <Input
                              aria-label={
                                isStdio
                                  ? gt`Environment variable name ${{ index: rowNum }}`
                                  : gt`Header name ${{ index: rowNum }}`
                              }
                              value={row.name}
                              placeholder={isStdio ? gt`KEY` : gt`Authorization`}
                              autoCapitalize="none"
                              spellCheck={false}
                              onChange={(event) => {
                                const nextKey = event.target.value;
                                updateCustomVariableRows((rows) =>
                                  rows.map((candidate) =>
                                    candidate.id === row.id
                                      ? { ...candidate, name: nextKey }
                                      : candidate,
                                  ),
                                );
                              }}
                            />
                            {row.sensitive ? (
                              <SecretInput
                                aria-label={
                                  isStdio
                                    ? gt`Environment variable value ${{ index: rowNum }}`
                                    : gt`Header value ${{ index: rowNum }}`
                                }
                                configured={row.valueRedacted}
                                value={row.value}
                                placeholder={gt`Secret value`}
                                onChange={(event) => {
                                  const nextVal = event.target.value;
                                  updateCustomVariableRows((rows) =>
                                    rows.map((candidate) =>
                                      candidate.id === row.id
                                        ? { ...candidate, value: nextVal }
                                        : candidate,
                                    ),
                                  );
                                }}
                              />
                            ) : (
                              <Input
                                aria-label={
                                  isStdio
                                    ? gt`Environment variable value ${{ index: rowNum }}`
                                    : gt`Header value ${{ index: rowNum }}`
                                }
                                value={row.value}
                                placeholder={gt`Value`}
                                autoCapitalize="none"
                                spellCheck={false}
                                onChange={(event) => {
                                  const nextVal = event.target.value;
                                  updateCustomVariableRows((rows) =>
                                    rows.map((candidate) =>
                                      candidate.id === row.id
                                        ? { ...candidate, value: nextVal }
                                        : candidate,
                                    ),
                                  );
                                }}
                              />
                            )}
                            <Button
                              type="button"
                              size="icon-xs"
                              variant={row.sensitive ? "default" : "outline"}
                              aria-pressed={row.sensitive}
                              aria-label={
                                row.sensitive
                                  ? gt`Unmark secret for ${{ key: row.name || String(rowNum) }}`
                                  : gt`Mark secret for ${{ key: row.name || String(rowNum) }}`
                              }
                              onClick={() =>
                                updateCustomVariableRows((rows) =>
                                  rows.map((candidate) =>
                                    candidate.id === row.id
                                      ? {
                                          ...candidate,
                                          sensitive: !candidate.sensitive,
                                          valueRedacted: !candidate.sensitive
                                            ? candidate.valueRedacted
                                            : false,
                                        }
                                      : candidate,
                                  ),
                                )
                              }
                            >
                              {row.sensitive ? (
                                <LockIcon className="size-3.5" aria-hidden />
                              ) : (
                                <LockOpenIcon className="size-3.5" aria-hidden />
                              )}
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={
                                isStdio
                                  ? gt`Remove environment variable ${{ index: rowNum }}`
                                  : gt`Remove header ${{ index: rowNum }}`
                              }
                              onClick={() =>
                                updateCustomVariableRows((rows) =>
                                  rows.filter((candidate) => candidate.id !== row.id),
                                )
                              }
                            >
                              <Trash2Icon className="size-3.5" aria-hidden />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {customDialogState.validationError ? (
                  <p className="text-xs text-destructive">{customDialogState.validationError}</p>
                ) : null}

                {customDialogState.diagnostics ? (
                  <McpDiagnosticsCard
                    diagnostics={customDialogState.diagnostics}
                    onRetest={handleTestCustomDialog}
                    onDismiss={() =>
                      setCustomDialogState((prev) => (prev ? { ...prev, diagnostics: null } : null))
                    }
                  />
                ) : null}
              </DialogPanel>

              <DialogFooter>
                {customDialogState.mode === "edit" && customDialogState.originalName ? (
                  <Button
                    type="button"
                    variant="destructive-outline"
                    className="sm:me-auto"
                    onClick={() => {
                      const targetName = customDialogState.originalName;
                      if (!targetName) return;
                      saveServerConfig(targetName, targetName, null, () =>
                        setCustomDialogState(null),
                      );
                    }}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                    <T>Remove</T>
                  </Button>
                ) : null}
                <Button type="button" variant="outline" onClick={handleTestCustomDialog}>
                  <ActivityIcon className="size-3.5" aria-hidden />
                  <T>Test Connection</T>
                </Button>
                <DialogClose render={<Button type="button" variant="outline" />}>
                  <T>Cancel</T>
                </DialogClose>
                <Button type="button" onClick={handleSaveCustomDialog}>
                  {customDialogState.mode === "edit" ? <T>Save changes</T> : <T>Add server</T>}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogPopup>
      </Dialog>
    </div>
  );
}
