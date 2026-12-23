import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  type MilestoneEvent,
  type OrchestrationV2DomainEvent,
  ProjectId,
  type RunId,
  type RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { classifyApprovalRisk } from "@t3tools/shared/approvalGateway";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { redactMemorySecrets } from "@t3tools/shared/selfImprovingMemory";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStoreV2 from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as CostBudgetGuard from "../workspace/CostBudgetGuard.ts";
import * as SelfImprovingMemoryService from "../workspace/SelfImprovingMemoryService.ts";

const VOICE_RUN_TIMEOUT = "5 minutes" as const;
const SUMMARY_TIMEOUT = "6 seconds" as const;
const VOICE_THREAD_TITLE = "Orbis Voice";
const MAX_FALLBACK_SUMMARY_CHARS = 260;

const VoiceBindingEntry = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  updatedAt: Schema.String,
});
type VoiceBindingEntry = typeof VoiceBindingEntry.Type;

const VoiceBindingsFile = Schema.Struct({
  bindings: Schema.Record(Schema.String, VoiceBindingEntry),
});

const decodeVoiceBindingsFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(VoiceBindingsFile),
);
const encodeVoiceBindingsFile = Schema.encodeUnknownEffect(fromJsonStringPretty(VoiceBindingsFile));

export interface VoiceAgentThreadRef {
  readonly projectId: string;
  readonly threadId: string;
  readonly projectTitle: string;
  readonly runId?: string | undefined;
}

export interface VoiceAgentDispatchInput {
  readonly text: string;
  readonly language: "id" | "en";
  readonly activeProjectId?: string | null | undefined;
  readonly activeThreadId?: string | null | undefined;
  readonly onThreadBound?: ((ref: VoiceAgentThreadRef) => Effect.Effect<void>) | undefined;
  readonly onToolPill?:
    | ((pill: {
        readonly label: string;
        readonly status: "running" | "done" | "error";
      }) => Effect.Effect<void>)
    | undefined;
  readonly onApprovalPrompt?:
    | ((prompt: {
        readonly requestId: string;
        readonly summary: string;
        readonly risk: "low" | "medium" | "high";
      }) => Effect.Effect<void>)
    | undefined;
}

export interface VoiceAgentDispatchResult {
  readonly spokenSummary: string;
  readonly threadRef: VoiceAgentThreadRef | null;
  readonly status: "completed" | "failed" | "interrupted" | "budget_blocked" | "unavailable";
}

export interface OrbisVoiceAgentServiceTestOptions {
  readonly costBudgetGuard?: CostBudgetGuard.CostBudgetGuard["Service"] | undefined;
  readonly selfImprovingMemory?:
    | SelfImprovingMemoryService.SelfImprovingMemoryService["Service"]
    | undefined;
  readonly textGeneration?: TextGeneration.TextGeneration["Service"] | undefined;
  readonly milestoneHub?: MilestoneHub.MilestoneHub["Service"] | undefined;
  readonly projectStore?: ProjectStoreV2.ProjectStoreV2["Service"] | undefined;
  readonly threadLaunch?: ThreadLaunchService.ThreadLaunchService["Service"] | undefined;
  readonly threadManagement?:
    | ThreadManagementService.ThreadManagementService["Service"]
    | undefined;
  readonly serverSettings?: ServerSettings.ServerSettingsService["Service"] | undefined;
  readonly serverConfig?: ServerConfig.ServerConfig["Service"] | undefined;
  readonly managedProjectFolders?:
    | ManagedProjectFolders.ManagedProjectFolders["Service"]
    | undefined;
}

interface PendingApprovalState {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly summary: string;
  readonly risk: "low" | "medium" | "high";
}

interface ActiveRunState {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly interruptedDeferred: Deferred.Deferred<void>;
}

interface ResolvedProjectTarget {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly row: ProjectStoreV2.ProjectRow | null;
}

export class OrbisVoiceAgentService extends Context.Service<
  OrbisVoiceAgentService,
  {
    readonly dispatchVoiceTask: (
      input: VoiceAgentDispatchInput,
    ) => Effect.Effect<VoiceAgentDispatchResult>;
    readonly respondToPendingApproval: (
      decision: "accept" | "decline",
      language: "id" | "en",
    ) => Effect.Effect<{ readonly handled: boolean; readonly spokenReply: string }>;
    readonly hasPendingApproval: Effect.Effect<boolean>;
    readonly interruptActiveRun: () => Effect.Effect<{
      readonly interrupted: boolean;
      readonly message: string;
    }>;
  }
>()("t3/voice/OrbisVoiceAgentService") {}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function matchProjectTitleInText(
  text: string,
  projects: ReadonlyArray<ProjectStoreV2.ProjectRow>,
): ProjectStoreV2.ProjectRow | undefined {
  const sorted = [...projects].sort((a, b) => b.title.trim().length - a.title.trim().length);
  for (const project of sorted) {
    const title = project.title.trim();
    if (title.length < 2) continue;
    const pattern = new RegExp(
      `(?:^|[^\\p{L}\\p{N}_])${escapeRegex(title)}(?=$|[^\\p{L}\\p{N}_])`,
      "iu",
    );
    if (pattern.test(text)) {
      return project;
    }
  }
  return undefined;
}

function pickMostRecentProject(
  projects: ReadonlyArray<ProjectStoreV2.ProjectRow>,
): ProjectStoreV2.ProjectRow | undefined {
  if (projects.length === 0) return undefined;
  let best = projects[0]!;
  let bestMs = Date.parse(best.updatedAt);
  for (let i = 1; i < projects.length; i += 1) {
    const candidate = projects[i]!;
    const candidateMs = Date.parse(candidate.updatedAt);
    if (Number.isFinite(candidateMs) && (!Number.isFinite(bestMs) || candidateMs > bestMs)) {
      best = candidate;
      bestMs = candidateMs;
    }
  }
  return best;
}

function frameVoiceAgentPrompt(text: string, language: "id" | "en"): string {
  const langLabel = language === "id" ? "Indonesian" : "English";
  return [
    `[Voice task from Orbis Live (${langLabel})]: Complete the requested work using the available workspace and tools, then conclude with a brief, direct summary of the result.`,
    "",
    text.trim(),
  ].join("\n");
}

function stripMarkdownForSpeech(raw: string): string {
  const cleaned = redactMemorySecrets(raw)
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gmu, "")
    .replace(/^\s{0,3}>\s?/gmu, "")
    .replace(/^\s*[-*+]\s+/gmu, "")
    .replace(/^\s*\d+\.\s+/gmu, "")
    .replace(/(?:\*\*|__|~~|\*|_)/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

  if (cleaned.length === 0) {
    return "";
  }

  const sentences = cleaned
    .split(/(?<=[.!?])\s+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const twoSentences = sentences.slice(0, 2).join(" ");
  if (twoSentences.length <= MAX_FALLBACK_SUMMARY_CHARS) {
    return twoSentences;
  }

  const clipped = twoSentences.slice(0, MAX_FALLBACK_SUMMARY_CHARS - 3).trimEnd();
  const lastSpace = clipped.lastIndexOf(" ");
  return `${lastSpace > 40 ? clipped.slice(0, lastSpace) : clipped}...`;
}

function buildSpeechSummaryPrompt(rawReply: string, language: "id" | "en"): string {
  const langInstruction = language === "id" ? "Indonesian (Bahasa Indonesia)" : "English";
  return `Summarize the coding/workspace agent outcome below into 1-2 crisp, natural spoken sentences in ${langInstruction}. No markdown, no bullet lists, no backticks, no file-path lists unless essential.

<agent_output>
${rawReply.slice(0, 4000)}
</agent_output>

Return only a JSON object with a single "transcription" string containing the spoken summary.`;
}

function extractDomainPillLabel(
  event: OrchestrationV2DomainEvent,
  language: "id" | "en",
): string | null {
  if (event.type !== "turn-item.updated") {
    return null;
  }
  const item = event.payload;
  switch (item.type) {
    case "command_execution": {
      const cmd = item.input.trim().split(/\r?\n/, 1)[0]?.slice(0, 48) ?? "";
      if (cmd.length === 0) return null;
      return language === "id" ? `Menjalankan: ${cmd}` : `Running: ${cmd}`;
    }
    case "file_change": {
      const fileName = item.fileName.trim();
      if (fileName.length === 0) return null;
      return language === "id" ? `Mengubah ${fileName}` : `Editing ${fileName}`;
    }
    case "subagent": {
      const progress = item.progress?.trim().slice(0, 48) ?? "";
      return progress.length > 0 ? progress : null;
    }
    default:
      return null;
  }
}

const makeWithOptions = Effect.fn("OrbisVoiceAgentService.make")(function* (
  options: OrbisVoiceAgentServiceTestOptions = {},
) {
  const buildCostBudgetOpt = yield* Effect.serviceOption(CostBudgetGuard.CostBudgetGuard);
  const buildMemoryOpt = yield* Effect.serviceOption(
    SelfImprovingMemoryService.SelfImprovingMemoryService,
  );
  const buildTextGenOpt = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  const buildMilestoneOpt = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
  const buildProjectStoreOpt = yield* Effect.serviceOption(ProjectStoreV2.ProjectStoreV2);
  const buildLaunchOpt = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
  const buildThreadsOpt = yield* Effect.serviceOption(
    ThreadManagementService.ThreadManagementService,
  );
  const buildSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const buildConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const buildManagedFoldersOpt = yield* Effect.serviceOption(
    ManagedProjectFolders.ManagedProjectFolders,
  );
  const buildFsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const buildPathOpt = yield* Effect.serviceOption(Path.Path);
  const random = yield* SecureRandom.SecureRandom;

  const resolveOpt = <Id, S>(
    tag: Context.Service<Id, S>,
    atBuild: Option.Option<S>,
    override?: S,
  ): Effect.Effect<Option.Option<S>> =>
    override !== undefined
      ? Effect.succeedSome(override)
      : Option.isSome(atBuild)
        ? Effect.succeed(atBuild)
        : Effect.serviceOption(tag);

  const nextUuid = () => random.uuidV4();

  const pendingApprovalRef = yield* Ref.make<PendingApprovalState | null>(null);
  const activeRunRef = yield* Ref.make<ActiveRunState | null>(null);
  const bindingsLock = yield* Semaphore.make(1);
  const bindingsCache = new Map<ProjectId, VoiceBindingEntry>();
  let bindingsLoaded = false;

  const resolveBindingsPath = Effect.fnUntraced(function* () {
    const configOpt = yield* resolveOpt(
      ServerConfig.ServerConfig,
      buildConfigOpt,
      options.serverConfig,
    );
    const pathOpt = yield* resolveOpt(Path.Path, buildPathOpt);
    if (Option.isNone(configOpt) || Option.isNone(pathOpt)) {
      return null;
    }
    return {
      dir: pathOpt.value.join(configOpt.value.stateDir, "voice"),
      file: pathOpt.value.join(configOpt.value.stateDir, "voice", "bindings.json"),
    };
  });

  const loadBindingsUnlocked = Effect.fnUntraced(function* () {
    if (bindingsLoaded) return;
    bindingsLoaded = true;
    const fsOpt = yield* resolveOpt(FileSystem.FileSystem, buildFsOpt);
    const paths = yield* resolveBindingsPath();
    if (Option.isNone(fsOpt) || paths === null) {
      return;
    }
    const raw = yield* fsOpt.value
      .readFileString(paths.file)
      .pipe(Effect.orElseSucceed(() => null));
    if (raw === null || raw.trim().length === 0) {
      return;
    }
    const decoded = yield* decodeVoiceBindingsFile(raw).pipe(Effect.orElseSucceed(() => null));
    if (decoded === null) {
      return;
    }
    for (const entry of Object.values(decoded.bindings)) {
      bindingsCache.set(entry.projectId, entry);
    }
  });

  const saveBindingsUnlocked = Effect.fnUntraced(function* () {
    const fsOpt = yield* resolveOpt(FileSystem.FileSystem, buildFsOpt);
    const pathOpt = yield* resolveOpt(Path.Path, buildPathOpt);
    const paths = yield* resolveBindingsPath();
    if (Option.isNone(fsOpt) || Option.isNone(pathOpt) || paths === null) {
      return;
    }
    const record: Record<string, VoiceBindingEntry> = {};
    for (const [projectId, entry] of bindingsCache) {
      record[projectId] = entry;
    }
    const serialized = yield* encodeVoiceBindingsFile({ bindings: record }).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (serialized === null) return;

    yield* fsOpt.value.makeDirectory(paths.dir, { recursive: true }).pipe(Effect.ignore);
    yield* fsOpt.value.chmod(paths.dir, 0o700).pipe(Effect.ignore);
    const platform = yield* HostProcess.Platform;
    yield* writeFileStringAtomically({
      filePath: paths.file,
      contents: serialized,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fsOpt.value),
      Effect.provideService(Path.Path, pathOpt.value),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.ignore,
    );
    yield* fsOpt.value.chmod(paths.file, 0o600).pipe(Effect.ignore);
  });

  const getPersistedThreadId = (projectId: ProjectId) =>
    bindingsLock.withPermits(1)(
      Effect.gen(function* () {
        yield* loadBindingsUnlocked();
        return bindingsCache.get(projectId)?.threadId ?? null;
      }),
    );

  const persistProjectBinding = (projectId: ProjectId, threadId: ThreadId) =>
    bindingsLock.withPermits(1)(
      Effect.gen(function* () {
        yield* loadBindingsUnlocked();
        const now = yield* DateTime.now;
        bindingsCache.set(projectId, {
          projectId,
          threadId,
          updatedAt: DateTime.formatIso(now),
        });
        yield* saveBindingsUnlocked();
      }),
    );

  const resolveTargetProject = Effect.fnUntraced(function* (
    input: VoiceAgentDispatchInput,
  ): Effect.fn.Return<ResolvedProjectTarget | null> {
    const projectStoreOpt = yield* resolveOpt(
      ProjectStoreV2.ProjectStoreV2,
      buildProjectStoreOpt,
      options.projectStore,
    );
    const managedFoldersOpt = yield* resolveOpt(
      ManagedProjectFolders.ManagedProjectFolders,
      buildManagedFoldersOpt,
      options.managedProjectFolders,
    );

    if (Option.isSome(projectStoreOpt)) {
      const allRows = yield* projectStoreOpt.value
        .list()
        .pipe(Effect.orElseSucceed((): ReadonlyArray<ProjectStoreV2.ProjectRow> => []));
      const activeRows = allRows.filter((row) => row.archivedAt === null && row.deletedAt === null);

      const activeId = input.activeProjectId?.trim() ?? "";
      if (activeId.length > 0) {
        const explicit = activeRows.find((row) => row.projectId === activeId);
        if (explicit !== undefined) {
          return {
            projectId: explicit.projectId,
            title: explicit.title,
            workspaceRoot: explicit.workspaceRoot,
            row: explicit,
          };
        }
      }

      const mentioned = matchProjectTitleInText(input.text, activeRows);
      if (mentioned !== undefined) {
        return {
          projectId: mentioned.projectId,
          title: mentioned.title,
          workspaceRoot: mentioned.workspaceRoot,
          row: mentioned,
        };
      }

      const recent = pickMostRecentProject(activeRows);
      if (recent !== undefined) {
        return {
          projectId: recent.projectId,
          title: recent.title,
          workspaceRoot: recent.workspaceRoot,
          row: recent,
        };
      }
    }

    if (Option.isSome(managedFoldersOpt)) {
      const scratch = yield* managedFoldersOpt.value.ensureScratchProject.pipe(
        Effect.map((res) => res.projectId),
        Effect.orElseSucceed(() => null),
      );
      if (scratch !== null) {
        const configOpt = yield* resolveOpt(
          ServerConfig.ServerConfig,
          buildConfigOpt,
          options.serverConfig,
        );
        return {
          projectId: scratch,
          title: "No project",
          workspaceRoot: Option.isSome(configOpt) ? configOpt.value.cwd : "",
          row: null,
        };
      }
    }

    return null;
  });

  const summarizeReplyForSpeech = Effect.fnUntraced(function* (
    rawReply: string,
    language: "id" | "en",
    cwd: string,
  ): Effect.fn.Return<string> {
    const redacted = redactMemorySecrets(rawReply).trim();
    const deterministic = stripMarkdownForSpeech(redacted);
    if (redacted.length === 0) {
      return language === "id"
        ? "Tugas selesai tanpa pesan tambahan."
        : "Task completed with no additional output.";
    }

    const textGenOpt = yield* resolveOpt(
      TextGeneration.TextGeneration,
      buildTextGenOpt,
      options.textGeneration,
    );
    if (Option.isNone(textGenOpt)) {
      return deterministic || redacted;
    }

    const settingsOpt = yield* resolveOpt(
      ServerSettings.ServerSettingsService,
      buildSettingsOpt,
      options.serverSettings,
    );
    const settings = Option.isSome(settingsOpt)
      ? yield* settingsOpt.value.getSettings.pipe(
          Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
        )
      : DEFAULT_SERVER_SETTINGS;
    const modelSelection = resolveSpeechPostProcessingModelSelection(settings);

    const fsOpt = yield* resolveOpt(FileSystem.FileSystem, buildFsOpt);
    const aiResult = yield* Effect.scoped(
      Effect.gen(function* () {
        const targetCwd =
          cwd.trim().length > 0
            ? cwd
            : Option.isSome(fsOpt)
              ? yield* fsOpt.value.makeTempDirectoryScoped({ prefix: "t3-orbis-summary-" })
              : ".";
        return yield* textGenOpt.value.generateTranscriptionPostProcessing({
          cwd: targetCwd,
          modelSelection,
          prompt: buildSpeechSummaryPrompt(redacted, language),
        });
      }),
    ).pipe(Effect.timeoutOption(SUMMARY_TIMEOUT), Effect.result);

    if (Result.isSuccess(aiResult) && Option.isSome(aiResult.success)) {
      const summarized = stripMarkdownForSpeech(aiResult.success.value.transcription);
      if (summarized.length > 0) {
        return summarized;
      }
    }

    return deterministic || redacted;
  });

  const readPendingApprovalSummary = Effect.fnUntraced(function* (
    threads: ThreadManagementService.ThreadManagementService["Service"],
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    language: "id" | "en",
  ) {
    const records = yield* threads
      .getThreadRecords(threadId, ["runtimeRequests", "turnItems"], {
        turnItemTypes: ["approval_request", "command_execution", "file_change"],
      })
      .pipe(Effect.orElseSucceed(() => null));

    const approvalItem = records?.turnItems.find(
      (item) => item.type === "approval_request" && item.requestId === requestId,
    );
    const runtimeRequest = records?.runtimeRequests.find((req) => req.id === requestId);
    const relatedCommand = records?.turnItems.findLast(
      (item) =>
        item.type === "command_execution" &&
        (approvalItem === undefined || item.nodeId === approvalItem.nodeId),
    );
    const relatedFile = records?.turnItems.findLast(
      (item) =>
        item.type === "file_change" &&
        (approvalItem === undefined || item.nodeId === approvalItem.nodeId),
    );

    const command =
      relatedCommand?.type === "command_execution" ? relatedCommand.input.trim() : undefined;
    const filePath = relatedFile?.type === "file_change" ? relatedFile.fileName.trim() : undefined;
    const detail =
      approvalItem?.type === "approval_request"
        ? (approvalItem.prompt ?? approvalItem.reason ?? filePath)
        : filePath;

    const assessment = classifyApprovalRisk({
      command,
      detail,
      requestKind:
        approvalItem?.type === "approval_request" ? approvalItem.requestKind : runtimeRequest?.kind,
      pushHooks: approvalItem?.type === "approval_request" ? approvalItem.pushHooks : undefined,
    });

    const fallbackSummary =
      language === "id"
        ? "Agen meminta izin untuk menjalankan aksi."
        : "Agent is waiting for tool approval.";
    const rawSummary = command
      ? language === "id"
        ? `Izinkan perintah: ${command.slice(0, 120)}?`
        : `Approve command: ${command.slice(0, 120)}?`
      : detail
        ? stripMarkdownForSpeech(detail)
        : fallbackSummary;

    return {
      summary: rawSummary.length > 0 ? rawSummary : fallbackSummary,
      risk: assessment.level,
    };
  });

  const readAssistantOutcomeText = Effect.fnUntraced(function* (
    threads: ThreadManagementService.ThreadManagementService["Service"],
    threadId: ThreadId,
    runId: RunId,
  ): Effect.fn.Return<string | null> {
    const records = yield* threads
      .getThreadRecords(threadId, ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null) return null;
    const matchingRun = records.messages.findLast(
      (message) =>
        message.role === "assistant" && message.runId === runId && message.text.trim().length > 0,
    );
    if (matchingRun !== undefined) {
      return matchingRun.text;
    }
    const latest = records.messages.findLast(
      (message) => message.role === "assistant" && message.text.trim().length > 0,
    );
    return latest?.text ?? null;
  });

  const readRunFailureDetail = Effect.fnUntraced(function* (
    threads: ThreadManagementService.ThreadManagementService["Service"],
    threadId: ThreadId,
    runId: RunId,
  ): Effect.fn.Return<string | null> {
    const records = yield* threads
      .getThreadRecords(threadId, ["turnItems"], {
        runIds: [runId],
        turnItemTypes: ["error"],
      })
      .pipe(Effect.orElseSucceed(() => null));
    const errorItem = records?.turnItems.findLast(
      (item) => item.type === "error" && (item.runId === null || item.runId === runId),
    );
    if (errorItem?.type === "error") {
      const msg = errorItem.failure.message.trim();
      if (msg.length > 0) return msg;
    }
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    const shellError = shell?.lastError?.trim() ?? "";
    return shellError.length > 0 ? shellError : null;
  });

  const emitToolPill = (
    input: VoiceAgentDispatchInput,
    label: string,
    status: "running" | "done" | "error",
  ) => (input.onToolPill ? input.onToolPill({ label, status }).pipe(Effect.ignore) : Effect.void);

  const dispatchVoiceTask: OrbisVoiceAgentService["Service"]["dispatchVoiceTask"] = Effect.fn(
    "OrbisVoiceAgentService.dispatchVoiceTask",
  )(function* (input) {
    const costBudgetOpt = yield* resolveOpt(
      CostBudgetGuard.CostBudgetGuard,
      buildCostBudgetOpt,
      options.costBudgetGuard,
    );
    if (Option.isSome(costBudgetOpt)) {
      const budgetExit = yield* costBudgetOpt.value
        .checkDispatch({ overrideCostBudget: false })
        .pipe(Effect.exit);
      if (Exit.isFailure(budgetExit)) {
        return {
          spokenSummary:
            input.language === "id"
              ? "Batas anggaran bulanan telah tercapai. Tugas agen diblokir sementara."
              : "Monthly cost budget limit reached. Agent task was blocked by the budget guard.",
          threadRef: null,
          status: "budget_blocked",
        };
      }
    }

    const targetProject = yield* resolveTargetProject(input);
    if (targetProject === null) {
      return {
        spokenSummary:
          input.language === "id"
            ? "Belum ada proyek aktif. Tambahkan proyek di Orbis terlebih dahulu."
            : "No active projects found. Add a project in Orbis first.",
        threadRef: null,
        status: "unavailable",
      };
    }

    const launchOpt = yield* resolveOpt(
      ThreadLaunchService.ThreadLaunchService,
      buildLaunchOpt,
      options.threadLaunch,
    );
    const threadsOpt = yield* resolveOpt(
      ThreadManagementService.ThreadManagementService,
      buildThreadsOpt,
      options.threadManagement,
    );
    if (Option.isNone(launchOpt) && Option.isNone(threadsOpt)) {
      return {
        spokenSummary:
          input.language === "id"
            ? "Layanan agen orkestrasi belum tersedia saat ini."
            : "Agent orchestration services are currently unavailable.",
        threadRef: null,
        status: "unavailable",
      };
    }

    const isThreadValidForProject = Effect.fnUntraced(function* (threadId: ThreadId) {
      if (Option.isNone(threadsOpt)) return false;
      const shell = yield* threadsOpt.value
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      return (
        shell !== null &&
        shell.deletedAt === null &&
        shell.archivedAt === null &&
        shell.projectId === targetProject.projectId
      );
    });

    let reusableThreadId: ThreadId | null = null;
    const requestedThreadId = input.activeThreadId?.trim() ?? "";
    if (requestedThreadId.length > 0) {
      const candidate = ThreadId.make(requestedThreadId);
      if (yield* isThreadValidForProject(candidate)) {
        reusableThreadId = candidate;
      }
    }

    if (reusableThreadId === null) {
      const persistedId = yield* getPersistedThreadId(targetProject.projectId);
      if (persistedId !== null && (yield* isThreadValidForProject(persistedId))) {
        reusableThreadId = persistedId;
      }
    }

    if (reusableThreadId === null && Option.isNone(launchOpt)) {
      return {
        spokenSummary:
          input.language === "id"
            ? "Layanan peluncuran thread belum tersedia saat ini."
            : "Thread launch service is currently unavailable.",
        threadRef: null,
        status: "unavailable",
      };
    }

    const framedPrompt = frameVoiceAgentPrompt(input.text, input.language);
    const memoryOpt = yield* resolveOpt(
      SelfImprovingMemoryService.SelfImprovingMemoryService,
      buildMemoryOpt,
      options.selfImprovingMemory,
    );
    const promptText = Option.isSome(memoryOpt)
      ? yield* memoryOpt.value
          .augmentPromptForThread({
            ...(reusableThreadId !== null ? { threadId: reusableThreadId } : {}),
            projectId: targetProject.projectId,
            projectName: targetProject.title,
            text: framedPrompt,
          })
          .pipe(Effect.orElseSucceed(() => framedPrompt))
      : framedPrompt;

    const settingsOpt = yield* resolveOpt(
      ServerSettings.ServerSettingsService,
      buildSettingsOpt,
      options.serverSettings,
    );
    const settings = Option.isSome(settingsOpt)
      ? yield* settingsOpt.value.getSettings.pipe(
          Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
        )
      : DEFAULT_SERVER_SETTINGS;
    const resolvedSettings = resolveProjectSettings(
      settings,
      targetProject.projectId,
      targetProject.row,
    );
    const modelSelection =
      resolvedSettings.settings.defaultModelSelection ??
      resolvedSettings.settings.fallbackModelSelection ??
      resolvedSettings.settings.textGenerationModelSelection;
    const runtimeMode = resolvedSettings.settings.defaultRuntimeMode;

    const milestoneOpt = yield* resolveOpt(
      MilestoneHub.MilestoneHub,
      buildMilestoneOpt,
      options.milestoneHub,
    );

    const candidateThreadId = reusableThreadId ?? ThreadId.make(yield* nextUuid());
    const interruptedDeferred = yield* Deferred.make<void>();
    let boundThreadId = candidateThreadId;
    let expectedRunId: RunId | null = null;
    let lastPillLabel = "";

    const outcome = yield* Effect.scoped(
      Effect.gen(function* () {
        // Subscribe before launch/send so synchronous or immediate events are never missed.
        const milestoneStreamOpt = Option.isSome(milestoneOpt)
          ? Option.some(
              yield* milestoneOpt.value.subscribe({
                types: ["thread.run_settled", "thread.needs_input", "thread.input_resolved"],
              }),
            )
          : Option.none<Stream.Stream<MilestoneEvent>>();

        const token = yield* nextUuid();
        if (reusableThreadId !== null && Option.isSome(threadsOpt)) {
          const sent = yield* threadsOpt.value
            .sendToThread({
              projectId: targetProject.projectId,
              commandId: CommandId.make(`orbis-voice-send:${token}`),
              threadId: reusableThreadId,
              messageId: MessageId.make(`orbis-voice-msg:${token}`),
              text: promptText,
              attachments: [],
              mode: "auto",
              createdBy: "user",
              creationSource: "server",
            })
            .pipe(Effect.result);
          if (Result.isFailure(sent)) {
            return {
              spokenSummary:
                input.language === "id"
                  ? "Gagal mengirim perintah ke thread agen."
                  : "Failed to dispatch task to the agent thread.",
              threadRef: null,
              status: "failed" as const,
            };
          }
          boundThreadId = reusableThreadId;
          expectedRunId = sent.success.run.id;
        } else {
          if (Option.isNone(launchOpt)) {
            return {
              spokenSummary:
                input.language === "id"
                  ? "Layanan peluncuran thread belum tersedia saat ini."
                  : "Thread launch service is currently unavailable.",
              threadRef: null,
              status: "unavailable" as const,
            };
          }
          const launched = yield* launchOpt.value
            .launch({
              commandId: CommandId.make(`orbis-voice-launch:${token}`),
              threadId: candidateThreadId,
              projectId: targetProject.projectId,
              title: VOICE_THREAD_TITLE,
              titleRenamed: true,
              generateTitle: false,
              modelSelection,
              runtimeMode,
              interactionMode: "default",
              workspaceStrategy: { type: "root" },
              initialMessage: {
                messageId: MessageId.make(`orbis-voice-msg:${token}`),
                text: promptText,
                attachments: [],
              },
              createdBy: "user",
              creationSource: "server",
            })
            .pipe(Effect.result);
          if (Result.isFailure(launched)) {
            return {
              spokenSummary:
                input.language === "id"
                  ? "Gagal memulai thread agen baru."
                  : "Failed to launch a new agent thread.",
              threadRef: null,
              status: "failed" as const,
            };
          }
          boundThreadId = launched.success.threadId;
          expectedRunId = launched.success.projection.runs.at(-1)?.id ?? null;
          yield* persistProjectBinding(targetProject.projectId, boundThreadId);
        }

        const activeRun: ActiveRunState = {
          projectId: targetProject.projectId,
          threadId: boundThreadId,
          runId: expectedRunId,
          interruptedDeferred,
        };
        yield* Ref.set(activeRunRef, activeRun);

        const threadRef: VoiceAgentThreadRef = {
          projectId: targetProject.projectId,
          threadId: boundThreadId,
          projectTitle: targetProject.title,
          ...(expectedRunId !== null ? { runId: expectedRunId } : {}),
        };
        if (input.onThreadBound) {
          yield* input.onThreadBound(threadRef).pipe(Effect.ignore);
        }
        yield* emitToolPill(
          input,
          input.language === "id" ? "Bekerja..." : "Working...",
          "running",
        );

        let domainFiber: Fiber.Fiber<void, never> | null = null;
        if (Option.isSome(threadsOpt) && input.onToolPill) {
          const domainStream = yield* Effect.try({
            try: () => threadsOpt.value.streamDomainEvents,
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (domainStream !== null) {
            domainFiber = yield* domainStream.pipe(
              // Shares the enclosing dispatchVoiceTask span; per-event work stays untraced.
              Stream.runForEach(
                Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
                  if (event.threadId !== boundThreadId) return;
                  const label = extractDomainPillLabel(event, input.language);
                  if (label !== null && label !== lastPillLabel) {
                    lastPillLabel = label;
                    yield* emitToolPill(input, label, "running");
                  }
                }),
              ),
              Effect.ignoreCause,
              Effect.forkScoped,
            );
          }
        }

        if (Option.isNone(milestoneStreamOpt)) {
          if (domainFiber !== null) {
            yield* Fiber.interrupt(domainFiber).pipe(Effect.ignore);
          }
          return {
            spokenSummary:
              input.language === "id"
                ? `Tugas dikirim ke proyek ${targetProject.title}.`
                : `Task dispatched to ${targetProject.title}.`,
            threadRef,
            status: "completed" as const,
          };
        }

        const settledDeferred =
          yield* Deferred.make<Extract<MilestoneEvent, { readonly type: "thread.run_settled" }>>();

        const milestoneFiber = yield* milestoneStreamOpt.value.pipe(
          // Shares the enclosing dispatchVoiceTask span; per-milestone handling stays untraced.
          Stream.runForEach(
            Effect.fnUntraced(function* (event) {
              if (event.threadId !== boundThreadId) return;

              if (event.type === "thread.needs_input") {
                if (event.kind !== "approval") return;
                const summaryInfo = Option.isSome(threadsOpt)
                  ? yield* readPendingApprovalSummary(
                      threadsOpt.value,
                      boundThreadId,
                      event.requestId,
                      input.language,
                    )
                  : {
                      summary:
                        input.language === "id"
                          ? "Agen meminta izin untuk melanjutkan."
                          : "Agent is waiting for tool approval.",
                      risk: "medium" as const,
                    };

                yield* Ref.set(pendingApprovalRef, {
                  projectId: targetProject.projectId,
                  threadId: boundThreadId,
                  requestId: event.requestId,
                  summary: summaryInfo.summary,
                  risk: summaryInfo.risk,
                });
                yield* emitToolPill(
                  input,
                  input.language === "id" ? "Menunggu izin" : "Approval needed",
                  "running",
                );
                if (input.onApprovalPrompt) {
                  yield* input
                    .onApprovalPrompt({
                      requestId: event.requestId,
                      summary: summaryInfo.summary,
                      risk: summaryInfo.risk,
                    })
                    .pipe(Effect.ignore);
                }
                return;
              }

              if (event.type === "thread.input_resolved") {
                yield* Ref.update(pendingApprovalRef, (current) =>
                  current?.requestId === event.requestId ? null : current,
                );
                return;
              }

              if (event.type === "thread.run_settled") {
                if (expectedRunId !== null && event.runId !== expectedRunId) {
                  return;
                }
                yield* Deferred.succeed(settledDeferred, event).pipe(Effect.ignore);
              }
            }),
          ),
          Effect.ignoreCause,
          Effect.forkScoped,
        );

        const waitOutcome = yield* Effect.raceFirst(
          Deferred.await(settledDeferred).pipe(
            Effect.map((event) => ({ kind: "settled" as const, event })),
          ),
          Deferred.await(interruptedDeferred).pipe(
            Effect.map(() => ({ kind: "interrupted" as const })),
          ),
        ).pipe(
          Effect.timeoutOption(VOICE_RUN_TIMEOUT),
          Effect.ensuring(
            Effect.all(
              [
                Fiber.interrupt(milestoneFiber).pipe(Effect.ignore),
                ...(domainFiber !== null ? [Fiber.interrupt(domainFiber).pipe(Effect.ignore)] : []),
              ],
              { concurrency: "unbounded", discard: true },
            ),
          ),
        );

        if (Option.isNone(waitOutcome)) {
          yield* emitToolPill(
            input,
            input.language === "id" ? "Waktu habis" : "Timed out",
            "error",
          );
          return {
            spokenSummary:
              input.language === "id"
                ? "Tugas agen melebihi batas waktu tunggu suara, tetapi masih berjalan di thread."
                : "Voice wait timed out, though the agent run may still continue in the thread.",
            threadRef,
            status: "failed" as const,
          };
        }

        if (waitOutcome.value.kind === "interrupted") {
          yield* emitToolPill(input, input.language === "id" ? "Dihentikan" : "Stopped", "error");
          return {
            spokenSummary:
              input.language === "id"
                ? "Eksekusi agen dihentikan."
                : "Agent execution was interrupted.",
            threadRef,
            status: "interrupted" as const,
          };
        }

        const settled = waitOutcome.value.event;
        const settledThreadRef: VoiceAgentThreadRef = {
          ...threadRef,
          runId: settled.runId,
        };

        if (settled.outcome === "completed") {
          const rawReply = Option.isSome(threadsOpt)
            ? yield* readAssistantOutcomeText(threadsOpt.value, boundThreadId, settled.runId)
            : null;
          yield* emitToolPill(input, input.language === "id" ? "Selesai" : "Done", "done");
          const spokenSummary = yield* summarizeReplyForSpeech(
            rawReply ?? "",
            input.language,
            targetProject.workspaceRoot,
          );
          return {
            spokenSummary,
            threadRef: settledThreadRef,
            status: "completed" as const,
          };
        }

        if (settled.outcome === "interrupted" || settled.outcome === "cancelled") {
          yield* emitToolPill(input, input.language === "id" ? "Dihentikan" : "Stopped", "error");
          return {
            spokenSummary:
              input.language === "id"
                ? "Eksekusi agen dihentikan."
                : "Agent execution was stopped.",
            threadRef: settledThreadRef,
            status: "interrupted" as const,
          };
        }

        const failureDetail = Option.isSome(threadsOpt)
          ? yield* readRunFailureDetail(threadsOpt.value, boundThreadId, settled.runId)
          : null;
        yield* emitToolPill(input, input.language === "id" ? "Gagal" : "Failed", "error");
        const detailSuffix = failureDetail ? ` ${stripMarkdownForSpeech(failureDetail)}` : "";
        return {
          spokenSummary:
            input.language === "id"
              ? `Tugas agen gagal.${detailSuffix}`
              : `Agent task failed.${detailSuffix}`,
          threadRef: settledThreadRef,
          status: "failed" as const,
        };
      }),
    ).pipe(
      Effect.ensuring(
        Effect.all(
          [
            Ref.update(activeRunRef, (current) =>
              current?.interruptedDeferred === interruptedDeferred ? null : current,
            ),
            Ref.update(pendingApprovalRef, (current) =>
              current?.threadId === boundThreadId ? null : current,
            ),
          ],
          { concurrency: "unbounded", discard: true },
        ),
      ),
    );

    return outcome;
  });

  const respondToPendingApproval: OrbisVoiceAgentService["Service"]["respondToPendingApproval"] =
    Effect.fn("OrbisVoiceAgentService.respondToPendingApproval")(function* (decision, language) {
      const pending = yield* Ref.get(pendingApprovalRef);
      if (pending === null) {
        return {
          handled: false,
          spokenReply:
            language === "id"
              ? "Tidak ada permintaan izin yang sedang menunggu."
              : "There is no pending approval request.",
        };
      }

      const threadsOpt = yield* resolveOpt(
        ThreadManagementService.ThreadManagementService,
        buildThreadsOpt,
        options.threadManagement,
      );
      if (Option.isNone(threadsOpt)) {
        return {
          handled: false,
          spokenReply:
            language === "id"
              ? "Layanan manajemen thread belum tersedia."
              : "Thread management service is unavailable.",
        };
      }

      const token = yield* nextUuid();
      const responded = yield* threadsOpt.value
        .dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`orbis-voice-resp:${token}`),
          threadId: pending.threadId,
          requestId: pending.requestId,
          decision,
        })
        .pipe(Effect.result);

      yield* Ref.update(pendingApprovalRef, (current) =>
        current?.requestId === pending.requestId ? null : current,
      );

      if (Result.isFailure(responded)) {
        return {
          handled: false,
          spokenReply:
            language === "id"
              ? "Gagal mengirim keputusan izin ke agen."
              : "Failed to deliver approval response to the agent.",
        };
      }

      return {
        handled: true,
        spokenReply:
          decision === "accept"
            ? language === "id"
              ? "Disetujui, melanjutkan eksekusi."
              : "Approved, continuing execution."
            : language === "id"
              ? "Ditolak, aksi dibatalkan."
              : "Declined, action cancelled.",
      };
    });

  const hasPendingApproval: OrbisVoiceAgentService["Service"]["hasPendingApproval"] = Ref.get(
    pendingApprovalRef,
  ).pipe(Effect.map((pending) => pending !== null));

  const interruptActiveRun: OrbisVoiceAgentService["Service"]["interruptActiveRun"] = Effect.fn(
    "OrbisVoiceAgentService.interruptActiveRun",
  )(function* () {
    const activeRun = yield* Ref.getAndSet(activeRunRef, null);
    yield* Ref.set(pendingApprovalRef, null);
    if (activeRun === null) {
      return {
        interrupted: false,
        message: "No active voice agent run.",
      };
    }

    yield* Deferred.succeed(activeRun.interruptedDeferred, undefined).pipe(Effect.ignore);

    const threadsOpt = yield* resolveOpt(
      ThreadManagementService.ThreadManagementService,
      buildThreadsOpt,
      options.threadManagement,
    );
    if (Option.isNone(threadsOpt)) {
      return {
        interrupted: false,
        message: "Thread management service is unavailable.",
      };
    }

    const token = yield* nextUuid();
    const outcome = yield* threadsOpt.value
      .interruptThread({
        projectId: activeRun.projectId,
        commandId: CommandId.make(`orbis-voice-interrupt:${token}`),
        threadId: activeRun.threadId,
        ...(activeRun.runId !== null ? { runId: activeRun.runId } : {}),
        reason: "Interrupted via Orbis Voice.",
      })
      .pipe(Effect.result);

    if (Result.isFailure(outcome)) {
      return {
        interrupted: false,
        message: "Failed to interrupt active voice agent run.",
      };
    }

    switch (outcome.success.type) {
      case "interrupt_requested":
        return {
          interrupted: true,
          message: `Interrupted active run ${outcome.success.run.id}.`,
        };
      case "no_active_run":
        return {
          interrupted: false,
          message: "No active run is currently executing on this thread.",
        };
      case "already_terminal":
        return {
          interrupted: false,
          message: `Run ${outcome.success.run.id} already ended (${outcome.success.run.status}).`,
        };
    }
  });

  return OrbisVoiceAgentService.of({
    dispatchVoiceTask,
    respondToPendingApproval,
    hasPendingApproval,
    interruptActiveRun,
  });
});

export const layer = Layer.effect(OrbisVoiceAgentService, makeWithOptions()).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);
