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
import { Alert, View } from "react-native";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppTextInput, AppText as Text } from "../../components/ui/AppText";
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

const skillsUpsertCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:skills-upsert",
  tag: WS_METHODS.serverSkillsUpsert,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.slug ?? input.name}`,
  },
});

const skillsDeleteCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:skills-delete",
  tag: WS_METHODS.serverSkillsDelete,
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

const userStyleProfileUpdateCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:user-style-profile-update",
  tag: WS_METHODS.serverUserStyleProfileUpdate,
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

const MAX_SKILL_NAME_LENGTH = 120;
const MAX_SKILL_DESCRIPTION_LENGTH = 1000;
const MAX_SKILL_TRIGGERS = 32;
const MAX_SKILL_TRIGGER_LENGTH = 120;
const MAX_SKILL_BODY_LENGTH = 50_000;
const MAX_STYLE_LANGUAGE_LENGTH = 40;
const MAX_STYLE_TONE_LENGTH = 40;
const MAX_STYLE_PREFERENCES = 50;
const MAX_STYLE_PREFERENCE_LENGTH = 200;
const MAX_STYLE_WORK_HOURS_LENGTH = 500;

interface SkillEditorDraft {
  readonly slug?: string;
  readonly name: string;
  readonly description: string;
  readonly triggersText: string;
  readonly bodyMarkdown: string;
  readonly enabled: boolean;
  readonly scope: SkillForgeScope;
  readonly projectKey: string | null;
  readonly source: SkillForgeSource;
}

function createBlankSkillDraft(): SkillEditorDraft {
  return {
    name: "",
    description: "",
    triggersText: "",
    bodyMarkdown: "",
    enabled: true,
    scope: "global",
    projectKey: null,
    source: "manual",
  };
}

function draftFromSkill(skill: SkillForgeEntry): SkillEditorDraft {
  return {
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    triggersText: skill.triggers.join(", "),
    bodyMarkdown: skill.bodyMarkdown,
    enabled: skill.enabled,
    scope: skill.scope,
    projectKey: skill.projectKey,
    source: skill.source,
  };
}

function parseCommaList(raw: string, maxItems: number, maxLength: number): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const segment of raw.split(",")) {
    const trimmed = segment.trim().slice(0, maxLength);
    if (trimmed.length === 0) continue;
    const dedupeKey = trimmed.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push(trimmed);
    if (items.length >= maxItems) break;
  }
  return items;
}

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
  const canUpsertSkill = useAtomValue(skillsUpsertCommand.permissionAtom(environmentId));
  const canDeleteSkill = useAtomValue(skillsDeleteCommand.permissionAtom(environmentId));
  const canGetProfile = useAtomValue(userStyleProfileGetCommand.permissionAtom(environmentId));
  const canUpdateProfile = useAtomValue(
    userStyleProfileUpdateCommand.permissionAtom(environmentId),
  );
  const canClearProfile = useAtomValue(userStyleProfileClearCommand.permissionAtom(environmentId));

  const runSkillsList = useAtomCommand(skillsListCommand, { reportFailure: false });
  const runSkillsSetEnabled = useAtomCommand(skillsSetEnabledCommand, { reportFailure: false });
  const runSkillsUpsert = useAtomCommand(skillsUpsertCommand, { reportFailure: false });
  const runSkillsDelete = useAtomCommand(skillsDeleteCommand, { reportFailure: false });
  const runProfileGet = useAtomCommand(userStyleProfileGetCommand, { reportFailure: false });
  const runProfileUpdate = useAtomCommand(userStyleProfileUpdateCommand, { reportFailure: false });
  const runProfileClear = useAtomCommand(userStyleProfileClearCommand, { reportFailure: false });

  const [skills, setSkills] = useState<ReadonlyArray<SkillForgeEntry>>([]);
  const [profile, setProfile] = useState<UserStyleProfile>(DEFAULT_USER_STYLE_PROFILE);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [togglingSlug, setTogglingSlug] = useState<string | null>(null);
  const [deletingSlug, setDeletingSlug] = useState<string | null>(null);
  const [skillDraft, setSkillDraft] = useState<SkillEditorDraft | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [preferredLanguageDraft, setPreferredLanguageDraft] = useState(
    DEFAULT_USER_STYLE_PROFILE.preferredLanguage,
  );
  const [replyToneDraft, setReplyToneDraft] = useState(DEFAULT_USER_STYLE_PROFILE.replyTone);
  const [codingPreferencesDraft, setCodingPreferencesDraft] = useState("");
  const [workHoursNoteDraft, setWorkHoursNoteDraft] = useState(
    DEFAULT_USER_STYLE_PROFILE.workHoursNote,
  );
  const [savingProfile, setSavingProfile] = useState(false);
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

  const handleSaveSkill = async () => {
    if (!canUpsertSkill || savingSkill || skillDraft === null) return;
    const trimmedName = skillDraft.name.trim().slice(0, MAX_SKILL_NAME_LENGTH);
    if (trimmedName.length === 0) {
      setError(gt`Skill name is required.`);
      return;
    }

    setSavingSkill(true);
    setError(null);
    setFeedback(null);

    const triggers = parseCommaList(
      skillDraft.triggersText,
      MAX_SKILL_TRIGGERS,
      MAX_SKILL_TRIGGER_LENGTH,
    );
    const result = await runSkillsUpsert({
      environmentId,
      input: {
        ...(skillDraft.slug ? { slug: skillDraft.slug } : {}),
        name: trimmedName,
        description: skillDraft.description.trim().slice(0, MAX_SKILL_DESCRIPTION_LENGTH),
        triggers,
        bodyMarkdown: skillDraft.bodyMarkdown.slice(0, MAX_SKILL_BODY_LENGTH),
        scope: skillDraft.scope,
        projectKey: skillDraft.scope === "project" ? skillDraft.projectKey : null,
        enabled: skillDraft.enabled,
        source: skillDraft.source,
      },
    });
    setSavingSkill(false);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const saved = result.value.skill;
      setSkills((prev) => {
        const exists = prev.some((candidate) => candidate.slug === saved.slug);
        return exists
          ? prev.map((candidate) => (candidate.slug === saved.slug ? saved : candidate))
          : [saved, ...prev];
      });
      setSkillDraft(null);
      setFeedback(gt`Saved skill ${{ skill: saved.name }}.`);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(formatCommandError(squashAtomCommandFailure(result), m, gt`Failed to save skill.`));
  };

  const handleDeleteSkill = async (skill: SkillForgeEntry) => {
    if (!canDeleteSkill || deletingSlug !== null) return;
    setDeletingSlug(skill.slug);
    setError(null);
    setFeedback(null);

    const result = await runSkillsDelete({
      environmentId,
      input: { slug: skill.slug },
    });
    setDeletingSlug(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setSkills((prev) => prev.filter((candidate) => candidate.slug !== skill.slug));
      if (skillDraft?.slug === skill.slug) {
        setSkillDraft(null);
      }
      setFeedback(gt`Deleted skill ${{ skill: skill.name }}.`);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(formatCommandError(squashAtomCommandFailure(result), m, gt`Failed to delete skill.`));
  };

  const confirmDeleteSkill = (skill: SkillForgeEntry) => {
    if (!canDeleteSkill || deletingSlug !== null) return;
    Alert.alert(
      gt`Delete skill?`,
      gt`“${{ skill: skill.name }}” will be permanently removed from this environment.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Delete`,
          style: "destructive",
          onPress: () => {
            void handleDeleteSkill(skill);
          },
        },
      ],
    );
  };

  const openProfileEditor = () => {
    setPreferredLanguageDraft(profile.preferredLanguage);
    setReplyToneDraft(profile.replyTone);
    setCodingPreferencesDraft(profile.codingPreferences.join(", "));
    setWorkHoursNoteDraft(profile.workHoursNote);
    setEditingProfile(true);
    setError(null);
    setFeedback(null);
  };

  const handleSaveProfile = async () => {
    if (!canUpdateProfile || savingProfile) return;
    setSavingProfile(true);
    setError(null);
    setFeedback(null);

    const result = await runProfileUpdate({
      environmentId,
      input: {
        preferredLanguage: preferredLanguageDraft.trim().slice(0, MAX_STYLE_LANGUAGE_LENGTH),
        replyTone: replyToneDraft.trim().slice(0, MAX_STYLE_TONE_LENGTH),
        codingPreferences: parseCommaList(
          codingPreferencesDraft,
          MAX_STYLE_PREFERENCES,
          MAX_STYLE_PREFERENCE_LENGTH,
        ),
        workHoursNote: workHoursNoteDraft.slice(0, MAX_STYLE_WORK_HOURS_LENGTH),
      },
    });
    setSavingProfile(false);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setProfile(result.value.profile);
      setEditingProfile(false);
      setFeedback(gt`User style profile updated.`);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to update user style profile.`,
      ),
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
      setEditingProfile(false);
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
          <View className="flex-row items-center gap-2">
            {canUpdateProfile && !editingProfile ? (
              <Button
                size="compact"
                tone="secondary"
                icon="pencil"
                label={gt`Edit`}
                disabled={!profileLoaded || clearingProfile}
                onPress={openProfileEditor}
              />
            ) : null}
            <Button
              size="compact"
              tone="secondary"
              icon="arrow.uturn.backward"
              label={gt`Reset`}
              loading={clearingProfile}
              disabled={!canClearProfile || clearingProfile || savingProfile}
              onPress={() => void handleClearProfile()}
            />
          </View>
        </View>

        {!canGetProfile ? (
          <Text textRole="caption" className="text-foreground-muted">
            <T>Read permission is required to view your user style profile.</T>
          </Text>
        ) : !profileLoaded && loading ? (
          <View className="py-4">
            <AppActivityIndicator />
          </View>
        ) : editingProfile ? (
          <View className="gap-3">
            <View className="gap-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                <T>Preferred language</T>
              </Text>
              <AppTextInput
                value={preferredLanguageDraft}
                onChangeText={setPreferredLanguageDraft}
                placeholder={gt`auto`}
                maxLength={MAX_STYLE_LANGUAGE_LENGTH}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>
            <View className="gap-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                <T>Reply tone</T>
              </Text>
              <AppTextInput
                value={replyToneDraft}
                onChangeText={setReplyToneDraft}
                placeholder={gt`concise`}
                maxLength={MAX_STYLE_TONE_LENGTH}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>
            <View className="gap-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                <T>Coding preferences</T>
              </Text>
              <AppTextInput
                value={codingPreferencesDraft}
                onChangeText={setCodingPreferencesDraft}
                placeholder={gt`Comma-separated (e.g. concise diffs, strict types)`}
                multiline
              />
            </View>
            <View className="gap-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                <T>Work hours note</T>
              </Text>
              <AppTextInput
                value={workHoursNoteDraft}
                onChangeText={setWorkHoursNoteDraft}
                placeholder={gt`Optional schedule or availability note`}
                maxLength={MAX_STYLE_WORK_HOURS_LENGTH}
                multiline
              />
            </View>
            <View className="flex-row flex-wrap items-center justify-end gap-2 pt-1">
              <Button
                size="compact"
                tone="secondary"
                label={gt`Cancel`}
                disabled={savingProfile}
                onPress={() => setEditingProfile(false)}
              />
              <Button
                size="compact"
                tone="primary"
                icon="checkmark"
                label={gt`Save`}
                loading={savingProfile}
                disabled={!canUpdateProfile || savingProfile}
                onPress={() => void handleSaveProfile()}
              />
            </View>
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
          <View className="flex-row flex-wrap items-center justify-end gap-2">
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
            {canUpsertSkill ? (
              <Button
                size="compact"
                tone="primary"
                icon="plus"
                label={gt`New`}
                disabled={savingSkill}
                onPress={() => {
                  setError(null);
                  setFeedback(null);
                  setSkillDraft(createBlankSkillDraft());
                }}
              />
            ) : null}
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

        {skillDraft !== null ? (
          <View className="gap-3 rounded-xl border border-border bg-subtle p-3.5">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-sm font-t3-bold text-foreground">
                {skillDraft.slug ? <T>Edit skill</T> : <T>Create skill</T>}
              </Text>
              <Button
                size="compact"
                tone="text"
                label={gt`Cancel`}
                disabled={savingSkill}
                onPress={() => setSkillDraft(null)}
              />
            </View>

            <View className="gap-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                <T>Name</T>
              </Text>
              <AppTextInput
                value={skillDraft.name}
                onChangeText={(name) => setSkillDraft((prev) => (prev ? { ...prev, name } : prev))}
                placeholder={gt`Skill name`}
                maxLength={MAX_SKILL_NAME_LENGTH}
              />
            </View>

            <View className="gap-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                <T>Description</T>
              </Text>
              <AppTextInput
                value={skillDraft.description}
                onChangeText={(description) =>
                  setSkillDraft((prev) => (prev ? { ...prev, description } : prev))
                }
                placeholder={gt`Short summary of when this skill applies`}
                maxLength={MAX_SKILL_DESCRIPTION_LENGTH}
                multiline
              />
            </View>

            <View className="gap-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                <T>Triggers</T>
              </Text>
              <AppTextInput
                value={skillDraft.triggersText}
                onChangeText={(triggersText) =>
                  setSkillDraft((prev) => (prev ? { ...prev, triggersText } : prev))
                }
                placeholder={gt`Comma-separated keywords or phrases`}
                autoCapitalize="none"
              />
            </View>

            <View className="gap-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                <T>Instructions (Markdown)</T>
              </Text>
              <AppTextInput
                className="min-h-28 font-mono text-sm"
                value={skillDraft.bodyMarkdown}
                onChangeText={(bodyMarkdown) =>
                  setSkillDraft((prev) => (prev ? { ...prev, bodyMarkdown } : prev))
                }
                placeholder={gt`# Skill instructions`}
                maxLength={MAX_SKILL_BODY_LENGTH}
                multiline
                textAlignVertical="top"
              />
            </View>

            <View className="flex-row items-center justify-between gap-3 py-1">
              <Text textRole="footnote" className="font-t3-medium text-foreground">
                <T>Enabled</T>
              </Text>
              <ThemedSwitch
                accessibilityLabel={gt`Enable skill`}
                value={skillDraft.enabled}
                onValueChange={(enabled) =>
                  setSkillDraft((prev) => (prev ? { ...prev, enabled } : prev))
                }
              />
            </View>

            <View className="flex-row flex-wrap items-center justify-end gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={gt`Cancel`}
                disabled={savingSkill}
                onPress={() => setSkillDraft(null)}
              />
              <Button
                size="compact"
                tone="primary"
                icon="checkmark"
                label={skillDraft.slug ? gt`Save changes` : gt`Create skill`}
                loading={savingSkill}
                disabled={!canUpsertSkill || savingSkill || skillDraft.name.trim().length === 0}
                onPress={() => void handleSaveSkill()}
              />
            </View>
          </View>
        ) : null}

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
              const isBusy = togglingSlug === skill.slug || deletingSlug === skill.slug;

              return (
                <View
                  key={skill.slug}
                  className={
                    index > 0 ? "gap-2.5 border-t border-border px-3 py-2.5" : "gap-2.5 px-3 py-2.5"
                  }
                >
                  <View className="flex-row items-center justify-between gap-3">
                    <View className="min-w-0 flex-1 gap-1">
                      <Text
                        numberOfLines={1}
                        textRole="footnote"
                        className="font-t3-bold text-foreground"
                      >
                        {skill.name}
                      </Text>
                      {description.length > 0 ? (
                        <Text
                          numberOfLines={2}
                          textRole="caption"
                          className="text-foreground-muted"
                        >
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

                  {canUpsertSkill || canDeleteSkill ? (
                    <View className="flex-row flex-wrap items-center gap-2">
                      {canUpsertSkill ? (
                        <Button
                          size="compact"
                          tone="secondary"
                          icon="pencil"
                          label={gt`Edit`}
                          disabled={savingSkill || isBusy}
                          onPress={() => {
                            setError(null);
                            setFeedback(null);
                            setSkillDraft(draftFromSkill(skill));
                          }}
                        />
                      ) : null}
                      {canDeleteSkill ? (
                        <Button
                          size="compact"
                          tone="danger"
                          icon="trash"
                          label={gt`Delete`}
                          loading={deletingSlug === skill.slug}
                          disabled={deletingSlug !== null || isBusy}
                          onPress={() => confirmDeleteSkill(skill)}
                        />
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
