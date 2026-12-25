import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentRpcCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_USER_STYLE_PROFILE,
  WS_METHODS,
  type EnvironmentId,
  type SkillForgeEntry,
  type SkillForgeScope,
  type SkillForgeSource,
  type UserStyleProfile,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAtomCommand } from "../../state/use-atom-command";

const skillsListCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:skills-list",
  tag: WS_METHODS.serverSkillsList,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) =>
      `${environmentId}:${input.scope ?? ""}:${input.projectKey ?? ""}:${input.includeDisabled ? "all" : "enabled"}`,
  },
});

const skillsSetEnabledCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:skills-set-enabled",
  tag: WS_METHODS.serverSkillsSetEnabled,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.slug}`,
  },
});

const userStyleProfileGetCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:user-style-profile-get",
  tag: WS_METHODS.serverUserStyleProfileGet,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId }) => environmentId,
  },
});

const userStyleProfileClearCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:user-style-profile-clear",
  tag: WS_METHODS.serverUserStyleProfileClear,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId }) => environmentId,
  },
});

export interface SkillForgeSectionProps {
  readonly environmentId: EnvironmentId;
  readonly refreshNonce?: number;
}

function formatCommandError(
  failure: unknown,
  resolve: ReturnType<typeof useMessages>,
  fallback: string,
): string {
  return (
    (failure instanceof Error
      ? (errorDisplayMessage(failure, resolve) ?? failure.message)
      : null) ?? fallback
  );
}

function scopeTone(scope: SkillForgeScope, gt: ReturnType<typeof useGT>): StatusTone {
  return scope === "project"
    ? {
        label: gt`Project`,
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      }
    : {
        label: gt`Global`,
        pillClassName: "bg-card",
        textClassName: "text-foreground-secondary",
      };
}

function sourceTone(source: SkillForgeSource, gt: ReturnType<typeof useGT>): StatusTone {
  switch (source) {
    case "auto":
      return {
        label: gt`Auto`,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "manual":
      return {
        label: gt`Manual`,
        pillClassName: "bg-card",
        textClassName: "text-foreground-secondary",
      };
    case "imported":
      return {
        label: gt`Imported`,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
  }
}

export function SkillForgeSection({ environmentId, refreshNonce = 0 }: SkillForgeSectionProps) {
  const gt = useGT();
  const m = useMessages();

  const canListSkills = useAtomValue(skillsListCommand.permissionAtom(environmentId));
  const canSetSkillEnabled = useAtomValue(skillsSetEnabledCommand.permissionAtom(environmentId));
  const canGetProfile = useAtomValue(userStyleProfileGetCommand.permissionAtom(environmentId));
  const canClearProfile = useAtomValue(userStyleProfileClearCommand.permissionAtom(environmentId));

  const runSkillsList = useAtomCommand(skillsListCommand, { reportFailure: false });
  const runSkillsSetEnabled = useAtomCommand(skillsSetEnabledCommand, { reportFailure: false });
  const runProfileGet = useAtomCommand(userStyleProfileGetCommand, { reportFailure: false });
  const runProfileClear = useAtomCommand(userStyleProfileClearCommand, { reportFailure: false });

  const [skills, setSkills] = useState<ReadonlyArray<SkillForgeEntry>>([]);
  const [profile, setProfile] = useState<UserStyleProfile>(DEFAULT_USER_STYLE_PROFILE);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [togglingSlug, setTogglingSlug] = useState<string | null>(null);
  const [clearingProfile, setClearingProfile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadSkillForgeState = useCallback(async () => {
    if (!canListSkills && !canGetProfile) return;
    setLoading(true);
    setError(null);

    const [skillsResult, profileResult] = await Promise.all([
      canListSkills
        ? runSkillsList({ environmentId, input: { includeDisabled: true } })
        : Promise.resolve(null),
      canGetProfile ? runProfileGet({ environmentId, input: {} }) : Promise.resolve(null),
    ]);

    setLoading(false);
    let nextError: string | null = null;

    if (skillsResult) {
      setSkillsLoaded(true);
      if (skillsResult._tag === "Success") {
        setSkills(skillsResult.value.skills);
      } else {
        nextError = formatCommandError(
          squashAtomCommandFailure(skillsResult),
          m,
          gt`Failed to load SkillForge skills.`,
        );
      }
    }

    if (profileResult) {
      setProfileLoaded(true);
      if (profileResult._tag === "Success") {
        setProfile(profileResult.value.profile);
      } else {
        if (nextError === null) {
          nextError = formatCommandError(
            squashAtomCommandFailure(profileResult),
            m,
            gt`Failed to load user style profile.`,
          );
        }
      }
    }

    if (nextError) {
      setError(nextError);
    }
  }, [canGetProfile, canListSkills, environmentId, gt, m, runProfileGet, runSkillsList]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SkillForge skills and user style profile on mount or refresh
  useEffect(() => {
    if (refreshNonce < 0 || (!canListSkills && !canGetProfile)) return;
    let cancelled = false;
    void (async () => {
      const [skillsResult, profileResult] = await Promise.all([
        canListSkills
          ? runSkillsList({ environmentId, input: { includeDisabled: true } })
          : Promise.resolve(null),
        canGetProfile ? runProfileGet({ environmentId, input: {} }) : Promise.resolve(null),
      ]);
      if (cancelled) return;

      let nextError: string | null = null;

      if (skillsResult) {
        setSkillsLoaded(true);
        if (skillsResult._tag === "Success") {
          setSkills(skillsResult.value.skills);
        } else {
          nextError = formatCommandError(
            squashAtomCommandFailure(skillsResult),
            m,
            gt`Failed to load SkillForge skills.`,
          );
        }
      }

      if (profileResult) {
        setProfileLoaded(true);
        if (profileResult._tag === "Success") {
          setProfile(profileResult.value.profile);
        } else {
          if (nextError === null) {
            nextError = formatCommandError(
              squashAtomCommandFailure(profileResult),
              m,
              gt`Failed to load user style profile.`,
            );
          }
        }
      }

      setError(nextError);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    canGetProfile,
    canListSkills,
    environmentId,
    gt,
    m,
    refreshNonce,
    runProfileGet,
    runSkillsList,
  ]);

  const handleToggleSkill = async (skill: SkillForgeEntry, enabled: boolean) => {
    if (!canSetSkillEnabled || togglingSlug !== null) return;
    setTogglingSlug(skill.slug);
    setError(null);
    setFeedback(null);

    const result = await runSkillsSetEnabled({
      environmentId,
      input: { slug: skill.slug, enabled },
    });
    setTogglingSlug(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const updated = result.value.skill;
      setSkills((prev) =>
        prev.map((candidate) => (candidate.slug === updated.slug ? updated : candidate)),
      );
      setFeedback(
        updated.enabled
          ? gt`Enabled ${{ skill: updated.name }}.`
          : gt`Disabled ${{ skill: updated.name }}.`,
      );
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatCommandError(squashAtomCommandFailure(result), m, gt`Failed to update skill status.`),
    );
  };

  const handleClearProfile = async () => {
    if (!canClearProfile || clearingProfile) return;
    setClearingProfile(true);
    setError(null);
    setFeedback(null);

    const result = await runProfileClear({
      environmentId,
      input: {},
    });
    setClearingProfile(false);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setProfile(result.value.profile);
      setFeedback(gt`User style profile reset.`);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to reset user style profile.`,
      ),
    );
  };

  const enabledCount = skills.filter((skill) => skill.enabled).length;
  const preferredLanguage = profile.preferredLanguage.trim() || gt`auto`;
  const replyTone = profile.replyTone.trim() || gt`concise`;
  const prefCount = profile.codingPreferences.length;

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
              <T>User style profile</T>
            </Text>
            <Text textRole="caption" className="text-foreground-muted">
              <T>Learned language, tone, and coding preferences.</T>
            </Text>
          </View>
          <Button
            size="compact"
            tone="secondary"
            icon="arrow.uturn.backward"
            label={gt`Reset`}
            loading={clearingProfile}
            disabled={!canClearProfile || clearingProfile}
            onPress={() => void handleClearProfile()}
          />
        </View>

        {!canGetProfile ? (
          <Text textRole="caption" className="text-foreground-muted">
            <T>Read permission is required to view your user style profile.</T>
          </Text>
        ) : !profileLoaded && loading ? (
          <View className="py-4">
            <AppActivityIndicator />
          </View>
        ) : (
          <View className="gap-2.5">
            <View className="flex-row flex-wrap gap-2">
              <View className="min-w-[130px] flex-1 gap-0.5 rounded-xl border border-border bg-subtle px-3 py-2">
                <Text textRole="caption" className="text-foreground-muted">
                  <T>Preferred language</T>
                </Text>
                <Text
                  numberOfLines={1}
                  textRole="footnote"
                  className="font-t3-medium text-foreground"
                >
                  {preferredLanguage}
                </Text>
              </View>
              <View className="min-w-[130px] flex-1 gap-0.5 rounded-xl border border-border bg-subtle px-3 py-2">
                <Text textRole="caption" className="text-foreground-muted">
                  <T>Reply tone</T>
                </Text>
                <Text
                  numberOfLines={1}
                  textRole="footnote"
                  className="font-t3-medium text-foreground"
                >
                  {replyTone}
                </Text>
              </View>
            </View>

            <View className="gap-2">
              <View className="flex-row items-center justify-between gap-2">
                <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                  <T>Coding preferences</T>
                </Text>
                <StatusPill
                  size="compact"
                  pillClassName="bg-subtle"
                  textClassName="text-foreground-secondary"
                  label={gt`${plural(
                    { count: prefCount },
                    {
                      one: part`${{ count: prefCount }} preference`,
                      other: part`${{ count: prefCount }} preferences`,
                    },
                  )}`}
                />
              </View>
              {prefCount > 0 ? (
                <View className="flex-row flex-wrap gap-1.5">
                  {profile.codingPreferences.map((preference) => (
                    <Chip key={preference} size="small" label={preference} />
                  ))}
                </View>
              ) : (
                <Text textRole="caption" className="text-foreground-muted">
                  <T>No coding preferences recorded yet.</T>
                </Text>
              )}
            </View>

            {profile.workHoursNote.trim().length > 0 ? (
              <Text textRole="caption" className="text-foreground-muted">
                {profile.workHoursNote.trim()}
              </Text>
            ) : null}
          </View>
        )}
      </View>

      <View className="gap-3 rounded-2xl border border-border bg-grouped-card p-4">
        <View className="flex-row items-start justify-between gap-2">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-base font-t3-bold text-foreground">
              <T>SkillForge skills</T>
            </Text>
            <Text textRole="caption" className="text-foreground-muted">
              <T>Toggle reusable Orbis skills for this environment.</T>
            </Text>
          </View>
          <View className="flex-row items-center gap-2">
            <StatusPill
              size="compact"
              pillClassName={enabledCount > 0 ? "bg-adaptive-emerald-500-a12-a16" : "bg-subtle"}
              textClassName={
                enabledCount > 0 ? "text-adaptive-emerald-700-300" : "text-foreground-secondary"
              }
              label={gt`${plural(
                { count: enabledCount },
                {
                  one: part`${{ count: enabledCount }} active`,
                  other: part`${{ count: enabledCount }} active`,
                },
              )}`}
            />
            <Button
              size="compact"
              tone="secondary"
              icon="arrow.clockwise"
              label={gt`Refresh`}
              loading={loading}
              disabled={(!canListSkills && !canGetProfile) || loading}
              onPress={() => void loadSkillForgeState()}
            />
          </View>
        </View>

        {!canListSkills ? (
          <Text textRole="caption" className="text-foreground-muted">
            <T>Read permission is required to view SkillForge skills.</T>
          </Text>
        ) : !skillsLoaded && loading ? (
          <View className="py-4">
            <AppActivityIndicator />
          </View>
        ) : skills.length === 0 ? (
          <View className="rounded-xl border border-border bg-subtle px-3.5 py-2.5">
            <Text textRole="caption" className="text-foreground-muted">
              <T>No SkillForge skills available yet.</T>
            </Text>
          </View>
        ) : (
          <View className="overflow-hidden rounded-xl border border-border bg-subtle">
            {skills.map((skill, index) => {
              const description = skill.description.trim();
              const isBusy = togglingSlug === skill.slug;

              return (
                <View
                  key={skill.slug}
                  className={
                    index > 0
                      ? "flex-row items-center justify-between gap-3 border-t border-border px-3 py-2.5"
                      : "flex-row items-center justify-between gap-3 px-3 py-2.5"
                  }
                >
                  <View className="min-w-0 flex-1 gap-1">
                    <Text
                      numberOfLines={1}
                      textRole="footnote"
                      className="font-t3-bold text-foreground"
                    >
                      {skill.name}
                    </Text>
                    {description.length > 0 ? (
                      <Text numberOfLines={1} textRole="caption" className="text-foreground-muted">
                        {description}
                      </Text>
                    ) : null}
                    <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                      <StatusPill {...scopeTone(skill.scope, gt)} size="compact" />
                      <StatusPill {...sourceTone(skill.source, gt)} size="compact" />
                    </View>
                  </View>
                  <ThemedSwitch
                    accessibilityLabel={gt`Enable ${{ skill: skill.name }}`}
                    disabled={!canSetSkillEnabled || togglingSlug !== null || isBusy}
                    value={skill.enabled}
                    onValueChange={(nextEnabled) => void handleToggleSkill(skill, nextEnabled)}
                  />
                </View>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );
}
