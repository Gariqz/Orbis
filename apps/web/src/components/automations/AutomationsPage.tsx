import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  EnvironmentId,
  type MessagingGatewaysStatusResult,
  type ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts";
import type { AutomationRecipe } from "@t3tools/shared/harnessPacks";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  BlocksIcon,
  BookOpenIcon,
  CalendarClockIcon,
  HistoryIcon,
  InboxIcon,
  ListTodoIcon,
  MessageSquareIcon,
  PlusIcon,
  WorkflowIcon,
  ZapIcon,
} from "lucide-react";
import { Fragment, useEffect, useId, useRef, useState, type ComponentType } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { ApprovalGatewaySettings } from "../settings/ApprovalGatewaySettings";
import { MessagingGatewaysSettings } from "../settings/MessagingGatewaysSettings";
import { ScheduledTasksSettings } from "../settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { TaskBacklogPanel, type EventHookPrefill } from "../settings/TaskBacklogPanel";
import type { WhatsAppDraftCounts } from "../settings/WhatsAppBotPanel";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AutomationFlowStudio } from "./AutomationFlowStudio";
import { AutomationRecipesStrip } from "./AutomationRecipesStrip";
import { BackgroundServiceCard } from "./BackgroundServiceCard";
import { SkillForgeLibraryPanel } from "./SkillForgeLibraryPanel";
import { LifeCapturePanel } from "../life/LifeCapturePanel";

export type AutomationsTab =
  | "flows"
  | "skills"
  | "schedules"
  | "hooks"
  | "backlog"
  | "history"
  | "channels"
  | "life";

export interface AutomationsSearch {
  readonly tab?: AutomationsTab | undefined;
  readonly env?: EnvironmentId | undefined;
  readonly taskId?: ScheduledTaskId | undefined;
  readonly new?: boolean | undefined;
  readonly threadId?: ThreadId | undefined;
}

export function AutomationsPage() {
  const search = useSearch({ from: "/_chat/automations" });
  const navigate = useNavigate({ from: "/automations" });
  const gt = useGT();
  const tabsId = useId();
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
  );

  const selectedEnvironmentId =
    search.env !== undefined && connected.some((entry) => entry.environmentId === search.env)
      ? search.env
      : (connected.find((entry) => entry.environmentId === primaryEnvironmentId)?.environmentId ??
        connected[0]?.environmentId);

  const activeTab: AutomationsTab =
    search.tab ??
    (search.new === true || search.taskId !== undefined || search.threadId !== undefined
      ? "schedules"
      : "flows");
  const [newTaskSignal, setNewTaskSignal] = useState(0);
  const [selectedRecipe, setSelectedRecipe] = useState<AutomationRecipe | null>(null);
  const [prefillHook, setPrefillHook] = useState<EventHookPrefill | null>(null);
  const [seenNewRoute, setSeenNewRoute] = useState(false);
  const [gatewaysStatus, setGatewaysStatus] = useState<MessagingGatewaysStatusResult | null>(null);
  const [whatsAppDraftCounts, setWhatsAppDraftCounts] = useState<WhatsAppDraftCounts>({
    pending: 0,
    escalated: 0,
  });

  const canReadGateways = useAtomValue(
    serverEnvironment.gatewaysStatus.permissionAtom(selectedEnvironmentId ?? ("" as EnvironmentId)),
  );
  const canWriteSettings = useEnvironmentScope(
    selectedEnvironmentId ?? null,
    AuthSettingsWriteScope,
  );
  const fetchGatewaysStatus = useAtomCommand(serverEnvironment.gatewaysStatus, {
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches gateway status once on environment mount when Channels tab is not mounted so tab badge reflects connected count without polling.
  useEffect(() => {
    if (!selectedEnvironmentId || !canReadGateways || activeTab === "channels") return;
    let cancelled = false;
    void (async () => {
      const result = await fetchGatewaysStatus({ environmentId: selectedEnvironmentId, input: {} });
      if (!cancelled && result._tag === "Success") {
        setGatewaysStatus(result.value);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, canReadGateways, fetchGatewaysStatus, selectedEnvironmentId]);

  const connectedChannelCount =
    gatewaysStatus?.channels.filter((channel) => channel.state === "connected").length ?? 0;

  if (search.new === true && !seenNewRoute) {
    setSeenNewRoute(true);
    setSelectedRecipe(null);
    setNewTaskSignal((count) => count + 1);
  } else if (search.new !== true && seenNewRoute) {
    setSeenNewRoute(false);
  }

  const updateSearch = (patch: Partial<AutomationsSearch>, replace = true) => {
    void navigate({
      to: "/automations",
      search: (current) => ({
        ...current,
        ...patch,
      }),
      replace,
    });
  };

  const selectTab = (tab: AutomationsTab) => {
    updateSearch({ tab, new: undefined });
  };

  const handleNewAutomation = () => {
    setSelectedRecipe(null);
    if (activeTab !== "schedules") {
      updateSearch({ tab: "schedules", new: undefined });
    }
    setNewTaskSignal((count) => count + 1);
  };

  const handleSelectRecipe = (recipe: AutomationRecipe) => {
    if (recipe.kind === "event_hook") {
      setPrefillHook((current) => ({
        signal: (current?.signal ?? 0) + 1,
        kind: recipe.eventHookKind ?? "pr.ci_failed",
        promptTemplate: recipe.promptTemplate,
        useWorktree: recipe.useWorktree ?? true,
      }));
      selectTab("hooks");
      return;
    }
    setSelectedRecipe(recipe);
    if (activeTab !== "schedules") {
      updateSearch({ tab: "schedules", new: undefined });
    }
    setNewTaskSignal((count) => count + 1);
  };

  const tabs: ReadonlyArray<{
    readonly id: AutomationsTab;
    readonly label: string;
    readonly description: string;
    readonly icon: ComponentType<{ className?: string }>;
    readonly group: "core" | "companion";
  }> = [
    {
      id: "flows",
      label: gt`Automation Flows`,
      description: gt`Visual multi-step workflows combining triggers, AI steps, and webhooks.`,
      icon: WorkflowIcon,
      group: "core",
    },
    {
      id: "schedules",
      label: gt`Scheduled Tasks`,
      description: gt`Recurring cron schedules and timed agent runs across environments.`,
      icon: CalendarClockIcon,
      group: "core",
    },
    {
      id: "hooks",
      label: gt`Event Hooks`,
      description: gt`Event-driven triggers from pull requests, CI failures, and repository activity.`,
      icon: ZapIcon,
      group: "core",
    },
    {
      id: "backlog",
      label: gt`Backlog Queue`,
      description: gt`Queued background tasks waiting for capacity or scheduled execution.`,
      icon: ListTodoIcon,
      group: "core",
    },
    {
      id: "history",
      label: gt`Run History`,
      description: gt`Recent execution logs, outcomes, and status across scheduled runs.`,
      icon: HistoryIcon,
      group: "core",
    },
    {
      id: "skills",
      label: gt`Skills`,
      description: gt`Reusable instruction packs and custom agent skills.`,
      icon: BlocksIcon,
      group: "companion",
    },
    {
      id: "channels",
      label: gt`Channels`,
      description: gt`Messaging gateways and remote approval channels.`,
      icon: MessageSquareIcon,
      group: "companion",
    },
    {
      id: "life",
      label: gt`Life & Vault`,
      description: gt`Personal capture and Obsidian vault automations.`,
      icon: BookOpenIcon,
      group: "companion",
    },
  ];
  const activeTabMeta = tabs.find((tab) => tab.id === activeTab) ?? tabs[0]!;

  const focusTabByIndex = (nextIndex: number) => {
    const nextTab = tabs[nextIndex];
    if (!nextTab) return;
    selectTab(nextTab.id);
    const buttons = tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons?.[nextIndex]?.focus();
  };

  const scopeSearch = selectedEnvironmentId !== undefined ? { machine: selectedEnvironmentId } : {};

  return (
    <SidebarInset
      {...workspaceAreaProps("automations", 1, gt`Automations`)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Automations breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <WorkspaceBreadcrumbText>
                  <T>Automations</T>
                </WorkspaceBreadcrumbText>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          {connected.length > 1 && selectedEnvironmentId !== undefined ? (
            <Select
              value={selectedEnvironmentId}
              onValueChange={(value) => {
                if (value) updateSearch({ env: EnvironmentId.make(value) });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-64"
                aria-label={gt({ context: "an Orbis server to pick" })`Environment`}
              >
                <SelectValue>
                  {connected.find((entry) => entry.environmentId === selectedEnvironmentId)
                    ?.label ?? selectedEnvironmentId}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connected.map((entry) => (
                  <SelectItem key={entry.environmentId} value={entry.environmentId}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          <Button size="sm" disabled={connected.length === 0} onClick={handleNewAutomation}>
            <PlusIcon className="size-3.5" aria-hidden />
            <T>New scheduled task</T>
          </Button>
        </WorkspacePageHeader>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <WorkspacePageContainer width="wide" className="gap-8">
            <AutomationRecipesStrip onSelectRecipe={handleSelectRecipe} />

            <div className="space-y-6">
              <div className="space-y-2.5">
                <div
                  ref={tabListRef}
                  role="tablist"
                  aria-label={gt`Automations sections`}
                  className="flex flex-wrap items-center gap-1 rounded-xl border border-border bg-muted/40 p-1"
                >
                  {tabs.map((tab, index) => {
                    const isSelected = activeTab === tab.id;
                    const TabIcon = tab.icon;
                    const startsCompanionGroup =
                      index > 0 && tab.group === "companion" && tabs[index - 1]?.group === "core";
                    return (
                      <Fragment key={tab.id}>
                        {startsCompanionGroup ? (
                          <span
                            aria-hidden
                            className="mx-0.5 hidden h-4 w-px bg-border/80 sm:inline-block"
                          />
                        ) : null}
                        <button
                          id={`${tabsId}-tab-${tab.id}`}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          aria-controls={`${tabsId}-panel-${tab.id}`}
                          tabIndex={isSelected ? 0 : -1}
                          onClick={() => selectTab(tab.id)}
                          onKeyDown={(event) => {
                            if (event.key === "ArrowRight") {
                              event.preventDefault();
                              focusTabByIndex((index + 1) % tabs.length);
                            } else if (event.key === "ArrowLeft") {
                              event.preventDefault();
                              focusTabByIndex((index - 1 + tabs.length) % tabs.length);
                            } else if (event.key === "Home") {
                              event.preventDefault();
                              focusTabByIndex(0);
                            } else if (event.key === "End") {
                              event.preventDefault();
                              focusTabByIndex(tabs.length - 1);
                            }
                          }}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            isSelected
                              ? "bg-background text-foreground shadow-xs"
                              : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                          )}
                        >
                          <TabIcon aria-hidden className="size-3.5 shrink-0 opacity-75" />
                          <span>{tab.label}</span>
                          {tab.id === "channels" && connectedChannelCount > 0 ? (
                            <span
                              aria-label={gt`${{ count: connectedChannelCount }} connected`}
                              className="rounded-full bg-success/15 px-1.5 py-px text-3xs tabular-nums text-success-foreground"
                            >
                              {connectedChannelCount}
                            </span>
                          ) : null}
                        </button>
                      </Fragment>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                  <p className="text-xs text-muted-foreground">{activeTabMeta.description}</p>
                  {activeTab === "flows" ? (
                    <Button size="xs" variant="ghost-muted" onClick={() => selectTab("schedules")}>
                      <CalendarClockIcon className="size-3.5" aria-hidden />
                      <T>View scheduled tasks</T>
                    </Button>
                  ) : activeTab === "schedules" ? (
                    <Button size="xs" variant="ghost-muted" onClick={() => selectTab("flows")}>
                      <WorkflowIcon className="size-3.5" aria-hidden />
                      <T>Open Automation Flows</T>
                    </Button>
                  ) : null}
                </div>
              </div>

              <SettingsScopeProvider search={scopeSearch} onChange={() => {}}>
                {activeTab === "flows" ? (
                  <div
                    id={`${tabsId}-panel-flows`}
                    role="tabpanel"
                    aria-labelledby={`${tabsId}-tab-flows`}
                  >
                    <AutomationFlowStudio environmentId={selectedEnvironmentId ?? null} />
                  </div>
                ) : null}

                {activeTab === "skills" ? (
                  <div
                    id={`${tabsId}-panel-skills`}
                    role="tabpanel"
                    aria-labelledby={`${tabsId}-tab-skills`}
                  >
                    <SkillForgeLibraryPanel environmentId={selectedEnvironmentId ?? null} />
                  </div>
                ) : null}

                {activeTab === "schedules" ? (
                  <div
                    id={`${tabsId}-panel-schedules`}
                    role="tabpanel"
                    aria-labelledby={`${tabsId}-tab-schedules`}
                  >
                    <ScheduledTasksSettings
                      embedded
                      collapseAdvancedExecution
                      view="schedules"
                      environmentId={selectedEnvironmentId}
                      taskId={search.taskId}
                      openNewSignal={newTaskSignal}
                      initialRecipe={selectedRecipe}
                      initialThreadId={search.threadId}
                    />
                  </div>
                ) : null}

                {activeTab === "hooks" ? (
                  <div
                    id={`${tabsId}-panel-hooks`}
                    role="tabpanel"
                    aria-labelledby={`${tabsId}-tab-hooks`}
                  >
                    <TaskBacklogPanel
                      environmentId={selectedEnvironmentId ?? null}
                      section="hooks"
                      prefillHook={prefillHook}
                    />
                  </div>
                ) : null}

                {activeTab === "backlog" ? (
                  <div
                    id={`${tabsId}-panel-backlog`}
                    role="tabpanel"
                    aria-labelledby={`${tabsId}-tab-backlog`}
                  >
                    <TaskBacklogPanel
                      environmentId={selectedEnvironmentId ?? null}
                      section="backlog"
                    />
                  </div>
                ) : null}

                {activeTab === "history" ? (
                  <div
                    id={`${tabsId}-panel-history`}
                    role="tabpanel"
                    aria-labelledby={`${tabsId}-tab-history`}
                  >
                    <ScheduledTasksSettings
                      embedded
                      collapseAdvancedExecution
                      view="history"
                      environmentId={selectedEnvironmentId}
                      taskId={search.taskId}
                    />
                  </div>
                ) : null}

                {activeTab === "channels" ? (
                  <div
                    id={`${tabsId}-panel-channels`}
                    role="tabpanel"
                    aria-labelledby={`${tabsId}-tab-channels`}
                    className="space-y-8"
                  >
                    {selectedEnvironmentId !== undefined &&
                    (whatsAppDraftCounts.pending > 0 || whatsAppDraftCounts.escalated > 0) ? (
                      <Alert
                        variant={whatsAppDraftCounts.escalated > 0 ? "warning" : "info"}
                        size="compact"
                      >
                        <InboxIcon aria-hidden />
                        <AlertTitle>
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <span>
                              <T>WhatsApp AI Bot drafts waiting for review</T>
                            </span>
                            <Badge variant="info" size="sm">
                              <T>
                                <Var>{whatsAppDraftCounts.pending}</Var> pending
                              </T>
                            </Badge>
                            {whatsAppDraftCounts.escalated > 0 ? (
                              <Badge variant="error" size="sm">
                                <T>
                                  <Var>{whatsAppDraftCounts.escalated}</Var> escalated
                                </T>
                              </Badge>
                            ) : null}
                          </span>
                        </AlertTitle>
                        <AlertDescription>
                          <T>
                            Review, edit, approve, or dismiss queued replies before sending on
                            WhatsApp.
                          </T>
                        </AlertDescription>
                        <AlertAction>
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              document
                                .getElementById("whatsapp-bot-drafts")
                                ?.scrollIntoView({ behavior: "smooth", block: "center" })
                            }
                          >
                            <T>Review drafts</T>
                          </Button>
                        </AlertAction>
                      </Alert>
                    ) : null}
                    <MessagingGatewaysSettings
                      environmentId={selectedEnvironmentId ?? null}
                      readOnly={!canWriteSettings}
                      onStatusChange={setGatewaysStatus}
                      onWhatsAppDraftCountsChange={setWhatsAppDraftCounts}
                    />
                    <ApprovalGatewaySettings environmentId={selectedEnvironmentId ?? null} />
                  </div>
                ) : null}

                {activeTab === "life" ? (
                  <div
                    id={`${tabsId}-panel-life`}
                    role="tabpanel"
                    aria-labelledby={`${tabsId}-tab-life`}
                  >
                    <LifeCapturePanel environmentId={selectedEnvironmentId ?? null} />
                  </div>
                ) : null}
              </SettingsScopeProvider>
            </div>
            <BackgroundServiceCard />
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
