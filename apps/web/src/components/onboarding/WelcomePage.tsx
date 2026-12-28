import { useAuth } from "@clerk/react";
import { useAtomValue } from "@effect/atom-react";
import type {
  AgentSessionProjectCandidate,
  EnvironmentId,
  ProjectId,
  ScopedProjectRef,
  ServerConfig,
  ServerProvider,
} from "@t3tools/contracts";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AgentSessionSource,
  AuthProvidersManageScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  CommandId,
  AuthOrchestrationOperateScope,
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  WS_METHODS,
  withProviderUsageAccess,
} from "@t3tools/contracts";
import { recommendLocalCodingModels } from "@t3tools/shared/localAiAdvisor";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { deriveAvailableInstanceId } from "@t3tools/client-runtime/provider-instance-ids";
import {
  MAX_VERIFICATION_GATE_COMMANDS,
  type VerificationGateCommand,
} from "@t3tools/contracts/settings";
import { Link, useBlocker, useLocation } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderOpenIcon,
  FolderSearchIcon,
  PlusIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  TerminalIcon,
} from "lucide-react";
import { msg, T, useGT, useLocale, useMessages, Var, plural, part } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { MOBILE_APP_URL } from "../../branding";
import { isElectron } from "../../env";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { m as resolveMessage } from "../../i18n/messages";
import { workspaceSuggestChecks } from "../../rpc/commands";
import { useCloudLinkState } from "../../cloud/cloudLinkState";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { PRIVACY_POLICY_URL } from "../../legalLinks";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { retryClerkLoad, useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { completeOnboarding } from "../../onboarding/firstRun";
import {
  groupOnboardingProjects,
  partitionOnboardingProjects,
  onboardingProjectKey,
  resolveOnboardingLandingProject,
  isNewOnboardingProject,
  resolveOnboardingProjectId,
  type OnboardingProjectGroup,
  splitOnboardingProjectPath,
} from "../../onboarding/projectImport.logic";
import {
  resolveOnboardingProviderInstallCommand,
  resolveOnboardingProviderLoginCommand,
} from "../../onboarding/providerReadiness.logic";
import {
  cliTerminalStep,
  codexCardProvider,
  codexNeedsSetup,
  groupWelcomeAgents,
  isBrokenVersion,
  turnedOnInstance,
  welcomeAgentState,
  welcomeOffersPhone,
} from "../../onboarding/welcomePage.logic";
import {
  StoredWelcomeImportSelection,
  type WelcomeImportSelection,
  welcomeImportSelectionKey,
} from "../../onboarding/welcomeState";
import { newProjectId, randomUUID } from "../../lib/utils";
import { agentSessionImport } from "../../state/agentSessions";
import { readProjects, useProjects, waitForProject } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { managedTelemetryOffMessage, useManagedPolicy } from "../../state/managedPolicy";
import { useProjectScans } from "../../onboarding/useProjectScans";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { getProviderSummary } from "../settings/providerStatus";
import { AddProviderInstanceDialog } from "../settings/AddProviderInstanceDialog";
import { useDesktopCliCommand } from "../settings/CliCommandSettingsRow";
import { CodexSetupSection } from "../settings/CodexSetupSection";
import { readCodexSetupMode } from "../settings/CodexSetupSection.logic";
import { providerClients } from "../settings/providerDriverMeta";
import { ProviderAuthenticationSection } from "../settings/ProviderAuthenticationSection";
import {
  ProviderSettingsForm,
  deriveProviderSettingsFields,
} from "../settings/ProviderSettingsForm";
import { ProviderSetupSection, readAntigravityAuthMethod } from "../settings/ProviderSetupSection";
import { TerminalViewport } from "../ThreadTerminalDrawer";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ACPRegistryIcon } from "../Icons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { QRCodeSvg } from "../ui/qr-code";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { cn } from "../../lib/utils";
import { formatRelativeTime } from "../../timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  applyCapabilitiesSelection,
  createDefaultCapabilities,
  useOnboardingServerSettings,
  WelcomeStepCapabilities,
  type CapabilitiesSelection,
} from "./WelcomeStepCapabilities";
import { WelcomeStepPhone } from "./WelcomeStepPhone";
import { WelcomeStepVoice } from "./WelcomeStepVoice";

const AGENT_ONBOARDING_THREAD_ID = ThreadId.make("onboarding-agent-setup");
const SCAN_LIMIT_MESSAGE = msg(
  "Scan limit reached. Some projects or conversations may be missing.",
);

export type WelcomeWizardStep = 1 | 2 | 3 | 4;

/**
 * First-run page for one computer: its capabilities, agents, projects found in agent history,
 * voice setup, and phone pairing. Every part is optional so setup stays calm and reversible.
 */
export function WelcomePage({
  environmentId,
  onDone,
  reviewProjects = false,
  guidedWizard,
  initialStep,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
  readonly reviewProjects?: boolean;
  readonly guidedWizard?: boolean;
  readonly initialStep?: WelcomeWizardStep;
}) {
  const locationPathname = useLocation({ select: (location) => location.pathname });
  const locationHash = useLocation({ select: (location) => location.hash });
  const isWizardMode =
    guidedWizard ?? (initialStep !== undefined || locationPathname === "/welcome");
  const windowHash = typeof window !== "undefined" ? window.location.hash : "";
  const startsOnStep2 =
    reviewProjects ||
    locationHash.startsWith("projects:") ||
    locationHash.startsWith("agents:") ||
    windowHash.startsWith("#projects:") ||
    windowHash.startsWith("#agents:");
  const resolvedInitialStep = initialStep ?? (startsOnStep2 ? 2 : 1);

  if (isWizardMode) {
    return (
      <WelcomeWizardView
        environmentId={environmentId}
        onDone={onDone}
        reviewProjects={reviewProjects}
        initialStep={resolvedInitialStep}
      />
    );
  }

  return (
    <WelcomeClassicView
      environmentId={environmentId}
      onDone={onDone}
      reviewProjects={reviewProjects}
    />
  );
}

function useWelcomeSetup({
  environmentId,
  onDone,
  reviewProjects,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
  readonly reviewProjects: boolean;
}) {
  const { environments } = useEnvironments();
  const gt = useGT();
  const label =
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    gt`this computer`;
  const welcomeAgents = useWelcomeAgents(environmentId);
  const agentReady = welcomeAgents.readyCount > 0;
  // The phone and `t3` on PATH belong to the primary computer, so only it offers them.
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  // The same access Settings → Sharing & access checks.
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const showPhone = welcomeOffersPhone({
    isPrimary,
    cloud: hasCloudPublicConfig(),
    canShare: canReadRelay && canWriteRelay,
    policy: useManagedPolicy(environmentId),
  });
  const [storedSelection, storeSelection] = useLocalStorage(
    welcomeImportSelectionKey(environmentId),
    null,
    StoredWelcomeImportSelection,
  );
  // Agent history is read only after the user asks: a saved selection or the Settings import shortcut.
  const [scanRequested, setScanRequested] = useState(
    () => storedSelection !== null || reviewProjects,
  );
  const scans = useProjectScans(scanRequested ? [environmentId] : []);
  // The page keeps its own copy, so a failed write (a full quota) cannot undo a choice.
  const [importSelection, setImportSelectionState] = useState(storedSelection);
  const setImportSelection = (next: WelcomeImportSelection | null) => {
    setImportSelectionState(next);
    storeSelection(next);
  };
  const [isImporting, setIsImporting] = useState(false);
  // True from Start until the landing; leaving earlier would drop the import or the landing.
  const holdPageRef = useRef(false);
  useBlocker({
    shouldBlockFn: () => {
      if (!holdPageRef.current) return false;
      toastManager.add({
        id: "welcome-finishing",
        type: "info",
        title: gt`Finishing setup`,
        description: gt`One moment.`,
      });
      return true;
    },
    // Electron cancels a quit silently when unload is blocked. A later visit resumes the import.
    enableBeforeUnload: false,
  });
  const finishingPromiseRef = useRef<Promise<boolean> | null>(null);
  // Starting before the project list loads keeps saved picks, such as an import a quit cut short.
  const keepChoicesRef = useRef(false);
  const completionErrorToastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);
  const finish = (
    projectRef?: ScopedProjectRef,
    importWarning?: string,
    importedThreadCount = 0,
  ) => {
    if (finishingPromiseRef.current !== null) return finishingPromiseRef.current;
    if (completionErrorToastIdRef.current !== null) {
      toastManager.close(completionErrorToastIdRef.current);
      completionErrorToastIdRef.current = null;
    }

    holdPageRef.current = true;
    const completion = completeOnboarding()
      .then(async () => {
        if (completionErrorToastIdRef.current !== null) {
          toastManager.close(completionErrorToastIdRef.current);
          completionErrorToastIdRef.current = null;
        }
        // Release before onDone so its own navigation is not blocked.
        holdPageRef.current = false;
        await onDone(projectRef);
        if (!keepChoicesRef.current) setImportSelection(null);
        if (importWarning) {
          toastManager.add({
            type: "warning",
            title: gt`Some history was not imported`,
            description: importWarning,
            timeout: 0,
          });
        } else if (importedThreadCount > 0) {
          toastManager.add({
            type: "success",
            title: gt`${plural(
              { count: importedThreadCount },
              {
                one: part`Imported ${{ count: importedThreadCount }} thread`,
                other: part`Imported ${{ count: importedThreadCount }} threads`,
              },
            )}`,
          });
        }
        return true;
      })
      .catch(() => {
        holdPageRef.current = false;
        const errorToast = {
          type: "error",
          title: gt`Could not finish setup`,
          description: gt`Your settings could not be saved. Try again.`,
        } as const;
        if (completionErrorToastIdRef.current === null) {
          completionErrorToastIdRef.current = toastManager.add(errorToast);
        } else {
          toastManager.update(completionErrorToastIdRef.current, errorToast);
        }
        return false;
      })
      .finally(() => {
        if (finishingPromiseRef.current === completion) {
          finishingPromiseRef.current = null;
        }
      });
    finishingPromiseRef.current = completion;
    return completion;
  };
  const projectImport = useProjectImport({
    scans,
    importSelection,
    onImportSelectionChange: setImportSelection,
    isImporting,
    setIsImporting,
    holdPageRef,
    onDone: finish,
  });
  // Without import permission, starting simply skips the projects.
  const selected = projectImport.canWrite ? projectImport.selected : [];
  const newCount = selected.filter(projectImport.isNew).length;
  const start = () => {
    keepChoicesRef.current = scans.some((scan) => scan.data === null);
    if (selected.length === 0) {
      projectImport.finishAfterImport();
      return;
    }
    // Stored now, so after a restart mid-import these stay checked even once they exist.
    projectImport.setSelectedKeys(new Set(selected.map((candidate) => candidate.key)));
    void projectImport.runImport(selected);
  };

  return {
    label,
    welcomeAgents,
    agentReady,
    isPrimary,
    showPhone,
    scanRequested,
    setScanRequested,
    scans,
    isImporting,
    finish,
    projectImport,
    selected,
    newCount,
    start,
  };
}

function WelcomeWizardView({
  environmentId,
  onDone,
  reviewProjects,
  initialStep,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
  readonly reviewProjects: boolean;
  readonly initialStep: WelcomeWizardStep;
}) {
  const gt = useGT();
  const [savingStep, setSavingStep] = useState(false);
  const [addonsOpen, setAddonsOpen] = useState(() => initialStep === 3 || initialStep === 4);
  const [voiceOpen, setVoiceOpen] = useState(() => initialStep === 3);
  const [phoneOpen, setPhoneOpen] = useState(() => initialStep === 4);
  const [openedFolder, setOpenedFolder] = useState<{
    readonly path: string;
    readonly projectRef: ScopedProjectRef;
  } | null>(null);
  const onboardingServerSettings = useOnboardingServerSettings(environmentId);
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);
  const [capabilitiesDraft, setCapabilitiesDraft] = useState<CapabilitiesSelection | null>(null);
  const capabilities = capabilitiesDraft ?? createDefaultCapabilities(onboardingServerSettings);
  const {
    label,
    welcomeAgents,
    isPrimary,
    showPhone,
    scanRequested,
    setScanRequested,
    scans,
    isImporting,
    finish,
    projectImport,
    selected,
    start,
  } = useWelcomeSetup({ environmentId, onDone, reviewProjects });

  const handleStartCoding = async () => {
    if (isImporting || savingStep) return;
    if (capabilitiesDraft !== null) {
      setSavingStep(true);
      await applyCapabilitiesSelection({
        selection: capabilities,
        currentSettings: onboardingServerSettings,
        updateSettings: updateEnvironmentSettings,
      });
      setSavingStep(false);
    }
    if (selected.length > 0) {
      start();
      return;
    }
    await finish(openedFolder?.projectRef);
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Welcome`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-6 pt-8 pb-8 sm:pt-12">
            <header>
              <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
                <T>Start coding with Orbis</T>
              </h1>
              <p className="mt-1.5 text-sm text-muted-foreground">
                <T>
                  Connect an AI provider, open a folder on <Var>{label}</Var>, and start your first
                  thread.
                </T>
              </p>
            </header>

            <div className="mt-6 flex-1 border-t border-border/60">
              <AgentsSection
                environmentId={environmentId}
                label={label}
                isPrimary={isPrimary}
                configureInline
                showLocalOllama
                onImportSourceEnabled={() => scans[0]?.refresh()}
              />
              <div id={`projects:${environmentId}`}>
                <WorkspaceProjectsBand
                  environmentId={environmentId}
                  scanRequested={scanRequested}
                  scan={scans[0]}
                  projectImport={projectImport}
                  isImporting={isImporting || savingStep}
                  initiallyReviewing={reviewProjects}
                  openedFolderPath={openedFolder?.path ?? null}
                  onProjectOpened={setOpenedFolder}
                  onFind={() => setScanRequested(true)}
                />
              </div>
              <WelcomeSection title={gt`Add-ons`}>
                <Collapsible open={addonsOpen} onOpenChange={setAddonsOpen}>
                  <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-3 rounded-md py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                    <RowIcon>
                      <SlidersHorizontalIcon className="size-4" />
                    </RowIcon>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-foreground">
                        <T>Optional Add-ons</T>
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        <T>Voice assistant, Obsidian vault, desktop control, and phone pairing.</T>
                      </span>
                    </span>
                    <ChevronDownIcon className="ml-auto size-4 shrink-0 text-muted-foreground group-data-panel-open:rotate-180" />
                  </CollapsibleTrigger>
                  <CollapsiblePanel>
                    <div className="space-y-4 pt-3 pb-2">
                      <WelcomeStepCapabilities
                        environmentId={environmentId}
                        selection={capabilities}
                        disabled={isImporting || savingStep}
                        onChange={setCapabilitiesDraft}
                      />
                      <div className="rounded-xl border border-border/60 bg-card/40">
                        <Collapsible open={voiceOpen} onOpenChange={setVoiceOpen}>
                          <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                            <span>
                              <T>Voice microphone &amp; live try-out</T>
                            </span>
                            <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-data-panel-open:rotate-180" />
                          </CollapsibleTrigger>
                          <CollapsiblePanel>
                            {addonsOpen && voiceOpen ? (
                              <div className="border-t border-border/50 p-4">
                                <WelcomeStepVoice environmentId={environmentId} />
                              </div>
                            ) : null}
                          </CollapsiblePanel>
                        </Collapsible>
                      </div>
                      {showPhone ? (
                        <div className="rounded-xl border border-border/60 bg-card/40">
                          <Collapsible open={phoneOpen} onOpenChange={setPhoneOpen}>
                            <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                              <span>
                                <T>Use Orbis on your phone (QR)</T>
                              </span>
                              <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-data-panel-open:rotate-180" />
                            </CollapsibleTrigger>
                            <CollapsiblePanel>
                              {addonsOpen && phoneOpen ? (
                                <div className="border-t border-border/50 p-4">
                                  <WelcomeStepPhone
                                    environmentId={environmentId}
                                    serverConfig={welcomeAgents.serverConfig}
                                    showCloudPhoneConnect={showPhone}
                                    cloudPhoneNode={
                                      <PhoneConnectLink environmentId={environmentId} />
                                    }
                                  />
                                </div>
                              ) : null}
                            </CollapsiblePanel>
                          </Collapsible>
                        </div>
                      ) : null}
                    </div>
                  </CollapsiblePanel>
                </Collapsible>
              </WelcomeSection>
            </div>

            <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-5">
              <p className="min-w-0 text-xs text-muted-foreground">
                {openedFolder ? (
                  <T>
                    Opening{" "}
                    <span className="font-mono text-foreground">
                      <Var>{openedFolder.path}</Var>
                    </span>
                  </T>
                ) : (
                  <T>You can configure providers or folders anytime in Settings.</T>
                )}
              </p>
              <Button disabled={isImporting || savingStep} onClick={() => void handleStartCoding()}>
                {isImporting || savingStep ? (
                  selected.length > 0 ? (
                    gt`Importing…`
                  ) : (
                    gt`Starting…`
                  )
                ) : (
                  <T>Start Coding</T>
                )}
              </Button>
            </div>
            <TelemetryNotice environmentId={environmentId} />
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function WelcomeClassicView({
  environmentId,
  onDone,
  reviewProjects,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
  readonly reviewProjects: boolean;
}) {
  const gt = useGT();
  const {
    label,
    agentReady,
    isPrimary,
    showPhone,
    scanRequested,
    setScanRequested,
    scans,
    isImporting,
    projectImport,
    selected,
    newCount,
    start,
  } = useWelcomeSetup({ environmentId, onDone, reviewProjects });

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Welcome`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-6 pt-12 pb-8 sm:pt-20">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              <T>Welcome to Orbis</T>
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">
              <T>
                Setting up{" "}
                <span className="text-foreground">
                  <Var>{label}</Var>
                </span>
                .
              </T>
            </p>
            <div className="mt-10 border-t border-border/60">
              <AgentsSection
                environmentId={environmentId}
                label={label}
                isPrimary={isPrimary}
                onImportSourceEnabled={() => scans[0]?.refresh()}
              />
              <div id={`projects:${environmentId}`}>
                {scanRequested ? (
                  <ProjectsSection
                    environmentId={environmentId}
                    scan={scans[0]}
                    projectImport={projectImport}
                    isImporting={isImporting}
                    initiallyReviewing={reviewProjects}
                  />
                ) : (
                  <FindProjectsSection
                    environmentId={environmentId}
                    disabled={isImporting}
                    onFind={() => setScanRequested(true)}
                  />
                )}
              </div>
              {showPhone ? <PhoneSection environmentId={environmentId} /> : null}
            </div>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
              {agentReady ? (
                <span />
              ) : (
                <Button variant="ghost-muted" disabled={isImporting} onClick={start}>
                  <T>Start without an agent</T>
                </Button>
              )}
              <div className="flex items-center gap-3">
                {agentReady ? null : (
                  <span className="text-xs text-muted-foreground">
                    <T>Set up one agent to start.</T>
                  </span>
                )}
                <Button disabled={!agentReady || isImporting} onClick={start}>
                  {isImporting
                    ? selected.length > 0
                      ? gt`Importing…`
                      : gt`Starting…`
                    : newCount > 0
                      ? gt`${plural(
                          { count: newCount },
                          {
                            one: part`Import ${{ count: newCount }} project and start`,
                            other: part`Import ${{ count: newCount }} projects and start`,
                          },
                        )}`
                      : selected.length > 0
                        ? gt`Import threads and start`
                        : gt({ context: "verb, finishes setup" })`Start`}
                </Button>
              </div>
            </div>
            <TelemetryNotice environmentId={environmentId} />
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function TelemetryNotice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const messages = useMessages();
  const telemetryOff = managedTelemetryOffMessage(useManagedPolicy(environmentId), messages);
  return (
    <p className="mt-auto pt-12 text-2xs leading-relaxed text-muted-foreground/70">
      {telemetryOff === undefined ? (
        <T>
          Orbis collects pseudonymous product usage data to improve the app. To opt out, see the{" "}
          <a
            className="underline decoration-current/40 underline-offset-2 hover:text-muted-foreground"
            href={PRIVACY_POLICY_URL}
            target="_blank"
            rel="noreferrer noopener"
          >
            privacy policy
          </a>
          .
        </T>
      ) : (
        <>
          {telemetryOff}{" "}
          <T>
            See the{" "}
            <a
              className="underline decoration-current/40 underline-offset-2 hover:text-muted-foreground"
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noreferrer noopener"
            >
              privacy policy
            </a>
            .
          </T>
        </>
      )}
    </p>
  );
}

// Each part of the page is one band: its label on the left, its rows on the right.
function WelcomeSection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="grid gap-x-10 border-b border-border/60 py-4 sm:grid-cols-[6rem_minmax(0,1fr)]">
      <h2 className="text-sm leading-10 text-muted-foreground">{title}</h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

// Rows share one icon column, so names, checkboxes, and steps line up down the page.
function RowIcon({ children }: { readonly children: ReactNode }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
      {children}
    </span>
  );
}

const INSTALLABLE_DRIVERS = ["codex", "claudeAgent"] as const;
type OnboardingAgentDriver = (typeof INSTALLABLE_DRIVERS)[number];
const isInstallableDriver = (driver: string): driver is OnboardingAgentDriver =>
  (INSTALLABLE_DRIVERS as ReadonlyArray<string>).includes(driver);

interface AgentTerminalSession {
  readonly environmentId: EnvironmentId;
  readonly driver: OnboardingAgentDriver;
  readonly providerInstanceId: ServerProvider["instanceId"];
  readonly cwd: string;
  readonly command: string;
  readonly keybindings: ServerConfig["keybindings"];
}

// Shared by the page (to enable Start) and the agents section, so both agree on what is ready.
function useWelcomeAgents(environmentId: EnvironmentId) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const managedPolicy = serverConfig?.managedPolicy;
  return {
    providers,
    serverConfig,
    ...groupWelcomeAgents(providers, serverConfig?.settings, agentName, (provider) =>
      isManagedDriverAllowed(managedPolicy, provider.driver),
    ),
  };
}

const isImportSource = Schema.is(AgentSessionSource);

// The setup card opens below a long list, so bring it into view once.
const revealOnMount = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const OLLAMA_DRIVER_KIND = ProviderDriverKind.make("ollama");
const OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const OLLAMA_TAGS_URL = `${OLLAMA_BASE_URL}/api/tags`;
const OLLAMA_PROBE_TIMEOUT_MS = 2_000;

const ollamaHardwareProfileCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:ollama:hardware-profile",
  tag: WS_METHODS.ollamaHardwareProfile,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId }) => environmentId,
  },
});

const ollamaPullModelCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:ollama:pull-model",
  tag: WS_METHODS.ollamaPullModel,
});

type OllamaProbeState =
  | { readonly status: "idle" }
  | { readonly status: "checking" }
  | {
      readonly status: "detected";
      readonly modelNames: ReadonlyArray<string>;
      readonly selectedModel: string | null;
    }
  | { readonly status: "offline" };

function normalizeWorkspacePath(path: string): string {
  return path.replace(/[\\/]+$/, "") || path;
}

function folderTitleFromPath(path: string): string {
  const normalized = normalizeWorkspacePath(path);
  const parts = normalized.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.at(-1) ?? normalized;
}

function AgentsSection({
  environmentId,
  label,
  isPrimary,
  configureInline = false,
  showLocalOllama = false,
  onImportSourceEnabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPrimary: boolean;
  readonly configureInline?: boolean;
  readonly showLocalOllama?: boolean;
  // The project scan only reads agents that are on, so turning one on can find more history.
  readonly onImportSourceEnabled: () => void;
}) {
  const { providers, serverConfig, checking, found, available } = useWelcomeAgents(environmentId);
  const gt = useGT();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [terminalSession, setTerminalSession] = useState<AgentTerminalSession | null>(null);
  const [moreOpen, setMoreOpen] = useState<boolean | null>(null);
  const [addingProvider, setAddingProvider] = useState(false);
  const [codexSetupId, setCodexSetupId] = useState<ProviderInstanceId | null>(null);
  const [configuringId, setConfiguringId] = useState<ProviderInstanceId | null>(null);
  const [cliTerminalFor, setCliTerminalFor] = useState<ProviderInstanceId | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the environment to refresh its provider list when the environment changes
  useEffect(() => {
    void refreshProviders({ environmentId, input: {} });
  }, [environmentId, refreshProviders]);

  // Opened once the finished checks find nothing, since adding an agent is then the task. A first
  // status can be wrong, so this waits for the checks, and a later check never closes it.
  if (moreOpen === null && !checking && found.length === 0) setMoreOpen(true);
  const showMore = moreOpen ?? false;
  const acpAllowed = isManagedDriverAllowed(serverConfig?.managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const stateOf = (provider: ServerProvider) => welcomeAgentState(provider, serverConfig?.settings);
  const needsInstallOrSignIn = (provider: ServerProvider) => {
    const state = stateOf(provider);
    return (
      isInstallableDriver(provider.driver) &&
      !isBrokenVersion(provider) &&
      (state === "install" || state === "signIn")
    );
  };
  // Codex's card also offers ChatGPT sign-in, which still works when the CLI check failed.
  // Codex setup stays mounted by instance while its status changes, so a sign-in that starts
  // after an install is not lost when the agent moves between groups or briefly leaves the list.
  const [lastCodex, setLastCodex] = useState<ServerProvider | null>(null);
  const listedCodex =
    codexSetupId === null
      ? undefined
      : providers?.find((provider) => provider.instanceId === codexSetupId);
  if (listedCodex !== undefined && listedCodex !== lastCodex) setLastCodex(listedCodex);
  const codexSetupProvider = codexCardProvider({
    providers,
    instanceId: codexSetupId,
    last: lastCodex,
    settings: serverConfig?.settings,
  });
  // Once the card closes, a later status change does not reopen it and move the page.
  if (listedCodex !== undefined && codexSetupProvider === null) setCodexSetupId(null);

  const configuringProvider =
    configureInline && configuringId !== null
      ? (providers?.find((provider) => provider.instanceId === configuringId) ?? null)
      : null;

  const openTerminal = (provider: ServerProvider) => {
    if (
      !isInstallableDriver(provider.driver) ||
      serverConfig === null ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    )
      return;
    setTerminalSession({
      environmentId,
      driver: provider.driver,
      providerInstanceId: provider.instanceId,
      cwd: serverConfig.cwd,
      command: provider.installed
        ? resolveOnboardingProviderLoginCommand(
            provider,
            serverConfig.settings,
            serverConfig.environment.platform.os,
          )
        : resolveOnboardingProviderInstallCommand(
            provider.driver,
            serverConfig.environment.platform.os,
          ),
      keybindings: serverConfig.keybindings,
    });
  };

  // "Use existing CLI" opens the CLI's terminal once Codex has checked the CLI.
  const cliProvider =
    cliTerminalFor === null
      ? undefined
      : providers?.find((provider) => provider.instanceId === cliTerminalFor);
  const cliStep =
    cliProvider === undefined ? "done" : cliTerminalStep(cliProvider, serverConfig?.settings);
  if (cliProvider !== undefined && cliStep !== "wait") {
    setCliTerminalFor(null);
    if (cliStep === "open") openTerminal(cliProvider);
  }

  const turnOn = async (provider: ServerProvider) => {
    if (serverConfig === null) return;
    const instance = serverConfig.settings.providerInstances[provider.instanceId] ?? {
      driver: provider.driver,
    };
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: turnedOnInstance(instance),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not turn on ${{ agent: agentName(provider) }}`,
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
      return;
    }
    void refreshProviders({ environmentId, input: { instanceId: provider.instanceId } });
    if (isImportSource(provider.driver)) onImportSourceEnabled();
  };

  // One action per agent, the same in the list and in the grid.
  const actionFor = (provider: ServerProvider) => {
    const state = stateOf(provider);
    const name = agentName(provider);
    const settingsAction = (actionLabel: string) =>
      configureInline ? (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`${{ action: actionLabel }}: ${{ agent: name }}`}
          aria-expanded={configuringId === provider.instanceId}
          onClick={() =>
            setConfiguringId((current) =>
              current === provider.instanceId ? null : provider.instanceId,
            )
          }
        >
          {configuringId === provider.instanceId ? gt`Hide` : actionLabel}
        </Button>
      ) : (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`${{ action: actionLabel }}: ${{ agent: name }}`}
          render={
            <Link
              to="/settings/providers"
              search={{ environmentId, instanceId: provider.instanceId }}
            />
          }
        >
          {actionLabel}
        </Button>
      );
    if (state === "disabled") {
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Turn on: ${{ agent: name }}`}
          disabled={!canManageProviders || serverConfig === null}
          onClick={() => void turnOn(provider)}
        >
          <T>Turn on</T>
        </Button>
      );
    }
    // Settings updates a broken CLI the way it was installed, including a custom binary path.
    if (isBrokenVersion(provider))
      return settingsAction(gt({ context: "verb, updates an agent CLI" })`Update`);
    if (serverConfig !== null && codexNeedsSetup(provider, serverConfig.settings)) {
      const open = codexSetupId === provider.instanceId;
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Set up: ${{ agent: name }}`}
          aria-expanded={open}
          onClick={() => setCodexSetupId(open ? null : provider.instanceId)}
        >
          <T>Set up</T>
        </Button>
      );
    }
    if (needsInstallOrSignIn(provider)) {
      return (
        <TerminalAction
          name={name}
          signIn={state === "signIn"}
          disabled={
            terminalSession?.providerInstanceId === provider.instanceId ||
            serverConfig === null ||
            !canOperateTerminal
          }
          onClick={() => openTerminal(provider)}
        />
      );
    }
    return settingsAction(
      state === "signIn" ? gt`Sign in` : state === "attention" ? gt`Details` : gt`Set up`,
    );
  };

  const notes = [
    !canOperateTerminal &&
    [...found, ...available].some(
      (provider) =>
        needsInstallOrSignIn(provider) || codexNeedsSetup(provider, serverConfig?.settings),
    )
      ? gt`This connection cannot control terminals.`
      : null,
    !canManageProviders &&
    (acpAllowed ||
      [...found, ...available].some(
        (provider) =>
          stateOf(provider) === "disabled" || codexNeedsSetup(provider, serverConfig?.settings),
      ))
      ? gt`This connection cannot manage agents.`
      : null,
  ].filter((note) => note !== null);

  return (
    <WelcomeSection title={gt`Agents`}>
      {found.map((provider) => (
        <AgentRow
          key={provider.instanceId}
          provider={provider}
          state={stateOf(provider)}
          action={actionFor(provider)}
        />
      ))}
      {checking && found.length === 0 ? (
        <p className="text-sm leading-10 text-muted-foreground">
          <T>
            Checking <Var>{label}</Var>…
          </T>
        </p>
      ) : null}
      {notes.map((note) => (
        <p key={note} className="pl-8 text-xs text-muted-foreground">
          {note}
        </p>
      ))}
      {showLocalOllama &&
      isManagedDriverAllowed(serverConfig?.managedPolicy, OLLAMA_DRIVER_KIND) ? (
        <LocalOllamaRow
          environmentId={environmentId}
          providers={providers}
          onRefreshProvider={(instanceId) =>
            void refreshProviders({ environmentId, input: { instanceId } })
          }
        />
      ) : null}
      <Collapsible open={showMore} onOpenChange={setMoreOpen}>
        <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <RowIcon>
            <PlusIcon className="size-4" />
          </RowIcon>
          <span
            className={cn(
              "text-sm group-hover:text-foreground",
              found.length > 0 ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {found.length > 0 ? gt`Add more agents` : gt`Set up an agent`}
          </span>
          {showMore ? null : <AgentLogoStack providers={available} acp={acpAllowed} />}
          <ChevronDownIcon className="ml-auto size-4 text-muted-foreground group-data-panel-open:rotate-180" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
            {available.map((provider) => (
              <AgentRow
                key={provider.instanceId}
                provider={provider}
                state={stateOf(provider)}
                compact
                action={actionFor(provider)}
              />
            ))}
          </div>
          {acpAllowed ? (
            <div className="flex min-h-9 items-center gap-3">
              <RowIcon>
                <ACPRegistryIcon className="size-4" />
              </RowIcon>
              <span className="min-w-0 flex-1 text-sm text-muted-foreground">
                <T>More agents in the ACP Registry</T>
              </span>
              <Button
                size="xs"
                variant="outline"
                disabled={!canManageProviders}
                onClick={() => setAddingProvider(true)}
              >
                <T>Browse</T>
              </Button>
            </div>
          ) : null}
        </CollapsiblePanel>
      </Collapsible>
      {codexSetupProvider !== null && serverConfig !== null ? (
        <div key={codexSetupProvider.instanceId} ref={revealOnMount} className="mt-2">
          <OnboardingCodexSetup
            environmentId={environmentId}
            provider={codexSetupProvider}
            serverConfig={serverConfig}
            onUseCliChange={(useCli) =>
              setCliTerminalFor(useCli ? codexSetupProvider.instanceId : null)
            }
          />
        </div>
      ) : null}
      {configuringProvider !== null && serverConfig !== null ? (
        <div key={configuringProvider.instanceId} ref={revealOnMount} className="mt-2">
          <InlineProviderConfigPanel
            environmentId={environmentId}
            environmentLabel={label}
            provider={configuringProvider}
            serverConfig={serverConfig}
            readOnly={!canManageProviders}
            onRefresh={() =>
              void refreshProviders({
                environmentId,
                input: { instanceId: configuringProvider.instanceId },
              })
            }
            onClose={() => setConfiguringId(null)}
          />
        </div>
      ) : null}
      {isPrimary ? <CliPathSetup /> : null}
      {terminalSession !== null ? (
        <AgentInstallTerminal
          key={`${terminalSession.environmentId}:${terminalSession.providerInstanceId}:${terminalSession.driver}`}
          session={terminalSession}
          onCommandFinished={() =>
            void refreshProviders({
              environmentId,
              input: { instanceId: terminalSession.providerInstanceId },
            })
          }
          onClose={() => {
            setTerminalSession(null);
            void refreshProviders({ environmentId, input: {} });
          }}
        />
      ) : null}
      {addingProvider ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={label}
          showMoreProviders={!configureInline}
          onOpenChange={setAddingProvider}
          onCreated={(_instanceId, driver) => {
            void refreshProviders({ environmentId, input: {} });
            // A new Claude Code, Codex, or Pi instance can bring more history to import.
            if (isImportSource(driver)) onImportSourceEnabled();
          }}
        />
      ) : null}
    </WelcomeSection>
  );
}

function readOllamaStringField(
  config: unknown,
  key: "baseUrl" | "defaultModel",
): string | undefined {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return undefined;
  const value = (config as Readonly<Record<string, unknown>>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function LocalOllamaRow({
  environmentId,
  providers,
  onRefreshProvider,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly onRefreshProvider: (instanceId: ProviderInstanceId) => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canReadHardwareProfile = useAtomValue(
    ollamaHardwareProfileCommand.permissionAtom(environmentId),
  );
  const canPullOllamaModel = useAtomValue(ollamaPullModelCommand.permissionAtom(environmentId));
  const fetchHardwareProfile = useAtomCommand(ollamaHardwareProfileCommand, {
    reportFailure: false,
  });
  const pullOllamaModel = useAtomCommand(ollamaPullModelCommand, {
    reportFailure: false,
  });
  const [probe, setProbe] = useState<OllamaProbeState>({ status: "idle" });
  const [isSaving, setIsSaving] = useState(false);
  const [hardwareProfile, setHardwareProfile] = useState<{
    readonly totalRamGiB: number;
  } | null>(null);
  const [pullState, setPullState] = useState<
    | { readonly status: "idle" }
    | { readonly status: "pulling"; readonly modelTag: string }
    | { readonly status: "success"; readonly modelTag: string }
    | { readonly status: "error"; readonly modelTag: string; readonly message: string }
  >({ status: "idle" });

  const loadHardwareProfile = useEffectEvent(async (targetEnvId: EnvironmentId) => {
    const result = await fetchHardwareProfile({ environmentId: targetEnvId, input: {} });
    return result._tag === "Success" ? { totalRamGiB: result.value.totalRamGiB } : null;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queries host RAM profile once when the environment session is ready to recommend an appropriately sized Ollama model
  useEffect(() => {
    if (!canReadHardwareProfile) return;
    let cancelled = false;
    void loadHardwareProfile(environmentId).then((profile) => {
      if (!cancelled && profile !== null) {
        setHardwareProfile(profile);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, canReadHardwareProfile]);

  const existingOllamaEntry = Object.entries(settings.providerInstances ?? {}).find(
    ([, instance]) => instance.driver === OLLAMA_DRIVER_KIND,
  );
  const existingOllamaProvider = (providers ?? []).find(
    (provider) => provider.driver === OLLAMA_DRIVER_KIND,
  );
  const existingConfig = existingOllamaEntry?.[1].config;
  const configuredBaseUrl = readOllamaStringField(existingConfig, "baseUrl") ?? OLLAMA_BASE_URL;
  const configuredDefaultModel = readOllamaStringField(existingConfig, "defaultModel");
  const isOllamaConfigured =
    (existingOllamaEntry !== undefined && existingOllamaEntry[1].enabled !== false) ||
    (existingOllamaProvider !== undefined && existingOllamaProvider.enabled);

  const persistOllamaInstance = async (defaultModel: string | undefined): Promise<boolean> => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return false;

    const targetInstanceId = existingOllamaEntry
      ? ProviderInstanceId.make(existingOllamaEntry[0])
      : existingOllamaProvider
        ? existingOllamaProvider.instanceId
        : ProviderInstanceId.make(
            deriveAvailableInstanceId(
              () => defaultInstanceIdForDriver(OLLAMA_DRIVER_KIND),
              "ollama",
              new Set(Object.keys(settings.providerInstances ?? {})),
            ),
          );

    const existingConfigRecord =
      existingConfig !== null &&
      typeof existingConfig === "object" &&
      !Array.isArray(existingConfig)
        ? (existingConfig as Readonly<Record<string, unknown>>)
        : {};
    const trimmedModel = defaultModel?.trim();
    const nextConfig: Record<string, unknown> = {
      ...existingConfigRecord,
      baseUrl: configuredBaseUrl,
      ...(trimmedModel ? { defaultModel: trimmedModel } : {}),
    };

    setIsSaving(true);
    const result = await persistProviderInstance({
      operation: existingOllamaEntry ? "upsert" : "create",
      instanceId: targetInstanceId,
      instance: {
        ...existingOllamaEntry?.[1],
        driver: OLLAMA_DRIVER_KIND,
        displayName: existingOllamaEntry?.[1]?.displayName ?? gt`Ollama (Local)`,
        enabled: true,
        config: nextConfig,
      },
    });
    setIsSaving(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not connect Ollama`,
          description:
            cause instanceof Error
              ? (thrownErrorMessage(cause, resolveMessage) ?? cause.message)
              : gt`The settings update failed.`,
        });
      }
      return false;
    }

    onRefreshProvider(targetInstanceId);
    return true;
  };

  const detectAndConnect = async (preferredModel?: string) => {
    if (probe.status === "checking" || isSaving) return;
    setProbe({ status: "checking" });

    const normalizedBase = configuredBaseUrl.replace(/\/+$/, "");
    const tagsUrl =
      normalizedBase === OLLAMA_BASE_URL ? OLLAMA_TAGS_URL : `${normalizedBase}/api/tags`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), OLLAMA_PROBE_TIMEOUT_MS);
    let ok = false;
    let modelNames: string[] = [];
    try {
      const response = await fetch(tagsUrl, {
        method: "GET",
        signal: controller.signal,
      });
      if (response.ok) {
        const payload = (await response.json()) as {
          readonly models?: ReadonlyArray<{ readonly name?: unknown; readonly model?: unknown }>;
        };
        ok = true;
        modelNames = Array.isArray(payload?.models)
          ? payload.models
              .map((entry) => {
                const raw = typeof entry?.name === "string" ? entry.name : entry?.model;
                return typeof raw === "string" ? raw.trim() : "";
              })
              .filter((name) => name.length > 0)
          : [];
      }
    } catch {
      ok = false;
    }
    window.clearTimeout(timer);

    if (!ok) {
      setProbe({ status: "offline" });
      return;
    }

    const chosenModel =
      (preferredModel && modelNames.includes(preferredModel)
        ? preferredModel
        : configuredDefaultModel && modelNames.includes(configuredDefaultModel)
          ? configuredDefaultModel
          : modelNames[0]) ??
      preferredModel ??
      configuredDefaultModel;
    await persistOllamaInstance(chosenModel);

    setProbe({
      status: "detected",
      modelNames,
      selectedModel: chosenModel ?? null,
    });
  };

  const handleSelectModel = async (nextModel: string) => {
    if (isSaving) return;
    setProbe((prev) => (prev.status === "detected" ? { ...prev, selectedModel: nextModel } : prev));
    await persistOllamaInstance(nextModel);
  };

  const recommendations =
    hardwareProfile !== null ? recommendLocalCodingModels(hardwareProfile.totalRamGiB) : [];
  const primaryRecommendation =
    recommendations.find((item) => item.recommended) ?? recommendations[0] ?? null;
  const roundedRamGiB = hardwareProfile !== null ? Math.round(hardwareProfile.totalRamGiB) : null;
  const isRecommendedModelInstalled =
    primaryRecommendation !== null &&
    probe.status === "detected" &&
    probe.modelNames.includes(primaryRecommendation.modelTag);

  const handlePullRecommendedModel = async () => {
    if (
      !primaryRecommendation ||
      pullState.status === "pulling" ||
      !readEnvironmentScope(environmentId, AuthSettingsWriteScope)
    ) {
      return;
    }
    const modelTag = primaryRecommendation.modelTag;
    setPullState({ status: "pulling", modelTag });
    const result = await pullOllamaModel({
      environmentId,
      input: {
        baseUrl: configuredBaseUrl,
        model: modelTag,
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const cause = squashAtomCommandFailure(result);
      setPullState({
        status: "error",
        modelTag,
        message:
          cause instanceof Error
            ? (thrownErrorMessage(cause, resolveMessage) ?? cause.message)
            : gt`Could not pull model.`,
      });
      return;
    }
    if (!result.value.ok) {
      setPullState({
        status: "error",
        modelTag,
        message: result.value.error?.trim() || result.value.status || gt`Could not pull model.`,
      });
      return;
    }
    setPullState({ status: "success", modelTag });
    await detectAndConnect(modelTag);
  };

  const detectedCount = probe.status === "detected" ? probe.modelNames.length : 0;
  const previewModels = probe.status === "detected" ? probe.modelNames.slice(0, 2).join(", ") : "";
  const activeSelectedModel =
    probe.status === "detected" ? probe.selectedModel : (configuredDefaultModel ?? null);

  return (
    <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5">
      <RowIcon>
        <ProviderInstanceIcon
          driverKind={OLLAMA_DRIVER_KIND}
          displayName="Ollama"
          badgeContent="none"
          iconClassName="size-[18px]"
        />
      </RowIcon>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-foreground">
            <T>Ollama (Local, Free)</T>
          </span>
          <Badge variant="secondary" size="sm">
            <T>Zero API keys</T>
          </Badge>
        </div>
        {primaryRecommendation && roundedRamGiB !== null ? (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" size="sm" title={primaryRecommendation.reason}>
              {gt`${{ ram: roundedRamGiB }} GiB RAM · Recommended: ${{ model: primaryRecommendation.modelTag }} (${{ size: primaryRecommendation.approxSizeLabel }})`}
            </Badge>
            {isRecommendedModelInstalled ? (
              <span className="text-2xs font-medium text-success-foreground">
                <T>Installed</T>
              </span>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={pullState.status === "pulling" || isSaving || !canPullOllamaModel}
                onClick={() => void handlePullRecommendedModel()}
              >
                {pullState.status === "pulling" ? <T>Pulling…</T> : <T>Pull</T>}
              </Button>
            )}
          </div>
        ) : null}
        {pullState.status === "success" ? (
          <p className="mt-1 text-2xs text-success-foreground">
            <T>
              Pulled{" "}
              <code className="font-mono">
                <Var>{pullState.modelTag}</Var>
              </code>{" "}
              and refreshed models.
            </T>
          </p>
        ) : pullState.status === "error" ? (
          <p className="mt-1 text-2xs text-destructive">
            <T>
              Pull failed for{" "}
              <code className="font-mono">
                <Var>{pullState.modelTag}</Var>
              </code>
              : <Var>{pullState.message}</Var>
            </T>
          </p>
        ) : null}
        <p className="text-xs leading-relaxed text-muted-foreground">
          {probe.status === "offline" ? (
            <T>
              Not running locally. Start Ollama (<code className="font-mono">ollama serve</code>)
              and retry.
            </T>
          ) : probe.status === "detected" ? (
            detectedCount > 0 ? (
              <T>
                Detected <Var>{detectedCount}</Var> local models (<Var>{previewModels}</Var>) at{" "}
                <code className="font-mono">
                  <Var>{configuredBaseUrl}</Var>
                </code>
                .
              </T>
            ) : (
              <T>
                Running at{" "}
                <code className="font-mono">
                  <Var>{configuredBaseUrl}</Var>
                </code>
                . Pull a model with <code className="font-mono">ollama pull</code>.
              </T>
            )
          ) : isOllamaConfigured ? (
            activeSelectedModel ? (
              <T>
                Configured at{" "}
                <code className="font-mono">
                  <Var>{configuredBaseUrl}</Var>
                </code>{" "}
                (<Var>{activeSelectedModel}</Var>).
              </T>
            ) : (
              <T>
                Configured at{" "}
                <code className="font-mono">
                  <Var>{configuredBaseUrl}</Var>
                </code>
                .
              </T>
            )
          ) : (
            <T>
              Run local models at <code className="font-mono">127.0.0.1:11434</code> with no cloud
              account.
            </T>
          )}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {probe.status === "detected" && probe.modelNames.length > 0 ? (
          <Select
            value={activeSelectedModel ?? probe.modelNames[0]!}
            disabled={isSaving || !canManageProviders}
            onValueChange={(value) => {
              if (value) void handleSelectModel(value);
            }}
          >
            <SelectTrigger size="xs" className="w-40" aria-label={gt`Default Ollama model`}>
              <SelectValue>{activeSelectedModel ?? probe.modelNames[0]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {probe.modelNames.map((modelName) => (
                <SelectItem key={modelName} value={modelName}>
                  {modelName}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
        {probe.status === "detected" || (isOllamaConfigured && probe.status === "idle") ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground">
            <CheckIcon className="size-3.5" aria-hidden />
            <T context="agent status">Ready</T>
          </span>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={probe.status === "checking" || isSaving || !canManageProviders}
            onClick={() => void detectAndConnect()}
          >
            {probe.status === "checking" || isSaving ? (
              <T>Checking…</T>
            ) : probe.status === "offline" ? (
              <T>Retry</T>
            ) : (
              <T>Detect Ollama</T>
            )}
          </Button>
        )}
      </div>
    </div>
  );
}

function InlineProviderConfigPanel({
  environmentId,
  environmentLabel,
  provider,
  serverConfig,
  readOnly,
  onRefresh,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly provider: ServerProvider;
  readonly serverConfig: ServerConfig;
  readonly readOnly: boolean;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const definition = providerClients.get(provider.driver);
  const existingInstance = serverConfig.settings.providerInstances[provider.instanceId] ?? {
    driver: provider.driver,
  };
  const fields = definition
    ? deriveProviderSettingsFields(definition, existingInstance.config, m)
    : [];
  const name = agentName(provider);
  const supportsAuthPanel =
    provider.driver === "acpRegistry" || provider.setup?.canAuthenticate === true;

  const saveConfig = async (nextConfig: Record<string, unknown> | undefined) => {
    if (readOnly || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: {
        ...existingInstance,
        enabled: true,
        ...(nextConfig ? { config: nextConfig } : {}),
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not save ${{ agent: name }}`,
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
      return;
    }
    onRefresh();
  };

  return (
    <div className="rounded-xl border border-border/70 bg-card/40">
      <div className="flex items-center justify-between gap-2 border-b border-border/50 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderInstanceIcon
            driverKind={provider.driver}
            displayName={name}
            iconClassName="size-4"
          />
          <span className="truncate text-xs font-medium text-foreground">{name}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" size="xs" variant="ghost" onClick={onRefresh}>
            <T>Recheck</T>
          </Button>
          <Button type="button" size="xs" variant="ghost-muted" onClick={onClose}>
            <T>Close</T>
          </Button>
        </div>
      </div>

      <div className="divide-y divide-border/50">
        {provider.driver === "antigravity" ? (
          <ProviderSetupSection
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={provider.instanceId}
            provider={provider}
            authMethod={readAntigravityAuthMethod(existingInstance.config)}
            enabled={provider.enabled}
            readOnly={readOnly}
            onEnable={() =>
              void saveConfig(
                typeof existingInstance.config === "object" && existingInstance.config !== null
                  ? (existingInstance.config as Record<string, unknown>)
                  : undefined,
              )
            }
          />
        ) : supportsAuthPanel ? (
          <ProviderAuthenticationSection
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={provider.instanceId}
            provider={provider}
            readOnly={readOnly}
          />
        ) : null}

        {definition && fields.length > 0 ? (
          <div className="p-4">
            <ProviderSettingsForm
              definition={definition}
              value={existingInstance.config}
              idPrefix={`welcome-inline-${provider.instanceId}`}
              variant="dialog"
              environmentId={environmentId}
              onChange={(nextConfig) => void saveConfig(nextConfig)}
            />
          </div>
        ) : !supportsAuthPanel && provider.driver !== "antigravity" ? (
          <p className="p-4 text-xs text-muted-foreground">
            {provider.message ??
              provider.unavailableReason ??
              gt`Configure ${{ agent: name }} in your environment, then click Recheck.`}
          </p>
        ) : null}
      </div>
    </div>
  );
}

// A quiet preview of what the fold holds; the names are inside it.
function AgentLogoStack({
  providers,
  acp,
}: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly acp: boolean;
}) {
  if (providers.length === 0 && !acp) return null;
  return (
    <span className="flex items-center gap-2 opacity-60 grayscale" aria-hidden>
      {providers.slice(0, 6).map((provider) => (
        <ProviderInstanceIcon
          key={provider.instanceId}
          driverKind={provider.driver}
          displayName={agentName(provider)}
          iconClassName="size-3.5"
        />
      ))}
      {acp ? <ACPRegistryIcon className="size-3.5" /> : null}
    </span>
  );
}

function OpenFolderCard({
  environmentId,
  disabled,
  openedFolderPath,
  onProjectOpened,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly openedFolderPath?: string | null;
  readonly onProjectOpened?: (opened: {
    readonly path: string;
    readonly projectRef: ScopedProjectRef;
  }) => void;
}) {
  const gt = useGT();
  const projects = useProjects();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const suggestChecks = useAtomCommand(workspaceSuggestChecks, { reportFailure: false });
  const canWriteProjects = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canSuggestChecks = useAtomValue(workspaceSuggestChecks.permissionAtom(environmentId));
  const [pickingFolder, setPickingFolder] = useState(false);
  const [suggestingChecks, setSuggestingChecks] = useState(false);
  const [manualPathOpen, setManualPathOpen] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [suggestedChecks, setSuggestedChecks] = useState<{
    readonly cwd: string;
    readonly gates: ReadonlyArray<VerificationGateCommand>;
    readonly applied: boolean;
  } | null>(null);

  const hasDesktopFolderPicker =
    typeof window !== "undefined" && typeof window.desktopBridge?.pickFolder === "function";

  const openFolderPath = async (rawPath: string) => {
    const trimmed = rawPath.trim();
    if (!trimmed) return;
    setFolderError(null);

    const normalized = normalizeWorkspacePath(trimmed);
    const existing = projects.find(
      (project) =>
        project.environmentId === environmentId &&
        normalizeWorkspacePath(project.workspaceRoot) === normalized,
    );

    let resolvedProjectId = existing?.id ?? null;
    if (resolvedProjectId === null) {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
        setFolderError(gt`This connection cannot open folders as projects.`);
        return;
      }
      const nextProjectId = newProjectId();
      const created = await createProject({
        environmentId,
        input: {
          projectId: nextProjectId,
          commandId: CommandId.make(`onboarding:project:create:${nextProjectId}`),
          title: folderTitleFromPath(trimmed),
          workspaceRoot: trimmed,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        },
      });
      if (created._tag !== "Success") {
        if (!isAtomCommandInterrupted(created)) {
          const cause = squashAtomCommandFailure(created);
          setFolderError(cause instanceof Error ? cause.message : gt`Could not open that folder.`);
        }
        return;
      }
      resolvedProjectId = nextProjectId;
    }

    setManualPathOpen(false);
    setManualPath("");
    onProjectOpened?.({
      path: trimmed,
      projectRef: scopeProjectRef(environmentId, resolvedProjectId),
    });

    if (canSuggestChecks) {
      setSuggestingChecks(true);
      const suggestResult = await suggestChecks({
        environmentId,
        input: { cwd: trimmed },
      });
      setSuggestingChecks(false);
      if (suggestResult._tag === "Success" && suggestResult.value.gates.length > 0) {
        setSuggestedChecks({
          cwd: trimmed,
          gates: suggestResult.value.gates,
          applied: false,
        });
      } else {
        setSuggestedChecks(null);
      }
    }
  };

  const handleOpenFolderClick = async () => {
    if (disabled || pickingFolder) return;
    if (!hasDesktopFolderPicker) {
      setManualPathOpen((open) => !open);
      return;
    }
    setPickingFolder(true);
    let picked: string | null | undefined = null;
    try {
      picked = await readLocalApi()?.dialogs.pickFolder({
        initialPath: openedFolderPath ?? null,
        targetEnvironmentId: environmentId,
      });
    } catch {
      picked = null;
    }
    setPickingFolder(false);
    if (picked) {
      await openFolderPath(picked);
    }
  };

  const applyDetectedChecks = () => {
    if (!suggestedChecks || suggestedChecks.applied || !canWriteSettings) return;
    const existing = settings.verificationGates;
    const existingIds = new Set(existing.commands.map((gate) => gate.id));
    const existingCommands = new Set(existing.commands.map((gate) => gate.command));
    const remainingSlots = Math.max(0, MAX_VERIFICATION_GATE_COMMANDS - existing.commands.length);
    const additions = suggestedChecks.gates
      .filter((gate) => !existingIds.has(gate.id) && !existingCommands.has(gate.command))
      .slice(0, remainingSlots);
    updateSettings({
      verificationGates: {
        ...existing,
        enabled: true,
        commands: [...existing.commands, ...additions],
      },
    });
    setSuggestedChecks({ ...suggestedChecks, applied: true });
    const appliedCount = additions.length > 0 ? additions.length : suggestedChecks.gates.length;
    toastManager.add({
      type: "success",
      title: gt`Project checks enabled`,
      description: gt`${plural(
        { count: appliedCount },
        {
          one: part`Enabled ${{ count: appliedCount }} verification check.`,
          other: part`Enabled ${{ count: appliedCount }} verification checks.`,
        },
      )}`,
    });
  };

  return (
    <div className="py-1">
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2">
        <RowIcon>
          <FolderOpenIcon className="size-4" />
        </RowIcon>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-foreground">
            {openedFolderPath ? <T>Workspace folder ready</T> : <T>Open a workspace folder</T>}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {openedFolderPath ? (
              <span className="font-mono text-foreground">{openedFolderPath}</span>
            ) : (
              <T>Pick a folder to start coding right away and detect project checks.</T>
            )}
          </span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || pickingFolder || !canWriteProjects}
          onClick={() => void handleOpenFolderClick()}
        >
          <FolderOpenIcon className="size-3.5" aria-hidden />
          {pickingFolder ? <T>Opening…</T> : <T>Open Folder</T>}
        </Button>
      </div>

      {manualPathOpen ? (
        <form
          className="mt-2 flex flex-wrap items-center gap-2 ps-8"
          onSubmit={(event) => {
            event.preventDefault();
            void openFolderPath(manualPath);
          }}
        >
          <Input
            size="sm"
            font="mono"
            className="min-w-0 flex-1"
            aria-label={gt`Workspace folder path`}
            placeholder={gt`/path/to/your/project`}
            value={manualPath}
            disabled={disabled}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => setManualPath(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={disabled || manualPath.trim().length === 0}
          >
            <T>Open</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            onClick={() => setManualPathOpen(false)}
          >
            <T>Cancel</T>
          </Button>
        </form>
      ) : null}

      {folderError ? <p className="mt-1.5 ps-8 text-xs text-destructive">{folderError}</p> : null}

      {suggestingChecks ? (
        <p className="mt-2 ps-8 text-xs text-muted-foreground">
          <T>Checking project for test and lint scripts…</T>
        </p>
      ) : suggestedChecks !== null && suggestedChecks.gates.length > 0 ? (
        <div className="mt-2.5 ml-8 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/50 px-3 py-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">
                {gt`${plural(
                  { count: suggestedChecks.gates.length },
                  {
                    one: part`Detected ${{ count: suggestedChecks.gates.length }} project check`,
                    other: part`Detected ${{ count: suggestedChecks.gates.length }} project checks`,
                  },
                )}`}
              </p>
              <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                {suggestedChecks.gates.map((gate) => gate.command).join(" · ")}
              </p>
            </div>
          </div>
          {suggestedChecks.applied ? (
            <Badge variant="success" size="sm">
              <CheckIcon aria-hidden />
              <T>Applied</T>
            </Badge>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled || !canWriteSettings}
              onClick={applyDetectedChecks}
            >
              <T>Apply detected project checks</T>
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

function WorkspaceProjectsBand({
  environmentId,
  scanRequested,
  scan,
  projectImport,
  isImporting,
  initiallyReviewing,
  openedFolderPath,
  onProjectOpened,
  onFind,
}: {
  readonly environmentId: EnvironmentId;
  readonly scanRequested: boolean;
  readonly scan: ReturnType<typeof useProjectScans>[number] | undefined;
  readonly projectImport: ReturnType<typeof useProjectImport>;
  readonly isImporting: boolean;
  readonly initiallyReviewing: boolean;
  readonly openedFolderPath: string | null;
  readonly onProjectOpened: (opened: {
    readonly path: string;
    readonly projectRef: ScopedProjectRef;
  }) => void;
  readonly onFind: () => void;
}) {
  const gt = useGT();
  const { count: importSourceCount } = useImportSourcesLabel(environmentId);

  return (
    <WelcomeSection title={gt`Projects`}>
      <OpenFolderCard
        environmentId={environmentId}
        disabled={isImporting}
        openedFolderPath={openedFolderPath}
        onProjectOpened={onProjectOpened}
      />
      {scanRequested ? (
        <ProjectsSection
          environmentId={environmentId}
          scan={scan}
          projectImport={projectImport}
          isImporting={isImporting}
          initiallyReviewing={initiallyReviewing}
          embedded
        />
      ) : importSourceCount > 0 ? (
        <div className="mt-2 border-t border-border/50 pt-2">
          <FindProjectsPrompt
            environmentId={environmentId}
            disabled={isImporting}
            onFind={onFind}
          />
        </div>
      ) : null}
    </WelcomeSection>
  );
}

/** Asks before reading agent history: one click finds projects and can also allow usage stats. */
function FindProjectsPrompt({
  environmentId,
  disabled,
  onFind,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onFind: () => void;
}) {
  const gt = useGT();
  const { label: importSourcesLabel } = useImportSourcesLabel(environmentId);
  const { providers, serverConfig } = useWelcomeAgents(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [includeUsage, setIncludeUsage] = useState(true);
  const usageCheckboxId = `welcome-usage-access-${environmentId}`;
  const find = async () => {
    onFind();
    if (!includeUsage || !serverConfig) return;
    const results = await Promise.all(
      (providers ?? []).flatMap((provider) => {
        if (!provider.enabled || !isImportSource(provider.driver)) return [];
        const instance = serverConfig.settings.providerInstances[provider.instanceId];
        if (instance?.usageAccess !== undefined) return [];
        return [
          persistProviderInstance({
            operation: "upsert",
            instanceId: provider.instanceId,
            instance: withProviderUsageAccess(instance, provider.driver, "allowed"),
          }),
        ];
      }),
    );
    // Discovery goes ahead either way; Usage asks again for any agent that did not save.
    if (results.some((result) => result._tag === "Failure" && !isAtomCommandInterrupted(result))) {
      toastManager.add({ type: "error", title: gt`Could not save usage access` });
    }
  };
  return (
    <>
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 py-1">
        <RowIcon>
          <FolderSearchIcon className="size-4" />
        </RowIcon>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-foreground">
            <T>Bring in your projects</T>
          </span>
          <span className="block text-xs text-muted-foreground">
            <T>
              Orbis can read your <Var>{importSourcesLabel}</Var> session history to find the
              folders you worked in, and their git remotes.
            </T>
          </span>
        </span>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => void find()}>
          <T>Find my projects</T>
        </Button>
      </div>
      <label htmlFor={usageCheckboxId} className="flex items-center gap-3 py-1 ps-8 text-xs">
        <RowIcon>
          <Checkbox
            id={usageCheckboxId}
            checked={includeUsage}
            disabled={disabled}
            onCheckedChange={(checked) => setIncludeUsage(Boolean(checked))}
          />
        </RowIcon>
        <span className="text-muted-foreground">
          <T>
            Also show my usage stats from these agents, which can read their sign-in to check limits
          </T>
        </span>
      </label>
    </>
  );
}

/** Asks before reading agent history: one click finds projects and can also allow usage stats. */
function FindProjectsSection({
  environmentId,
  disabled,
  onFind,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onFind: () => void;
}) {
  const gt = useGT();
  const { count: importSourceCount } = useImportSourcesLabel(environmentId);
  return (
    <WelcomeSection title={gt`Projects`}>
      <OpenFolderCard environmentId={environmentId} disabled={disabled} />
      {importSourceCount > 0 ? (
        <div className="mt-2 border-t border-border/50 pt-2">
          <FindProjectsPrompt environmentId={environmentId} disabled={disabled} onFind={onFind} />
        </div>
      ) : null}
    </WelcomeSection>
  );
}

function ProjectsSection({
  environmentId,
  scan,
  projectImport,
  isImporting,
  initiallyReviewing,
  embedded = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: ReturnType<typeof useProjectScans>[number] | undefined;
  readonly projectImport: ReturnType<typeof useProjectImport>;
  readonly isImporting: boolean;
  readonly initiallyReviewing: boolean;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { label: importSourcesLabel } = useImportSourcesLabel(environmentId);
  const [reviewing, setReviewing] = useState(initiallyReviewing);
  const {
    canWrite,
    candidates,
    isNew,
    recent,
    selected,
    selectedKeys,
    setSelectedKeys,
    visibleImportError,
  } = projectImport;
  const wrap = (content: ReactNode) =>
    embedded ? (
      <div className="mt-2 border-t border-border/50 pt-2">{content}</div>
    ) : (
      <WelcomeSection title={gt`Projects`}>
        <OpenFolderCard environmentId={environmentId} disabled={isImporting} />
        <div className="mt-2 border-t border-border/50 pt-2">{content}</div>
      </WelcomeSection>
    );
  if (scan === undefined) return embedded ? null : wrap(null);
  if (scan.isPending && candidates.length === 0) {
    return wrap(
      <p className="text-sm leading-10 text-muted-foreground">
        <T>
          Looking for projects in your <Var>{importSourcesLabel}</Var> history…
        </T>
      </p>,
    );
  }
  const retry = (
    <Button variant="ghost" size="sm" onClick={scan.refresh}>
      <T>Retry</T>
    </Button>
  );
  if (scan.error !== null && candidates.length === 0) {
    return wrap(
      <div
        role="alert"
        className="flex min-h-10 items-center justify-between gap-3 text-sm text-muted-foreground"
      >
        <span>{gt`Could not check projects. ${{ error: scan.error }}`}</span>
        {retry}
      </div>,
    );
  }
  if (candidates.length === 0) {
    if (scan.data?.truncated) {
      return wrap(
        <p className="text-xs leading-10 text-muted-foreground" role="status">
          {m(SCAN_LIMIT_MESSAGE)}
        </p>,
      );
    }
    return embedded ? null : (
      <WelcomeSection title={gt`Projects`}>
        <OpenFolderCard environmentId={environmentId} disabled={isImporting} />
      </WelcomeSection>
    );
  }

  const allKeys = candidates.map((candidate) => candidate.key);
  // Checking the box picks recent new projects, else any new ones, else everything listed.
  const fresh = candidates.filter(isNew);
  const defaultKeys = (recent.length > 0 ? recent : fresh.length > 0 ? fresh : candidates).map(
    (candidate) => candidate.key,
  );
  const partial =
    selected.length > 0 &&
    selected.length < candidates.length &&
    !(selected.length === defaultKeys.length && defaultKeys.every((key) => selectedKeys.has(key)));
  return wrap(
    <>
      <div className="flex min-h-10 items-center gap-3 py-1">
        <label className="flex min-w-0 flex-1 items-center gap-3">
          <RowIcon>
            <Checkbox
              checked={canWrite && selected.length > 0}
              indeterminate={canWrite && partial}
              disabled={isImporting || !canWrite}
              onCheckedChange={(checked) =>
                setSelectedKeys(new Set(checked ? defaultKeys : []), { optedOut: !checked })
              }
            />
          </RowIcon>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">
              {canWrite && selected.length > 0
                ? gt`${plural(
                    { count: selected.length },
                    {
                      one: part`Import ${{ count: selected.length }} project and their threads`,
                      other: part`Import ${{ count: selected.length }} projects and their threads`,
                    },
                  )}`
                : gt`Import projects and their threads`}
            </span>
            <span className="block text-xs text-muted-foreground">
              <T>
                From your <Var>{importSourcesLabel}</Var> history
              </T>
            </span>
          </span>
        </label>
        {canWrite ? (
          <Button
            variant="ghost-muted"
            size="xs"
            aria-expanded={reviewing}
            onClick={() => setReviewing((open) => !open)}
          >
            {reviewing
              ? gt`Hide`
              : gt`${plural(
                  { count: candidates.length },
                  {
                    one: part`Review all ${{ count: candidates.length }}`,
                    other: part`Review all ${{ count: candidates.length }}`,
                  },
                )}`}
            <ChevronDownIcon className={cn("size-3.5", reviewing && "rotate-180")} />
          </Button>
        ) : null}
      </div>
      {reviewing && canWrite ? (
        // The negative margin lines the list's checkboxes up with the one above it.
        <fieldset className="-mx-1.5 mt-1 min-w-0" disabled={isImporting}>
          <div className="flex items-center justify-between gap-3 px-2 text-xs text-muted-foreground">
            <span role="status">
              {gt`${plural(
                { selected: selected.length },
                {
                  one: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
                  other: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
                },
              )}`}
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="xs"
                disabled={selected.length === candidates.length}
                onClick={() => setSelectedKeys(new Set(allKeys))}
              >
                <T>Select all</T>
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={selected.length === 0}
                onClick={() => setSelectedKeys(new Set())}
              >
                <T>Select none</T>
              </Button>
            </div>
          </div>
          <ScrollArea scrollFade className="mt-1 h-auto max-h-80">
            <div className="space-y-0.5 pr-3">
              <ImportCandidateList
                candidates={candidates}
                selectedKeys={selectedKeys}
                onSelectionChange={setSelectedKeys}
              />
            </div>
          </ScrollArea>
        </fieldset>
      ) : null}
      {scan.data?.truncated ? (
        <p className="pl-8 text-xs text-muted-foreground" role="status">
          {m(SCAN_LIMIT_MESSAGE)}
        </p>
      ) : null}
      {scan.error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 pl-8 text-sm text-muted-foreground"
        >
          <span>{gt`Could not check projects again. ${{ error: scan.error }}`}</span>
          {retry}
        </div>
      ) : null}
      {visibleImportError ? (
        <p className="pt-1 pl-8 text-sm text-destructive">{m(visibleImportError)}</p>
      ) : null}
    </>,
  );
}

function PhoneSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <WelcomeSection title={gt`Phone`}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex min-h-10 items-center gap-3 py-1">
          <RowIcon>
            <SmartphoneIcon className="size-4" />
          </RowIcon>
          <span className="min-w-0 flex-1 text-sm font-medium text-foreground">
            <T>Use Orbis on your phone</T>
          </span>
          <CollapsibleTrigger render={<Button variant="ghost-muted" size="xs" />}>
            {open ? gt`Hide` : gt`Set up`}
            <ChevronDownIcon className={cn("size-3.5", open && "rotate-180")} />
          </CollapsibleTrigger>
        </div>
        <CollapsiblePanel>
          <div className="flex items-center gap-8 pt-2 pb-3 pl-8">
            <ol className="min-w-0 flex-1 space-y-5">
              <PhoneStep step={1}>
                <p className="text-sm text-foreground">
                  <T>Scan with your phone to get the app.</T>
                </p>
              </PhoneStep>
              <PhoneStep step={2}>
                <PhoneConnectLink environmentId={environmentId} />
              </PhoneStep>
            </ol>
            {/* One code for both stores: the link opens the store that matches the phone. */}
            <div className="shrink-0 rounded-lg bg-white p-1.5">
              <QRCodeSvg
                value={MOBILE_APP_URL}
                size={124}
                level="M"
                marginSize={2}
                title={gt`Orbis app for iPhone and Android`}
              />
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </WelcomeSection>
  );
}

function PhoneStep({ step, children }: { readonly step: number; readonly children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="w-3 shrink-0 text-sm text-muted-foreground tabular-nums">{step}</span>
      <div className="flex min-w-0 flex-col items-start gap-2">{children}</div>
    </li>
  );
}

function PhoneConnectLink({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { isLoaded, isSignedIn, userId } = useAuth({ treatPendingAsSignedOut: false });
  const gt = useGT();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const linkState = useCloudLinkState(environmentId);
  const refreshLinkState = useEffectEvent(linkState.refresh);
  // The server rechecks the tunnel every 30 s; read its latest result while this panel is open and visible.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 30 s interval that refreshes the cloud link reachability while mounted
  useEffect(() => {
    let trayHidden = false;
    let interval: number | null = null;
    const isHidden = () => trayHidden || document.visibilityState === "hidden";

    const stopPolling = () => {
      if (interval !== null) {
        window.clearInterval(interval);
        interval = null;
      }
    };

    const startPolling = () => {
      if (isHidden() || interval !== null) return;
      interval = window.setInterval(() => refreshLinkState(), 30_000);
    };

    const onVisibilityChange = () => {
      if (isHidden()) {
        stopPolling();
      } else {
        refreshLinkState();
        startPolling();
      }
    };

    const onWindowHidden = () => {
      trayHidden = true;
      stopPolling();
    };

    const onWindowShown = () => {
      trayHidden = false;
      if (!isHidden()) {
        refreshLinkState();
        startPolling();
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("orbis:window-hidden", onWindowHidden);
    window.addEventListener("orbis:window-shown", onWindowShown);

    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("orbis:window-hidden", onWindowHidden);
      window.removeEventListener("orbis:window-shown", onWindowShown);
    };
  }, []);
  const link = linkState.data;
  // The phone reaches this computer through its tunnel; older servers leave that flag out.
  const shared =
    link !== null &&
    link.linked &&
    link.linkRevoked !== true &&
    link.cloudUserId === userId &&
    link.managedTunnelActive !== false;
  // The server checks the tunnel on its own; until it has, the result is unknown.
  const reachability = shared ? link.reachability?.status : undefined;
  const settingsLink = (label: string) => (
    <Button variant="outline" size="xs" render={<Link to="/settings/access" />}>
      {label}
    </Button>
  );
  if (isSignedIn && link === null && linkState.isPending) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Checking T3 Connect…</T>
      </p>
    );
  }
  if (isSignedIn && linkState.error !== null) {
    return (
      <>
        <p className="text-sm text-foreground">
          <T>Could not check T3 Connect.</T>
        </p>
        {settingsLink(gt`Check T3 Connect`)}
      </>
    );
  }
  if (isSignedIn && reachability === "reachable") {
    return (
      <p className="flex gap-1.5 text-sm text-foreground">
        <CheckIcon className="mt-0.5 size-4 shrink-0 text-success-foreground" />
        <T>Your phone can reach this computer. Sign in to the app with the same account.</T>
      </p>
    );
  }
  if (isSignedIn && shared && reachability === undefined) {
    return (
      <p className="text-sm text-foreground">
        <T>T3 Connect is on for this computer. Sign in to the app with the same account.</T>
      </p>
    );
  }
  if (isSignedIn) {
    // Signing in alone does not share this computer, for example after "Not now".
    return (
      <>
        <p className="text-sm text-foreground">
          {shared
            ? gt`T3 Connect is on, but the app cannot reach this computer.`
            : gt`Signed in. Share this computer so the app can reach it.`}
        </p>
        {settingsLink(shared ? gt`Check T3 Connect` : gt`Set up T3 Connect`)}
      </>
    );
  }
  return (
    <>
      <p className="text-sm text-foreground">
        <T>Sign in to T3 Connect here, then in the app with the same account.</T>
      </p>
      {loadFailed ? (
        <Button variant="outline" size="xs" onClick={retryClerkLoad}>
          <T>Retry sign-in</T>
        </Button>
      ) : (
        <Button variant="outline" size="xs" disabled={!isLoaded} onClick={openAuthPrompt}>
          <T>Sign in to T3 Connect</T>
        </Button>
      )}
    </>
  );
}

// The ChatGPT card and the CLI card stay one card, so either choice can be undone here.
function OnboardingCodexSetup({
  environmentId,
  provider,
  serverConfig,
  onUseCliChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly serverConfig: ServerConfig;
  // True asks for the CLI's install or sign-in terminal once Codex has checked the CLI.
  readonly onUseCliChange: (useCli: boolean) => void;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const instanceId = provider.instanceId;
  const instance = serverConfig.settings.providerInstances[instanceId] ?? {
    driver: provider.driver,
    config: {},
  };
  const config =
    instance.config !== null && typeof instance.config === "object" ? instance.config : {};
  const mode = readCodexSetupMode(config);
  const changeMode = (setupMode: "managed" | "existing") => {
    // "Use existing CLI" also opens a terminal to install or sign in to the CLI.
    onUseCliChange(setupMode === "existing");
    const unchanged = mode === setupMode && provider.enabled;
    if (unchanged || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    // One-instance upsert keeps a provider another client added in the meantime.
    void persistProviderInstance({
      operation: "upsert",
      instanceId,
      instance: { ...instance, enabled: true, config: { ...config, enabled: true, setupMode } },
    }).then((result) => {
      if (result._tag === "Failure") {
        onUseCliChange(false);
        if (!isAtomCommandInterrupted(result)) {
          const cause = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: gt`Could not save Codex setup`,
            ...(cause instanceof Error ? { description: cause.message } : {}),
          });
        }
      }
    });
  };
  return (
    <CodexSetupSection
      presentation="onboarding"
      environmentId={environmentId}
      instanceId={instanceId}
      provider={provider}
      mode={mode}
      enabled={provider.enabled}
      readOnly={!canManageProviders}
      existingCliDisabled={!canOperateTerminal}
      displayName={agentName(provider)}
      onModeChange={changeMode}
    />
  );
}

function TerminalAction({
  name,
  signIn,
  disabled,
  onClick,
}: {
  readonly name: string;
  readonly signIn: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const label = signIn ? gt`Sign in` : gt`Install`;
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={gt`${{ action: label }}: ${{ agent: name }}`}
      disabled={disabled}
      onClick={onClick}
    >
      <TerminalIcon className="size-3.5" />
      {label}
    </Button>
  );
}

function AgentRow({
  provider,
  state,
  action,
  compact = false,
}: {
  readonly provider: ServerProvider;
  readonly state: ReturnType<typeof welcomeAgentState>;
  readonly action?: ReactNode;
  // A row in the "Add more agents" grid: the button carries the state, so no detail line.
  readonly compact?: boolean;
}) {
  const name = agentName(provider);
  const gt = useGT();
  const messages = useMessages();
  // Claude Code and Codex tiles show Install or Set up; other agents that are on say why not.
  const brokenMessage = isBrokenVersion(provider)
    ? (provider.compatibilityAdvisory?.message ?? null)
    : null;
  const detail =
    state === "install"
      ? isInstallableDriver(provider.driver)
        ? null
        : gt`Not installed`
      : compact || state === "ready" || state === "checking"
        ? null
        : state === "attention"
          ? (provider.unavailableReason ??
            brokenMessage ??
            provider.message ??
            getProviderSummary(provider, messages).headline)
          : (brokenMessage ?? getProviderSummary(provider, messages).headline);
  return (
    <div className={cn("flex items-center gap-3", compact ? "min-h-9" : "min-h-10 py-1")}>
      <RowIcon>
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={name}
          iconClassName={compact ? "size-4" : "size-[18px]"}
        />
      </RowIcon>
      <div className="min-w-0 flex-1">
        <span className={cn("block truncate text-sm text-foreground", !compact && "font-medium")}>
          {name}
        </span>
        {detail ? (
          <p className="line-clamp-2 text-xs leading-relaxed break-words text-muted-foreground">
            {detail}
          </p>
        ) : null}
      </div>
      <div className="shrink-0">
        {state === "ready" ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground">
            <CheckIcon className="size-3.5" />
            <T context="agent status">Ready</T>
          </span>
        ) : state === "checking" ? (
          <span className="text-xs text-muted-foreground">
            <T>Checking…</T>
          </span>
        ) : (
          action
        )}
      </div>
    </div>
  );
}

function AgentInstallTerminal({
  session,
  onCommandFinished,
  onClose,
}: {
  readonly session: AgentTerminalSession;
  readonly onCommandFinished: () => void;
  readonly onClose: () => void;
}) {
  const { command, cwd, driver, environmentId, keybindings, providerInstanceId } = session;
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const gt = useGT();
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const writeTerminal = useAtomCommand(terminalEnvironment.write, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const setupQueueRef = useRef(Promise.resolve());
  const setupGenerationRef = useRef(0);
  const activeSetupGenerationRef = useRef<number | null>(null);
  const [terminalId] = useState(() => `onboarding-${driver}-${randomUUID()}`);
  const threadRef = scopeThreadRef(environmentId, AGENT_ONBOARDING_THREAD_ID);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [setupState, setSetupState] = useState<
    "preparing" | "ready" | "openFailed" | "writeFailed"
  >("preparing");
  const terminalReady = setupState === "ready" || setupState === "writeFailed";
  const commandRunning = useThreadRunningTerminalIds({
    environmentId,
    threadId: AGENT_ONBOARDING_THREAD_ID,
  }).includes(terminalId);
  const commandStartedRef = useRef(false);
  const handleCommandFinished = useEffectEvent(onCommandFinished);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shell stays open after an install or sign-in, so its command exiting is the only signal to check the agent again
  useEffect(() => {
    if (commandRunning) {
      commandStartedRef.current = true;
    } else if (commandStartedRef.current) {
      commandStartedRef.current = false;
      handleCommandFinished();
    }
  }, [commandRunning]);

  // StrictMode can finish a cancelled open after replacement setup; it must not close or pre-type into that
  // session.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the setup PTY, types the command into it, and closes it on cleanup
  useEffect(() => {
    const generation = setupGenerationRef.current + 1;
    setupGenerationRef.current = generation;
    activeSetupGenerationRef.current = generation;
    // oxlint-disable-next-line react/set-state-in-effect -- A retry or a new command reopens the terminal, which shows as preparing until the open settles.
    setSetupState("preparing");

    setupQueueRef.current = setupQueueRef.current.then(async () => {
      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("openFailed");
        return;
      }
      const opened = await openTerminal({
        environmentId,
        input: {
          threadId: AGENT_ONBOARDING_THREAD_ID,
          terminalId,
          cwd,
          providerInstanceId,
        },
      });
      if (opened._tag !== "Success") {
        if (activeSetupGenerationRef.current === generation) setSetupState("openFailed");
        return;
      }

      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("writeFailed");
        return;
      }

      const wrote = await writeTerminal({
        environmentId,
        input: { threadId: AGENT_ONBOARDING_THREAD_ID, terminalId, data: command },
      });
      if (activeSetupGenerationRef.current !== generation) return;
      setSetupState(wrote._tag === "Success" ? "ready" : "writeFailed");
    });

    // Revocation leaves the PTY running; close only while terminal access remains.
    return () => {
      if (activeSetupGenerationRef.current === generation) {
        activeSetupGenerationRef.current = null;
      }
      setupQueueRef.current = setupQueueRef.current.then(async () => {
        if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
        await closeTerminal({
          environmentId,
          input: { threadId: AGENT_ONBOARDING_THREAD_ID, terminalId, deleteHistory: true },
        });
      });
    };
  }, [
    closeTerminal,
    command,
    cwd,
    environmentId,
    openTerminal,
    providerInstanceId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Retry bumps setupAttempt to open the terminal again.
    setupAttempt,
    terminalId,
    writeTerminal,
  ]);

  return (
    <div
      data-thread-terminal-drawer
      className="mt-4 overflow-hidden rounded-lg border border-border/70 bg-background text-foreground"
    >
      <div className="flex items-center justify-between border-b border-border/60 bg-background/60 px-3 py-1.5">
        <span className="text-2xs font-medium text-muted-foreground">
          {!canOperateTerminal ? (
            gt`This connection cannot control terminals.`
          ) : setupState === "writeFailed" ? (
            <T>
              Run{" "}
              <code className="rounded bg-muted px-1 font-mono">
                <Var>{command}</Var>
              </code>{" "}
              in this terminal.
            </T>
          ) : setupState === "ready" ? (
            gt`Review the command, then press Enter to run it.`
          ) : setupState === "openFailed" ? (
            gt`Could not open the setup terminal.`
          ) : (
            gt`Preparing command...`
          )}
        </span>
        <div className="flex items-center gap-1">
          {setupState === "openFailed" ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={!canOperateTerminal}
              onClick={() => {
                if (readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
                  setSetupAttempt((value) => value + 1);
                }
              }}
            >
              <T>Retry</T>
            </Button>
          ) : null}
          <Button size="xs" variant="ghost-muted" onClick={onClose}>
            <T>Close</T>
          </Button>
        </div>
      </div>
      <div className="h-64">
        {terminalReady ? (
          <TerminalViewport
            threadRef={threadRef}
            threadId={AGENT_ONBOARDING_THREAD_ID}
            terminalId={terminalId}
            terminalLabel={gt`Install ${{ agent: driver }}`}
            cwd={cwd}
            providerInstanceId={providerInstanceId}
            advancedTypography={advancedTypography}
            onSessionExited={onClose}
            autoFocus
            visible
            keybindings={keybindings}
          />
        ) : null}
      </div>
    </div>
  );
}

const IMPORT_PERMISSION_MESSAGE = msg("This connection cannot import projects or thread history.");

// Creates the selected projects, then imports each one's agent history. Owns retry state so a
// second Start resumes instead of recreating projects.
function useProjectImport({
  scans,
  importSelection,
  onImportSelectionChange,
  isImporting,
  setIsImporting,
  holdPageRef,
  onDone,
}: {
  readonly scans: ReturnType<typeof useProjectScans>;
  readonly importSelection: WelcomeImportSelection | null;
  readonly onImportSelectionChange: (next: WelcomeImportSelection) => void;
  readonly isImporting: boolean;
  readonly setIsImporting: (value: boolean) => void;
  // Blocks leaving the page; onDone releases it before landing.
  readonly holdPageRef: { current: boolean };
  readonly onDone: (
    projectRef?: ScopedProjectRef,
    importWarning?: string,
    importedThreadCount?: number,
  ) => Promise<boolean>;
}) {
  const writableEnvironments = useEnvironmentsWithScope(scans, AuthOrchestrationOperateScope);
  const gt = useGT();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const importThreads = useAtomCommand(agentSessionImport, { reportFailure: false });
  const importWarningRef = useRef("");
  // Per project, so a retry that skips finished projects still counts their threads.
  const importedThreadsRef = useRef(new Map<string, number>());
  const importedProjectsRef = useRef(new Map<string, ScopedProjectRef>());
  const projectsWithImportedHistoryRef = useRef(new Map<string, ScopedProjectRef>());
  const lastImportSelectionRef = useRef<ReadonlyArray<string>>([]);
  const projectAttemptsRef = useRef(
    new Map<string, { readonly projectId: ProjectId; readonly commandId: CommandId }>(),
  );
  const importGenerationRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bumps the import generation on mount and unmount so in-flight imports drop stale results
  useEffect(() => {
    importGenerationRef.current += 1;
    return () => {
      importGenerationRef.current += 1;
    };
  }, []);

  const { available: candidates, recent: recentActive } = partitionOnboardingProjects(
    scans.flatMap((scan) =>
      (scan.data?.candidates ?? []).map((candidate) => ({
        ...candidate,
        environmentId: scan.environmentId,
        key: onboardingProjectKey(scan.environmentId, candidate.path),
      })),
    ),
  );
  // Projects already in T3 Code stay in the list, but reopening the page does not import their
  // history again unless the user picks them. The scan can be 30 s old, so the live list decides.
  const projects = useProjects();
  const isNewProject = isNewOnboardingProject(projects);
  const isNew = (candidate: ImportCandidate) => isNewProject(candidate.environmentId, candidate);
  const recent = recentActive.filter(isNew);
  const recentKeys = new Set(recent.map((candidate) => candidate.key));
  const knownKeys = new Set(importSelection?.knownKeys);
  const pickedKeys = new Set(importSelection?.keys);
  const selected = importSelection?.optedOut
    ? []
    : candidates.filter((candidate) =>
        knownKeys.has(candidate.key)
          ? pickedKeys.has(candidate.key)
          : recentKeys.has(candidate.key),
      );
  const selectedKeys = new Set(selected.map((candidate) => candidate.key));
  const setSelectedKeys = (keys: ReadonlySet<string>, { optedOut = false } = {}) =>
    onImportSelectionChange({
      knownKeys: candidates.map((candidate) => candidate.key),
      keys: [...keys],
      optedOut,
    });

  const canWrite = scans.every((scan) => writableEnvironments.has(scan.environmentId));
  const canImport = selected.every((candidate) =>
    writableEnvironments.has(candidate.environmentId),
  );
  const visibleImportError = canWrite && canImport ? "" : IMPORT_PERMISSION_MESSAGE;

  const importedThreadTotal = () =>
    lastImportSelectionRef.current.reduce(
      (total, key) => total + (importedThreadsRef.current.get(key) ?? 0),
      0,
    );

  const finishAfterImport = () => {
    const projectRef = resolveOnboardingLandingProject(
      lastImportSelectionRef.current,
      projectsWithImportedHistoryRef.current,
      importedProjectsRef.current,
    );
    // Busy until setup is saved, so Start cannot run the import again meanwhile.
    setIsImporting(true);
    if (projectRef === undefined) {
      void onDone(undefined, importWarningRef.current, importedThreadTotal()).then((completed) => {
        if (!completed) setIsImporting(false);
      });
      return;
    }
    holdPageRef.current = true;
    const importGeneration = importGenerationRef.current;
    // waitForProject gives up after its timeout, so a project that never reaches the client
    // still finishes setup, just without landing in it.
    void waitForProject(projectRef)
      .then(
        () => projectRef,
        () => undefined,
      )
      .then(async (landing) => {
        if (importGeneration !== importGenerationRef.current) {
          holdPageRef.current = false;
          return;
        }
        const completed = await onDone(landing, importWarningRef.current, importedThreadTotal());
        if (!completed) setIsImporting(false);
      });
  };

  const runImport = async (selection: typeof candidates) => {
    if (isImporting) return;
    const hasAccess = () =>
      selection.every((candidate) =>
        readEnvironmentScope(candidate.environmentId, AuthOrchestrationOperateScope),
      );
    // The permission message shows from the session's scopes.
    const stopForDeniedAccess = () => setIsImporting(false);
    if (!hasAccess()) {
      stopForDeniedAccess();
      return;
    }
    setIsImporting(true);
    importWarningRef.current = "";
    lastImportSelectionRef.current = selection.map((candidate) => candidate.key);
    const importGeneration = importGenerationRef.current;
    const importedThreads = importedThreadsRef.current;
    const importedProjects = importedProjectsRef.current;
    const projectAttempts = projectAttemptsRef.current;
    let importedProjectsCount =
      importedProjects.size > 0
        ? selection.filter((candidate) => importedProjects.has(candidate.key)).length
        : 0;
    let skippedThreadCount = 0;
    const refreshEnvironments = new Set<EnvironmentId>();
    // Resolves false when the run stopped early: a newer run, an unmount, or lost access.
    const importEach = async () => {
      for (const candidate of selection) {
        const { environmentId } = candidate;
        if (importGeneration !== importGenerationRef.current) return false;
        if (!hasAccess()) {
          stopForDeniedAccess();
          return false;
        }
        if (importedProjects.has(candidate.key)) continue;
        let projectId = resolveOnboardingProjectId(readProjects(), environmentId, candidate);
        if (projectId === null) {
          let attempt = projectAttempts.get(candidate.key);
          if (attempt === undefined) {
            const nextProjectId = newProjectId();
            attempt = {
              projectId: nextProjectId,
              commandId: CommandId.make(`onboarding:project:create:${nextProjectId}`),
            };
            projectAttempts.set(candidate.key, attempt);
          }
          projectId = attempt.projectId;
          const result = await createProject({
            environmentId,
            input: {
              projectId,
              commandId: attempt.commandId,
              title: candidate.title,
              workspaceRoot: candidate.path,
              createWorkspaceRootIfMissing: false,
              defaultModelSelection: null,
            },
          });
          if (importGeneration !== importGenerationRef.current) return false;
          if (result._tag !== "Success") {
            if (!isAtomCommandInterrupted(result)) {
              projectAttempts.delete(candidate.key);
              refreshEnvironments.add(environmentId);
            }
            continue;
          }
        }

        if (!hasAccess()) {
          stopForDeniedAccess();
          return false;
        }
        const threadImportResult = await importThreads({
          environmentId,
          input: { projectId, expectedWorkspaceRoot: candidate.path },
        });
        if (importGeneration !== importGenerationRef.current) return false;
        if (threadImportResult._tag === "Success") {
          importedThreads.set(
            candidate.key,
            (importedThreads.get(candidate.key) ?? 0) + threadImportResult.value.importedCount,
          );
          skippedThreadCount += threadImportResult.value.skippedCount;
          if (threadImportResult.value.importedCount > 0) {
            projectsWithImportedHistoryRef.current.set(
              candidate.key,
              scopeProjectRef(environmentId, projectId),
            );
          }
          if (threadImportResult.value.skippedCount === 0) {
            importedProjectsCount += 1;
            importedProjects.set(candidate.key, scopeProjectRef(environmentId, projectId));
          }
        } else if (!isAtomCommandInterrupted(threadImportResult)) {
          projectAttempts.delete(candidate.key);
          refreshEnvironments.add(environmentId);
        }
      }
      return true;
    };
    holdPageRef.current = true;
    const completed = await importEach().finally(() => {
      holdPageRef.current = false;
    });
    if (!completed) return;
    for (const scan of scans) {
      if (refreshEnvironments.has(scan.environmentId)) scan.refresh();
    }
    setIsImporting(false);
    const importedThreadCount = importedThreadTotal();
    if (importedProjectsCount < selection.length) {
      if (importedThreadCount > 0 && skippedThreadCount > 0) {
        importWarningRef.current = `${gt`${plural(
          { count: importedThreadCount },
          {
            one: part`Imported ${{ count: importedThreadCount }} thread.`,
            other: part`Imported ${{ count: importedThreadCount }} threads.`,
          },
        )}`} ${gt`${plural(
          { count: skippedThreadCount },
          {
            one: part`${{ count: skippedThreadCount }} thread could not be imported.`,
            other: part`${{ count: skippedThreadCount }} threads could not be imported.`,
          },
        )}`}`;
      } else if (skippedThreadCount > 0) {
        importWarningRef.current = gt`${plural(
          { count: skippedThreadCount },
          {
            one: part`${{ count: skippedThreadCount }} thread could not be imported.`,
            other: part`${{ count: skippedThreadCount }} threads could not be imported.`,
          },
        )}`;
      } else if (importedThreadCount > 0) {
        importWarningRef.current = gt`${plural(
          { count: importedThreadCount },
          {
            one: part`Imported ${{ count: importedThreadCount }} thread. Some thread history could not be imported.`,
            other: part`Imported ${{ count: importedThreadCount }} threads. Some thread history could not be imported.`,
          },
        )}`;
      } else {
        importWarningRef.current = gt`Could not import thread history.`;
      }
    }
    finishAfterImport();
  };

  return {
    canWrite,
    candidates,
    isNew,
    recent,
    selected,
    selectedKeys,
    setSelectedKeys,
    visibleImportError,
    runImport,
    finishAfterImport,
  };
}

type ImportCandidate = AgentSessionProjectCandidate & {
  readonly environmentId: EnvironmentId;
  readonly key: string;
};

function ImportCandidateList({
  candidates,
  selectedKeys,
  onSelectionChange,
}: {
  readonly candidates: ReadonlyArray<ImportCandidate>;
  readonly selectedKeys: ReadonlySet<string>;
  readonly onSelectionChange: (next: ReadonlySet<string>) => void;
}) {
  const { repositories, other } = groupOnboardingProjects(candidates);
  const setKeys = (keys: ReadonlyArray<string>, checked: boolean) => {
    const next = new Set(selectedKeys);
    for (const key of keys) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    onSelectionChange(next);
  };
  const otherSelected = other.filter((candidate) => selectedKeys.has(candidate.key)).length;
  const gt = useGT();

  return (
    <>
      {repositories.map((group) => (
        <ImportRepositoryGroup
          key={group.key}
          group={group}
          selectedKeys={selectedKeys}
          onToggle={setKeys}
        />
      ))}
      {other.length > 0 ? (
        <Collapsible>
          <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40">
            <Checkbox
              checked={otherSelected === other.length}
              indeterminate={otherSelected > 0 && otherSelected < other.length}
              onCheckedChange={(checked) =>
                setKeys(
                  other.map((candidate) => candidate.key),
                  checked === true,
                )
              }
            />
            <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 text-left">
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
              <span className="truncate text-sm text-muted-foreground">
                <T>Other folders</T>
              </span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                {gt`${plural(
                  { count: other.length },
                  {
                    one: part`${{ count: other.length }} folder`,
                    other: part`${{ count: other.length }} folders`,
                  },
                )}`}
              </span>
            </CollapsibleTrigger>
          </div>
          <CollapsiblePanel>
            {other.map((candidate) => (
              <ImportCandidateRow
                key={candidate.key}
                candidate={candidate}
                path={candidate.path}
                nested
                checked={selectedKeys.has(candidate.key)}
                onCheckedChange={(checked) => setKeys([candidate.key], checked)}
              />
            ))}
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </>
  );
}

function ImportRepositoryGroup({
  group,
  selectedKeys,
  onToggle,
}: {
  readonly group: OnboardingProjectGroup<ImportCandidate>;
  readonly selectedKeys: ReadonlySet<string>;
  readonly onToggle: (keys: ReadonlyArray<string>, checked: boolean) => void;
}) {
  const keys = group.candidates.map((candidate) => candidate.key);
  const selectedCount = keys.filter((key) => selectedKeys.has(key)).length;
  const single = group.candidates.length === 1;
  const only = group.candidates[0];
  if (single && only !== undefined) {
    return (
      <ImportCandidateRow
        candidate={only}
        label={group.label}
        path={only.path}
        checked={selectedKeys.has(only.key)}
        onCheckedChange={(checked) => onToggle([only.key], checked)}
      />
    );
  }
  return (
    <Collapsible defaultOpen>
      <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40">
        <Checkbox
          checked={selectedCount === keys.length}
          indeterminate={selectedCount > 0 && selectedCount < keys.length}
          onCheckedChange={(checked) => onToggle(keys, checked === true)}
        />
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
          <span className="truncate text-sm font-medium">{group.label}</span>
          <ImportRowMeta
            sources={[...new Set(group.candidates.flatMap((c) => c.sources))]}
            threadCount={group.threadCount}
            lastActiveAt={group.lastActiveAt}
          />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        {group.candidates.map((candidate) => (
          <ImportCandidateRow
            key={candidate.key}
            candidate={candidate}
            path={candidate.path}
            nested
            checked={selectedKeys.has(candidate.key)}
            onCheckedChange={(checked) => onToggle([candidate.key], checked)}
          />
        ))}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ProjectPathText({
  path,
  className,
}: {
  readonly path: string;
  readonly className?: string;
}) {
  const { name, parent } = splitOnboardingProjectPath(path);
  return (
    <span className={cn("flex min-w-0 items-baseline font-mono", className)}>
      {parent.length > 0 ? <span className="truncate">{parent}</span> : null}
      <span className="max-w-full shrink-0 truncate">{name}</span>
    </span>
  );
}

function ImportCandidateRow({
  candidate,
  label,
  path,
  nested = false,
  checked,
  onCheckedChange,
}: {
  readonly candidate: ImportCandidate;
  readonly label?: string;
  readonly path?: string;
  readonly nested?: boolean;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40 has-disabled:cursor-default",
        nested && "pl-8",
      )}
    >
      <Checkbox checked={checked} onCheckedChange={(value) => onCheckedChange(value === true)} />
      <SharedTooltipTrigger
        render={<span className="flex min-w-0 flex-1 items-baseline gap-2 truncate" />}
        label={candidate.path}
        variant="code"
      >
        {label !== undefined ? <span className="truncate text-sm font-medium">{label}</span> : null}
        {path !== undefined ? (
          <ProjectPathText
            path={path}
            className={label === undefined ? "text-xs" : "text-2xs text-muted-foreground"}
          />
        ) : null}
      </SharedTooltipTrigger>
      <ImportRowMeta
        sources={nested ? null : candidate.sources}
        threadCount={candidate.threadCount}
        lastActiveAt={candidate.lastActiveAt}
      />
    </label>
  );
}

const IMPORT_SOURCE_NAMES: Record<AgentSessionSource, string> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  pi: "Pi",
};
// The scan reads only agents that are turned on, so name only those.
function useImportSourcesLabel(environmentId: EnvironmentId) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const sources = AgentSessionSource.literals.filter((source) =>
    providers?.some((provider) => provider.enabled && provider.driver === source),
  );
  return {
    count: sources.length,
    label: new Intl.ListFormat(useLocale(), { type: "conjunction" }).format(
      sources.map((source) => IMPORT_SOURCE_NAMES[source]),
    ),
  };
}

function ImportRowMeta({
  sources,
  threadCount,
  lastActiveAt,
}: {
  readonly sources: ReadonlyArray<AgentSessionSource> | null;
  readonly threadCount: number;
  readonly lastActiveAt: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const relative =
    lastActiveAt === null ? null : formatRelativeTime(lastActiveAt, undefined, messages);
  const age =
    relative === null
      ? ""
      : relative.suffix === null
        ? gt({ context: "relative time" })`now`
        : relative.value;
  return (
    <span className="ml-auto grid shrink-0 grid-cols-[1rem_1rem_1rem_2.5rem_2.25rem] items-center gap-x-1 text-xs text-muted-foreground tabular-nums">
      {AgentSessionSource.literals.map((source) => (
        <span key={source} className="flex size-4 items-center justify-center">
          {sources?.includes(source) ? (
            <span role="img" aria-label={IMPORT_SOURCE_NAMES[source]}>
              <ProviderInstanceIcon
                driverKind={ProviderDriverKind.make(source)}
                displayName={IMPORT_SOURCE_NAMES[source]}
                iconClassName="size-3"
              />
            </span>
          ) : null}
        </span>
      ))}
      <span className="text-right">{threadCount}</span>
      <span className="text-right whitespace-nowrap">{age}</span>
    </span>
  );
}

/** The desktop app links `t3` on a fresh install; this puts its folder on PATH when it is not. */
function CliPathSetup() {
  const { state, busy, run } = useDesktopCliCommand();
  const setup = state?.pathSetup;
  if (!setup) return null;
  return (
    <div className="flex min-h-10 items-center gap-3">
      <RowIcon>
        <TerminalIcon className="size-4" />
      </RowIcon>
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
        {setup.added ? (
          <T>
            Added to <Var>{setup.file}</Var>. Open a new terminal to use{" "}
            <code className="font-mono">t3</code>.
          </T>
        ) : (
          <T>
            Use <code className="font-mono">t3</code> from any terminal. Adds one line to{" "}
            <Var>{setup.file}</Var>.
          </T>
        )}
      </p>
      {setup.added ? null : (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => run("addToPath")}>
          <T>Add to PATH</T>
        </Button>
      )}
    </div>
  );
}
