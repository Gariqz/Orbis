import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_USER_STYLE_PROFILE,
  type EnvironmentId,
  type SkillForgeEntry,
  type SkillForgeScope,
  type SkillForgeSource,
  type UserStyleProfile,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  Edit3Icon,
  FileCode2Icon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { m as standaloneMessages } from "../../i18n/messages";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  skillsDelete,
  skillsExportMarkdown,
  skillsImportMarkdown,
  skillsList,
  skillsSetEnabled,
  skillsUpsert,
  userStyleProfileClear,
  userStyleProfileGet,
  userStyleProfileUpdate,
} from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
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
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

const MAX_SKILL_NAME_LENGTH = 120;
const MAX_SKILL_DESCRIPTION_LENGTH = 1000;
const MAX_SKILL_TRIGGERS = 32;
const MAX_SKILL_TRIGGER_LENGTH = 120;
const MAX_SKILL_PROJECT_KEY_LENGTH = 512;
const MAX_SKILL_BODY_LENGTH = 50_000;
const MAX_IMPORT_MARKDOWN_LENGTH = 60_000;
const MAX_STYLE_LANGUAGE_LENGTH = 40;
const MAX_STYLE_TONE_LENGTH = 40;
const MAX_STYLE_PREFERENCES = 50;
const MAX_STYLE_PREFERENCE_LENGTH = 200;
const MAX_STYLE_WORK_HOURS_LENGTH = 500;

const SCOPE_OPTIONS: ReadonlyArray<{
  readonly value: SkillForgeScope;
  readonly label: Msg | string;
}> = [
  { value: "global", label: msg("Global") },
  { value: "project", label: msg("Project") },
];

const SOURCE_LABELS: Readonly<Record<SkillForgeSource, Msg | string>> = {
  auto: msg("Auto"),
  manual: msg("Manual"),
  imported: msg("Imported"),
};

interface SkillEditorDraft {
  readonly slug?: string;
  readonly name: string;
  readonly description: string;
  readonly triggersText: string;
  readonly scope: SkillForgeScope;
  readonly projectKey: string;
  readonly enabled: boolean;
  readonly source: SkillForgeSource;
  readonly bodyMarkdown: string;
}

function isSkillForgeScope(value: unknown): value is SkillForgeScope {
  return value === "global" || value === "project";
}

function extractCommandError(failure: unknown, fallback: string): string {
  if (failure instanceof Error) {
    return thrownErrorMessage(failure, standaloneMessages) ?? failure.message;
  }
  return fallback;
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

function createBlankSkillDraft(): SkillEditorDraft {
  return {
    name: "",
    description: "",
    triggersText: "",
    scope: "global",
    projectKey: "",
    enabled: true,
    source: "manual",
    bodyMarkdown: "# Skill Instructions\n\nDescribe the workflow, constraints, and checks.\n",
  };
}

function draftFromSkill(skill: SkillForgeEntry): SkillEditorDraft {
  return {
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    triggersText: skill.triggers.join(", "),
    scope: skill.scope,
    projectKey: skill.projectKey ?? "",
    enabled: skill.enabled,
    source: skill.source,
    bodyMarkdown: skill.bodyMarkdown,
  };
}

function sourceBadgeVariant(source: SkillForgeSource): "secondary" | "info" | "outline" {
  switch (source) {
    case "auto":
      return "info";
    case "imported":
      return "secondary";
    case "manual":
      return "outline";
  }
}

export function SkillForgeLibraryPanel({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (resolvedEnvironmentId === null) {
    return (
      <SettingsSection
        id="skillforge-library"
        title={gt`SkillForge Library`}
        icon={<FileCode2Icon className="size-4 text-muted-foreground" aria-hidden />}
      >
        <SettingsRow
          title={gt`Skills unavailable`}
          description={gt`Connect an environment to manage reusable SKILL.md workflows and your user style profile.`}
        />
      </SettingsSection>
    );
  }

  return <SkillForgeLibraryContent environmentId={resolvedEnvironmentId} />;
}

function SkillForgeLibraryContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const sectionId = useId();
  const clientSettings = useClientSettings();
  const timestampFormat = clientSettings.timestampFormat;

  const canListSkills = useAtomValue(skillsList.permissionAtom(environmentId));
  const canUpsertSkill = useAtomValue(skillsUpsert.permissionAtom(environmentId));
  const canSetEnabled = useAtomValue(skillsSetEnabled.permissionAtom(environmentId));
  const canDeleteSkill = useAtomValue(skillsDelete.permissionAtom(environmentId));
  const canImportSkill = useAtomValue(skillsImportMarkdown.permissionAtom(environmentId));
  const canExportSkill = useAtomValue(skillsExportMarkdown.permissionAtom(environmentId));
  const canGetStyle = useAtomValue(userStyleProfileGet.permissionAtom(environmentId));
  const canUpdateStyle = useAtomValue(userStyleProfileUpdate.permissionAtom(environmentId));
  const canClearStyle = useAtomValue(userStyleProfileClear.permissionAtom(environmentId));

  const fetchSkills = useAtomCommand(skillsList, { reportFailure: false });
  const runUpsertSkill = useAtomCommand(skillsUpsert, { reportFailure: false });
  const runSetEnabled = useAtomCommand(skillsSetEnabled, { reportFailure: false });
  const runDeleteSkill = useAtomCommand(skillsDelete, { reportFailure: false });
  const runImportMarkdown = useAtomCommand(skillsImportMarkdown, { reportFailure: false });
  const runExportMarkdown = useAtomCommand(skillsExportMarkdown, { reportFailure: false });
  const fetchStyleProfile = useAtomCommand(userStyleProfileGet, { reportFailure: false });
  const runUpdateStyleProfile = useAtomCommand(userStyleProfileUpdate, { reportFailure: false });
  const runClearStyleProfile = useAtomCommand(userStyleProfileClear, { reportFailure: false });

  const [skills, setSkills] = useState<ReadonlyArray<SkillForgeEntry>>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);
  const [busySlug, setBusySlug] = useState<string | null>(null);

  const [editorDraft, setEditorDraft] = useState<SkillEditorDraft | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importMarkdown, setImportMarkdown] = useState("");
  const [importScope, setImportScope] = useState<SkillForgeScope>("global");
  const [importProjectKey, setImportProjectKey] = useState("");
  const [importEnabled, setImportEnabled] = useState(true);
  const [importing, setImporting] = useState(false);

  const [exportPreview, setExportPreview] = useState<{
    readonly slug: string;
    readonly markdown: string;
  } | null>(null);
  const [exportCopied, setExportCopied] = useState(false);

  const [styleProfile, setStyleProfile] = useState<UserStyleProfile>(DEFAULT_USER_STYLE_PROFILE);
  const [preferredLanguageDraft, setPreferredLanguageDraft] = useState(
    DEFAULT_USER_STYLE_PROFILE.preferredLanguage,
  );
  const [replyToneDraft, setReplyToneDraft] = useState(DEFAULT_USER_STYLE_PROFILE.replyTone);
  const [codingPreferencesDraft, setCodingPreferencesDraft] = useState("");
  const [workHoursNoteDraft, setWorkHoursNoteDraft] = useState(
    DEFAULT_USER_STYLE_PROFILE.workHoursNote,
  );
  const [styleBusy, setStyleBusy] = useState(false);

  const applyStyleProfileToState = (profile: UserStyleProfile) => {
    setStyleProfile(profile);
    setPreferredLanguageDraft(profile.preferredLanguage);
    setReplyToneDraft(profile.replyTone);
    setCodingPreferencesDraft(profile.codingPreferences.join(", "));
    setWorkHoursNoteDraft(profile.workHoursNote);
  };

  const loadLibraryData = async () => {
    if (!canListSkills && !canGetStyle) return;
    setLoading(true);
    setPanelError(null);

    if (canListSkills) {
      const skillsResult = await fetchSkills({
        environmentId,
        input: { includeDisabled: true },
      });
      if (skillsResult._tag === "Success") {
        setSkills(skillsResult.value.skills);
      } else {
        setPanelError(
          extractCommandError(
            squashAtomCommandFailure(skillsResult),
            gt`Failed to load SkillForge skills.`,
          ),
        );
      }
    }

    if (canGetStyle) {
      const styleResult = await fetchStyleProfile({ environmentId, input: {} });
      if (styleResult._tag === "Success") {
        applyStyleProfileToState(styleResult.value.profile);
      } else {
        setPanelError(
          extractCommandError(
            squashAtomCommandFailure(styleResult),
            gt`Failed to load user style profile.`,
          ),
        );
      }
    }

    setLoading(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads SkillForge library entries and user style profile on mount or environment switch.
  useEffect(() => {
    if (!canListSkills && !canGetStyle) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      if (canListSkills) {
        const skillsResult = await fetchSkills({
          environmentId,
          input: { includeDisabled: true },
        });
        if (cancelled) return;
        if (skillsResult._tag === "Success") {
          setSkills(skillsResult.value.skills);
          setPanelError(null);
        } else {
          setPanelError(
            extractCommandError(
              squashAtomCommandFailure(skillsResult),
              gt`Failed to load SkillForge skills.`,
            ),
          );
        }
      }

      if (canGetStyle) {
        const styleResult = await fetchStyleProfile({ environmentId, input: {} });
        if (cancelled) return;
        if (styleResult._tag === "Success") {
          const profile = styleResult.value.profile;
          setStyleProfile(profile);
          setPreferredLanguageDraft(profile.preferredLanguage);
          setReplyToneDraft(profile.replyTone);
          setCodingPreferencesDraft(profile.codingPreferences.join(", "));
          setWorkHoursNoteDraft(profile.workHoursNote);
        } else {
          setPanelError(
            extractCommandError(
              squashAtomCommandFailure(styleResult),
              gt`Failed to load user style profile.`,
            ),
          );
        }
      }

      if (!cancelled) {
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canGetStyle, canListSkills, environmentId, fetchSkills, fetchStyleProfile, gt]);

  const handleSaveSkill = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canUpsertSkill || savingSkill || editorDraft === null) return;
    const trimmedName = editorDraft.name.trim().slice(0, MAX_SKILL_NAME_LENGTH);
    if (trimmedName.length === 0) return;

    setSavingSkill(true);
    setPanelError(null);
    setPanelNotice(null);

    const trimmedProjectKey = editorDraft.projectKey.trim().slice(0, MAX_SKILL_PROJECT_KEY_LENGTH);
    const triggers = parseCommaList(
      editorDraft.triggersText,
      MAX_SKILL_TRIGGERS,
      MAX_SKILL_TRIGGER_LENGTH,
    );

    const result = await runUpsertSkill({
      environmentId,
      input: {
        ...(editorDraft.slug ? { slug: editorDraft.slug } : {}),
        name: trimmedName,
        description: editorDraft.description.trim().slice(0, MAX_SKILL_DESCRIPTION_LENGTH),
        triggers,
        bodyMarkdown: editorDraft.bodyMarkdown.slice(0, MAX_SKILL_BODY_LENGTH),
        scope: editorDraft.scope,
        projectKey:
          editorDraft.scope === "project" && trimmedProjectKey.length > 0
            ? trimmedProjectKey
            : null,
        enabled: editorDraft.enabled,
        source: editorDraft.source,
      },
    });
    setSavingSkill(false);

    if (result._tag === "Success") {
      const saved = result.value.skill;
      setSkills((prev) => {
        const exists = prev.some((candidate) => candidate.slug === saved.slug);
        return exists
          ? prev.map((candidate) => (candidate.slug === saved.slug ? saved : candidate))
          : [saved, ...prev];
      });
      setEditorDraft(null);
      setPanelNotice(gt`Saved skill "${{ name: saved.name }}".`);
      return;
    }

    setPanelError(extractCommandError(squashAtomCommandFailure(result), gt`Failed to save skill.`));
  };

  const handleToggleEnabled = async (skill: SkillForgeEntry, enabled: boolean) => {
    if (!canSetEnabled || busySlug !== null) return;
    setBusySlug(skill.slug);
    setPanelError(null);

    const result = await runSetEnabled({
      environmentId,
      input: { slug: skill.slug, enabled },
    });
    setBusySlug(null);

    if (result._tag === "Success") {
      const updated = result.value.skill;
      setSkills((prev) =>
        prev.map((candidate) => (candidate.slug === updated.slug ? updated : candidate)),
      );
      if (editorDraft?.slug === updated.slug) {
        setEditorDraft((prev) => (prev ? { ...prev, enabled: updated.enabled } : prev));
      }
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to update skill status.`),
    );
  };

  const handleDeleteSkill = async (skill: SkillForgeEntry) => {
    if (!canDeleteSkill || busySlug !== null) return;
    setBusySlug(skill.slug);
    setPanelError(null);
    setPanelNotice(null);

    const result = await runDeleteSkill({
      environmentId,
      input: { slug: skill.slug },
    });
    setBusySlug(null);

    if (result._tag === "Success") {
      setSkills((prev) => prev.filter((candidate) => candidate.slug !== skill.slug));
      if (editorDraft?.slug === skill.slug) {
        setEditorDraft(null);
      }
      setPanelNotice(gt`Deleted skill "${{ name: skill.name }}".`);
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to delete skill.`),
    );
  };

  const handleExportSkill = async (skill: SkillForgeEntry) => {
    if (!canExportSkill || busySlug !== null) return;
    setBusySlug(skill.slug);
    setPanelError(null);
    setExportCopied(false);

    const result = await runExportMarkdown({
      environmentId,
      input: { slug: skill.slug },
    });
    setBusySlug(null);

    if (result._tag === "Success") {
      setExportPreview({
        slug: result.value.slug,
        markdown: result.value.markdown,
      });
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to export SKILL.md.`),
    );
  };

  const handleCopyExportedMarkdown = async () => {
    if (!exportPreview) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(exportPreview.markdown).catch(() => undefined);
      setExportCopied(true);
    }
  };

  const handleDownloadExportedMarkdown = () => {
    if (!exportPreview) return;
    const blob = new Blob([exportPreview.markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${exportPreview.slug}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportMarkdown = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = importMarkdown.trim();
    if (!canImportSkill || importing || trimmed.length === 0) return;

    setImporting(true);
    setPanelError(null);
    setPanelNotice(null);

    const trimmedProjectKey = importProjectKey.trim().slice(0, MAX_SKILL_PROJECT_KEY_LENGTH);
    const result = await runImportMarkdown({
      environmentId,
      input: {
        markdown: trimmed.slice(0, MAX_IMPORT_MARKDOWN_LENGTH),
        scope: importScope,
        ...(importScope === "project" && trimmedProjectKey.length > 0
          ? { projectKey: trimmedProjectKey }
          : {}),
        enabled: importEnabled,
      },
    });
    setImporting(false);

    if (result._tag === "Success") {
      const imported = result.value.skill;
      setSkills((prev) => {
        const exists = prev.some((candidate) => candidate.slug === imported.slug);
        return exists
          ? prev.map((candidate) => (candidate.slug === imported.slug ? imported : candidate))
          : [imported, ...prev];
      });
      setImportOpen(false);
      setImportMarkdown("");
      setImportProjectKey("");
      setPanelNotice(gt`Imported skill "${{ name: imported.name }}".`);
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to import SKILL.md.`),
    );
  };

  const handleSaveStyleProfile = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canUpdateStyle || styleBusy) return;

    setStyleBusy(true);
    setPanelError(null);
    setPanelNotice(null);

    const result = await runUpdateStyleProfile({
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
    setStyleBusy(false);

    if (result._tag === "Success") {
      applyStyleProfileToState(result.value.profile);
      setPanelNotice(gt`Saved user style profile.`);
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to save user style profile.`),
    );
  };

  const handleResetStyleProfile = async () => {
    if (!canClearStyle || styleBusy) return;
    setStyleBusy(true);
    setPanelError(null);
    setPanelNotice(null);

    const result = await runClearStyleProfile({ environmentId, input: {} });
    setStyleBusy(false);

    if (result._tag === "Success") {
      applyStyleProfileToState(result.value.profile);
      setPanelNotice(gt`Reset user style profile to defaults.`);
      return;
    }

    setPanelError(
      extractCommandError(
        squashAtomCommandFailure(result),
        gt`Failed to reset user style profile.`,
      ),
    );
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredSkills =
    normalizedQuery.length === 0
      ? skills
      : skills.filter((skill) => {
          if (skill.name.toLowerCase().includes(normalizedQuery)) return true;
          if (skill.slug.toLowerCase().includes(normalizedQuery)) return true;
          if (skill.description.toLowerCase().includes(normalizedQuery)) return true;
          return skill.triggers.some((trigger) => trigger.toLowerCase().includes(normalizedQuery));
        });

  const editorScopeOption =
    SCOPE_OPTIONS.find((option) => option.value === (editorDraft?.scope ?? "global")) ??
    SCOPE_OPTIONS[0]!;
  const importScopeOption =
    SCOPE_OPTIONS.find((option) => option.value === importScope) ?? SCOPE_OPTIONS[0]!;

  return (
    <div className="space-y-8">
      {/* Skills Library Header & Toolbar */}
      <section
        aria-labelledby={`${sectionId}-skills-heading`}
        className="space-y-4 rounded-2xl border border-border/70 bg-card/70 p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <FileCode2Icon className="size-4 text-muted-foreground" aria-hidden />
              <h2
                id={`${sectionId}-skills-heading`}
                className="text-base font-semibold text-foreground"
              >
                <T>SkillForge Library</T>
              </h2>
              <Badge variant="outline" size="sm">
                {skills.length}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                Create, import, and manage reusable SKILL.md workflows and triggers across Orbis
                sessions.
              </T>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="ghost"
              disabled={loading || (!canListSkills && !canGetStyle)}
              onClick={() => void loadLibraryData()}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden />
              {loading ? <T>Refreshing…</T> : <T>Refresh</T>}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canImportSkill}
              onClick={() => setImportOpen(true)}
            >
              <UploadIcon className="size-3.5" aria-hidden />
              <T>Import SKILL.md</T>
            </Button>
            <Button
              size="xs"
              variant="default"
              disabled={!canUpsertSkill}
              onClick={() => setEditorDraft(createBlankSkillDraft())}
            >
              <PlusIcon className="size-3.5" aria-hidden />
              <T>New Skill</T>
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-60 flex-1">
            <SearchIcon
              className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              id={`${sectionId}-search`}
              size="sm"
              aria-label={gt`Search skills`}
              placeholder={gt`Search by skill name, slug, description, or trigger...`}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          {searchQuery.trim().length > 0 ? (
            <Button size="xs" variant="ghost-muted" onClick={() => setSearchQuery("")}>
              <T>Clear search</T>
            </Button>
          ) : null}
        </div>
      </section>

      {panelError ? (
        <Alert variant="error" size="compact">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>
            <T>SkillForge error</T>
          </AlertTitle>
          <AlertDescription>{panelError}</AlertDescription>
        </Alert>
      ) : null}

      {panelNotice ? (
        <Alert variant="info" size="compact">
          <AlertDescription>{panelNotice}</AlertDescription>
          <AlertAction>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Dismiss notice`}
              onClick={() => setPanelNotice(null)}
            >
              <XIcon aria-hidden />
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {/* Live Markdown Editor */}
      {editorDraft !== null ? (
        <section
          aria-labelledby={`${sectionId}-editor-heading`}
          className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
            <div className="flex items-center gap-2">
              <FileCode2Icon className="size-4 text-muted-foreground" aria-hidden />
              <h3
                id={`${sectionId}-editor-heading`}
                className="text-sm font-semibold text-foreground"
              >
                {editorDraft.slug ? (
                  <T>
                    Edit Skill: <Var>{editorDraft.slug}</Var>
                  </T>
                ) : (
                  <T>New Skill</T>
                )}
              </h3>
            </div>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Close editor`}
              onClick={() => setEditorDraft(null)}
            >
              <XIcon className="size-3.5" aria-hidden />
            </Button>
          </div>

          <form onSubmit={(event) => void handleSaveSkill(event)} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${sectionId}-edit-name`}>
                  <T>Name</T>
                </Label>
                <Input
                  id={`${sectionId}-edit-name`}
                  size="sm"
                  maxLength={MAX_SKILL_NAME_LENGTH}
                  disabled={!canUpsertSkill || savingSkill}
                  placeholder={gt`e.g. PR Security Checklist`}
                  value={editorDraft.name}
                  onChange={(event) =>
                    setEditorDraft((prev) => (prev ? { ...prev, name: event.target.value } : prev))
                  }
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${sectionId}-edit-triggers`}>
                  <T>Triggers (comma-separated)</T>
                </Label>
                <Input
                  id={`${sectionId}-edit-triggers`}
                  size="sm"
                  maxLength={1000}
                  disabled={!canUpsertSkill || savingSkill}
                  placeholder={gt`e.g. security review, audit pr, check auth`}
                  value={editorDraft.triggersText}
                  onChange={(event) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, triggersText: event.target.value } : prev,
                    )
                  }
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-edit-description`}>
                <T>Description</T>
              </Label>
              <Input
                id={`${sectionId}-edit-description`}
                size="sm"
                maxLength={MAX_SKILL_DESCRIPTION_LENGTH}
                disabled={!canUpsertSkill || savingSkill}
                placeholder={gt`Short summary describing when Orbis should apply this skill.`}
                value={editorDraft.description}
                onChange={(event) =>
                  setEditorDraft((prev) =>
                    prev ? { ...prev, description: event.target.value } : prev,
                  )
                }
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${sectionId}-edit-scope`}>
                  <T>Scope</T>
                </Label>
                <Select
                  value={editorDraft.scope}
                  disabled={!canUpsertSkill || savingSkill}
                  onValueChange={(next) => {
                    if (isSkillForgeScope(next)) {
                      setEditorDraft((prev) => (prev ? { ...prev, scope: next } : prev));
                    }
                  }}
                >
                  <SelectTrigger
                    id={`${sectionId}-edit-scope`}
                    size="sm"
                    aria-label={gt`Skill scope`}
                    disabled={!canUpsertSkill || savingSkill}
                  >
                    <SelectValue>{m(editorScopeOption.label)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    {SCOPE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {m(option.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              {editorDraft.scope === "project" ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${sectionId}-edit-project-key`}>
                    <T>Project key (optional)</T>
                  </Label>
                  <Input
                    id={`${sectionId}-edit-project-key`}
                    size="sm"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={MAX_SKILL_PROJECT_KEY_LENGTH}
                    disabled={!canUpsertSkill || savingSkill}
                    placeholder={gt`e.g. /Users/me/repo`}
                    value={editorDraft.projectKey}
                    onChange={(event) =>
                      setEditorDraft((prev) =>
                        prev ? { ...prev, projectKey: event.target.value } : prev,
                      )
                    }
                  />
                </div>
              ) : null}

              <div className="flex items-end">
                <div className="flex w-full items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-1.5">
                  <Label htmlFor={`${sectionId}-edit-enabled`}>
                    <T>Enabled</T>
                  </Label>
                  <Switch
                    id={`${sectionId}-edit-enabled`}
                    checked={editorDraft.enabled}
                    disabled={!canUpsertSkill || savingSkill}
                    aria-label={gt`Enable skill`}
                    onCheckedChange={(checked) =>
                      setEditorDraft((prev) =>
                        prev ? { ...prev, enabled: Boolean(checked) } : prev,
                      )
                    }
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`${sectionId}-edit-markdown`}>
                  <T>SKILL.md Body</T>
                </Label>
                <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                  {gt`${{ count: editorDraft.bodyMarkdown.length }} chars`}
                </span>
              </div>
              <Textarea
                id={`${sectionId}-edit-markdown`}
                rows={10}
                maxLength={MAX_SKILL_BODY_LENGTH}
                disabled={!canUpsertSkill || savingSkill}
                placeholder={gt`Write Markdown instructions for this skill...`}
                value={editorDraft.bodyMarkdown}
                onChange={(event) =>
                  setEditorDraft((prev) =>
                    prev ? { ...prev, bodyMarkdown: event.target.value } : prev,
                  )
                }
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={savingSkill}
                onClick={() => setEditorDraft(null)}
              >
                <T>Cancel</T>
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!canUpsertSkill || savingSkill || editorDraft.name.trim().length === 0}
              >
                <SaveIcon className="size-3.5" aria-hidden />
                {savingSkill ? <T>Saving…</T> : <T>Save Skill</T>}
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Skills Grid */}
      <section aria-labelledby={`${sectionId}-list-heading`} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={`${sectionId}-list-heading`} className="text-sm font-semibold text-foreground">
            <T>Installed Skills</T>
          </h3>
          <span className="text-2xs text-muted-foreground">
            {gt`${plural(
              { count: filteredSkills.length },
              {
                one: part`${{ count: filteredSkills.length }} skill`,
                other: part`${{ count: filteredSkills.length }} skills`,
              },
            )}`}
          </span>
        </div>

        {!canListSkills ? (
          <p className="rounded-xl border border-dashed border-border/70 px-4 py-6 text-center text-xs text-muted-foreground">
            <T>Read permission is required to view SkillForge skills.</T>
          </p>
        ) : filteredSkills.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/70 px-4 py-8 text-center">
            <p className="text-xs text-muted-foreground">
              {loading ? (
                <T>Loading SkillForge skills…</T>
              ) : searchQuery.trim().length > 0 ? (
                <T>No skills match your search query.</T>
              ) : (
                <T>No skills yet. Create one or import an agentskills.io SKILL.md file.</T>
              )}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredSkills.map((skill) => {
              const isBusy = busySlug === skill.slug;
              return (
                <article
                  key={skill.slug}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-card/60 p-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <h4 className="truncate text-sm font-semibold text-foreground">
                          {skill.name}
                        </h4>
                        <p className="truncate font-mono text-2xs text-muted-foreground">
                          {skill.slug}
                        </p>
                      </div>
                      <Switch
                        checked={skill.enabled}
                        disabled={!canSetEnabled || isBusy}
                        aria-label={gt`Toggle ${{ name: skill.name }}`}
                        onCheckedChange={(checked) =>
                          void handleToggleEnabled(skill, Boolean(checked))
                        }
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" size="sm">
                        {skill.scope === "global" ? <T>Global</T> : <T>Project</T>}
                      </Badge>
                      <Badge variant={sourceBadgeVariant(skill.source)} size="sm">
                        {m(SOURCE_LABELS[skill.source])}
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {gt`v${{ version: skill.version }}`}
                      </Badge>
                      <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                        {gt`${plural(
                          { count: skill.usageCount },
                          {
                            one: part`${{ count: skill.usageCount }} use`,
                            other: part`${{ count: skill.usageCount }} uses`,
                          },
                        )}`}
                      </span>
                    </div>

                    <p className="line-clamp-1 text-xs text-muted-foreground">
                      {skill.description || gt`No description provided.`}
                    </p>

                    {skill.triggers.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {skill.triggers.slice(0, 4).map((trigger) => (
                          <Badge key={trigger} variant="secondary" size="sm">
                            {trigger}
                          </Badge>
                        ))}
                        {skill.triggers.length > 4 ? (
                          <Badge variant="outline" size="sm">
                            {gt`+${{ count: skill.triggers.length - 4 }}`}
                          </Badge>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                    <span className="font-mono text-2xs text-muted-foreground">
                      {formatDateTimeTimestamp(skill.updatedAt, timestampFormat)}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canUpsertSkill || isBusy}
                        onClick={() => setEditorDraft(draftFromSkill(skill))}
                      >
                        <Edit3Icon className="size-3" aria-hidden />
                        <T>Edit</T>
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canExportSkill || isBusy}
                        onClick={() => void handleExportSkill(skill)}
                      >
                        <DownloadIcon className="size-3" aria-hidden />
                        <T>Export SKILL.md</T>
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={!canDeleteSkill || isBusy}
                        aria-label={gt`Delete ${{ name: skill.name }}`}
                        onClick={() => void handleDeleteSkill(skill)}
                      >
                        <Trash2Icon className="size-3" aria-hidden />
                        <T>Delete</T>
                      </Button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* User Style Profile Card */}
      <section
        aria-labelledby={`${sectionId}-style-heading`}
        className="space-y-4 rounded-2xl border border-border/70 bg-card/70 p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <UserIcon className="size-4 text-muted-foreground" aria-hidden />
              <h3
                id={`${sectionId}-style-heading`}
                className="text-sm font-semibold text-foreground"
              >
                <T>User Style Profile</T>
              </h3>
              {styleProfile.updatedAt ? (
                <Badge variant="outline" size="sm">
                  {formatDateTimeTimestamp(styleProfile.updatedAt, timestampFormat)}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                Personal preferences injected into Orbis replies, draft communications, and coding
                skills.
              </T>
            </p>
          </div>
        </div>

        {!canGetStyle ? (
          <p className="text-xs text-muted-foreground">
            <T>Read permission is required to view the user style profile.</T>
          </p>
        ) : (
          <form onSubmit={(event) => void handleSaveStyleProfile(event)} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${sectionId}-style-language`}>
                  <T>Preferred language</T>
                </Label>
                <Input
                  id={`${sectionId}-style-language`}
                  size="sm"
                  maxLength={MAX_STYLE_LANGUAGE_LENGTH}
                  disabled={!canUpdateStyle || styleBusy}
                  placeholder={gt`e.g. auto, en, id`}
                  value={preferredLanguageDraft}
                  onChange={(event) => setPreferredLanguageDraft(event.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${sectionId}-style-tone`}>
                  <T>Reply tone</T>
                </Label>
                <Input
                  id={`${sectionId}-style-tone`}
                  size="sm"
                  maxLength={MAX_STYLE_TONE_LENGTH}
                  disabled={!canUpdateStyle || styleBusy}
                  placeholder={gt`e.g. concise, direct, warm`}
                  value={replyToneDraft}
                  onChange={(event) => setReplyToneDraft(event.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-style-coding`}>
                <T>Coding preferences (comma-separated)</T>
              </Label>
              <Input
                id={`${sectionId}-style-coding`}
                size="sm"
                maxLength={1000}
                disabled={!canUpdateStyle || styleBusy}
                placeholder={gt`e.g. strict TypeScript, no any, small functions`}
                value={codingPreferencesDraft}
                onChange={(event) => setCodingPreferencesDraft(event.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-style-hours`}>
                <T>Work hours note</T>
              </Label>
              <Textarea
                id={`${sectionId}-style-hours`}
                rows={2}
                maxLength={MAX_STYLE_WORK_HOURS_LENGTH}
                disabled={!canUpdateStyle || styleBusy}
                placeholder={gt`e.g. Mon-Fri 09:00-18:00; hold non-urgent notifications after hours`}
                value={workHoursNoteDraft}
                onChange={(event) => setWorkHoursNoteDraft(event.target.value)}
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canClearStyle || styleBusy}
                onClick={() => void handleResetStyleProfile()}
              >
                <RotateCcwIcon className="size-3.5" aria-hidden />
                <T>Reset</T>
              </Button>
              <Button type="submit" size="sm" disabled={!canUpdateStyle || styleBusy}>
                <SaveIcon className="size-3.5" aria-hidden />
                {styleBusy ? <T>Saving…</T> : <T>Save Profile</T>}
              </Button>
            </div>
          </form>
        )}
      </section>

      {/* Import SKILL.md Modal */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Import SKILL.md</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Paste an agentskills.io SKILL.md document with YAML frontmatter to add it to
                SkillForge.
              </T>
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void handleImportMarkdown(event)}>
            <DialogPanel>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${sectionId}-import-scope`}>
                    <T>Scope</T>
                  </Label>
                  <Select
                    value={importScope}
                    disabled={!canImportSkill || importing}
                    onValueChange={(next) => {
                      if (isSkillForgeScope(next)) {
                        setImportScope(next);
                      }
                    }}
                  >
                    <SelectTrigger
                      id={`${sectionId}-import-scope`}
                      size="sm"
                      aria-label={gt`Import skill scope`}
                      disabled={!canImportSkill || importing}
                    >
                      <SelectValue>{m(importScopeOption.label)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      {SCOPE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {m(option.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex items-end">
                  <div className="flex w-full items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-1.5">
                    <Label htmlFor={`${sectionId}-import-enabled`}>
                      <T>Enabled</T>
                    </Label>
                    <Switch
                      id={`${sectionId}-import-enabled`}
                      checked={importEnabled}
                      disabled={!canImportSkill || importing}
                      aria-label={gt`Enable imported skill`}
                      onCheckedChange={(checked) => setImportEnabled(Boolean(checked))}
                    />
                  </div>
                </div>
              </div>

              {importScope === "project" ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${sectionId}-import-project-key`}>
                    <T>Project key (optional)</T>
                  </Label>
                  <Input
                    id={`${sectionId}-import-project-key`}
                    size="sm"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={MAX_SKILL_PROJECT_KEY_LENGTH}
                    disabled={!canImportSkill || importing}
                    placeholder={gt`e.g. /Users/me/repo`}
                    value={importProjectKey}
                    onChange={(event) => setImportProjectKey(event.target.value)}
                  />
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor={`${sectionId}-import-markdown`}>
                  <T>SKILL.md contents</T>
                </Label>
                <Textarea
                  id={`${sectionId}-import-markdown`}
                  rows={10}
                  maxLength={MAX_IMPORT_MARKDOWN_LENGTH}
                  disabled={!canImportSkill || importing}
                  placeholder={gt`---\nname: my-skill\ndescription: Short description\n---\n\n# Instructions\n`}
                  value={importMarkdown}
                  onChange={(event) => setImportMarkdown(event.target.value)}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" size="sm" />}>
                <T>Cancel</T>
              </DialogClose>
              <Button
                type="submit"
                size="sm"
                disabled={!canImportSkill || importing || importMarkdown.trim().length === 0}
              >
                <UploadIcon className="size-3.5" aria-hidden />
                {importing ? <T>Importing…</T> : <T>Import</T>}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      {/* Export SKILL.md Modal */}
      <Dialog
        open={exportPreview !== null}
        onOpenChange={(open) => {
          if (!open) {
            setExportPreview(null);
            setExportCopied(false);
          }
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Export SKILL.md</T>
            </DialogTitle>
            <DialogDescription>
              {exportPreview ? (
                <T>
                  Copy or download <Var>{`${exportPreview.slug}.md`}</Var> in agentskills.io format.
                </T>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Textarea
              rows={12}
              readOnly
              aria-label={gt`Exported SKILL.md`}
              value={exportPreview?.markdown ?? ""}
            />
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleCopyExportedMarkdown()}
            >
              {exportCopied ? (
                <>
                  <CheckIcon className="size-3.5" aria-hidden />
                  <T>Copied</T>
                </>
              ) : (
                <>
                  <CopyIcon className="size-3.5" aria-hidden />
                  <T>Copy</T>
                </>
              )}
            </Button>
            <Button type="button" size="sm" onClick={handleDownloadExportedMarkdown}>
              <DownloadIcon className="size-3.5" aria-hidden />
              <T>Download .md</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
