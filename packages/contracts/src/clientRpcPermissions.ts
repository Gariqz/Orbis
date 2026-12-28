import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  [WS_METHODS.serverRunVerificationGates]: AuthTerminalOperateScope,
  [WS_METHODS.serverTestApprovalGateway]: AuthSettingsWriteScope,
  [WS_METHODS.serverMemoryRetrieve]: AuthOrchestrationReadScope,
  [WS_METHODS.serverMemoryConsolidate]: AuthSettingsWriteScope,
  [WS_METHODS.serverMemoryListProposals]: AuthOrchestrationReadScope,
  [WS_METHODS.serverMemoryResolveProposal]: AuthSettingsWriteScope,
  [WS_METHODS.serverLifeCaptureAdd]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverLifeCaptureRecap]: AuthOrchestrationReadScope,
  [WS_METHODS.serverLifeCaptureList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverLifeCaptureUndo]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverLifeCaptureMove]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverLifeRecall]: AuthOrchestrationReadScope,
  [WS_METHODS.serverDailyBrief]: AuthOrchestrationReadScope,
  [WS_METHODS.serverClipboardPush]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverClipboardLatest]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPrivacyAuditList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPrivacyPurge]: AuthSettingsWriteScope,
  [WS_METHODS.serverPrivacySetPaused]: AuthSettingsWriteScope,
  [WS_METHODS.serverCalendarUpcoming]: AuthOrchestrationReadScope,
  [WS_METHODS.serverCalendarRefresh]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverPredictionsList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPredictionsDismiss]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverPredictionsMarkPaid]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverGatewaysStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGatewaysAction]: AuthSettingsWriteScope,
  [WS_METHODS.serverGatewaysSendTest]: AuthSettingsWriteScope,
  [WS_METHODS.serverWhatsappInboxList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverWhatsappDraftsList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverWhatsappDraftApprove]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverWhatsappDraftDismiss]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverWhatsappContactTakeover]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverWhatsappBotSetGlobalPause]: AuthSettingsWriteScope,
  [WS_METHODS.serverAutomationFlowsList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverAutomationFlowsUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverAutomationFlowsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverAutomationFlowsSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverAutomationFlowsRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverAutomationFlowsGenerateFromPrompt]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverAutomationFlowsRunsList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverAutomationFlowsApproveStep]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverSkillsList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverSkillsUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverSkillsSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverSkillsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverSkillsImportMarkdown]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverSkillsExportMarkdown]: AuthOrchestrationReadScope,
  [WS_METHODS.serverUserStyleProfileGet]: AuthOrchestrationReadScope,
  [WS_METHODS.serverUserStyleProfileUpdate]: AuthSettingsWriteScope,
  [WS_METHODS.serverUserStyleProfileClear]: AuthSettingsWriteScope,
  [WS_METHODS.serverEmailGatewayDigest]: AuthOrchestrationReadScope,
  [WS_METHODS.serverEmailGatewayDraftsList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverEmailGatewayDraftCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverEmailGatewayDraftApproveSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverEmailGatewayDraftDismiss]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverTaskBacklogList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverTaskBacklogEnqueue]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverTaskBacklogCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverEventHooksList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverEventHooksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverEventHooksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverPeerFilesList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPeerFilesSearch]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPeerFilesRead]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPeerFilesTransfer]: AuthOrchestrationOperateScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.gitApplyHunk]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.workspaceSuggestChecks]: AuthFilesystemReadScope,
  [WS_METHODS.usageFleetAggregate]: AuthDiagnosticsReadScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  // Send stores and sends a report from a thread's turn: the bar of running that thread.
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
  [WS_METHODS.harnessRunPipeline]: AuthOrchestrationOperateScope,
  [WS_METHODS.harnessRunModelRace]: AuthOrchestrationOperateScope,
  [WS_METHODS.harnessPromoteWinner]: AuthSourceControlWriteScope,
  [WS_METHODS.harnessRunCrossModelReview]: AuthOrchestrationOperateScope,
  [WS_METHODS.taskContractGet]: AuthOrchestrationReadScope,
  [WS_METHODS.taskContractUpdateCriterion]: AuthOrchestrationOperateScope,
  [WS_METHODS.repoMapImpactRadius]: AuthFilesystemReadScope,
  [WS_METHODS.mcpProbeServer]: AuthOrchestrationReadScope,
  [WS_METHODS.ollamaPullModel]: AuthSettingsWriteScope,
  [WS_METHODS.ollamaHardwareProfile]: AuthOrchestrationReadScope,
  [WS_METHODS.checkpointRestoreScopedFiles]: AuthOrchestrationOperateScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeLinkPairing = Schema.decodeUnknownSync(PeerLinkLinkPairingInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const held = mcpClientScopes(decodeLinkPairing(input).access);
    return [AuthAccessWriteScope, ...held];
  }
  if (method === WS_METHODS.guestShareCreate) {
    return [AuthAccessWriteScope, AuthOrchestrationReadScope];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
