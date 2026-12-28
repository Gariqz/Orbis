import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, SkillForgeEntry, UserStyleProfile } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { BrainIcon, ExternalLinkIcon } from "lucide-react";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";

import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { skillsList, skillsUpsert, userStyleProfileGet } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";

function hasLearnedStylePreferences(profile: UserStyleProfile | null): profile is UserStyleProfile {
  if (profile === null) return false;
  return (
    profile.codingPreferences.length > 0 ||
    profile.workHoursNote.trim().length > 0 ||
    profile.preferredLanguage !== "auto" ||
    profile.replyTone !== "concise" ||
    profile.updatedAt.length > 0
  );
}

export const ProjectBrainPopover = memo(function ProjectBrainPopover() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
  );
  const resolvedEnvironmentId =
    (primaryEnvironmentId !== null &&
    connected.some((entry) => entry.environmentId === primaryEnvironmentId)
      ? primaryEnvironmentId
      : connected[0]?.environmentId) ??
    primaryEnvironmentId ??
    environments[0]?.environmentId ??
    null;

  if (resolvedEnvironmentId === null) {
    return (
      <SidebarMenuItem className="shrink-0">
        <SharedTooltipTrigger
          render={
            <SidebarMenuButton aria-label={gt`What Orbis Knows`} disabled size="icon">
              <BrainIcon />
            </SidebarMenuButton>
          }
          label={gt`What Orbis Knows`}
        />
      </SidebarMenuItem>
    );
  }

  return <ProjectBrainPopoverConnected environmentId={resolvedEnvironmentId} />;
});

function ProjectBrainPopoverConnected({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { isMobile, setOpenMobile } = useSidebarMobile();

  const canListSkills = useAtomValue(skillsList.permissionAtom(environmentId));
  const canUpsertSkill = useAtomValue(skillsUpsert.permissionAtom(environmentId));
  const canGetStyle = useAtomValue(userStyleProfileGet.permissionAtom(environmentId));

  const fetchSkills = useAtomCommand(skillsList, { reportFailure: false });
  const runUpsertSkill = useAtomCommand(skillsUpsert, { reportFailure: false });
  const fetchStyleProfile = useAtomCommand(userStyleProfileGet, { reportFailure: false });

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [skills, setSkills] = useState<ReadonlyArray<SkillForgeEntry>>([]);
  const [styleProfile, setStyleProfile] = useState<UserStyleProfile | null>(null);
  const [busySlug, setBusySlug] = useState<string | null>(null);

  const loadBrainData = async () => {
    if (!canListSkills && !canGetStyle) return;
    setLoading(true);
    setErrorMessage(null);

    const [skillsResult, styleResult] = await Promise.all([
      canListSkills
        ? fetchSkills({ environmentId, input: { includeDisabled: true } })
        : Promise.resolve(null),
      canGetStyle ? fetchStyleProfile({ environmentId, input: {} }) : Promise.resolve(null),
    ]);

    setLoading(false);

    if (skillsResult !== null) {
      if (skillsResult._tag === "Success") {
        setSkills(skillsResult.value.skills);
      } else {
        const error = squashAtomCommandFailure(skillsResult);
        setErrorMessage(
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`Failed to load SkillForge skills.`,
        );
      }
    }

    if (styleResult !== null) {
      if (styleResult._tag === "Success") {
        setStyleProfile(styleResult.value.profile);
      } else if (skillsResult === null || skillsResult._tag === "Success") {
        const error = squashAtomCommandFailure(styleResult);
        setErrorMessage(
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`Failed to load learned preferences.`,
        );
      }
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      void loadBrainData();
    }
  };

  const handleToggleSkill = async (skill: SkillForgeEntry, enabled: boolean) => {
    if (!canUpsertSkill || busySlug !== null) return;
    setBusySlug(skill.slug);
    setErrorMessage(null);

    const result = await runUpsertSkill({
      environmentId,
      input: {
        slug: skill.slug,
        name: skill.name,
        description: skill.description,
        triggers: [...skill.triggers],
        bodyMarkdown: skill.bodyMarkdown,
        scope: skill.scope,
        projectKey: skill.projectKey,
        enabled,
        source: skill.source,
      },
    });

    setBusySlug(null);

    if (result._tag === "Success") {
      const updated = result.value.skill;
      setSkills((prev) =>
        prev.map((candidate) => (candidate.slug === updated.slug ? updated : candidate)),
      );
      return;
    }

    const error = squashAtomCommandFailure(result);
    setErrorMessage(
      error instanceof Error
        ? (thrownErrorMessage(error, messages) ?? error.message)
        : gt`Failed to update skill status.`,
    );
  };

  const sortedSkills = [...skills].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return b.usageCount - a.usageCount;
  });
  const activeCount = skills.filter((skill) => skill.enabled).length;
  const showStylePreferences = hasLearnedStylePreferences(styleProfile);

  return (
    <SidebarMenuItem className="shrink-0">
      <Popover open={open} onOpenChange={handleOpenChange}>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <SidebarMenuButton aria-label={gt`What Orbis Knows`} size="icon">
                  <BrainIcon />
                </SidebarMenuButton>
              }
            />
          }
          label={gt`What Orbis Knows`}
        />
        <PopoverPopup side="top" align="start" width="md">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <PopoverTitle>{gt`What Orbis Knows`}</PopoverTitle>
              <div className="flex items-center gap-1.5">
                {loading ? <Spinner size="sm" aria-hidden /> : null}
                {skills.length > 0 ? (
                  <Badge variant="secondary" size="sm">
                    {gt`${plural(
                      { count: activeCount },
                      {
                        one: part`${{ count: activeCount }} active`,
                        other: part`${{ count: activeCount }} active`,
                      },
                    )}`}
                  </Badge>
                ) : null}
              </div>
            </div>

            {errorMessage ? (
              <Alert variant="error" size="compact">
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                <T>SkillForge Skills</T>
              </p>
              {!canListSkills ? (
                <p className="text-xs text-muted-foreground">
                  <T>Read permission is required to view SkillForge skills.</T>
                </p>
              ) : loading && sortedSkills.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading skills…</T>
                </p>
              ) : sortedSkills.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No SkillForge skills configured yet.</T>
                </p>
              ) : (
                <div className="max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
                  {sortedSkills.map((skill) => (
                    <div
                      key={skill.slug}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background/50 px-2.5 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground">
                            {skill.name}
                          </span>
                          <Badge variant="outline" size="sm">
                            {skill.scope === "global" ? <T>Global</T> : <T>Project</T>}
                          </Badge>
                        </div>
                        {skill.description ? (
                          <p className="truncate text-2xs text-muted-foreground">
                            {skill.description}
                          </p>
                        ) : null}
                      </div>
                      <Switch
                        size="sm"
                        checked={skill.enabled}
                        disabled={!canUpsertSkill || busySlug !== null}
                        aria-label={gt`Toggle ${{ name: skill.name }}`}
                        onCheckedChange={(checked) =>
                          void handleToggleSkill(skill, Boolean(checked))
                        }
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {showStylePreferences ? (
              <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  <T>Learned Style Preferences</T>
                </p>
                <div className="space-y-1 text-xs text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {styleProfile.preferredLanguage.trim().length > 0 ? (
                      <Badge variant="outline" size="sm">
                        {gt`Language: ${{ language: styleProfile.preferredLanguage }}`}
                      </Badge>
                    ) : null}
                    {styleProfile.replyTone.trim().length > 0 ? (
                      <Badge variant="outline" size="sm">
                        {gt`Tone: ${{ tone: styleProfile.replyTone }}`}
                      </Badge>
                    ) : null}
                  </div>
                  {styleProfile.codingPreferences.length > 0 ? (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {styleProfile.codingPreferences.slice(0, 4).map((pref) => (
                        <Badge key={pref} variant="secondary" size="sm">
                          {pref}
                        </Badge>
                      ))}
                      {styleProfile.codingPreferences.length > 4 ? (
                        <Badge variant="outline" size="sm">
                          {gt`+${{ count: styleProfile.codingPreferences.length - 4 }}`}
                        </Badge>
                      ) : null}
                    </div>
                  ) : null}
                  {styleProfile.workHoursNote.trim().length > 0 ? (
                    <p className="line-clamp-2 text-2xs text-muted-foreground">
                      {styleProfile.workHoursNote}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="border-t border-border/60 pt-2">
              <PopoverClose
                render={
                  <Link
                    to="/automations"
                    search={{ tab: "skills" }}
                    onClick={() => {
                      if (isMobile) setOpenMobile(false);
                    }}
                    className="inline-flex w-full items-center justify-between rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  />
                }
              >
                <span>
                  <T>Manage in SkillForge</T>
                </span>
                <ExternalLinkIcon className="size-3.5" aria-hidden />
              </PopoverClose>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}
