import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CalendarClockIcon,
  ChartNoAxesColumnIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  KanbanIcon,
  QrCodeIcon,
  SettingsIcon,
  SmartphoneIcon,
} from "lucide-react";
import { deriveMissionControlFleetCounts } from "@t3tools/client-runtime/state/mission-control";
import type { ReactNode } from "react";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";

import { useAtomValue } from "@effect/atom-react";
import { MOBILE_APP_URL } from "../../branding";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import {
  useDelegatedUnderParent,
  useServerConfigs,
  useVisibleThreadShells,
} from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { cn } from "../../lib/utils";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { T3Wordmark } from "../T3Wordmark";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { AndroidIcon } from "../Icons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { ProjectBrainPopover } from "./ProjectBrainPopover";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)+1px-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdropVariant ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 flex h-8 min-w-0 flex-1 flex-wrap content-start items-center gap-x-2 overflow-hidden py-0.5">
        <div className="flex shrink-0 items-center gap-1">
          <SidebarBrand onBackdrop={backdropVariant !== null} />
          {isElectron ? (
            <div className="hidden items-center md:flex">
              <HistoryNavigationButton direction="back" onBackdrop={backdropVariant !== null} />
              <HistoryNavigationButton direction="forward" onBackdrop={backdropVariant !== null} />
            </div>
          ) : null}
        </div>
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex gap-1">
        <SidebarBrandMark onBackdrop={false} />
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className={cn(
            "[-webkit-app-region:no-drag]",
            onBackdrop && "relative top-auto translate-y-0",
          )}
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-sm"
          variant={onBackdrop ? "media-navigation" : "ghost"}
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarBrand({ onBackdrop }: { onBackdrop: boolean }) {
  const gt = useGT();
  return (
    <Link
      aria-label={gt`Orbis home`}
      className={cn(
        "relative z-10 ml-[var(--workspace-titlebar-content-left)] hidden h-7 w-fit min-w-0 shrink-0 items-center overflow-hidden rounded-md outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset md:flex",
        onBackdrop ? "text-white" : "text-foreground",
      )}
      to="/"
    >
      <SidebarBrandMark onBackdrop={onBackdrop} />
    </Link>
  );
}

function SidebarBrandMark({ onBackdrop }: { onBackdrop: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium tracking-tight">
      <T3Wordmark aria-hidden className="h-[1.25cap] w-auto shrink-0" />
      <span
        className={cn(
          "truncate [text-box:trim-both_cap_alphabetic] supports-[text-box:trim-both_cap_alphabetic]:py-1",
          onBackdrop ? "text-white/85" : "text-foreground/85",
        )}
      >
        {"Orbis"}
      </span>
    </span>
  );
}

function SidebarUtilityItem({
  icon,
  label,
  tooltip,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  tooltip?: string;
  onClick: () => void;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
            {icon}
          </SidebarMenuButton>
        }
        label={tooltip ?? label}
      />
    </SidebarMenuItem>
  );
}

type PhoneQrTargetKind = "pwa" | "apk";

function SidebarPhoneQrItem({ onOpenSettings }: { onOpenSettings: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const [targetKind, setTargetKind] = useState<PhoneQrTargetKind>("pwa");
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const pwaUrl =
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:")
      ? window.location.origin
      : MOBILE_APP_URL;

  const targets = {
    pwa: {
      title: msg("Instant QR PWA"),
      hint: msg("Scan with your phone camera, then Add to Home Screen."),
      actionLabel: msg("Open Web App"),
      qrTitle: msg("Orbis PWA link"),
      url: pwaUrl,
    },
    apk: {
      title: msg("Android APK"),
      hint: msg("Scan to download the latest Orbis Android APK from GitHub Releases."),
      actionLabel: msg("Open Releases"),
      qrTitle: msg("Orbis Android APK link"),
      url: MOBILE_APP_URL,
    },
  } as const;

  const activeTarget = targets[targetKind];

  return (
    <SidebarMenuItem className="shrink-0">
      <Popover>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <SidebarMenuButton aria-label={gt`Open on phone`} size="icon">
                  <SmartphoneIcon />
                </SidebarMenuButton>
              }
            />
          }
          label={gt`Open on phone`}
        />
        <PopoverPopup side="top" align="start" width="sm">
          <div className="flex flex-col items-center gap-3">
            <PopoverTitle>{gt`Open on phone`}</PopoverTitle>
            <ToggleGroup
              aria-label={gt`Phone install option`}
              variant="segmented"
              value={[targetKind]}
              onValueChange={(value) => {
                const next = value[0];
                if (next === "pwa" || next === "apk") {
                  setTargetKind(next);
                }
              }}
            >
              <Toggle size="compact" value="pwa">
                <QrCodeIcon className="size-3.5" aria-hidden />
                <T>Web App</T>
              </Toggle>
              <Toggle size="compact" value="apk">
                <AndroidIcon className="size-3.5" aria-hidden />
                <T>Android APK</T>
              </Toggle>
            </ToggleGroup>
            <div className="rounded-lg bg-white p-1.5 shadow-xs">
              <QRCodeSvg
                value={activeTarget.url}
                size={136}
                level="M"
                marginSize={1}
                title={m(activeTarget.qrTitle)}
              />
            </div>
            <p className="text-center text-xs leading-relaxed text-muted-foreground">
              {m(activeTarget.hint)}
            </p>
            <div className="flex w-full items-center justify-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => copyToClipboard(activeTarget.url)}
              >
                {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                <span>{isCopied ? <T>Copied</T> : <T>Copy link</T>}</span>
              </Button>
              <Button
                size="xs"
                variant="outline"
                render={<a href={activeTarget.url} target="_blank" rel="noreferrer noopener" />}
              >
                <ExternalLinkIcon aria-hidden />
                <span>{m(activeTarget.actionLabel)}</span>
              </Button>
            </div>
            <PopoverClose
              render={
                <Button type="button" size="xs" variant="ghost-muted" onClick={onOpenSettings} />
              }
            >
              <T>Pairing &amp; network settings</T>
            </PopoverClose>
          </div>
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const isOnUtilityPage = useLocation({
    select: (location) => isSidebarUtilityPage(location.pathname) || location.pathname === "/board",
  });
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const serverConfigs = useServerConfigs();
  const visibleThreads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const fleetCounts = deriveMissionControlFleetCounts(visibleThreads, { delegatedUnderParent });
  const boardSummaryParts: string[] = [];
  if (fleetCounts.byLane.input_needed > 0) {
    boardSummaryParts.push(gt`${{ count: fleetCounts.byLane.input_needed }} needing input`);
  }
  if (fleetCounts.activeCount > 0) {
    boardSummaryParts.push(gt`${{ count: fleetCounts.activeCount }} active`);
  }
  if (fleetCounts.machineCount > 1) {
    boardSummaryParts.push(
      gt`${plural(
        { count: fleetCounts.machineCount },
        {
          one: part`${{ count: fleetCounts.machineCount }} machine`,
          other: part`${{ count: fleetCounts.machineCount }} machines`,
        },
      )}`,
    );
  }
  const boardTooltip =
    boardSummaryParts.length > 0
      ? `${gt`Mission Control Board`} · ${boardSummaryParts.join(" · ")}`
      : fleetCounts.total > 0
        ? `${gt`Mission Control Board`} · ${gt`${plural(
            { count: fleetCounts.total },
            {
              one: part`${{ count: fleetCounts.total }} thread`,
              other: part`${{ count: fleetCounts.total }} threads`,
            },
          )}`}`
        : gt`Mission Control Board`;
  const boardBadgeCount =
    fleetCounts.byLane.input_needed > 0 ? fleetCounts.byLane.input_needed : fleetCounts.activeCount;
  const boardBadgeLabel = boardBadgeCount > 9 ? "9+" : String(boardBadgeCount);
  const enabledGatewayChannelCount = (() => {
    let count = 0;
    for (const serverConfig of serverConfigs.values()) {
      const gateways = serverConfig.settings.messagingGateways;
      if (!gateways?.enabled) continue;
      if (gateways.telegram.enabled) count += 1;
      if (gateways.discord.enabled) count += 1;
      if (gateways.slack.enabled) count += 1;
      if (gateways.whatsapp.enabled) count += 1;
    }
    return count;
  })();
  const automationsTooltip =
    enabledGatewayChannelCount > 0
      ? gt`Automations · ${plural(
          { count: enabledGatewayChannelCount },
          {
            one: part`${{ count: enabledGatewayChannelCount }} gateway channel enabled`,
            other: part`${{ count: enabledGatewayChannelCount }} gateway channels enabled`,
          },
        )}`
      : gt`Automations`;
  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };
  const handlePullRequestsClick = () => {
    closeMobileSidebar();
    void navigate({
      to: "/pull-requests",
      search: readPullRequestListPreferences(),
    });
  };
  const handleIssuesClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/issues", search: readIssueListPreferences() });
  };
  const handleSettingsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings" });
  };

  const handleUsageClick = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({ to: "/usage" });
  };

  const handleAutomationsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/automations" });
  };

  const handleBoardClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/board" });
  };

  const handleBackClick = () => {
    closeMobileSidebar();
    void navigateToMainApp();
  };

  return (
    <SidebarMenu className="flex-row items-center">
      {isOnUtilityPage ? (
        <SidebarMenuItem className="min-w-0 flex-1">
          <SidebarMenuButton onClick={handleBackClick}>
            <ArrowLeftIcon />
            <span>
              <T>Back</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ) : (
        <>
          <SidebarUtilityItem
            icon={<SettingsIcon />}
            label={gt`Settings`}
            onClick={handleSettingsClick}
          />
          {pullRequestsSupported ? (
            <SidebarUtilityItem
              icon={<PullRequestGlyph.pullRequest />}
              label={gt`Pull requests`}
              onClick={handlePullRequestsClick}
            />
          ) : null}
          {issuesSupported ? (
            <SidebarUtilityItem
              icon={<IssueGlyph.issue />}
              label={gt({ context: "sidebar link to the list of issues" })`Issues`}
              onClick={handleIssuesClick}
            />
          ) : null}
          <SidebarUtilityItem
            icon={
              <span className="relative inline-flex items-center justify-center">
                <KanbanIcon />
                {boardBadgeCount > 0 ? (
                  <span
                    aria-hidden
                    className={cn(
                      "absolute -top-1 -right-1.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-4xs font-semibold leading-none tabular-nums ring-1 ring-sidebar",
                      fleetCounts.byLane.input_needed > 0
                        ? "bg-warning text-warning-foreground"
                        : "bg-info text-info-foreground",
                    )}
                  >
                    {boardBadgeLabel}
                  </span>
                ) : fleetCounts.machineCount > 1 ? (
                  <span
                    aria-hidden
                    className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-success ring-1 ring-sidebar"
                  />
                ) : null}
              </span>
            }
            label={gt`Mission Control Board`}
            tooltip={boardTooltip}
            onClick={handleBoardClick}
          />
          <SidebarUtilityItem
            icon={
              <span className="relative inline-flex items-center justify-center">
                <CalendarClockIcon />
                {enabledGatewayChannelCount > 0 ? (
                  <span
                    aria-hidden
                    className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-success ring-1 ring-sidebar"
                  />
                ) : null}
              </span>
            }
            label={gt`Automations`}
            tooltip={automationsTooltip}
            onClick={handleAutomationsClick}
          />
          <SidebarUtilityItem
            icon={<ChartNoAxesColumnIcon />}
            label={gt`Usage`}
            onClick={handleUsageClick}
          />
          <ProjectBrainPopover />
          <SidebarPhoneQrItem onOpenSettings={handleSettingsClick} />
        </>
      )}
      <SidebarThreadUndoNotice />
      <SidebarUpdatePill />
    </SidebarMenu>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  return (
    <SidebarFooter>
      {/* Half the footer's gap: the icon buttons below already have space above their icons. */}
      <div className="-mb-1 flex flex-col gap-2 empty:hidden">
        <SidebarHostPressureWarning />
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
      </div>
      <SidebarUtilityMenu />
    </SidebarFooter>
  );
});
