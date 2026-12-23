import {
  DEFAULT_PROJECT_MEMORY,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { BookOpenIcon, FeatherIcon, FolderIcon, MicIcon, MonitorIcon } from "lucide-react";

import { isTauri } from "~/env";
import { useMergedSettings } from "~/hooks/useSettings";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { primaryServerSettingsAtom, serverEnvironment } from "~/state/server";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";

type TauriTraySleepMode = "pause" | "unload-webview" | "auto-unload";

interface TauriPowerBridge {
  readonly getPowerSettings?: () => Promise<unknown>;
  readonly setCloseToTray?: (enabled: boolean) => Promise<unknown>;
  readonly setTraySleepMode?: (mode: TauriTraySleepMode) => Promise<unknown>;
}

function getOnboardingTauriPowerBridge(): TauriPowerBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { readonly __ORBIS_TAURI_POWER__?: Partial<TauriPowerBridge> })
    .__ORBIS_TAURI_POWER__;
}

function hasDesktopVoiceOnboardingBridge(): boolean {
  if (typeof window === "undefined") return false;
  return isTauri || typeof window.desktopBridge?.getVoiceSettings === "function";
}

export interface CapabilitiesSelection {
  readonly alwaysOnVoice: boolean;
  readonly stayLightInBackground: boolean;
  readonly saveNotesToObsidian: boolean;
  readonly obsidianVaultPath: string;
  readonly allowOsControl: boolean;
}

export function createDefaultCapabilities(
  serverSettings: ServerSettings | null,
): CapabilitiesSelection {
  const hasPowerBridge = typeof getOnboardingTauriPowerBridge()?.getPowerSettings === "function";
  const isDesktopVoice = hasDesktopVoiceOnboardingBridge();
  const existingVaultPath = serverSettings?.projectMemory.obsidianVaultPath ?? "";
  const hasObsidianVault = existingVaultPath.trim().length > 0;
  return {
    alwaysOnVoice: serverSettings?.orbisVoice.alwaysOnWakeWord ?? isDesktopVoice,
    stayLightInBackground: hasPowerBridge,
    saveNotesToObsidian: hasObsidianVault,
    obsidianVaultPath: existingVaultPath,
    // Desktop control always starts strictly unchecked so users opt in deliberately.
    allowOsControl: false,
  };
}

export async function applyCapabilitiesSelection(input: {
  readonly selection: CapabilitiesSelection;
  readonly currentSettings: ServerSettings;
  readonly updateSettings: (patch: ServerSettingsPatch) => void;
}): Promise<void> {
  const { selection, currentSettings, updateSettings } = input;
  const trimmedVaultPath = selection.obsidianVaultPath.trim();
  const hadProjectMemory =
    currentSettings.projectMemory.enabled ||
    currentSettings.projectMemory.obsidianVaultPath.trim().length > 0;

  const patch: ServerSettingsPatch = {
    orbisVoice: {
      ...currentSettings.orbisVoice,
      enabled: true,
      alwaysOnWakeWord: selection.alwaysOnVoice,
    },
    osControl: {
      ...currentSettings.osControl,
      enabled: selection.allowOsControl,
    },
    ...(selection.saveNotesToObsidian
      ? {
          projectMemory: {
            ...DEFAULT_PROJECT_MEMORY,
            ...currentSettings.projectMemory,
            enabled: true,
            obsidianVaultPath: trimmedVaultPath,
          },
        }
      : hadProjectMemory
        ? {
            projectMemory: {
              ...DEFAULT_PROJECT_MEMORY,
              ...currentSettings.projectMemory,
              enabled: false,
            },
          }
        : {}),
  };

  updateSettings(patch);

  const powerBridge = getOnboardingTauriPowerBridge();
  if (typeof powerBridge?.getPowerSettings === "function") {
    await Promise.all([
      powerBridge.setCloseToTray?.(selection.stayLightInBackground)?.catch(() => undefined),
      powerBridge
        .setTraySleepMode?.(selection.stayLightInBackground ? "auto-unload" : "pause")
        ?.catch(() => undefined),
    ]);
  }

  if (window.desktopBridge?.setVoiceSettings) {
    await window.desktopBridge
      .setVoiceSettings({ mode: selection.alwaysOnVoice ? "wake-word" : "ptt" })
      .catch(() => undefined);
  }
}

export function useOnboardingServerSettings(environmentId: EnvironmentId): ServerSettings {
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const primarySettings = useAtomValue(primaryServerSettingsAtom);
  return useMergedSettings(
    serverSettings ?? primarySettings ?? DEFAULT_SERVER_SETTINGS,
    (settings) => settings,
  );
}

interface CapabilityCardProps {
  readonly id: string;
  readonly icon: React.ReactNode;
  readonly title: React.ReactNode;
  readonly description: React.ReactNode;
  readonly badge?: React.ReactNode;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly children?: React.ReactNode;
}

function CapabilityCard({
  id,
  icon,
  title,
  description,
  badge,
  checked,
  disabled = false,
  onCheckedChange,
  children,
}: CapabilityCardProps) {
  return (
    <div
      className={cn(
        "rounded-xl border transition-colors",
        checked
          ? "border-primary/40 bg-primary/[0.04]"
          : "border-border/60 bg-card/40 hover:bg-muted/30",
        disabled && "opacity-75 hover:bg-card/40",
      )}
    >
      <label
        htmlFor={id}
        className={cn(
          "flex items-start gap-3.5 p-4",
          disabled ? "cursor-default" : "cursor-pointer",
        )}
      >
        <Checkbox
          id={id}
          className="mt-0.5 shrink-0"
          checked={checked}
          disabled={disabled}
          onCheckedChange={(value) => onCheckedChange(value === true)}
        />
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-foreground/80">
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">{title}</span>
            {badge}
          </span>
          <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
            {description}
          </span>
        </span>
      </label>
      {children ? <div className="border-t border-border/50 px-4 py-3">{children}</div> : null}
    </div>
  );
}

export function WelcomeStepCapabilities({
  environmentId,
  selection,
  onChange,
  disabled = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly selection: CapabilitiesSelection;
  readonly onChange: (next: CapabilitiesSelection) => void;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const hasPowerBridge = typeof getOnboardingTauriPowerBridge()?.getPowerSettings === "function";
  const hasDesktopFolderPicker =
    typeof window !== "undefined" && typeof window.desktopBridge?.pickFolder === "function";

  const handlePickObsidianFolder = async () => {
    const picked = await readLocalApi()?.dialogs.pickFolder({
      initialPath: selection.obsidianVaultPath.trim() || null,
      targetEnvironmentId: environmentId,
    });
    if (picked) {
      onChange({
        ...selection,
        saveNotesToObsidian: true,
        obsidianVaultPath: picked,
      });
    }
  };

  return (
    <div className="space-y-3">
      <CapabilityCard
        id="welcome-cap-voice"
        icon={<MicIcon className="size-4" aria-hidden />}
        title={<T>Talk to “Orbis” anytime</T>}
        description={
          <T>
            Say &apos;Orbis&apos; anytime to take notes, check your schedule, or run agent tasks.
          </T>
        }
        badge={
          hasDesktopVoiceOnboardingBridge() ? (
            <Badge variant="secondary" size="sm">
              <T>Recommended</T>
            </Badge>
          ) : null
        }
        checked={selection.alwaysOnVoice}
        disabled={disabled}
        onCheckedChange={(checked) => onChange({ ...selection, alwaysOnVoice: checked })}
      />

      <CapabilityCard
        id="welcome-cap-lightweight"
        icon={<FeatherIcon className="size-4" aria-hidden />}
        title={<T>Stay light in the background</T>}
        description={<T>Keep Orbis running quietly in the menu bar with minimal RAM.</T>}
        badge={
          !hasPowerBridge ? (
            <Badge variant="outline" size="sm">
              <T>Desktop app</T>
            </Badge>
          ) : null
        }
        checked={hasPowerBridge && selection.stayLightInBackground}
        disabled={disabled || !hasPowerBridge}
        onCheckedChange={(checked) => onChange({ ...selection, stayLightInBackground: checked })}
      />

      <CapabilityCard
        id="welcome-cap-obsidian"
        icon={<BookOpenIcon className="size-4" aria-hidden />}
        title={<T>Save notes &amp; finances to Obsidian</T>}
        description={
          <T>Automatically organize expenses, schedules, and ideas into your Obsidian vault.</T>
        }
        checked={selection.saveNotesToObsidian}
        disabled={disabled}
        onCheckedChange={(checked) => onChange({ ...selection, saveNotesToObsidian: checked })}
      >
        {selection.saveNotesToObsidian ? (
          <div className="flex flex-col gap-2 pl-11 sm:flex-row sm:items-center">
            <Input
              size="sm"
              className="min-w-0 flex-1"
              aria-label={gt`Obsidian vault folder`}
              placeholder={gt`/Users/you/Documents/Obsidian Vault`}
              value={selection.obsidianVaultPath}
              disabled={disabled}
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) =>
                onChange({ ...selection, obsidianVaultPath: event.target.value })
              }
            />
            {hasDesktopFolderPicker ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void handlePickObsidianFolder()}
              >
                <FolderIcon aria-hidden />
                <T>Choose folder</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </CapabilityCard>

      <CapabilityCard
        id="welcome-cap-os-control"
        icon={<MonitorIcon className="size-4" aria-hidden />}
        title={<T>Allow desktop app control (Optional)</T>}
        description={
          <T>
            Let Orbis open apps or browse the web for you. Password managers and banking apps stay
            blocked.
          </T>
        }
        checked={selection.allowOsControl}
        disabled={disabled}
        onCheckedChange={(checked) => onChange({ ...selection, allowOsControl: checked })}
      />
    </div>
  );
}
