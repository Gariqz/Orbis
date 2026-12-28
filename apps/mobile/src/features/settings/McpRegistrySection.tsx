import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  WS_METHODS,
  type EnvironmentId,
  type McpServerConfig,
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
import * as Haptics from "expo-haptics";
import { part, plural, T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppTextInput, AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export interface McpRegistrySectionProps {
  readonly environmentId: EnvironmentId;
}

type CategoryFilter = McpRegistryCategory | "all";

type McpProbeFeedback =
  | { readonly status: "ok"; readonly latencyMs: number; readonly toolCount: number }
  | { readonly status: "error"; readonly message: string };

const mcpProbeServerCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:mcp-probe-server",
  tag: WS_METHODS.mcpProbeServer,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.name ?? ""}`,
  },
});

function formatSafeProbeError(raw: string | undefined, fallback: string): string {
  const normalized = (raw ?? "").replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return fallback;
  return normalized.length > 200 ? `${normalized.slice(0, 197)}…` : normalized;
}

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

function installedTone(
  installed: McpServerConfig | undefined,
  gt: ReturnType<typeof useGT>,
): StatusTone | null {
  if (!installed) return null;
  return installed.enabled
    ? {
        label: gt`Installed`,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      }
    : {
        label: gt`Paused`,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
}

function entryTransportPreview(entry: McpRegistryEntry): string {
  return entry.transport.type === "stdio"
    ? [entry.transport.command, ...entry.transport.args].join(" ")
    : entry.transport.url;
}

function existingVariableMap(config: McpServerConfig | undefined): Map<string, McpServerVariable> {
  const map = new Map<string, McpServerVariable>();
  if (!config) return map;
  const variables =
    config.transport.type === "stdio" ? config.transport.env : config.transport.headers;
  for (const variable of variables) {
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

function tryBuildMcpConfig(
  entry: McpRegistryEntry,
  draft: Readonly<Record<string, string>>,
  installed: McpServerConfig | undefined,
  fallbackError: string,
):
  | { readonly ok: true; readonly config: McpServerConfig }
  | { readonly ok: false; readonly error: string } {
  const existingVars = existingVariableMap(installed);
  const preservedRedactedKeys = new Set<string>();
  const valuesForBuild: Record<string, string> = { ...draft };

  for (const field of entry.fields) {
    const value = (valuesForBuild[field.key] ?? "").trim();
    const existingVar = existingVars.get(field.key);
    if (
      field.kind !== "arg" &&
      field.sensitive &&
      value.length === 0 &&
      existingVar?.valueRedacted === true
    ) {
      preservedRedactedKeys.add(field.key);
      valuesForBuild[field.key] = "__PRESERVE_REDACTED__";
    }
  }

  let built: McpServerConfig;
  try {
    built = buildMcpServerConfigFromEntry(entry, valuesForBuild, {
      enabled: installed?.enabled ?? true,
    });
  } catch (validationError) {
    return {
      ok: false,
      error: validationError instanceof Error ? validationError.message : fallbackError,
    };
  }

  const restoreRedacted = (variables: ReadonlyArray<McpServerVariable>): McpServerVariable[] =>
    variables.map((variable) =>
      preservedRedactedKeys.has(variable.name)
        ? { name: variable.name, value: "", sensitive: true, valueRedacted: true }
        : variable,
    );

  const config: McpServerConfig =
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

  return { ok: true, config };
}

export function McpRegistrySection({ environmentId }: McpRegistrySectionProps) {
  const gt = useGT();
  const m = useMessages();
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const mcpServers = serverConfig?.settings.mcpServers ?? {};
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canEdit = canUpdateSettings && canManageProviders;
  const canProbe = useAtomValue(mcpProbeServerCommand.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "mcp registry settings update",
    reportFailure: false,
  });
  const probeServer = useAtomCommand(mcpProbeServerCommand, {
    label: "mcp probe server",
    reportFailure: false,
  });

  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, Record<string, string>>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, McpProbeFeedback>>({});
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const filteredEntries = filterMcpRegistryEntries({
    query,
    category: selectedCategory,
    entries: MCP_REGISTRY_ENTRIES,
  });
  const installedCount = Object.keys(mcpServers).length;

  const toggleExpand = (entry: McpRegistryEntry) => {
    if (expandedId === entry.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(entry.id);
    setError(null);
    setFieldDrafts((prev) => ({
      ...prev,
      [entry.id]: prev[entry.id] ?? initialFieldValues(entry, mcpServers[entry.id]),
    }));
  };

  const persistServer = async (
    entry: McpRegistryEntry,
    nextConfig: McpServerConfig | null,
    successMessage: string,
  ) => {
    if (!canEdit || busyId !== null) return;
    setBusyId(entry.id);
    setError(null);
    setFeedback(null);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            [entry.id]: nextConfig,
          },
        },
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setProbeResults((prev) => {
        if (!Object.hasOwn(prev, entry.id)) return prev;
        const rest = { ...prev };
        delete rest[entry.id];
        return rest;
      });
      setFeedback(successMessage);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    const failure = squashAtomCommandFailure(result);
    setError(
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to update MCP server settings.`,
    );
  };

  const handleInstallOrSave = async (entry: McpRegistryEntry) => {
    const installed = mcpServers[entry.id];
    const currentDraft = fieldDrafts[entry.id] ?? initialFieldValues(entry, installed);
    const built = tryBuildMcpConfig(
      entry,
      currentDraft,
      installed,
      gt`Fill in all required fields before saving.`,
    );
    if (!built.ok) {
      setError(built.error);
      return;
    }

    await persistServer(
      entry,
      built.config,
      installed
        ? gt`Updated ${{ name: entry.name }}.`
        : gt`Added ${{ name: entry.name }} to environment MCP servers.`,
    );
  };

  const handleTestConnection = async (entry: McpRegistryEntry, installed: McpServerConfig) => {
    if (!canProbe || probingId !== null || busyId !== null) return;
    setProbingId(entry.id);
    const result = await probeServer({
      environmentId,
      input: {
        name: entry.id,
        transport: installed.transport,
      },
    });
    setProbingId(null);
    if (result._tag === "Success") {
      if (result.value.ok) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setProbeResults((prev) => ({
          ...prev,
          [entry.id]: {
            status: "ok",
            latencyMs: Math.max(0, Math.round(result.value.latencyMs)),
            toolCount: result.value.tools.length,
          },
        }));
      } else {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        setProbeResults((prev) => ({
          ...prev,
          [entry.id]: {
            status: "error",
            message: formatSafeProbeError(result.value.error, gt`Connection test failed.`),
          },
        }));
      }
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      const rawMessage =
        failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : undefined;
      setProbeResults((prev) => ({
        ...prev,
        [entry.id]: {
          status: "error",
          message: formatSafeProbeError(rawMessage, gt`Connection test failed.`),
        },
      }));
    }
  };

  return (
    <View className="gap-3 pt-2">
      {error ? <ErrorBanner message={error} /> : null}
      {feedback ? (
        <Notice icon="checkmark.circle" message={feedback} onDismiss={() => setFeedback(null)} />
      ) : null}

      <View className="gap-3 rounded-2xl border border-border bg-grouped-card p-4">
        <View className="flex-row items-start justify-between gap-2">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-base font-t3-bold text-foreground">
              <T>MCP registry</T>
            </Text>
            <Text textRole="caption" className="text-foreground-muted">
              <T>Curated MCP servers ready to add to this environment.</T>
            </Text>
          </View>
          <StatusPill
            size="compact"
            pillClassName={installedCount > 0 ? "bg-adaptive-emerald-500-a12-a16" : "bg-subtle"}
            textClassName={
              installedCount > 0 ? "text-adaptive-emerald-700-300" : "text-foreground-secondary"
            }
            label={gt`${plural(
              { count: installedCount },
              {
                one: part`${{ count: installedCount }} installed`,
                other: part`${{ count: installedCount }} installed`,
              },
            )}`}
          />
        </View>

        <View className="flex-row items-center gap-2 rounded-xl border border-input-border bg-input px-3">
          <SymbolView
            name="magnifyingglass"
            size={15}
            tintColorClassName="accent-foreground-muted"
          />
          <AppTextInput
            accessibilityLabel={gt`Search curated MCP servers`}
            placeholder={gt`Search MCP servers`}
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
            className="min-h-9 flex-1 text-sm text-foreground"
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Clear MCP search`}
              hitSlop={8}
              onPress={() => setQuery("")}
            >
              <SymbolView
                name="xmark.circle.fill"
                size={15}
                tintColorClassName="accent-foreground-muted"
              />
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="gap-1.5"
        >
          {(["all", ...MCP_REGISTRY_CATEGORIES] as const).map((category) => (
            <Chip
              key={category}
              size="small"
              label={categoryLabel(category, gt)}
              selected={selectedCategory === category}
              onPress={() => setSelectedCategory(category)}
            />
          ))}
        </ScrollView>

        {!canEdit ? (
          <Text textRole="caption" className="text-foreground-muted">
            <T>Provider management permission is required to add or edit MCP servers.</T>
          </Text>
        ) : null}

        {filteredEntries.length === 0 ? (
          <View className="rounded-xl border border-border bg-subtle px-3.5 py-3">
            <Text textRole="caption" className="text-foreground-muted">
              <T>No curated MCP servers match this filter.</T>
            </Text>
          </View>
        ) : (
          <View className="overflow-hidden rounded-xl border border-border bg-subtle">
            {filteredEntries.map((entry, index) => {
              const installed = mcpServers[entry.id];
              const status = installedTone(installed, gt);
              const isExpanded = expandedId === entry.id;
              const isBusy = busyId === entry.id;
              const isProbing = probingId === entry.id;
              const probeResult = installed ? probeResults[entry.id] : undefined;
              const draft = fieldDrafts[entry.id] ?? initialFieldValues(entry, installed);
              const existingVars = existingVariableMap(installed);

              return (
                <View key={entry.id} className={index > 0 ? "border-t border-border" : undefined}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Inspect ${{ name: entry.name }}`}
                    accessibilityState={{ expanded: isExpanded }}
                    onPress={() => toggleExpand(entry)}
                    className="flex-row items-center justify-between gap-3 px-3 py-2.5 active:opacity-75"
                  >
                    <View className="min-w-0 flex-1 gap-1">
                      <Text
                        numberOfLines={1}
                        textRole="footnote"
                        className="font-t3-bold text-foreground"
                      >
                        {entry.name}
                      </Text>
                      <Text numberOfLines={1} textRole="caption" className="text-foreground-muted">
                        {entry.description}
                      </Text>
                      <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                        <StatusPill
                          size="compact"
                          pillClassName="bg-grouped-card"
                          textClassName="text-foreground-secondary"
                          label={categoryLabel(entry.category, gt)}
                        />
                        <StatusPill
                          size="compact"
                          pillClassName="bg-grouped-card"
                          textClassName="text-foreground-muted"
                          label={entry.transport.type}
                        />
                        {status ? <StatusPill {...status} size="compact" /> : null}
                      </View>
                    </View>
                    <SymbolView
                      name={isExpanded ? "chevron.up" : "chevron.down"}
                      size={13}
                      tintColorClassName="accent-icon-muted"
                    />
                  </Pressable>

                  {isExpanded ? (
                    <View className="gap-3 border-t border-border bg-grouped-card px-3 py-3">
                      <Text textRole="caption" className="text-foreground-secondary">
                        {entry.description}
                      </Text>
                      <Text
                        selectable
                        numberOfLines={2}
                        className="font-mono text-xs text-foreground-muted"
                      >
                        {entryTransportPreview(entry)}
                      </Text>

                      {installed ? (
                        <View className="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-subtle px-3 py-2">
                          <Text textRole="footnote" className="font-t3-medium text-foreground">
                            {gt`Enabled`}
                          </Text>
                          <ThemedSwitch
                            accessibilityLabel={gt`Toggle ${{ name: entry.name }}`}
                            disabled={!canEdit || busyId !== null}
                            value={installed.enabled}
                            onValueChange={(enabled) =>
                              void persistServer(
                                entry,
                                { ...installed, enabled },
                                enabled
                                  ? gt`Enabled ${{ name: entry.name }}.`
                                  : gt`Paused ${{ name: entry.name }}.`,
                              )
                            }
                          />
                        </View>
                      ) : null}

                      {entry.fields.map((field) => {
                        const value = draft[field.key] ?? "";
                        const isStoredSecret =
                          field.sensitive && existingVars.get(field.key)?.valueRedacted === true;
                        const placeholder = isStoredSecret
                          ? gt`Stored secret, enter a value to replace`
                          : (field.placeholder ?? field.key);
                        const onChange = (nextValue: string) => {
                          setFieldDrafts((prev) => ({
                            ...prev,
                            [entry.id]: {
                              ...(prev[entry.id] ?? currentDraftFallback(entry, installed)),
                              [field.key]: nextValue,
                            },
                          }));
                        };
                        return (
                          <View key={field.key} className="gap-1">
                            <View className="flex-row items-center justify-between gap-2">
                              <Text
                                textRole="caption"
                                className="font-t3-medium text-foreground-secondary"
                              >
                                {field.label}
                              </Text>
                              <Text className="font-mono text-[11px] text-foreground-muted">
                                {field.key}
                              </Text>
                            </View>
                            {field.sensitive ? (
                              <SecretTextInput
                                accessibilityLabel={field.label}
                                placeholder={placeholder}
                                value={value}
                                editable={canEdit && busyId === null}
                                onChangeText={onChange}
                                onSubmitEditing={() => void handleInstallOrSave(entry)}
                              />
                            ) : (
                              <AppTextInput
                                accessibilityLabel={field.label}
                                placeholder={placeholder}
                                value={value}
                                editable={canEdit && busyId === null}
                                autoCapitalize="none"
                                autoCorrect={false}
                                className="min-h-10 rounded-xl border border-input-border bg-input px-3 text-sm text-foreground"
                                onChangeText={onChange}
                              />
                            )}
                            <Text textRole="caption" className="text-foreground-muted">
                              {field.description}
                            </Text>
                          </View>
                        );
                      })}

                      <View className="flex-row flex-wrap items-center gap-2 pt-1">
                        <Button
                          size="compact"
                          tone="primary"
                          icon={installed ? "checkmark" : "plus"}
                          label={installed ? gt`Save` : gt`Add server`}
                          loading={isBusy}
                          disabled={!canEdit || busyId !== null}
                          onPress={() => void handleInstallOrSave(entry)}
                        />
                        {installed ? (
                          <>
                            <Button
                              size="compact"
                              tone="secondary"
                              icon="bolt.circle"
                              label={gt`Test Connection`}
                              loading={isProbing}
                              disabled={!canProbe || probingId !== null || busyId !== null}
                              onPress={() => void handleTestConnection(entry, installed)}
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              icon="trash"
                              label={gt`Remove`}
                              disabled={!canEdit || busyId !== null || isProbing}
                              onPress={() =>
                                void persistServer(
                                  entry,
                                  null,
                                  gt`Removed ${{ name: entry.name }}.`,
                                )
                              }
                            />
                          </>
                        ) : null}
                      </View>
                      {probeResult ? (
                        probeResult.status === "ok" ? (
                          <Text
                            accessibilityLiveRegion="polite"
                            textRole="caption"
                            className="font-t3-medium text-adaptive-emerald-700-300"
                          >
                            <T>
                              OK · <Var>{probeResult.latencyMs}</Var> ms ·{" "}
                              <Var>
                                {gt`${plural(
                                  { count: probeResult.toolCount },
                                  {
                                    one: part`${{ count: probeResult.toolCount }} tool`,
                                    other: part`${{ count: probeResult.toolCount }} tools`,
                                  },
                                )}`}
                              </Var>
                            </T>
                          </Text>
                        ) : (
                          <Text
                            accessibilityRole="alert"
                            textRole="caption"
                            numberOfLines={3}
                            className="text-danger-foreground"
                          >
                            {probeResult.message}
                          </Text>
                        )
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );
}

function currentDraftFallback(
  entry: McpRegistryEntry,
  installed: McpServerConfig | undefined,
): Record<string, string> {
  return initialFieldValues(entry, installed);
}
