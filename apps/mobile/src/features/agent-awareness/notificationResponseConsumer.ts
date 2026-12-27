import type { NotificationResponse } from "expo-notifications";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import { extractAgentNotificationDeepLink } from "./notificationPayload";

export const ORBIS_APPROVAL_CATEGORY_ID = "orbis_approval";
export const APPROVAL_ACTION_APPROVE = "approve";
export const APPROVAL_ACTION_DENY = "deny";

const APPROVAL_CONNECT_TIMEOUT_MS = 5_000;

export class NotificationNavigationError extends Schema.TaggedError<NotificationNavigationError>()(
  "NotificationNavigationError",
  {
    operation: Schema.Literals(["read", "route", "clear"]),
    notificationId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} the last notification response.`;
  }
}

export type ApprovalActionResolution =
  | {
      readonly handled: true;
      readonly decision: "accept" | "decline";
    }
  | {
      readonly handled: false;
      readonly reason:
        | "not_approval_action"
        | "already_handled"
        | "missing_payload"
        | "offline"
        | "unauthorized"
        | "rpc_failed";
    };

const handledActionResponseKeys = new Set<string>();
let interactiveApprovalsInstalled = false;

export function isInteractiveApprovalAction(
  actionIdentifier: string | undefined,
): actionIdentifier is typeof APPROVAL_ACTION_APPROVE | typeof APPROVAL_ACTION_DENY {
  return actionIdentifier === APPROVAL_ACTION_APPROVE || actionIdentifier === APPROVAL_ACTION_DENY;
}

function approvalPayloadFromResponse(response: NotificationResponse): {
  readonly environmentId: string;
  readonly threadId: string;
  readonly requestId: string;
} | null {
  const data = response.notification?.request?.content?.data;
  if (typeof data !== "object" || data === null) {
    return null;
  }
  const record = data as Record<string, unknown>;
  const environmentId = typeof record.environmentId === "string" ? record.environmentId.trim() : "";
  const threadId = typeof record.threadId === "string" ? record.threadId.trim() : "";
  const requestId = typeof record.requestId === "string" ? record.requestId.trim() : "";
  if (environmentId.length === 0 || threadId.length === 0 || requestId.length === 0) {
    return null;
  }
  return { environmentId, threadId, requestId };
}

async function loadNotificationsModule(): Promise<typeof import("expo-notifications") | null> {
  try {
    return await import("expo-notifications");
  } catch {
    return null;
  }
}

export async function registerApprovalNotificationCategory(
  notifications?: Pick<typeof import("expo-notifications"), "setNotificationCategoryAsync">,
): Promise<void> {
  const mod = notifications ?? (await loadNotificationsModule());
  if (!mod || typeof mod.setNotificationCategoryAsync !== "function") {
    return;
  }
  try {
    await mod.setNotificationCategoryAsync(ORBIS_APPROVAL_CATEGORY_ID, [
      {
        identifier: APPROVAL_ACTION_APPROVE,
        buttonTitle: m(msg("Approve")),
        options: {
          opensAppToForeground: true,
        },
      },
      {
        identifier: APPROVAL_ACTION_DENY,
        buttonTitle: m(msg("Deny")),
        options: {
          isDestructive: true,
          opensAppToForeground: true,
        },
      },
    ]);
  } catch (error) {
    console.error("[notifications] Failed to register interactive approval category", error);
  }
}

function isTerminalOfflinePhase(phase: string | undefined): boolean {
  return phase === "offline" || phase === "error" || phase === "unsupported";
}

async function waitForEnvironmentConnected(
  environmentId: import("@t3tools/contracts").EnvironmentId,
): Promise<boolean> {
  const [
    { appAtomRegistry },
    { environmentCatalog },
    { environmentPresentations },
    { environmentConnectedAtom },
  ] = await Promise.all([
    import("../../state/atom-registry"),
    import("../../connection/catalog"),
    import("../../state/presentation"),
    import("../../state/use-remote-environment-registry"),
  ]);

  if (appAtomRegistry.get(environmentConnectedAtom(environmentId))) {
    return true;
  }

  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  if (catalog.isReady) {
    const entry = catalog.entries.get(environmentId);
    if (!entry || !entry.enabled || entry.unsupportedReason !== undefined) {
      return false;
    }
    const presentation = appAtomRegistry.get(
      environmentPresentations.presentationAtom(environmentId),
    );
    if (isTerminalOfflinePhase(presentation?.connection.phase)) {
      return false;
    }
  }

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let unsubscribeConnected: (() => void) | undefined;
    let unsubscribePresentation: (() => void) | undefined;
    let unsubscribeCatalog: (() => void) | undefined;

    const finish = (connected: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribeConnected?.();
      unsubscribePresentation?.();
      unsubscribeCatalog?.();
      resolve(connected);
    };

    const evaluate = () => {
      if (appAtomRegistry.get(environmentConnectedAtom(environmentId))) {
        finish(true);
        return;
      }
      const currentCatalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
      if (currentCatalog.isReady) {
        const entry = currentCatalog.entries.get(environmentId);
        if (!entry || !entry.enabled || entry.unsupportedReason !== undefined) {
          finish(false);
          return;
        }
        const phase = appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId))
          ?.connection.phase;
        if (isTerminalOfflinePhase(phase)) {
          finish(false);
        }
      }
    };

    const timer = setTimeout(() => finish(false), APPROVAL_CONNECT_TIMEOUT_MS);
    unsubscribeConnected = appAtomRegistry.subscribe(
      environmentConnectedAtom(environmentId),
      evaluate,
    );
    unsubscribePresentation = appAtomRegistry.subscribe(
      environmentPresentations.presentationAtom(environmentId),
      evaluate,
    );
    unsubscribeCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, evaluate);
    evaluate();
  });
}

function threadIdsFromDeepLink(deepLink: string): {
  readonly environmentId: string;
  readonly threadId: string;
} | null {
  const match = /^\/threads\/([^/]+)\/([^/]+)$/.exec(deepLink);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  try {
    const environmentId = decodeURIComponent(match[1]);
    const threadId = decodeURIComponent(match[2]);
    return environmentId.length > 0 && threadId.length > 0 ? { environmentId, threadId } : null;
  } catch {
    return null;
  }
}

async function openThreadFallbackInApp(response: NotificationResponse): Promise<void> {
  const deepLink = extractAgentNotificationDeepLink(response);
  const payload = approvalPayloadFromResponse(response);
  const target =
    payload !== null
      ? { environmentId: payload.environmentId, threadId: payload.threadId }
      : deepLink !== null
        ? threadIdsFromDeepLink(deepLink)
        : null;
  if (!target) {
    return;
  }
  const [
    { EnvironmentId, ThreadId },
    { selectWorkspaceDetail },
    { startOpeningEnvironmentThread },
    { rootNavigationRef, whenRootNavigationReady },
  ] = await Promise.all([
    import("@t3tools/contracts"),
    import("../layout/workspace/workspace-detail-selection"),
    import("../../state/threads"),
    import("../../lib/rootNavigation"),
  ]);
  const environmentId = EnvironmentId.make(target.environmentId);
  const threadId = ThreadId.make(target.threadId);
  startOpeningEnvironmentThread(environmentId, threadId);
  whenRootNavigationReady(() => {
    rootNavigationRef.dispatch(
      selectWorkspaceDetail({
        name: "Thread",
        params: {
          environmentId,
          threadId,
        },
      }),
    );
  });
}

export async function resolveInteractiveApprovalResponse(
  response: NotificationResponse,
  options?: {
    readonly onFallbackOpenThread?: (response: NotificationResponse) => void | Promise<void>;
    readonly respondToApproval?: (input: {
      readonly environmentId: string;
      readonly threadId: string;
      readonly requestId: string;
      readonly decision: "accept" | "decline";
    }) => Promise<boolean>;
  },
): Promise<ApprovalActionResolution> {
  if (!isInteractiveApprovalAction(response.actionIdentifier)) {
    return { handled: false, reason: "not_approval_action" };
  }

  const notificationId = response.notification?.request?.identifier;
  const dedupeKey = notificationId ? `${notificationId}:${response.actionIdentifier}` : null;
  if (dedupeKey && handledActionResponseKeys.has(dedupeKey)) {
    return { handled: false, reason: "already_handled" };
  }
  if (dedupeKey) {
    handledActionResponseKeys.add(dedupeKey);
  }

  const payload = approvalPayloadFromResponse(response);
  if (!payload) {
    await options?.onFallbackOpenThread?.(response);
    return { handled: false, reason: "missing_payload" };
  }

  const decision = response.actionIdentifier === APPROVAL_ACTION_APPROVE ? "accept" : "decline";

  if (options?.respondToApproval) {
    const ok = await options.respondToApproval({
      environmentId: payload.environmentId,
      threadId: payload.threadId,
      requestId: payload.requestId,
      decision,
    });
    if (ok) {
      return { handled: true, decision };
    }
    await options.onFallbackOpenThread?.(response);
    return { handled: false, reason: "rpc_failed" };
  }

  const [
    { AuthOrchestrationOperateScope, EnvironmentId, RuntimeRequestId, ThreadId },
    { runAtomCommand },
    { appAtomRegistry },
    { readEnvironmentScope },
    { threadEnvironment },
  ] = await Promise.all([
    import("@t3tools/contracts"),
    import("@t3tools/client-runtime/state/runtime"),
    import("../../state/atom-registry"),
    import("../../state/session"),
    import("../../state/threads"),
  ]);

  const environmentId = EnvironmentId.make(payload.environmentId);
  const connected = await waitForEnvironmentConnected(environmentId);
  if (!connected) {
    await (options?.onFallbackOpenThread ?? openThreadFallbackInApp)(response);
    return { handled: false, reason: "offline" };
  }

  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    await (options?.onFallbackOpenThread ?? openThreadFallbackInApp)(response);
    return { handled: false, reason: "unauthorized" };
  }

  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.respondToApproval,
    {
      environmentId,
      input: {
        threadId: ThreadId.make(payload.threadId),
        requestId: RuntimeRequestId.make(payload.requestId),
        decision,
      },
    },
    { reportFailure: false },
  );

  if (result._tag === "Success") {
    return { handled: true, decision };
  }

  await (options?.onFallbackOpenThread ?? openThreadFallbackInApp)(response);
  return { handled: false, reason: "rpc_failed" };
}

function ensureInteractiveApprovalRuntime(): void {
  if (interactiveApprovalsInstalled) {
    return;
  }
  if (typeof process !== "undefined" && Boolean(process.env?.VITEST)) {
    return;
  }
  interactiveApprovalsInstalled = true;
  void (async () => {
    const mod = await loadNotificationsModule();
    if (!mod) return;
    await registerApprovalNotificationCategory(mod);
    if (typeof mod.addNotificationResponseReceivedListener === "function") {
      mod.addNotificationResponseReceivedListener((response) => {
        if (isInteractiveApprovalAction(response.actionIdentifier)) {
          void resolveInteractiveApprovalResponse(response);
        }
      });
    }
  })();
}

export async function consumeLastAgentNotificationResponse(input: {
  readonly getLastResponse: () => Promise<NotificationResponse | null>;
  readonly clearLastResponse: () => Promise<void>;
  readonly handleResponse: (response: NotificationResponse) => void;
}): Promise<void> {
  ensureInteractiveApprovalRuntime();

  let response: NotificationResponse | null;
  try {
    response = await input.getLastResponse();
  } catch (cause) {
    console.error(new NotificationNavigationError({ operation: "read", cause }));
    return;
  }

  if (!response) {
    return;
  }

  if (isInteractiveApprovalAction(response.actionIdentifier)) {
    await resolveInteractiveApprovalResponse(response, {
      onFallbackOpenThread: () => {
        input.handleResponse(response);
      },
    });
    try {
      await input.clearLastResponse();
    } catch (cause) {
      console.error(
        new NotificationNavigationError({
          operation: "clear",
          notificationId: response.notification.request.identifier,
          cause,
        }),
      );
    }
    return;
  }

  try {
    input.handleResponse(response);
  } catch (cause) {
    console.error(
      new NotificationNavigationError({
        operation: "route",
        notificationId: response.notification.request.identifier,
        cause,
      }),
    );
    return;
  }

  try {
    await input.clearLastResponse();
  } catch (cause) {
    console.error(
      new NotificationNavigationError({
        operation: "clear",
        notificationId: response.notification.request.identifier,
        cause,
      }),
    );
  }
}
