import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ProjectId,
  type VerificationGateCommandResult,
  type VerificationGateCommandStatus,
  type VerificationGateRunResult,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getEnabledVerificationGates } from "@t3tools/shared/verificationGates";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

type VerificationGatesRouteParams = { readonly environmentId: EnvironmentId };

const TRUNCATED_OUTPUT_CHARS = 500;
const TRUNCATED_OUTPUT_LINES = 10;

function formatDurationMs(durationMs: number): string {
  if (durationMs < 1_000) return `${Math.max(0, Math.round(durationMs))}ms`;
  return `${(durationMs / 1_000).toFixed(1)}s`;
}

function gateStatusTone(
  status: VerificationGateCommandStatus,
  gt: ReturnType<typeof useGT>,
): StatusTone {
  switch (status) {
    case "passed":
      return {
        label: gt`Passed`,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "failed":
      return {
        label: gt`Failed`,
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "timed_out":
      return {
        label: gt`Timed out`,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "skipped":
      return {
        label: gt`Skipped`,
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
      };
  }
}

function truncateGateOutput(output: string): {
  readonly preview: string;
  readonly truncated: boolean;
} {
  const trimmed = output.trim();
  if (trimmed.length === 0) return { preview: "", truncated: false };
  const lines = trimmed.split(/\r?\n/);
  const tailLines = lines.slice(-TRUNCATED_OUTPUT_LINES).join("\n");
  const overLines = lines.length > TRUNCATED_OUTPUT_LINES;
  if (tailLines.length > TRUNCATED_OUTPUT_CHARS) {
    return {
      preview: `…${tailLines.slice(-TRUNCATED_OUTPUT_CHARS)}`,
      truncated: true,
    };
  }
  return {
    preview: overLines ? `…\n${tailLines}` : tailLines,
    truncated: overLines,
  };
}

function GateResultCard({ result }: { readonly result: VerificationGateCommandResult }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { preview, truncated } = truncateGateOutput(result.output);
  const showOutput = result.status !== "passed" && preview.length > 0;
  const fullOutput = result.output.trim();

  return (
    <View className="gap-2 rounded-2xl border border-border bg-grouped-card p-3.5">
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="text-base font-t3-bold text-foreground">
            {result.label}
          </Text>
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            className="font-mono text-xs text-foreground-muted"
          >
            {result.command}
          </Text>
        </View>
        <View className="flex-row items-center gap-2">
          <Text className="text-xs tabular-nums text-foreground-muted">
            {formatDurationMs(result.durationMs)}
          </Text>
          <StatusPill {...gateStatusTone(result.status, gt)} size="compact" />
        </View>
      </View>

      {result.exitCode !== null && result.exitCode !== 0 ? (
        <Text className="text-xs text-danger-foreground">
          {gt`Exit code ${{ code: result.exitCode }}`}
        </Text>
      ) : null}

      {showOutput ? (
        <View className="gap-1.5 rounded-xl border border-border bg-subtle p-2.5">
          <Text selectable className="font-mono text-2xs text-foreground">
            {expanded ? fullOutput : preview}
          </Text>
          {truncated ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setExpanded((current) => !current)}
              hitSlop={6}
              className="self-start active:opacity-70"
            >
              <Text textRole="caption" className="font-t3-medium text-primary-text">
                {expanded ? gt`Show less` : gt`Show full output`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function VerificationGatesSheet({ route }: StaticScreenProps<VerificationGatesRouteParams>) {
  const { environmentId } = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();

  const serverConfig = useEnvironmentServerConfig(environmentId);
  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (project) => project.environmentId === environmentId,
  );
  const { projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const filterGroup = projectGroups.find((group) => group.key === selectedProjectKey);
  const defaultProject =
    filterGroup?.members
      .map((member) => member.project)
      .find((project) => project.environmentId === environmentId) ??
    environmentProjects[0] ??
    null;

  const [chosenProjectId, setChosenProjectId] = useState<ProjectId | null>(null);
  const selectedProject =
    environmentProjects.find((project) => project.id === chosenProjectId) ?? defaultProject;

  const canRunGates = useAtomValue(
    serverEnvironment.runVerificationGates.permissionAtom(environmentId),
  );
  const runGates = useAtomCommand(serverEnvironment.runVerificationGates, {
    reportFailure: false,
  });

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<VerificationGateRunResult | null>(null);

  const effectiveSettings = resolveProjectSettings(
    serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    selectedProject?.id ?? null,
  ).settings;
  const enabledGates = getEnabledVerificationGates(effectiveSettings.verificationGates.commands);

  const handleRunGates = async () => {
    if (!canRunGates || running || !selectedProject || enabledGates.length === 0) return;
    setRunning(true);
    setRunError(null);
    const result = await runGates({
      environmentId,
      input: {
        cwd: selectedProject.workspaceRoot,
        commands: enabledGates,
      },
    });
    setRunning(false);
    if (result._tag === "Success") {
      setRunResult(result.value);
      void Haptics.notificationAsync(
        result.value.passed
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Error,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    const failure = squashAtomCommandFailure(result);
    setRunError(
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to run verification gates.`,
    );
  };

  const passedCount = runResult?.results.filter((entry) => entry.status === "passed").length ?? 0;

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Verification gates`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          showsVerticalScrollIndicator={false}
        >
          {environmentProjects.length > 0 ? (
            <View className="gap-2">
              <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
                {gt`Project`}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerClassName="flex-row gap-2"
              >
                {environmentProjects.map((project) => (
                  <Chip
                    key={project.id}
                    icon="folder"
                    label={project.title}
                    selected={selectedProject?.id === project.id}
                    onPress={() => {
                      setChosenProjectId(project.id);
                      setRunResult(null);
                      setRunError(null);
                    }}
                  />
                ))}
              </ScrollView>
              {selectedProject ? (
                <Text
                  selectable
                  numberOfLines={1}
                  ellipsizeMode="middle"
                  className="px-1 font-mono text-xs text-foreground-muted"
                >
                  {selectedProject.workspaceRoot}
                </Text>
              ) : null}
            </View>
          ) : (
            <EmptyState
              variant="plain"
              title={gt`No projects found`}
              detail={gt`Add a project on this environment to run verification gates in its workspace.`}
            />
          )}

          {selectedProject ? (
            <View className="gap-3">
              {enabledGates.length === 0 ? (
                <EmptyState
                  variant="plain"
                  title={gt`No enabled gates`}
                  detail={gt`Configure verification gate commands on desktop or web first.`}
                />
              ) : (
                <>
                  <Button
                    fullWidth
                    tone="primary"
                    icon="play"
                    label={
                      running
                        ? gt`Running verification gates…`
                        : gt`Run ${{ count: enabledGates.length }} gates`
                    }
                    loading={running}
                    disabled={!canRunGates || running}
                    onPress={() => void handleRunGates()}
                  />

                  {!canRunGates ? (
                    <Text textRole="footnote" className="px-1 text-foreground-muted">
                      {gt`This connection lacks permission to run verification commands.`}
                    </Text>
                  ) : null}
                </>
              )}
            </View>
          ) : null}

          {runError ? <ErrorBanner message={runError} /> : null}

          {runResult ? (
            <View className="gap-3">
              <Notice
                icon={runResult.passed ? "checkmark.circle" : "exclamationmark.triangle"}
                tone={runResult.passed ? "default" : "danger"}
                message={
                  runResult.passed
                    ? gt`All ${{ passed: passedCount }}/${{ total: runResult.results.length }} gates passed in ${{ duration: formatDurationMs(runResult.totalDurationMs) }}.`
                    : gt`${{ passed: passedCount }}/${{ total: runResult.results.length }} gates passed in ${{ duration: formatDurationMs(runResult.totalDurationMs) }}.`
                }
              />
              {runResult.results.map((result) => (
                <GateResultCard key={result.id} result={result} />
              ))}
            </View>
          ) : enabledGates.length > 0 ? (
            <View className="gap-2">
              <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
                {gt`Configured gates`}
              </Text>
              <View className="overflow-hidden rounded-2xl border border-border bg-grouped-card">
                {enabledGates.map((gate, index) => (
                  <View
                    key={gate.id}
                    className={
                      index > 0
                        ? "gap-0.5 border-t border-border-subtle px-4 py-3"
                        : "gap-0.5 px-4 py-3"
                    }
                  >
                    <Text className="text-sm font-t3-medium text-foreground">{gate.label}</Text>
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="middle"
                      className="font-mono text-xs text-foreground-muted"
                    >
                      {gate.command}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
