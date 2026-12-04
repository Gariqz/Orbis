import type { ChangeEvent, CSSProperties } from "react";
import { useRef, useState, useSyncExternalStore } from "react";
import { ImagePlusIcon, Trash2Icon } from "lucide-react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import {
  DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
  DEFAULT_UNIFIED_SETTINGS,
  type ChatWidth,
  type HtmlPreviewWidth,
  type EffortDisplay,
  type EnvironmentIdentificationMode,
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MAX_MACOS_BACKDROP_BLUR,
  MAX_MACOS_BACKDROP_OPACITY,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
  MIN_MACOS_BACKDROP_BLUR,
  MIN_MACOS_BACKDROP_OPACITY,
  MIN_PANEL_ANIMATION_DURATION_MS,
  type MacosBackdropStyle,
  type TaskCompanionStyle,
} from "@t3tools/contracts/settings";
import {
  resolveSidebarStageBackdropVariant,
  type SidebarStageBackdropVariant,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  processCustomBackdropImageFile,
  readCustomBackdropImage,
  subscribeCustomBackdropImage,
  writeCustomBackdropImage,
} from "../../lib/customBackdropImage";
import { ThemeLibrary } from "./ThemeSettings";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { AdvancedSettings } from "./AdvancedSettings";
import { PanelAnimationsPreview } from "./PanelAnimationsPreview";
import { TypographySection } from "./TypographySettings";
import { ThreadDetailsItemsRow } from "./ThreadDetailsItemsRow";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";

const ENVIRONMENT_IDENTIFICATION_LABELS: Record<EnvironmentIdentificationMode, string> = {
  artwork: msg("Artwork"),
  "nightly-artwork": msg("Nightly artwork"),
  "dev-artwork": msg("Dev artwork"),
  pill: msg("Version pill"),
  none: msg("None"),
};

// The default "artwork" follows the running channel, so it is labeled as that channel's art,
// or as "None" on Latest. The other channel's art is offered as a fixed choice.
function environmentIdentificationOptions(
  stageVariant: SidebarStageBackdropVariant | null,
): ReadonlyArray<readonly [EnvironmentIdentificationMode, string]> {
  if (stageVariant === "dev") {
    return [
      ["artwork", msg("Dev artwork")],
      ["nightly-artwork", msg("Nightly artwork")],
      ["pill", msg("Version pill")],
      ["none", msg("None")],
    ];
  }
  if (stageVariant === "nightly") {
    return [
      ["artwork", msg("Nightly artwork")],
      ["dev-artwork", msg("Dev artwork")],
      ["pill", msg("Version pill")],
      ["none", msg("None")],
    ];
  }
  return [
    ["artwork", msg("None")],
    ["nightly-artwork", msg("Nightly artwork")],
    ["dev-artwork", msg("Dev artwork")],
  ];
}

const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {
  comfortable: msg("Comfortable"),
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

const HTML_PREVIEW_WIDTH_LABELS: Record<HtmlPreviewWidth, string | Msg> = {
  chat: msg({ context: "HTML preview width" })`Match chat`,
  wide: CHAT_WIDTH_LABELS.wide,
  full: CHAT_WIDTH_LABELS.full,
};

const EFFORT_DISPLAY_LABELS: Record<EffortDisplay, string | Msg> = {
  label: msg({ context: "show effort as a word" })`Word`,
  bars: msg({ context: "show effort as bars" })`Bars`,
};

const MACOS_BACKDROP_STYLE_LABELS: Record<MacosBackdropStyle, string | Msg> = {
  off: msg({ context: "window backdrop style" })`Off`,
  "macos-glass": msg({ context: "window backdrop style" })`macOS Glass`,
  "macos-hud": msg({ context: "window backdrop style" })`macOS HUD`,
  ambient: msg({ context: "window backdrop style" })`Ambient gradient`,
  "custom-image": msg({ context: "window backdrop style" })`Custom image`,
};

const TASK_COMPANION_STYLE_LABELS: Record<TaskCompanionStyle, string | Msg> = {
  "pixel-cat": msg({ context: "working task companion avatar" })`Pixel Cat`,
  "pixel-bot": msg({ context: "working task companion avatar" })`Pixel Bot`,
  "spark-orb": msg({ context: "working task companion avatar" })`Spark Orb`,
  minimal: msg({ context: "working task companion avatar" })`Minimal`,
  off: msg({ context: "working task companion avatar" })`Off`,
};

export function AppearanceSettingsPanel() {
  const searchableSetting = useSearchableSetting();
  const {
    appearanceMode,
    refreshTheme,
    resolvedTheme,
    setAppearanceMode,
    setTheme,
    setThemeHalf,
    theme,
    themeHalves,
  } = useTheme();
  const gt = useGT();
  const m = useMessages();
  const customThemes = useCustomThemes();
  const [isImportThemeOpen, setIsImportThemeOpen] = useState(false);
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const environmentStageLabel = useEnvironmentStageLabel();
  const environmentStageVariant = resolveSidebarStageBackdropVariant(environmentStageLabel);
  const environmentIdentificationOptionList =
    environmentIdentificationOptions(environmentStageVariant);
  const environmentIdentificationLabel = m(
    environmentIdentificationOptionList.find(
      ([value]) => value === settings.environmentIdentificationMode,
    )?.[1] ?? ENVIRONMENT_IDENTIFICATION_LABELS[settings.environmentIdentificationMode],
  );
  const effectiveEnvironmentIdentificationMode = useEnvironmentIdentificationMode();
  const themeHidesEnvironmentArtwork =
    effectiveEnvironmentIdentificationMode === "pill" &&
    resolveSidebarStageBackdropVariant(
      environmentStageLabel,
      settings.environmentIdentificationMode,
    ) !== null;
  const environmentIdentificationDescription = themeHidesEnvironmentArtwork
    ? environmentStageVariant
      ? gt`Only built-in themes show artwork, so this theme shows the version pill.`
      : gt`Only built-in themes show artwork.`
    : environmentStageVariant
      ? gt`Choose how Dev and Nightly environments are identified.`
      : gt`Show Dev or Nightly artwork in the sidebar header.`;
  const glassOpacityRatio =
    (settings.glassOpacity - MIN_GLASS_OPACITY) / (MAX_GLASS_OPACITY - MIN_GLASS_OPACITY);
  const glassOpacitySliderStyle = {
    "--settings-slider-progress": `${glassOpacityRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - glassOpacityRatio}rem`,
  } as CSSProperties;
  const macosBackdropOpacityRatio =
    (settings.macosBackdropOpacity - MIN_MACOS_BACKDROP_OPACITY) /
    (MAX_MACOS_BACKDROP_OPACITY - MIN_MACOS_BACKDROP_OPACITY);
  const macosBackdropOpacitySliderStyle = {
    "--settings-slider-progress": `${macosBackdropOpacityRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - macosBackdropOpacityRatio}rem`,
  } as CSSProperties;
  const macosBackdropBlurRatio =
    (settings.macosBackdropBlur - MIN_MACOS_BACKDROP_BLUR) /
    (MAX_MACOS_BACKDROP_BLUR - MIN_MACOS_BACKDROP_BLUR);
  const macosBackdropBlurSliderStyle = {
    "--settings-slider-progress": `${macosBackdropBlurRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - macosBackdropBlurRatio}rem`,
  } as CSSProperties;
  const backdropFileInputRef = useRef<HTMLInputElement | null>(null);
  const customBackdropImage = useSyncExternalStore(
    subscribeCustomBackdropImage,
    readCustomBackdropImage,
    () => null,
  );
  const [backdropImportError, setBackdropImportError] = useState<string | null>(null);
  const handleBackdropImageChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setBackdropImportError(null);
    try {
      const dataUrl = await processCustomBackdropImageFile(file);
      writeCustomBackdropImage(dataUrl);
      if (settings.macosBackdropStyle !== "custom-image") {
        updateSettings({ macosBackdropStyle: "custom-image" });
      }
    } catch (error) {
      setBackdropImportError(
        error instanceof Error ? error.message : gt`Could not import background image.`,
      );
    }
  };
  const appearanceContrastRatio =
    (settings.appearanceContrast - MIN_APPEARANCE_CONTRAST) /
    (MAX_APPEARANCE_CONTRAST - MIN_APPEARANCE_CONTRAST);
  const appearanceContrastSliderStyle = {
    "--settings-slider-progress": `${appearanceContrastRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - appearanceContrastRatio}rem`,
  } as CSSProperties;
  const panelAnimationDurationRatio =
    (settings.panelAnimationDurationMs - MIN_PANEL_ANIMATION_DURATION_MS) /
    (MAX_PANEL_ANIMATION_DURATION_MS - MIN_PANEL_ANIMATION_DURATION_MS);
  const panelAnimationDurationSliderStyle = {
    "--settings-slider-progress": `${panelAnimationDurationRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - panelAnimationDurationRatio}rem`,
  } as CSSProperties;

  return (
    <SettingsPageContainer>
      <SettingsSection id="appearance" title={gt`Colors & themes`} variant="plain" hideTitle>
        <div id={searchableSetting("theme").id}>
          <ThemeLibrary
            appearanceMode={appearanceMode}
            customThemes={customThemes}
            initialAppearance={resolvedTheme}
            refreshTheme={refreshTheme}
            isImportOpen={isImportThemeOpen}
            setAppearanceMode={setAppearanceMode}
            setTheme={setTheme}
            setThemeHalf={setThemeHalf}
            theme={theme}
            themeHalves={themeHalves}
            onImportOpenChange={setIsImportThemeOpen}
          />
        </div>
      </SettingsSection>

      <SettingsSection id="appearance-interface" title={gt`Interface`}>
        <SettingsRow
          {...searchableSetting("setting-appearance-contrast")}
          description={gt`Adjust the contrast of colors and borders across the interface.`}
          resetAction={
            settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast ? (
              <SettingResetButton
                ariaLabel={gt`Reset contrast to default`}
                onClick={() =>
                  updateSettings({
                    appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="appearance-contrast"
              >
                {settings.appearanceContrast}%
              </output>
              <input
                aria-label={gt`Contrast`}
                className="settings-slider min-w-0 flex-1"
                id="appearance-contrast"
                max={MAX_APPEARANCE_CONTRAST}
                min={MIN_APPEARANCE_CONTRAST}
                onChange={(event) => {
                  const appearanceContrast = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(appearanceContrast) &&
                    appearanceContrast >= MIN_APPEARANCE_CONTRAST &&
                    appearanceContrast <= MAX_APPEARANCE_CONTRAST
                  ) {
                    updateSettings({ appearanceContrast });
                  }
                }}
                step={5}
                style={appearanceContrastSliderStyle}
                type="range"
                value={settings.appearanceContrast}
              />
            </div>
          }
        />

        <SettingsRow
          {...searchableSetting("setting-glass-opacity")}
          description={gt`Higher values make menus, dialogs, and the composer more solid.`}
          resetAction={
            settings.glassOpacity !== DEFAULT_UNIFIED_SETTINGS.glassOpacity ? (
              <SettingResetButton
                ariaLabel={gt`Reset glass opacity to default`}
                onClick={() =>
                  updateSettings({ glassOpacity: DEFAULT_UNIFIED_SETTINGS.glassOpacity })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="glass-opacity"
              >
                {settings.glassOpacity}%
              </output>
              <input
                aria-label={gt`Glass opacity`}
                className="settings-slider min-w-0 flex-1"
                id="glass-opacity"
                max={MAX_GLASS_OPACITY}
                min={MIN_GLASS_OPACITY}
                onChange={(event) => {
                  const glassOpacity = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(glassOpacity) &&
                    glassOpacity >= MIN_GLASS_OPACITY &&
                    glassOpacity <= MAX_GLASS_OPACITY
                  ) {
                    updateSettings({ glassOpacity });
                  }
                }}
                step={5}
                style={glassOpacitySliderStyle}
                type="range"
                value={settings.glassOpacity}
              />
            </div>
          }
        />

        <SettingsRow
          {...searchableSetting("setting-macos-backdrop")}
          description={gt`Blend the desktop wallpaper, an ambient gradient, or a custom frosted-glass image behind window surfaces.`}
          resetAction={
            settings.macosBackdropStyle !== DEFAULT_UNIFIED_SETTINGS.macosBackdropStyle ? (
              <SettingResetButton
                ariaLabel={gt`Reset window backdrop to default`}
                onClick={() =>
                  updateSettings({
                    macosBackdropStyle: DEFAULT_UNIFIED_SETTINGS.macosBackdropStyle,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-44">
              <Select
                value={settings.macosBackdropStyle}
                onValueChange={(value) => {
                  if (
                    value === "off" ||
                    value === "macos-glass" ||
                    value === "macos-hud" ||
                    value === "ambient" ||
                    value === "custom-image"
                  ) {
                    updateSettings({ macosBackdropStyle: value });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  aria-label={gt`Window backdrop`}
                >
                  <SelectValue>
                    {m(MACOS_BACKDROP_STYLE_LABELS[settings.macosBackdropStyle])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="macos-glass">
                    {m(MACOS_BACKDROP_STYLE_LABELS["macos-glass"])}
                  </SelectItem>
                  <SelectItem value="macos-hud">
                    {m(MACOS_BACKDROP_STYLE_LABELS["macos-hud"])}
                  </SelectItem>
                  <SelectItem value="ambient">{m(MACOS_BACKDROP_STYLE_LABELS.ambient)}</SelectItem>
                  <SelectItem value="custom-image">
                    {m(MACOS_BACKDROP_STYLE_LABELS["custom-image"])}
                  </SelectItem>
                  <SelectItem value="off">{m(MACOS_BACKDROP_STYLE_LABELS.off)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />

        {settings.macosBackdropStyle !== "off" ? (
          <SettingsRow
            {...searchableSetting("setting-macos-backdrop-opacity")}
            description={gt`Lower values let more wallpaper or ambient color bleed through the window.`}
            resetAction={
              settings.macosBackdropOpacity !== DEFAULT_UNIFIED_SETTINGS.macosBackdropOpacity ? (
                <SettingResetButton
                  ariaLabel={gt`Reset backdrop tint to default`}
                  onClick={() =>
                    updateSettings({
                      macosBackdropOpacity: DEFAULT_UNIFIED_SETTINGS.macosBackdropOpacity,
                    })
                  }
                />
              ) : null
            }
            control={
              <div className="flex w-full items-center gap-3 sm:w-52">
                <output
                  className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                  htmlFor="macos-backdrop-opacity"
                >
                  {settings.macosBackdropOpacity}%
                </output>
                <input
                  aria-label={gt`Backdrop tint`}
                  className="settings-slider min-w-0 flex-1"
                  id="macos-backdrop-opacity"
                  max={MAX_MACOS_BACKDROP_OPACITY}
                  min={MIN_MACOS_BACKDROP_OPACITY}
                  onChange={(event) => {
                    const macosBackdropOpacity = Number(event.currentTarget.value);
                    if (
                      Number.isInteger(macosBackdropOpacity) &&
                      macosBackdropOpacity >= MIN_MACOS_BACKDROP_OPACITY &&
                      macosBackdropOpacity <= MAX_MACOS_BACKDROP_OPACITY
                    ) {
                      updateSettings({ macosBackdropOpacity });
                    }
                  }}
                  step={1}
                  style={macosBackdropOpacitySliderStyle}
                  type="range"
                  value={settings.macosBackdropOpacity}
                />
              </div>
            }
          />
        ) : null}

        <SettingsRow
          {...searchableSetting("setting-macos-backdrop-image")}
          description={
            backdropImportError ? (
              <span className="text-destructive">{backdropImportError}</span>
            ) : (
              gt`Import any local picture to sit softly blurred behind the frosted glass window.`
            )
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={backdropFileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
                className="hidden"
                onChange={(event) => {
                  void handleBackdropImageChange(event);
                }}
              />
              {customBackdropImage ? (
                <>
                  <div
                    className="relative h-8 w-12 shrink-0 overflow-hidden rounded-md border border-border bg-muted"
                    aria-hidden="true"
                  >
                    <div
                      className="h-full w-full scale-110 bg-cover bg-center"
                      style={{
                        backgroundImage: `url("${customBackdropImage}")`,
                        filter: `blur(${Math.min(12, Math.round(settings.macosBackdropBlur / 2))}px)`,
                      }}
                    />
                    <div
                      className="pointer-events-none absolute inset-1 rounded-xs border border-border/70"
                      style={{
                        backgroundColor: `color-mix(in srgb, var(--background) ${Math.round(settings.macosBackdropOpacity * 0.55)}%, transparent)`,
                      }}
                    />
                  </div>
                  {settings.macosBackdropStyle !== "custom-image" ? (
                    <Button
                      size="xs"
                      variant="default"
                      onClick={() => updateSettings({ macosBackdropStyle: "custom-image" })}
                    >
                      {gt`Apply`}
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => backdropFileInputRef.current?.click()}
                  >
                    <ImagePlusIcon className="size-3.5" aria-hidden="true" />
                    {gt`Change`}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={gt`Remove background image`}
                    onClick={() => {
                      setBackdropImportError(null);
                      writeCustomBackdropImage(null);
                      if (settings.macosBackdropStyle === "custom-image") {
                        updateSettings({
                          macosBackdropStyle: DEFAULT_UNIFIED_SETTINGS.macosBackdropStyle,
                        });
                      }
                    }}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden="true" />
                    {gt`Remove`}
                  </Button>
                </>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => backdropFileInputRef.current?.click()}
                >
                  <ImagePlusIcon className="size-3.5" aria-hidden="true" />
                  {gt`Import image`}
                </Button>
              )}
            </div>
          }
        />

        {settings.macosBackdropStyle === "custom-image" || customBackdropImage !== null ? (
          <SettingsRow
            {...searchableSetting("setting-macos-backdrop-blur")}
            description={gt`Higher blur creates a softer frosted glass look over your background image.`}
            resetAction={
              settings.macosBackdropBlur !== DEFAULT_UNIFIED_SETTINGS.macosBackdropBlur ? (
                <SettingResetButton
                  ariaLabel={gt`Reset image blur to default`}
                  onClick={() =>
                    updateSettings({
                      macosBackdropBlur: DEFAULT_UNIFIED_SETTINGS.macosBackdropBlur,
                    })
                  }
                />
              ) : null
            }
            control={
              <div className="flex w-full items-center gap-3 sm:w-52">
                <output
                  className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                  htmlFor="macos-backdrop-blur"
                >
                  {settings.macosBackdropBlur}px
                </output>
                <input
                  aria-label={gt`Image blur`}
                  className="settings-slider min-w-0 flex-1"
                  id="macos-backdrop-blur"
                  max={MAX_MACOS_BACKDROP_BLUR}
                  min={MIN_MACOS_BACKDROP_BLUR}
                  onChange={(event) => {
                    const macosBackdropBlur = Number(event.currentTarget.value);
                    if (
                      Number.isInteger(macosBackdropBlur) &&
                      macosBackdropBlur >= MIN_MACOS_BACKDROP_BLUR &&
                      macosBackdropBlur <= MAX_MACOS_BACKDROP_BLUR
                    ) {
                      updateSettings({ macosBackdropBlur });
                    }
                  }}
                  step={2}
                  style={macosBackdropBlurSliderStyle}
                  type="range"
                  value={settings.macosBackdropBlur}
                />
              </div>
            }
          />
        ) : null}

        <SettingsRow
          {...searchableSetting("setting-task-companion")}
          description={gt`Show a zero-token animated companion and live task progress breakdown while agents work.`}
          resetAction={
            settings.taskCompanionStyle !== DEFAULT_UNIFIED_SETTINGS.taskCompanionStyle ? (
              <SettingResetButton
                ariaLabel={gt`Reset working companion to default`}
                onClick={() =>
                  updateSettings({
                    taskCompanionStyle: DEFAULT_UNIFIED_SETTINGS.taskCompanionStyle,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-44">
              <Select
                value={settings.taskCompanionStyle}
                onValueChange={(value) => {
                  if (
                    value === "pixel-cat" ||
                    value === "pixel-bot" ||
                    value === "spark-orb" ||
                    value === "minimal" ||
                    value === "off"
                  ) {
                    updateSettings({ taskCompanionStyle: value });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  aria-label={gt`Working companion`}
                >
                  <SelectValue>
                    {m(TASK_COMPANION_STYLE_LABELS[settings.taskCompanionStyle])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="pixel-cat">
                    {m(TASK_COMPANION_STYLE_LABELS["pixel-cat"])}
                  </SelectItem>
                  <SelectItem value="pixel-bot">
                    {m(TASK_COMPANION_STYLE_LABELS["pixel-bot"])}
                  </SelectItem>
                  <SelectItem value="spark-orb">
                    {m(TASK_COMPANION_STYLE_LABELS["spark-orb"])}
                  </SelectItem>
                  <SelectItem value="minimal">{m(TASK_COMPANION_STYLE_LABELS.minimal)}</SelectItem>
                  <SelectItem value="off">{m(TASK_COMPANION_STYLE_LABELS.off)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />

        <SettingsRow
          {...searchableSetting("chat-width")}
          description={gt`Set how wide messages and the composer can grow on large screens.`}
          resetAction={
            settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (
              <SettingResetButton
                ariaLabel={gt`Reset chat width to default`}
                onClick={() => updateSettings({ chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth })}
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.chatWidth}
                onValueChange={(value) => {
                  if (value === "comfortable" || value === "wide" || value === "full")
                    updateSettings({ chatWidth: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Chat width`}>
                  <SelectValue>{m(CHAT_WIDTH_LABELS[settings.chatWidth])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="comfortable">{gt`Comfortable (default)`}</SelectItem>
                  <SelectItem value="wide">{m(CHAT_WIDTH_LABELS.wide)}</SelectItem>
                  <SelectItem value="full">{m(CHAT_WIDTH_LABELS.full)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("html-preview-width")}
          description={gt`Let HTML previews in a chat grow wider than its messages, which stay centered.`}
          resetAction={
            settings.htmlPreviewWidth !== DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth ? (
              <SettingResetButton
                ariaLabel={gt`Reset HTML preview width to default`}
                onClick={() =>
                  updateSettings({ htmlPreviewWidth: DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.htmlPreviewWidth}
                onValueChange={(value) => {
                  if (value === "chat" || value === "wide" || value === "full")
                    updateSettings({ htmlPreviewWidth: value });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  aria-label={gt`HTML preview width`}
                >
                  <SelectValue>
                    {m(HTML_PREVIEW_WIDTH_LABELS[settings.htmlPreviewWidth])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="chat">{gt`Match chat (default)`}</SelectItem>
                  <SelectItem value="wide">{m(HTML_PREVIEW_WIDTH_LABELS.wide)}</SelectItem>
                  <SelectItem value="full">{m(HTML_PREVIEW_WIDTH_LABELS.full)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <ThreadDetailsItemsRow />
        <SidebarRowLayoutRow />
        <SettingsRow
          {...searchableSetting("effort-display")}
          description={gt`Show reasoning effort in the composer as its name, such as High, or as bars.`}
          resetAction={
            settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay ? (
              <SettingResetButton
                ariaLabel={gt`Reset effort display to default`}
                onClick={() =>
                  updateSettings({ effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.effortDisplay}
                onValueChange={(value) => {
                  if (value === "bars" || value === "label")
                    updateSettings({ effortDisplay: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Effort display`}>
                  <SelectValue>{m(EFFORT_DISPLAY_LABELS[settings.effortDisplay])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="label">{gt`Word (default)`}</SelectItem>
                  <SelectItem value="bars">{m(EFFORT_DISPLAY_LABELS.bars)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("math-rendering")}
          description={gt`Typeset LaTeX math, such as $x^2$ or \\[x^2\\], in messages and Markdown previews. The composer keeps TeX source editable.`}
          resetAction={
            settings.mathRenderingEnabled !== DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset math rendering to default`}
                onClick={() =>
                  updateSettings({
                    mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.mathRenderingEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ mathRenderingEnabled: Boolean(checked) })
              }
              aria-label={gt`Render math`}
            />
          }
        />
        <AdvancedSettings
          targetIds={[
            searchableSetting("panel-animations").id,
            searchableSetting("environment-identification").id,
            // Environment identification's search result lands on this section.
            "appearance-interface",
            searchableSetting("composer-context").id,
          ]}
        >
          <SettingsRow
            {...searchableSetting("panel-animations")}
            description={gt`Set how fast panels open and close.`}
            control={
              <div className="grid w-full grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 sm:w-auto sm:grid-cols-[7rem_13rem] sm:gap-4">
                <PanelAnimationsPreview durationMs={settings.panelAnimationDurationMs} />
                <div className="flex w-full items-center gap-3">
                  <output
                    className="min-w-16 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                    htmlFor="panel-animation-duration"
                  >
                    {settings.panelAnimationDurationMs} ms
                  </output>
                  <input
                    aria-label={gt`Panel animation duration`}
                    className="settings-slider min-w-0 flex-1"
                    id="panel-animation-duration"
                    max={MAX_PANEL_ANIMATION_DURATION_MS}
                    min={MIN_PANEL_ANIMATION_DURATION_MS}
                    onChange={(event) => {
                      const panelAnimationDurationMs = Number(event.currentTarget.value);
                      if (
                        Number.isInteger(panelAnimationDurationMs) &&
                        panelAnimationDurationMs >= MIN_PANEL_ANIMATION_DURATION_MS &&
                        panelAnimationDurationMs <= MAX_PANEL_ANIMATION_DURATION_MS
                      ) {
                        updateSettings({ panelAnimationDurationMs });
                      }
                    }}
                    step={25}
                    style={panelAnimationDurationSliderStyle}
                    type="range"
                    value={settings.panelAnimationDurationMs}
                  />
                </div>
              </div>
            }
            resetAction={
              settings.panelAnimationDurationMs !==
              DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs ? (
                <SettingResetButton
                  ariaLabel={gt`Reset panel animations to default`}
                  onClick={() =>
                    updateSettings({
                      panelAnimationDurationMs: DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs,
                    })
                  }
                />
              ) : null
            }
          />
          <SettingsRow
            {...searchableSetting("environment-identification")}
            description={environmentIdentificationDescription}
            resetAction={
              settings.environmentIdentificationMode !== DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE ? (
                <SettingResetButton
                  ariaLabel={gt`Reset environment identification to default`}
                  onClick={() =>
                    updateSettings({
                      environmentIdentificationMode: DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
                    })
                  }
                />
              ) : null
            }
            control={
              <Select
                value={settings.environmentIdentificationMode}
                onValueChange={(value) => {
                  const option = environmentIdentificationOptionList.find(
                    ([optionValue]) => optionValue === value,
                  );
                  if (option) updateSettings({ environmentIdentificationMode: option[0] });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-40"
                  aria-label={gt`Environment identification`}
                >
                  <SelectValue>{environmentIdentificationLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {environmentIdentificationOptionList.map(([value, label]) => (
                    <SelectItem hideIndicator key={value} value={value}>
                      {m(label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            {...searchableSetting("composer-context")}
            description={gt`Keep branch and worktree controls below the composer after a thread starts.`}
            resetAction={
              settings.persistComposerContextStrip !==
              DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip ? (
                <SettingResetButton
                  ariaLabel={gt`Reset composer context to default`}
                  onClick={() =>
                    updateSettings({
                      persistComposerContextStrip:
                        DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.persistComposerContextStrip}
                onCheckedChange={(checked) =>
                  updateSettings({ persistComposerContextStrip: Boolean(checked) })
                }
                aria-label={gt`Keep composer context visible in active threads`}
              />
            }
          />
        </AdvancedSettings>
      </SettingsSection>

      <TypographySection />
    </SettingsPageContainer>
  );
}
