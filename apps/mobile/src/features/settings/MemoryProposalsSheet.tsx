import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  MemoryProposal,
  MemoryProposalAction,
  MemoryProposalKind,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { McpRegistrySection } from "./McpRegistrySection";
import { SkillForgeSection } from "./SkillForgeSection";

type MemoryProposalsRouteParams = { readonly environmentId: EnvironmentId };

function proposalKindTone(kind: MemoryProposalKind, gt: ReturnType<typeof useGT>): StatusTone {
  switch (kind) {
    case "preference":
      return {
        label: gt`Preference`,
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "decision":
      return {
        label: gt`Decision`,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "pitfall":
      return {
        label: gt`Pitfall`,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "journal":
      return {
        label: gt`Journal`,
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
      };
    case "skill":
      return {
        label: gt`Skill`,
        pillClassName: "bg-primary",
        textClassName: "text-primary-foreground",
      };
  }
}

export function MemoryProposalsSheet({ route }: StaticScreenProps<MemoryProposalsRouteParams>) {
  const { environmentId } = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();

  const canListProposals = useAtomValue(
    serverEnvironment.memoryListProposals.permissionAtom(environmentId),
  );
  const canResolveProposal = useAtomValue(
    serverEnvironment.memoryResolveProposal.permissionAtom(environmentId),
  );
  const listProposals = useAtomCommand(serverEnvironment.memoryListProposals, {
    reportFailure: false,
  });
  const resolveProposal = useAtomCommand(serverEnvironment.memoryResolveProposal, {
    reportFailure: false,
  });

  const [proposals, setProposals] = useState<ReadonlyArray<MemoryProposal>>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [skillRefreshNonce, setSkillRefreshNonce] = useState(0);

  const loadProposals = async () => {
    setSkillRefreshNonce((prev) => prev + 1);
    if (!canListProposals || loading) return;
    setLoading(true);
    setError(null);
    const result = await listProposals({ environmentId, input: {} });
    setLoading(false);
    setLoaded(true);
    if (result._tag === "Success") {
      setProposals(result.value.proposals);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setError(
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to load pending memory proposals.`,
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches pending memory proposals when the sheet opens
  useEffect(() => {
    if (!canListProposals) return;
    let cancelled = false;
    void (async () => {
      const result = await listProposals({ environmentId, input: {} });
      if (cancelled) return;
      setLoaded(true);
      if (result._tag === "Success") {
        setProposals(result.value.proposals);
        setError(null);
      } else {
        const failure = squashAtomCommandFailure(result);
        setError(
          (failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : null) ?? gt`Failed to load pending memory proposals.`,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canListProposals, environmentId, gt, listProposals, m]);

  const handleResolve = async (proposalId: string, action: MemoryProposalAction) => {
    if (!canResolveProposal || resolvingId !== null) return;
    setResolvingId(proposalId);
    setError(null);
    setFeedback(null);
    const result = await resolveProposal({
      environmentId,
      input: { proposalId, action },
    });
    setResolvingId(null);
    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setProposals((prev) => prev.filter((proposal) => proposal.id !== proposalId));
      if (action === "approve" && result.value.writtenFile) {
        setFeedback(gt`Saved approved memory note to ${{ file: result.value.writtenFile }}.`);
      } else if (action === "dismiss") {
        setFeedback(gt`Dismissed memory proposal.`);
      }
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    const failure = squashAtomCommandFailure(result);
    setError(
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to resolve memory proposal.`,
    );
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={gt`Memory proposals`}
        onClose={() => navigation.goBack()}
        actions={[
          {
            icon: "arrow.clockwise",
            accessibilityLabel: gt`Refresh memory proposals`,
            disabled: !canListProposals || loading,
            loading,
            onPress: () => void loadProposals(),
          },
        ]}
      />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-3 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          showsVerticalScrollIndicator={false}
        >
          {error ? <ErrorBanner message={error} /> : null}
          {feedback ? (
            <Notice
              icon="checkmark.circle"
              message={feedback}
              onDismiss={() => setFeedback(null)}
            />
          ) : null}

          {!canListProposals ? (
            <EmptyState
              variant="plain"
              title={gt`Permission required`}
              detail={gt`This connection cannot read pending memory proposals on this environment.`}
            />
          ) : !loaded && proposals.length === 0 ? (
            <View className="py-10">
              <AppActivityIndicator />
            </View>
          ) : proposals.length === 0 ? (
            <EmptyState
              variant="plain"
              title={gt`No pending proposals`}
              detail={gt`Self-improving memory notes proposed after agent turns will appear here for 1-tap approval.`}
            />
          ) : (
            proposals.map((proposal) => {
              const kindTone = proposalKindTone(proposal.kind, gt);
              const isResolving = resolvingId === proposal.id;
              const excerpt = proposal.content.trim();
              return (
                <View
                  key={proposal.id}
                  className="gap-3 rounded-2xl border border-border bg-grouped-card p-4"
                >
                  <View className="flex-row items-start justify-between gap-2">
                    <View className="min-w-0 flex-1 gap-1">
                      <Text className="text-base font-t3-bold text-foreground">
                        {proposal.title}
                      </Text>
                      <Text
                        selectable
                        numberOfLines={1}
                        ellipsizeMode="middle"
                        className="font-mono text-xs text-foreground-muted"
                      >
                        {proposal.targetFile}
                      </Text>
                    </View>
                    <StatusPill {...kindTone} size="compact" />
                  </View>

                  {excerpt.length > 0 ? (
                    <Text
                      selectable
                      numberOfLines={5}
                      className="text-sm text-foreground-secondary"
                    >
                      {excerpt}
                    </Text>
                  ) : null}

                  <View className="flex-row flex-wrap items-center gap-2 pt-1">
                    <Button
                      size="compact"
                      tone="primary"
                      icon="checkmark"
                      label={gt`Approve`}
                      loading={isResolving}
                      disabled={!canResolveProposal || resolvingId !== null}
                      onPress={() => void handleResolve(proposal.id, "approve")}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      icon="xmark"
                      label={gt`Dismiss`}
                      disabled={!canResolveProposal || resolvingId !== null}
                      onPress={() => void handleResolve(proposal.id, "dismiss")}
                    />
                  </View>
                </View>
              );
            })
          )}

          {loaded && proposals.length > 0 ? (
            <Text textRole="footnote" className="px-1 text-foreground-muted">
              <T>Approved notes are written directly to their target Obsidian memory file.</T>
            </Text>
          ) : null}

          <SkillForgeSection environmentId={environmentId} refreshNonce={skillRefreshNonce} />
          <McpRegistrySection environmentId={environmentId} />
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
