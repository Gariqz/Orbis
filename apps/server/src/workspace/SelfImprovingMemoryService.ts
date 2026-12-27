import {
  MemoryConsolidateInput,
  type MemoryConsolidateResult,
  MemoryProposal,
  MemoryProposalConfidence,
  MemoryProposalKind,
  MemoryProposalResolveInput,
  type MemoryProposalResolveResult,
  type MemoryProposalsListResult,
  MemoryRetrieveInput,
  type MemoryRetrieveResult,
  type MemoryScope,
  MemoryServiceError,
  type MemorySnippet,
  type ModelSelection,
  type ProjectId,
  type RunId,
  type ThreadId,
  type UserStyleProfile,
} from "@t3tools/contracts";
import {
  DEFAULT_PROJECT_MEMORY_MAX_RETRIEVED_CHARS,
  DEFAULT_PROJECT_MEMORY_MIN_TURNS_BEFORE_CONSOLIDATE,
  DEFAULT_PROJECT_MEMORY_SELF_IMPROVE_MODE,
} from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { sanitizeObsidianProjectFolderName } from "@t3tools/shared/projectMemory";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import {
  chunkMarkdownByHeadings,
  computeMemoryUtilityScore,
  computeTokenJaccard,
  extractMemoryCandidatesFromTranscript,
  formatRetrievedMemoryContext,
  hashMemoryContent,
  inferMemoryScopeAndProjectKey,
  isRemoteGatewayMessage,
  redactMemorySecrets,
  resolveTargetFileForMemoryProposal,
  scoreAndSelectMemorySnippets,
  selectMemorySnippetsWithinBudget,
  tokenizeMemoryQuery,
  tokenizeMemoryWords,
  truncateMemoryExcerpt,
  upsertMemoryMarkdownSection,
  type MemoryMarkdownChunk,
  type MemoryRunEvidenceSummary,
  type TranscriptMemoryMessage,
} from "@t3tools/shared/selfImprovingMemory";
import * as ByteSize from "effect/ByteSize";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import type * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as SkillForgeService from "./SkillForgeService.ts";

const MAX_SQLITE_VAULT_FILES = 5_000;
const MAX_FALLBACK_VAULT_FILES = 1_000;
const MAX_SKILL_CORPUS_FILES = 40;
const MAX_SNIPPET_EXCERPT_CHARS = 600;
const MAX_SNIPPETS_PER_RETRIEVAL = 5;
const FTS_CANDIDATE_LIMIT = 64;
const MAX_VAULT_FILE_BYTES = 256n * 1024n;
const PROMPT_AUGMENT_TIMEOUT = "800 millis" as const;
const CONSOLIDATION_COOLDOWN_MS = 60_000;
const DEDUP_JACCARD_THRESHOLD = 0.72;
const SKIPPED_VAULT_DIRS = new Set([".obsidian", ".trash", ".git", "node_modules", "_Inbox"]);
const INBOX_JSON_REL_PATH = "_Inbox/Orbis Memory Proposals.json";
const INBOX_MD_REL_PATH = "_Inbox/Orbis Memory Proposals.md";

const decodeMemoryRetrieveInput = Schema.decodeUnknownEffect(MemoryRetrieveInput);
const decodeMemoryConsolidateInput = Schema.decodeUnknownEffect(MemoryConsolidateInput);
const decodeMemoryProposalResolveInput = Schema.decodeUnknownEffect(MemoryProposalResolveInput);
const decodeProposalsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(MemoryProposal)),
);
const encodeProposalsJson = Schema.encodeUnknownEffect(
  fromJsonStringPretty(Schema.Array(MemoryProposal)),
);

export interface TranscriptPayload {
  readonly projectName: string;
  readonly messages: ReadonlyArray<TranscriptMemoryMessage>;
  readonly evidence?: MemoryRunEvidenceSummary | undefined;
  readonly isGatewayThread?: boolean | undefined;
}

export type TranscriptReader = (threadId: ThreadId) => Effect.Effect<TranscriptPayload | null>;

export type MemoryDistiller = (input: {
  readonly projectName: string;
  readonly threadId: ThreadId;
  readonly dateIso: string;
  readonly messages: ReadonlyArray<TranscriptMemoryMessage>;
  readonly evidence?: MemoryRunEvidenceSummary | undefined;
  readonly existingCorpus: ReadonlyArray<string>;
}) => Effect.Effect<ReadonlyArray<MemoryProposal>, MemoryServiceError | Error>;

export interface SelfImprovingMemoryServiceOptions {
  readonly distillWithModel?: MemoryDistiller | undefined;
}

export interface MemorySaveInput {
  readonly kind: MemoryProposalKind;
  readonly title: string;
  readonly content: string;
  readonly projectName?: string | undefined;
  readonly scope?: MemoryScope | undefined;
  readonly supersedesId?: string | null | undefined;
  readonly sourceThreadId?: ThreadId | null | undefined;
}

export interface MemorySaveResult {
  readonly ok: boolean;
  readonly queued: boolean;
  readonly targetFile: string;
  readonly id: string;
}

interface DiscoveredVaultFile {
  readonly absPath: string;
  readonly relativePath: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly updatedAt: string;
}

interface IndexedFileMeta {
  readonly relativePath: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
}

interface CachedFallbackFile {
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly chunks: ReadonlyArray<MemoryMarkdownChunk>;
}

interface RecallStatsEntry {
  readonly recallCount: number;
  readonly lastRecalledAt: string;
}

const MAX_PROPOSAL_DISTILL_MESSAGES = 24;
const MAX_INJECTED_SKILL_TRACKED_THREADS = 500;
const EVAL_CAPTURE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PROGRESSIVE_SKILL_LINE_RE = /^- ([a-z0-9-]+) \(/gm;

const DistilledProposalItemSchema = Schema.Struct({
  kind: MemoryProposalKind,
  title: Schema.String,
  content: Schema.String,
  confidence: Schema.optional(MemoryProposalConfidence),
});
const decodeDistilledProposalArray = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(DistilledProposalItemSchema)),
);

function extractJsonArraySlice(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start >= 0 && end > start) {
    return trimmed.slice(start, end + 1);
  }
  return trimmed;
}

export interface TextGenMemoryDistillerInput {
  readonly textGeneration: Pick<
    TextGeneration.TextGeneration["Service"],
    "generateTranscriptionPostProcessing"
  >;
  readonly getModelSelection: () => Effect.Effect<ModelSelection | null | undefined>;
  readonly cwd?: string | undefined;
}

/**
 * Wraps `TextGeneration.generateTranscriptionPostProcessing` into a `MemoryDistiller`
 * hook for LLM-assisted memory distillation with secret redaction and safe JSON fallback.
 */
export function makeTextGenMemoryDistiller(deps: TextGenMemoryDistillerInput): MemoryDistiller {
  return (input) =>
    Effect.gen(function* () {
      const modelSelection = yield* deps.getModelSelection();
      if (!modelSelection) {
        return [];
      }

      const transcriptBlock = input.messages
        .slice(-MAX_PROPOSAL_DISTILL_MESSAGES)
        .map((msg) => `[${msg.role}]: ${truncateMemoryExcerpt(redactMemorySecrets(msg.text), 400)}`)
        .join("\n");

      const evidenceParts: string[] = [];
      if (input.evidence?.failedCommands && input.evidence.failedCommands.length > 0) {
        evidenceParts.push(
          `Failed commands: ${input.evidence.failedCommands
            .slice(0, 4)
            .map(
              (c) =>
                `${redactMemorySecrets(c.command)} (${redactMemorySecrets(c.errorExcerpt ?? "")})`,
            )
            .join("; ")}`,
        );
      }
      if (input.evidence?.recoveredCommands && input.evidence.recoveredCommands.length > 0) {
        evidenceParts.push(
          `Recovered commands: ${input.evidence.recoveredCommands
            .slice(0, 4)
            .map((c) => redactMemorySecrets(c.command))
            .join("; ")}`,
        );
      }
      if (input.evidence?.failureSummary) {
        evidenceParts.push(
          `Failure summary: ${redactMemorySecrets(input.evidence.failureSummary)}`,
        );
      }

      const existingHints = input.existingCorpus
        .slice(0, 8)
        .map((item) => truncateMemoryExcerpt(redactMemorySecrets(item), 120))
        .join("\n");

      const prompt = [
        `Distill up to 4 high-signal, non-duplicate memory proposals for project "${input.projectName}".`,
        'Return ONLY a JSON object {"transcription": "<json array>"} where the transcription string is a JSON array of objects with fields:',
        `{"kind":"preference"|"decision"|"pitfall"|"journal"|"skill","title":"short title","content":"concise actionable lesson","confidence":"high"|"medium"|"low"}`,
        "Do not include secrets, tokens, or redundant items already in existing memory.",
        transcriptBlock.length > 0 ? `Transcript:\n${transcriptBlock}` : "",
        evidenceParts.length > 0 ? `Evidence:\n${evidenceParts.join("\n")}` : "",
        existingHints.length > 0 ? `Existing memory excerpts:\n${existingHints}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const generated = yield* deps.textGeneration.generateTranscriptionPostProcessing({
        cwd: deps.cwd ?? ".",
        prompt,
        modelSelection,
      });

      const parsedOpt = decodeDistilledProposalArray(
        extractJsonArraySlice(generated.transcription),
      );
      if (Option.isNone(parsedOpt)) {
        return [];
      }

      const dateYmd = input.dateIso.slice(0, 10);
      const proposals: MemoryProposal[] = [];
      for (const item of parsedOpt.value.slice(0, 6)) {
        const cleanTitle = redactMemorySecrets(item.title).trim();
        const cleanContent = redactMemorySecrets(item.content).trim();
        if (cleanTitle.length === 0 || cleanContent.length === 0) continue;
        const targetFile = resolveTargetFileForMemoryProposal({
          kind: item.kind,
          projectName: input.projectName,
          dateYmd,
          title: cleanTitle,
        });
        const scope: MemoryScope =
          item.kind === "skill" ? "skill" : item.kind === "preference" ? "global" : "project";
        const id = `mem-${hashMemoryContent(`${item.kind}:${targetFile}:${cleanTitle.toLowerCase()}:${cleanContent.toLowerCase()}`).slice(0, 8)}`;
        proposals.push({
          id,
          kind: item.kind,
          title: cleanTitle,
          content: cleanContent,
          targetFile,
          sourceThreadId: input.threadId,
          createdAt: input.dateIso,
          confidence: item.confidence ?? "medium",
          scope,
        });
      }
      return proposals;
    });
}

const CapturedEvalCaseSchema = Schema.Struct({
  id: Schema.String,
  capturedAt: Schema.String,
  threadId: Schema.String,
  runId: Schema.NullOr(Schema.String),
  symptom: Schema.String,
  sanitizedPrompt: Schema.String,
  expectedChecks: Schema.Array(Schema.String),
});
const encodeCapturedEvalCaseJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(CapturedEvalCaseSchema),
);

export interface EvalCaptureOptions {
  readonly symptom?: string | undefined;
  readonly expectedChecks?: ReadonlyArray<string> | undefined;
}

export interface EvalCaptureResult {
  readonly written: boolean;
  readonly filePath: string | null;
}

export class SelfImprovingMemoryService extends Context.Service<
  SelfImprovingMemoryService,
  {
    readonly retrieveContext: (
      input: MemoryRetrieveInput,
    ) => Effect.Effect<MemoryRetrieveResult, MemoryServiceError>;
    readonly augmentPromptForThread: (input: {
      readonly threadId?: ThreadId | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly projectName?: string | undefined;
      readonly text: string;
    }) => Effect.Effect<string>;
    readonly consolidateThread: (
      input: MemoryConsolidateInput,
    ) => Effect.Effect<MemoryConsolidateResult, MemoryServiceError>;
    readonly saveMemory: (
      input: MemorySaveInput,
    ) => Effect.Effect<MemorySaveResult, MemoryServiceError>;
    readonly listProposals: () => Effect.Effect<MemoryProposalsListResult, MemoryServiceError>;
    readonly resolveProposal: (
      input: MemoryProposalResolveInput,
    ) => Effect.Effect<MemoryProposalResolveResult, MemoryServiceError>;
    readonly captureEvalCase: (
      threadId: ThreadId,
      runId: RunId | null,
      options?: EvalCaptureOptions,
    ) => Effect.Effect<EvalCaptureResult, MemoryServiceError>;
    readonly startMilestoneSubscriber: Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/workspace/SelfImprovingMemoryService") {}

const isMemoryServiceError = Schema.is(MemoryServiceError);

function toMemoryServiceError(fallback: string, error: unknown): MemoryServiceError {
  if (isMemoryServiceError(error)) {
    return error;
  }
  const message =
    error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
  return new MemoryServiceError({ message });
}

function renderProposalsMarkdown(proposals: ReadonlyArray<MemoryProposal>): string {
  const header = [
    "# Orbis Memory Proposals",
    "",
    "Pending self-improving memory proposals waiting for review.",
    "",
  ];
  if (proposals.length === 0) {
    return [...header, "No pending memory proposals.", ""].join("\n");
  }
  const items = proposals.flatMap((proposal) => [
    `- **[${proposal.kind}] ${proposal.title}** (\`${proposal.id}\`, confidence: \`${proposal.confidence}\`)`,
    `  - Target: \`${proposal.targetFile}\``,
    `  - Thread: \`${proposal.sourceThreadId ?? "none"}\``,
    `  - Created: \`${proposal.createdAt}\``,
    `  - Content: ${proposal.content.replace(/\s+/g, " ").trim()}`,
    "",
  ]);
  return [...header, ...items].join("\n");
}

function isUserPreferencesPath(relativePath: string): boolean {
  const lower = relativePath.replace(/\\/g, "/").toLowerCase();
  return (
    // oxlint-disable-next-line t3code/no-em-dash-copy -- Matches Obsidian vault filename convention.
    lower === "user — preferences.md" || lower === "user - preferences.md"
  );
}

function formatUserStyleProfileHint(profile: UserStyleProfile): string {
  const preferredLanguage = profile.preferredLanguage.trim();
  const replyTone = profile.replyTone.trim();
  const workHoursNote = profile.workHoursNote.trim();
  const hasCustomLanguage =
    preferredLanguage.length > 0 && preferredLanguage.toLowerCase() !== "auto";
  const hasCustomTone =
    replyTone.length > 0 &&
    (replyTone.toLowerCase() !== "concise" || profile.updatedAt.trim().length > 0);
  const hasPrefs = profile.codingPreferences.length > 0;
  const hasWorkHours = workHoursNote.length > 0;
  if (!hasCustomLanguage && !hasCustomTone && !hasPrefs && !hasWorkHours) {
    return "";
  }
  const parts: Array<string> = [];
  if (hasCustomLanguage) {
    parts.push(`language=${preferredLanguage}`);
  }
  if (hasCustomTone) {
    parts.push(`tone=${replyTone}`);
  }
  if (hasPrefs) {
    parts.push(`preferences=${profile.codingPreferences.slice(0, 5).join("; ")}`);
  }
  if (hasWorkHours) {
    parts.push(`workHours=${workHoursNote}`);
  }
  return parts.length > 0 ? `User style profile: ${parts.join(" | ")}` : "";
}

function makeChunkId(
  vaultRoot: string,
  relativePath: string,
  index: number,
  sectionTitle: string,
): string {
  return `chk-${hashMemoryContent(`${vaultRoot}\0${relativePath}\0${index}\0${sectionTitle}`)}`;
}

function buildFtsMatchQuery(queryTokens: ReadonlyArray<string>): string {
  return queryTokens.map((token) => `"${token.replaceAll('"', '""')}"`).join(" OR ");
}

const resolveInsideVault = Effect.fn("SelfImprovingMemoryService.resolveInsideVault")(function* (
  path: Path.Path,
  vaultRoot: string,
  relativePath: string,
): Effect.fn.Return<string, MemoryServiceError> {
  const normalizedInput = relativePath.trim().replace(/\\/g, "/");
  if (
    normalizedInput.length === 0 ||
    relativePath.includes("\0") ||
    /^[a-zA-Z]:/.test(normalizedInput) ||
    normalizedInput.startsWith("/")
  ) {
    return yield* new MemoryServiceError({
      message: `Memory target path "${relativePath}" is outside the Obsidian vault.`,
    });
  }

  const resolvedRoot = path.resolve(vaultRoot);
  const maybeTarget = path.resolveWithin(resolvedRoot, normalizedInput);
  if (Option.isNone(maybeTarget) || maybeTarget.value === resolvedRoot) {
    return yield* new MemoryServiceError({
      message: `Memory target path "${relativePath}" escapes the Obsidian vault.`,
    });
  }

  return maybeTarget.value;
});

const make = Effect.fn("SelfImprovingMemoryService.make")(function* (
  customTranscriptReader?: TranscriptReader,
  options?: SelfImprovingMemoryServiceOptions,
) {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const milestoneHub = yield* MilestoneHub.MilestoneHub;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const maybeThreadManagement = yield* Effect.serviceOption(
    ThreadManagement.ThreadManagementService,
  );
  const maybeProjectStore = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const maybeSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const maybeSkillForge = yield* Effect.serviceOption(SkillForgeService.SkillForgeService);
  const maybeServerConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);

  const writeSemaphore = yield* Semaphore.make(1);
  const syncSemaphore = yield* Semaphore.make(1);
  const lastConsolidatedByThread = new Map<string, number>();
  const injectedSkillSlugsByThread = new Map<string, ReadonlyArray<string>>();
  const fallbackFileCache = new Map<string, Map<string, CachedFallbackFile>>();
  const fallbackRecallStats = new Map<string, RecallStatsEntry>();

  const writeVaultFileAtomically = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const assertNotSymlink = Effect.fn("SelfImprovingMemoryService.assertNotSymlink")(function* (
    absPath: string,
    label: string,
  ): Effect.fn.Return<void, MemoryServiceError> {
    const info = yield* fs.lstat(absPath).pipe(Effect.orElseSucceed(() => null));
    if (info !== null && info.type === "SymbolicLink") {
      return yield* new MemoryServiceError({
        message: `Memory path "${label}" cannot target a symbolic link.`,
      });
    }
  });

  const assertSafeWriteTarget = Effect.fn("SelfImprovingMemoryService.assertSafeWriteTarget")(
    function* (
      vaultRoot: string,
      relativePath: string,
    ): Effect.fn.Return<string, MemoryServiceError> {
      const absPath = yield* resolveInsideVault(path, vaultRoot, relativePath);
      const segments = relativePath.trim().replace(/\\/g, "/").split("/").filter(Boolean);
      let current = path.resolve(vaultRoot);
      for (const segment of segments) {
        current = path.join(current, segment);
        yield* assertNotSymlink(current, relativePath);
      }
      return absPath;
    },
  );

  const checkVaultDirectory = Effect.fn("SelfImprovingMemoryService.checkVaultDirectory")(
    function* (rawVaultPath: string): Effect.fn.Return<string | null> {
      const trimmed = rawVaultPath.trim();
      if (trimmed.length === 0) {
        return null;
      }
      const resolved = path.resolve(trimmed);
      const info = yield* fs.lstat(resolved).pipe(Effect.orElseSucceed(() => null));
      if (info === null || info.type !== "Directory") {
        return null;
      }
      return resolved;
    },
  );

  const resolveProjectNameForThread = Effect.fn(
    "SelfImprovingMemoryService.resolveProjectNameForThread",
  )(function* (threadId: ThreadId): Effect.fn.Return<string> {
    if (Option.isSome(maybeThreadManagement)) {
      const shell = yield* maybeThreadManagement.value
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell !== null && Option.isSome(maybeProjectStore)) {
        const projectRow = yield* maybeProjectStore.value
          .get(shell.projectId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isSome(projectRow) && projectRow.value.title.trim().length > 0) {
          return projectRow.value.title;
        }
      }
    }
    if (customTranscriptReader !== undefined) {
      const payload = yield* customTranscriptReader(threadId).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (payload !== null && payload.projectName.trim().length > 0) {
        return payload.projectName;
      }
    }
    return "Workspace";
  });

  const resolveProjectNameForInput = Effect.fn(
    "SelfImprovingMemoryService.resolveProjectNameForInput",
  )(function* (input: {
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly projectName?: string | undefined;
  }): Effect.fn.Return<string> {
    const explicitName = input.projectName?.trim();
    if (explicitName && explicitName.length > 0) {
      return explicitName;
    }
    if (input.projectId !== undefined && Option.isSome(maybeProjectStore)) {
      const projectRow = yield* maybeProjectStore.value
        .get(input.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(projectRow) && projectRow.value.title.trim().length > 0) {
        return projectRow.value.title;
      }
    }
    if (input.threadId !== undefined) {
      return yield* resolveProjectNameForThread(input.threadId);
    }
    return "Workspace";
  });

  const readTranscript = Effect.fn("SelfImprovingMemoryService.readTranscript")(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<TranscriptPayload | null> {
    if (customTranscriptReader !== undefined) {
      return yield* customTranscriptReader(threadId).pipe(Effect.orElseSucceed(() => null));
    }
    if (Option.isNone(maybeThreadManagement)) {
      return null;
    }
    const records = yield* maybeThreadManagement.value
      .getThreadRecords(threadId, ["messages", "turnItems"])
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null) {
      return null;
    }
    const projectName = yield* resolveProjectNameForThread(threadId);
    const messages: TranscriptMemoryMessage[] = [];
    let isGatewayThread = false;
    for (const message of records.messages) {
      const text = message.text.trim();
      if (text.length === 0) continue;
      const entry: TranscriptMemoryMessage = {
        role: message.role,
        text,
        id: message.id,
      };
      if (isRemoteGatewayMessage(entry)) {
        isGatewayThread = true;
      }
      messages.push(entry);
    }

    const failedByCommand = new Map<string, string>();
    const recoveredCommands: Array<{ command: string; errorExcerpt?: string | undefined }> = [];
    const passedSet = new Set<string>();
    const filesByPath = new Map<
      string,
      { fileName: string; additions?: number | undefined; deletions?: number | undefined }
    >();

    for (const item of records.turnItems) {
      if (item.type === "command_execution") {
        const command = item.input.trim();
        if (command.length === 0) continue;
        const failed =
          (item.exitCode !== undefined && item.exitCode !== 0) ||
          item.outputIndicatesFailure === true;
        const passed = item.exitCode === 0 && item.outputIndicatesFailure !== true;
        if (failed) {
          const excerpt = item.output ? truncateMemoryExcerpt(item.output, 160) : "";
          failedByCommand.set(command, excerpt);
        } else if (passed) {
          passedSet.add(command);
          if (failedByCommand.has(command)) {
            const errorExcerpt = failedByCommand.get(command);
            recoveredCommands.push({
              command,
              ...(errorExcerpt ? { errorExcerpt } : {}),
            });
            failedByCommand.delete(command);
          }
        }
      } else if (item.type === "file_change") {
        const existing = filesByPath.get(item.fileName);
        filesByPath.set(item.fileName, {
          fileName: item.fileName,
          additions: (existing?.additions ?? 0) + (item.additions ?? 0),
          deletions: (existing?.deletions ?? 0) + (item.deletions ?? 0),
        });
      }
    }

    const failedCommands = Array.from(failedByCommand.entries()).map(([command, errorExcerpt]) => ({
      command,
      ...(errorExcerpt ? { errorExcerpt } : {}),
    }));
    const evidence: MemoryRunEvidenceSummary | undefined =
      recoveredCommands.length > 0 ||
      failedCommands.length > 0 ||
      passedSet.size > 0 ||
      filesByPath.size > 0
        ? {
            recoveredCommands,
            failedCommands,
            passedCommands: Array.from(passedSet),
            modifiedFiles: Array.from(filesByPath.values()),
          }
        : undefined;

    return { projectName, messages, evidence, isGatewayThread };
  });

  const readFileIfExists = (filePath: string) =>
    fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => null));

  const readProposalsQueueUnlocked = Effect.fn(
    "SelfImprovingMemoryService.readProposalsQueueUnlocked",
  )(function* (
    vaultRoot: string,
  ): Effect.fn.Return<ReadonlyArray<MemoryProposal>, MemoryServiceError> {
    const jsonPath = yield* assertSafeWriteTarget(vaultRoot, INBOX_JSON_REL_PATH);
    const raw = yield* readFileIfExists(jsonPath);
    if (raw === null || raw.trim().length === 0) {
      return [];
    }
    return yield* decodeProposalsJson(raw).pipe(
      Effect.mapError((error) =>
        toMemoryServiceError("Failed to parse Obsidian memory proposals queue.", error),
      ),
    );
  });

  const writeProposalsQueueUnlocked = Effect.fn(
    "SelfImprovingMemoryService.writeProposalsQueueUnlocked",
  )(function* (
    vaultRoot: string,
    proposals: ReadonlyArray<MemoryProposal>,
  ): Effect.fn.Return<void, MemoryServiceError> {
    const jsonPath = yield* assertSafeWriteTarget(vaultRoot, INBOX_JSON_REL_PATH);
    const mdPath = yield* assertSafeWriteTarget(vaultRoot, INBOX_MD_REL_PATH);
    const encoded = yield* encodeProposalsJson(proposals).pipe(
      Effect.mapError((error) =>
        toMemoryServiceError("Failed to encode memory proposals JSON queue.", error),
      ),
    );
    const jsonContent = `${encoded}\n`;
    const mdContent = renderProposalsMarkdown(proposals);

    yield* writeVaultFileAtomically(jsonPath, jsonContent).pipe(
      Effect.mapError((error) =>
        toMemoryServiceError("Failed to write memory proposals JSON queue.", error),
      ),
    );
    yield* writeVaultFileAtomically(mdPath, mdContent).pipe(
      Effect.mapError((error) =>
        toMemoryServiceError("Failed to write memory proposals Markdown mirror.", error),
      ),
    );
  });

  const walkVaultMarkdownFiles = Effect.fn("SelfImprovingMemoryService.walkVaultMarkdownFiles")(
    function* (
      vaultRoot: string,
      maxFiles: number,
    ): Effect.fn.Return<{
      readonly files: ReadonlyArray<DiscoveredVaultFile>;
      readonly truncated: boolean;
    }> {
      const files: DiscoveredVaultFile[] = [];
      const queue: Array<string> = [""];
      let truncated = false;

      while (queue.length > 0 && files.length < maxFiles) {
        const relDir = queue.shift()!;
        const absDir = relDir.length === 0 ? vaultRoot : path.join(vaultRoot, relDir);
        const entries = yield* fs.readDirectory(absDir).pipe(Effect.orElseSucceed(() => null));
        if (entries === null) {
          continue;
        }

        const sortedEntries = [...entries].toSorted((a, b) => a.localeCompare(b));
        for (const entryName of sortedEntries) {
          if (files.length >= maxFiles) {
            truncated = true;
            break;
          }
          const nextRel = relDir.length === 0 ? entryName : path.join(relDir, entryName);
          const nextAbs = path.join(vaultRoot, nextRel);
          // Strictly use lstat so symlinks (files or directories) are never followed.
          const info = yield* fs.lstat(nextAbs).pipe(Effect.orElseSucceed(() => null));
          if (info === null || info.type === "SymbolicLink") {
            continue;
          }

          if (info.type === "Directory") {
            if (!SKIPPED_VAULT_DIRS.has(entryName)) {
              queue.push(nextRel);
            }
            continue;
          }

          if (info.type !== "File" || !entryName.toLowerCase().endsWith(".md")) {
            continue;
          }
          const sizeBigInt = ByteSize.toBigInt(info.size);
          if (sizeBigInt > MAX_VAULT_FILE_BYTES) {
            continue;
          }

          const relativePosix = nextRel.split(path.sep).join("/");
          const verifiedAbs = yield* resolveInsideVault(path, vaultRoot, relativePosix).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (verifiedAbs === null) {
            continue;
          }

          const mtimeMs = Option.match(info.mtime, {
            onNone: () => 0,
            onSome: (date) => date.getTime(),
          });
          const updatedAt = Option.match(info.mtime, {
            onNone: () => "",
            onSome: (date) => date.toISOString(),
          });
          files.push({
            absPath: verifiedAbs,
            relativePath: relativePosix,
            mtimeMs,
            sizeBytes: Number(sizeBigInt),
            updatedAt,
          });
        }
      }

      if (queue.length > 0 && files.length >= maxFiles) {
        truncated = true;
      }

      return { files, truncated };
    },
  );

  const inspectSqliteMemoryTables = Effect.fn(
    "SelfImprovingMemoryService.inspectSqliteMemoryTables",
  )(function* (
    sql: SqlClient.SqlClient,
  ): Effect.fn.Return<{ readonly hasChunks: boolean; readonly hasFts: boolean }> {
    const rows = yield* sql<{ name: string }>`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table' AND name IN ('memory_chunks', 'memory_chunks_fts')
    `.pipe(Effect.orElseSucceed(() => []));
    const names = new Set(rows.map((row) => row.name));
    return {
      hasChunks: names.has("memory_chunks"),
      hasFts: names.has("memory_chunks_fts"),
    };
  });

  const syncVaultWithSqlite = Effect.fn("SelfImprovingMemoryService.syncVaultWithSqlite")(
    function* (sql: SqlClient.SqlClient, vaultRoot: string, hasFts: boolean) {
      return yield* syncSemaphore.withPermits(1)(
        Effect.gen(function* () {
          const { files, truncated } = yield* walkVaultMarkdownFiles(
            vaultRoot,
            MAX_SQLITE_VAULT_FILES,
          );
          const existingRows = yield* sql<IndexedFileMeta>`
            SELECT
              relative_path AS relativePath,
              MAX(mtime_ms) AS mtimeMs,
              MAX(size_bytes) AS sizeBytes
            FROM memory_chunks
            WHERE vault_path = ${vaultRoot}
            GROUP BY relative_path
          `;
          const indexedByPath = new Map<string, IndexedFileMeta>();
          for (const row of existingRows) {
            indexedByPath.set(row.relativePath, row);
          }

          const seenPaths = new Set<string>();
          const changedFiles: Array<{
            readonly file: DiscoveredVaultFile;
            readonly content: string;
          }> = [];

          for (const file of files) {
            seenPaths.add(file.relativePath);
            const cached = indexedByPath.get(file.relativePath);
            if (
              cached !== undefined &&
              cached.mtimeMs === file.mtimeMs &&
              cached.sizeBytes === file.sizeBytes
            ) {
              continue;
            }
            const content = yield* readFileIfExists(file.absPath);
            if (content === null) {
              continue;
            }
            changedFiles.push({ file, content });
          }

          const deletedPaths = truncated
            ? []
            : Array.from(indexedByPath.keys()).filter((relPath) => !seenPaths.has(relPath));

          if (changedFiles.length === 0 && deletedPaths.length === 0) {
            return;
          }

          yield* sql.withTransaction(
            Effect.gen(function* () {
              for (const relPath of deletedPaths) {
                if (hasFts) {
                  yield* sql`
                    DELETE FROM memory_chunks_fts
                    WHERE chunk_id IN (
                      SELECT id FROM memory_chunks
                      WHERE vault_path = ${vaultRoot} AND relative_path = ${relPath}
                    )
                  `;
                }
                yield* sql`
                  DELETE FROM memory_chunks
                  WHERE vault_path = ${vaultRoot} AND relative_path = ${relPath}
                `;
              }

              for (const { file, content } of changedFiles) {
                const priorRecallRows = yield* sql<{
                  id: string;
                  recallCount: number;
                  lastRecalledAt: string | null;
                }>`
                  SELECT
                    id,
                    recall_count AS recallCount,
                    last_recalled_at AS lastRecalledAt
                  FROM memory_chunks
                  WHERE vault_path = ${vaultRoot} AND relative_path = ${file.relativePath}
                `;
                const priorById = new Map(
                  priorRecallRows.map((row) => [
                    row.id,
                    { recallCount: row.recallCount, lastRecalledAt: row.lastRecalledAt },
                  ]),
                );

                if (hasFts) {
                  yield* sql`
                    DELETE FROM memory_chunks_fts
                    WHERE chunk_id IN (
                      SELECT id FROM memory_chunks
                      WHERE vault_path = ${vaultRoot} AND relative_path = ${file.relativePath}
                    )
                  `;
                }
                yield* sql`
                  DELETE FROM memory_chunks
                  WHERE vault_path = ${vaultRoot} AND relative_path = ${file.relativePath}
                `;

                const { scope, projectKey } = inferMemoryScopeAndProjectKey(file.relativePath);
                const chunks = chunkMarkdownByHeadings(
                  file.absPath,
                  file.relativePath,
                  content,
                  file.updatedAt,
                );
                for (let index = 0; index < chunks.length; index += 1) {
                  const chunk = chunks[index]!;
                  const chunkId = makeChunkId(
                    vaultRoot,
                    file.relativePath,
                    index,
                    chunk.sectionTitle,
                  );
                  const prior = priorById.get(chunkId);
                  const contentHash = hashMemoryContent(chunk.text);
                  yield* sql`
                    INSERT INTO memory_chunks (
                      id,
                      vault_path,
                      relative_path,
                      scope,
                      project_key,
                      section_title,
                      content,
                      mtime_ms,
                      size_bytes,
                      content_hash,
                      recall_count,
                      last_recalled_at,
                      updated_at
                    ) VALUES (
                      ${chunkId},
                      ${vaultRoot},
                      ${file.relativePath},
                      ${scope},
                      ${projectKey},
                      ${chunk.sectionTitle},
                      ${chunk.text},
                      ${file.mtimeMs},
                      ${file.sizeBytes},
                      ${contentHash},
                      ${prior?.recallCount ?? 0},
                      ${prior?.lastRecalledAt ?? null},
                      ${file.updatedAt}
                    )
                  `;
                  if (hasFts) {
                    yield* sql`
                      INSERT INTO memory_chunks_fts (
                        chunk_id,
                        section_title,
                        content,
                        relative_path
                      ) VALUES (
                        ${chunkId},
                        ${chunk.sectionTitle},
                        ${chunk.text},
                        ${file.relativePath}
                      )
                    `;
                  }
                }
              }
            }),
          );
        }),
      );
    },
  );

  const scanVaultChunksInMemory = Effect.fn("SelfImprovingMemoryService.scanVaultChunksInMemory")(
    function* (vaultRoot: string): Effect.fn.Return<ReadonlyArray<MemoryMarkdownChunk>> {
      return yield* syncSemaphore.withPermits(1)(
        Effect.gen(function* () {
          const { files, truncated } = yield* walkVaultMarkdownFiles(
            vaultRoot,
            MAX_FALLBACK_VAULT_FILES,
          );
          const cache = fallbackFileCache.get(vaultRoot) ?? new Map<string, CachedFallbackFile>();
          fallbackFileCache.set(vaultRoot, cache);

          const seenPaths = new Set<string>();
          const chunks: MemoryMarkdownChunk[] = [];

          for (const file of files) {
            seenPaths.add(file.relativePath);
            let cached = cache.get(file.relativePath);
            if (
              cached === undefined ||
              cached.mtimeMs !== file.mtimeMs ||
              cached.sizeBytes !== file.sizeBytes
            ) {
              const content = yield* readFileIfExists(file.absPath);
              if (content === null) {
                continue;
              }
              const parsedChunks = chunkMarkdownByHeadings(
                file.absPath,
                file.relativePath,
                content,
                file.updatedAt,
              );
              cached = {
                mtimeMs: file.mtimeMs,
                sizeBytes: file.sizeBytes,
                chunks: parsedChunks,
              };
              cache.set(file.relativePath, cached);
            }

            const { scope } = inferMemoryScopeAndProjectKey(file.relativePath);
            for (const chunk of cached.chunks) {
              const recallKey = `${vaultRoot}\0${chunk.relativePath}\0${chunk.sectionTitle}`;
              const recall = fallbackRecallStats.get(recallKey);
              chunks.push({
                ...chunk,
                text: redactMemorySecrets(chunk.text),
                scope,
                ...(recall !== undefined
                  ? { recallCount: recall.recallCount, lastRecalledAt: recall.lastRecalledAt }
                  : {}),
              });
            }
          }

          if (!truncated) {
            for (const cachedRelPath of cache.keys()) {
              if (!seenPaths.has(cachedRelPath)) {
                cache.delete(cachedRelPath);
              }
            }
          }

          return chunks;
        }),
      );
    },
  );

  const retrieveViaSqlite = Effect.fn("SelfImprovingMemoryService.retrieveViaSqlite")(function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly vaultRoot: string;
      readonly query: string;
      readonly projectName: string;
      readonly maxChars: number;
      readonly nowMs: number;
      readonly hasFts: boolean;
    },
  ): Effect.fn.Return<ReadonlyArray<MemorySnippet>, SqlError.SqlError> {
    yield* syncVaultWithSqlite(sql, input.vaultRoot, input.hasFts);

    const queryTokens = tokenizeMemoryQuery(input.query);
    if (queryTokens.length === 0) {
      return [];
    }

    const sanitizedProject = input.projectName.trim()
      ? sanitizeObsidianProjectFolderName(input.projectName).toLowerCase()
      : null;

    let selectedIds: string[] = [];
    let selectedSnippets: ReadonlyArray<MemorySnippet> = [];

    if (input.hasFts) {
      const ftsMatch = buildFtsMatchQuery(queryTokens);
      const rows = yield* sql<{
        id: string;
        relativePath: string;
        scope: MemoryScope;
        projectKey: string | null;
        sectionTitle: string;
        content: string;
        recallCount: number;
        lastRecalledAt: string | null;
        updatedAt: string;
        bm25Score: number;
      }>`
        SELECT
          mc.id AS id,
          mc.relative_path AS relativePath,
          mc.scope AS scope,
          mc.project_key AS projectKey,
          mc.section_title AS sectionTitle,
          mc.content AS content,
          mc.recall_count AS recallCount,
          mc.last_recalled_at AS lastRecalledAt,
          mc.updated_at AS updatedAt,
          bm25(memory_chunks_fts) AS bm25Score
        FROM memory_chunks_fts
        INNER JOIN memory_chunks AS mc ON mc.id = memory_chunks_fts.chunk_id
        WHERE mc.vault_path = ${input.vaultRoot}
          AND memory_chunks_fts MATCH ${ftsMatch}
        ORDER BY bm25(memory_chunks_fts) ASC
        LIMIT ${FTS_CANDIDATE_LIMIT}
      `;

      const scoredEntries: Array<{
        readonly id: string;
        readonly snippet: MemorySnippet;
      }> = [];

      for (const row of rows) {
        const headingTokens = new Set(
          tokenizeMemoryWords(`${row.sectionTitle} ${row.relativePath}`),
        );
        let headingMatches = 0;
        for (const token of queryTokens) {
          if (headingTokens.has(token)) {
            headingMatches += 1;
          }
        }
        const rawBm25 = Math.max(0, -Number(row.bm25Score || 0));
        const bm25Norm = rawBm25 / (1 + rawBm25);
        const headingBoost = 0.35 * (headingMatches / queryTokens.length);
        const projectMatches =
          sanitizedProject !== null &&
          row.scope === "project" &&
          row.projectKey === sanitizedProject;

        const score = computeMemoryUtilityScore({
          textRelevance: bm25Norm + headingBoost,
          scope: row.scope,
          projectMatches,
          isUserPreferences: isUserPreferencesPath(row.relativePath),
          updatedAt: row.updatedAt,
          nowMs: input.nowMs,
          recallCount: row.recallCount,
          lastRecalledAt: row.lastRecalledAt,
        });
        if (score <= 0) {
          continue;
        }

        const safeContent = redactMemorySecrets(row.content);
        const absPath = path.join(input.vaultRoot, row.relativePath);
        scoredEntries.push({
          id: row.id,
          snippet: {
            filePath: absPath,
            relativePath: row.relativePath,
            sectionTitle: row.sectionTitle,
            excerpt: truncateMemoryExcerpt(safeContent, MAX_SNIPPET_EXCERPT_CHARS),
            score,
            updatedAt: row.updatedAt,
          },
        });
      }

      selectedSnippets = selectMemorySnippetsWithinBudget(
        scoredEntries.map((entry) => entry.snippet),
        input.maxChars,
        MAX_SNIPPETS_PER_RETRIEVAL,
      );
      const selectedKeys = new Set(
        selectedSnippets.map((snippet) => `${snippet.relativePath}\0${snippet.sectionTitle}`),
      );
      selectedIds = scoredEntries
        .filter((entry) =>
          selectedKeys.has(`${entry.snippet.relativePath}\0${entry.snippet.sectionTitle}`),
        )
        .map((entry) => entry.id);
    } else {
      const rows = yield* sql<{
        id: string;
        relativePath: string;
        scope: MemoryScope;
        sectionTitle: string;
        content: string;
        recallCount: number;
        lastRecalledAt: string | null;
        updatedAt: string;
      }>`
        SELECT
          id,
          relative_path AS relativePath,
          scope,
          section_title AS sectionTitle,
          content,
          recall_count AS recallCount,
          last_recalled_at AS lastRecalledAt,
          updated_at AS updatedAt
        FROM memory_chunks
        WHERE vault_path = ${input.vaultRoot}
      `;
      const chunks: MemoryMarkdownChunk[] = rows.map((row) => ({
        filePath: path.join(input.vaultRoot, row.relativePath),
        relativePath: row.relativePath,
        sectionTitle: row.sectionTitle,
        text: redactMemorySecrets(row.content),
        updatedAt: row.updatedAt,
        scope: row.scope,
        recallCount: row.recallCount,
        lastRecalledAt: row.lastRecalledAt,
      }));
      selectedSnippets = scoreAndSelectMemorySnippets(chunks, {
        query: input.query,
        projectName: input.projectName,
        maxChars: input.maxChars,
        nowMs: input.nowMs,
      });
      const selectedKeys = new Set(
        selectedSnippets.map((snippet) => `${snippet.relativePath}\0${snippet.sectionTitle}`),
      );
      selectedIds = rows
        .filter((row) => selectedKeys.has(`${row.relativePath}\0${row.sectionTitle}`))
        .map((row) => row.id);
    }

    if (selectedIds.length > 0) {
      const recalledAtIso = DateTime.formatIso(DateTime.makeUnsafe(input.nowMs));
      yield* sql`
        UPDATE memory_chunks
        SET recall_count = recall_count + 1,
            last_recalled_at = ${recalledAtIso}
        WHERE id IN ${sql.in(selectedIds)}
      `;
    }

    return selectedSnippets;
  });

  const retrieveContext: SelfImprovingMemoryService["Service"]["retrieveContext"] = Effect.fn(
    "SelfImprovingMemoryService.retrieveContext",
  )(function* (input) {
    const decoded = yield* decodeMemoryRetrieveInput(input).pipe(
      Effect.mapError((error) => toMemoryServiceError("Invalid memory retrieve input.", error)),
    );
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((error) => toMemoryServiceError("Could not read server settings.", error)),
    );

    const vaultRoot = yield* checkVaultDirectory(settings.projectMemory.obsidianVaultPath);
    const maxChars =
      decoded.maxChars ??
      settings.projectMemory.maxRetrievedChars ??
      DEFAULT_PROJECT_MEMORY_MAX_RETRIEVED_CHARS;

    let snippets: ReadonlyArray<MemorySnippet> = [];
    if (vaultRoot !== null) {
      const nowMs = yield* Clock.currentTimeMillis;
      let usedSqlite = false;

      if (Option.isSome(maybeSql)) {
        const tables = yield* inspectSqliteMemoryTables(maybeSql.value);
        if (tables.hasChunks) {
          usedSqlite = true;
          snippets = yield* retrieveViaSqlite(maybeSql.value, {
            vaultRoot,
            query: decoded.query,
            projectName: decoded.projectName,
            maxChars,
            nowMs,
            hasFts: tables.hasFts,
          }).pipe(
            Effect.mapError((error) =>
              toMemoryServiceError("Failed to query indexed Obsidian memory.", error),
            ),
          );
        }
      }

      if (!usedSqlite) {
        const chunks = yield* scanVaultChunksInMemory(vaultRoot);
        snippets = scoreAndSelectMemorySnippets(chunks, {
          query: decoded.query,
          projectName: decoded.projectName,
          maxChars,
          nowMs,
        });
        const recalledAtIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
        for (const snippet of snippets) {
          const key = `${vaultRoot}\0${snippet.relativePath}\0${snippet.sectionTitle}`;
          const prev = fallbackRecallStats.get(key);
          fallbackRecallStats.set(key, {
            recallCount: (prev?.recallCount ?? 0) + 1,
            lastRecalledAt: recalledAtIso,
          });
        }
      }
    }

    let formattedContext = vaultRoot === null ? "" : formatRetrievedMemoryContext(snippets);

    if (Option.isSome(maybeSkillForge) && maxChars > formattedContext.length) {
      const [skillsBlock, styleHint] = yield* Effect.all([
        maybeSkillForge.value
          .retrieveProgressiveSkills({
            query: decoded.query,
            limit: 3,
          })
          .pipe(Effect.orElseSucceed(() => "")),
        maybeSkillForge.value.getUserStyleProfile().pipe(
          Effect.map((result) => formatUserStyleProfileHint(result.profile)),
          Effect.orElseSucceed(() => ""),
        ),
      ]);

      for (const extraSection of [skillsBlock, styleHint]) {
        if (extraSection.length === 0) continue;
        const candidate =
          formattedContext.length === 0 ? extraSection : `${formattedContext}\n\n${extraSection}`;
        if (candidate.length <= maxChars) {
          formattedContext = candidate;
        }
      }
    }

    return {
      vaultAvailable: vaultRoot !== null,
      snippets: [...snippets],
      formattedContext,
    };
  });

  const augmentPromptForThread: SelfImprovingMemoryService["Service"]["augmentPromptForThread"] =
    Effect.fn("SelfImprovingMemoryService.augmentPromptForThread")(function* (input) {
      if (
        input.text.trim().length === 0 ||
        input.text.includes("<recalled_obsidian_memory>") ||
        input.text.includes(
          "Relevant Orbis skills (request full skill body only when applying one):",
        ) ||
        input.text.startsWith("User style profile:")
      ) {
        return input.text;
      }

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null) {
        return input.text;
      }

      const pm = settings.projectMemory;
      if (!pm.enabled || pm.autoRetrieveContext === false) {
        return input.text;
      }

      const projectName = yield* resolveProjectNameForInput(input);
      const maybeResult = yield* retrieveContext({
        projectName,
        query: input.text,
        maxChars: pm.maxRetrievedChars ?? DEFAULT_PROJECT_MEMORY_MAX_RETRIEVED_CHARS,
      }).pipe(
        Effect.timeoutOption(PROMPT_AUGMENT_TIMEOUT),
        Effect.orElseSucceed(() => Option.none<MemoryRetrieveResult>()),
      );

      if (Option.isNone(maybeResult) || maybeResult.value.formattedContext.trim().length === 0) {
        return input.text;
      }

      if (input.threadId !== undefined) {
        const slugs: string[] = [];
        for (const match of maybeResult.value.formattedContext.matchAll(
          PROGRESSIVE_SKILL_LINE_RE,
        )) {
          if (match[1]) slugs.push(match[1]);
        }
        if (slugs.length > 0) {
          if (injectedSkillSlugsByThread.size >= MAX_INJECTED_SKILL_TRACKED_THREADS) {
            const oldestKey = injectedSkillSlugsByThread.keys().next().value;
            if (oldestKey !== undefined) injectedSkillSlugsByThread.delete(oldestKey);
          }
          injectedSkillSlugsByThread.set(input.threadId, slugs);
        }
      }

      return `${maybeResult.value.formattedContext}\n\n${input.text}`;
    });

  const readExistingSkillCorpusUnlocked = Effect.fn(
    "SelfImprovingMemoryService.readExistingSkillCorpusUnlocked",
  )(function* (vaultRoot: string): Effect.fn.Return<ReadonlyArray<string>> {
    const skillsDir = path.join(vaultRoot, "Skills");
    const dirInfo = yield* fs.lstat(skillsDir).pipe(Effect.orElseSucceed(() => null));
    if (dirInfo === null || dirInfo.type !== "Directory") {
      return [];
    }
    const entries = yield* fs.readDirectory(skillsDir).pipe(Effect.orElseSucceed(() => null));
    if (entries === null) {
      return [];
    }
    const corpus: string[] = [];
    for (const entry of entries.slice(0, MAX_SKILL_CORPUS_FILES)) {
      const relPath = `Skills/${entry}/SKILL.md`;
      const absPath = yield* assertSafeWriteTarget(vaultRoot, relPath).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (absPath === null) continue;
      const content = yield* readFileIfExists(absPath);
      if (content !== null && content.trim().length > 0) {
        corpus.push(content);
      }
    }
    return corpus;
  });

  const consolidateThreadInternal = Effect.fn(
    "SelfImprovingMemoryService.consolidateThreadInternal",
  )(function* (
    input: MemoryConsolidateInput,
    failureContext?: { readonly summary?: string | undefined },
  ): Effect.fn.Return<MemoryConsolidateResult, MemoryServiceError> {
    const decoded = yield* decodeMemoryConsolidateInput(input).pipe(
      Effect.mapError((error) => toMemoryServiceError("Invalid memory consolidate input.", error)),
    );
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((error) => toMemoryServiceError("Could not read server settings.", error)),
    );

    const pm = settings.projectMemory;
    const requestedMode =
      decoded.modeOverride ?? pm.selfImproveMode ?? DEFAULT_PROJECT_MEMORY_SELF_IMPROVE_MODE;

    if (!pm.enabled) {
      return {
        mode: requestedMode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Project memory is disabled.",
      };
    }
    if (requestedMode === "off") {
      return {
        mode: requestedMode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Self-improving memory mode is off.",
      };
    }
    if (pm.obsidianVaultPath.trim().length === 0) {
      return {
        mode: requestedMode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Obsidian vault path is not configured.",
      };
    }

    const vaultRoot = yield* checkVaultDirectory(pm.obsidianVaultPath);
    if (vaultRoot === null) {
      return {
        mode: requestedMode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Obsidian vault directory does not exist.",
      };
    }

    const transcript = yield* readTranscript(decoded.threadId);
    if (
      transcript === null ||
      (transcript.messages.length === 0 && !failureContext?.summary && !transcript.evidence)
    ) {
      return {
        mode: requestedMode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Thread transcript is unavailable or empty.",
      };
    }

    const isGatewayThread =
      transcript.isGatewayThread === true ||
      transcript.messages.some((message) => isRemoteGatewayMessage(message));
    // Remote gateway messages carry untrusted external inputs: never auto-apply directly to vault.
    const mode =
      isGatewayThread && requestedMode === "auto-apply" ? ("review-queue" as const) : requestedMode;

    const minTurns =
      pm.minTurnsBeforeConsolidate ?? DEFAULT_PROJECT_MEMORY_MIN_TURNS_BEFORE_CONSOLIDATE;
    const userTurnCount = transcript.messages.filter(
      (message) => message.role === "user" && message.text.trim().length > 0,
    ).length;
    if (failureContext === undefined && userTurnCount < minTurns) {
      return {
        mode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: `Thread has ${userTurnCount} user turn(s), below minimum ${minTurns}.`,
      };
    }

    const effectiveEvidence: MemoryRunEvidenceSummary | undefined =
      failureContext?.summary && failureContext.summary.trim().length > 0
        ? {
            ...transcript.evidence,
            failureSummary: failureContext.summary.trim(),
          }
        : transcript.evidence;

    const now = yield* DateTime.now;
    const dateIso = DateTime.formatIso(now);
    const dateYmd = dateIso.slice(0, 10);
    const projectName = decoded.projectName?.trim() || transcript.projectName || "Workspace";
    const projectFolder = sanitizeObsidianProjectFolderName(projectName);

    const candidateTargetRelPaths = [
      // oxlint-disable-next-line t3code/no-em-dash-copy -- Matches Obsidian vault filename convention.
      "User — Preferences.md",
      `Projects/${projectFolder}/Decisions.md`,
      `Projects/${projectFolder}/Pitfalls.md`,
      `Projects/${projectFolder}/Journal/${dateYmd}.md`,
    ];

    return yield* writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const existingCorpus: string[] = [];
        for (const relPath of candidateTargetRelPaths) {
          const absPath = yield* resolveInsideVault(path, vaultRoot, relPath);
          const info = yield* fs.lstat(absPath).pipe(Effect.orElseSucceed(() => null));
          if (info !== null && info.type === "SymbolicLink") {
            continue;
          }
          const content = yield* readFileIfExists(absPath);
          if (content !== null && content.trim().length > 0) {
            existingCorpus.push(content);
          }
        }

        if (pm.enableSkillCrystallization !== false) {
          const skillCorpus = yield* readExistingSkillCorpusUnlocked(vaultRoot);
          existingCorpus.push(...skillCorpus);
        }

        const existingQueue =
          mode === "review-queue" ? yield* readProposalsQueueUnlocked(vaultRoot) : [];
        for (const queued of existingQueue) {
          existingCorpus.push(queued.content);
        }

        const shouldRedact = pm.redactSecrets !== false;
        let candidates: ReadonlyArray<MemoryProposal> = [];

        if (pm.enableLlmDistillation === true && options?.distillWithModel !== undefined) {
          const distilledExit = yield* Effect.exit(
            options.distillWithModel({
              projectName,
              threadId: decoded.threadId,
              dateIso,
              messages: transcript.messages,
              evidence: effectiveEvidence,
              existingCorpus,
            }),
          );
          if (Exit.isFailure(distilledExit) && Cause.hasInterrupts(distilledExit.cause)) {
            return yield* Effect.interrupt;
          }
          const distilled = Exit.isSuccess(distilledExit) ? distilledExit.value : null;

          if (distilled !== null && distilled.length > 0) {
            candidates = distilled
              .filter((item) => pm.enableSkillCrystallization !== false || item.kind !== "skill")
              .map((item) => ({
                ...item,
                title: shouldRedact ? redactMemorySecrets(item.title) : item.title,
                content: shouldRedact ? redactMemorySecrets(item.content) : item.content,
              }))
              .filter(
                (item) =>
                  !existingCorpus.some(
                    (existing) =>
                      computeTokenJaccard(item.content, existing) >= DEDUP_JACCARD_THRESHOLD,
                  ),
              );
          }
        }

        if (candidates.length === 0) {
          candidates = extractMemoryCandidatesFromTranscript(transcript.messages, {
            projectName,
            threadId: decoded.threadId,
            dateIso,
            redactSecrets: pm.redactSecrets,
            existingCorpus,
            evidence: effectiveEvidence,
            enableSkillCrystallization: pm.enableSkillCrystallization,
          });
        }

        if (candidates.length === 0) {
          return {
            mode,
            extractedCount: 0,
            writtenFiles: [],
            proposals: [],
            skippedReason: "No new high-signal memory candidates extracted.",
          };
        }

        if (mode === "auto-apply") {
          const fileContentCache = new Map<string, { absPath: string; content: string }>();
          const writtenRelPaths: string[] = [];
          const writtenSet = new Set<string>();

          for (const proposal of candidates) {
            const absPath = yield* assertSafeWriteTarget(vaultRoot, proposal.targetFile);
            let entry = fileContentCache.get(proposal.targetFile);
            if (entry === undefined) {
              const existing = (yield* readFileIfExists(absPath)) ?? "";
              entry = { absPath, content: existing };
              fileContentCache.set(proposal.targetFile, entry);
            }
            entry.content = upsertMemoryMarkdownSection(entry.content, proposal, dateIso);
            if (!writtenSet.has(proposal.targetFile)) {
              writtenSet.add(proposal.targetFile);
              writtenRelPaths.push(proposal.targetFile);
            }
          }

          for (const { absPath, content } of fileContentCache.values()) {
            yield* writeVaultFileAtomically(absPath, content).pipe(
              Effect.mapError((error) =>
                toMemoryServiceError("Failed to write consolidated memory note.", error),
              ),
            );
          }

          if (Option.isSome(maybeSkillForge)) {
            for (const proposal of candidates) {
              if (proposal.kind !== "skill") continue;
              yield* maybeSkillForge.value
                .crystallizeFromRun({
                  name: proposal.title,
                  description: truncateMemoryExcerpt(
                    proposal.content.replace(/\s+/g, " ").trim(),
                    200,
                  ),
                  triggers: tokenizeMemoryQuery(`${proposal.title} ${proposal.content}`).slice(
                    0,
                    6,
                  ),
                  bodyMarkdown: proposal.content,
                  scope: "project",
                  projectKey: projectName,
                })
                .pipe(Effect.ignore);
            }
          }

          return {
            mode,
            extractedCount: candidates.length,
            writtenFiles: writtenRelPaths,
            proposals: [],
          };
        }

        const newProposals = candidates.filter(
          (candidate) =>
            !existingQueue.some(
              (queued) =>
                queued.id === candidate.id ||
                computeTokenJaccard(queued.content, candidate.content) >= DEDUP_JACCARD_THRESHOLD,
            ),
        );

        if (newProposals.length === 0) {
          return {
            mode,
            extractedCount: 0,
            writtenFiles: [],
            proposals: [],
            skippedReason: "All extracted memory candidates are already queued.",
          };
        }

        const mergedQueue = [...existingQueue, ...newProposals];
        yield* writeProposalsQueueUnlocked(vaultRoot, mergedQueue);

        return {
          mode,
          extractedCount: newProposals.length,
          writtenFiles: [],
          proposals: [...newProposals],
        };
      }),
    );
  });

  const consolidateThread: SelfImprovingMemoryService["Service"]["consolidateThread"] = Effect.fn(
    "SelfImprovingMemoryService.consolidateThread",
  )(function* (input) {
    return yield* consolidateThreadInternal(input);
  });

  const saveMemory: SelfImprovingMemoryService["Service"]["saveMemory"] = Effect.fn(
    "SelfImprovingMemoryService.saveMemory",
  )(function* (input) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((error) => toMemoryServiceError("Could not read server settings.", error)),
    );
    const pm = settings.projectMemory;
    const vaultRoot = yield* checkVaultDirectory(pm.obsidianVaultPath);
    if (vaultRoot === null) {
      return yield* new MemoryServiceError({
        message: "Obsidian vault directory is not configured or does not exist.",
      });
    }
    if (input.kind === "skill" && pm.enableSkillCrystallization === false) {
      return yield* new MemoryServiceError({
        message: "Skill crystallization is disabled in project memory settings.",
      });
    }

    const now = yield* DateTime.now;
    const dateIso = DateTime.formatIso(now);
    const dateYmd = dateIso.slice(0, 10);
    const shouldRedact = pm.redactSecrets !== false;
    const cleanTitle = (shouldRedact ? redactMemorySecrets(input.title) : input.title).trim();
    const cleanContent = (shouldRedact ? redactMemorySecrets(input.content) : input.content).trim();
    if (cleanTitle.length === 0 || cleanContent.length === 0) {
      return yield* new MemoryServiceError({
        message: "Memory title and content must be non-empty.",
      });
    }

    const projectName = input.projectName?.trim() || "Workspace";
    const targetFile = resolveTargetFileForMemoryProposal({
      kind: input.kind,
      projectName,
      dateYmd,
      title: cleanTitle,
    });
    const scope: MemoryScope =
      input.scope ??
      (input.kind === "skill" ? "skill" : input.kind === "preference" ? "global" : "project");
    const id = `mem-${hashMemoryContent(`${input.kind}:${targetFile}:${cleanTitle.toLowerCase()}:${cleanContent.toLowerCase()}`).slice(0, 8)}`;

    const proposal: MemoryProposal = {
      id,
      kind: input.kind,
      title: cleanTitle,
      content: cleanContent,
      targetFile,
      sourceThreadId: input.sourceThreadId ?? null,
      createdAt: dateIso,
      confidence: "high",
      scope,
      ...(input.supersedesId ? { supersedesId: input.supersedesId } : {}),
    };

    const mode = pm.selfImproveMode ?? DEFAULT_PROJECT_MEMORY_SELF_IMPROVE_MODE;

    return yield* writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        if (mode === "auto-apply") {
          const absPath = yield* assertSafeWriteTarget(vaultRoot, targetFile);
          const existing = (yield* readFileIfExists(absPath)) ?? "";
          const updated = upsertMemoryMarkdownSection(existing, proposal, dateIso);
          yield* writeVaultFileAtomically(absPath, updated).pipe(
            Effect.mapError((error) =>
              toMemoryServiceError("Failed to write saved memory note.", error),
            ),
          );
          if (proposal.kind === "skill" && Option.isSome(maybeSkillForge)) {
            yield* maybeSkillForge.value
              .crystallizeFromRun({
                name: proposal.title,
                description: truncateMemoryExcerpt(
                  proposal.content.replace(/\s+/g, " ").trim(),
                  200,
                ),
                triggers: tokenizeMemoryQuery(`${proposal.title} ${proposal.content}`).slice(0, 6),
                bodyMarkdown: proposal.content,
                scope: "project",
                projectKey: projectName,
              })
              .pipe(Effect.ignore);
          }
          return { ok: true, queued: false, targetFile, id };
        }

        const existingQueue = yield* readProposalsQueueUnlocked(vaultRoot);
        const alreadyQueued = existingQueue.some(
          (queued) =>
            queued.id === proposal.id ||
            computeTokenJaccard(queued.content, proposal.content) >= DEDUP_JACCARD_THRESHOLD,
        );
        if (!alreadyQueued) {
          yield* writeProposalsQueueUnlocked(vaultRoot, [...existingQueue, proposal]);
        }
        return { ok: true, queued: true, targetFile, id };
      }),
    );
  });

  const listProposals: SelfImprovingMemoryService["Service"]["listProposals"] = Effect.fn(
    "SelfImprovingMemoryService.listProposals",
  )(function* () {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((error) => toMemoryServiceError("Could not read server settings.", error)),
    );
    const vaultRoot = yield* checkVaultDirectory(settings.projectMemory.obsidianVaultPath);
    if (vaultRoot === null) {
      return { proposals: [] };
    }
    const proposals = yield* readProposalsQueueUnlocked(vaultRoot);
    return { proposals: [...proposals] };
  });

  const resolveProposal: SelfImprovingMemoryService["Service"]["resolveProposal"] = Effect.fn(
    "SelfImprovingMemoryService.resolveProposal",
  )(function* (input) {
    const decoded = yield* decodeMemoryProposalResolveInput(input).pipe(
      Effect.mapError((error) => toMemoryServiceError("Invalid proposal resolve input.", error)),
    );
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((error) => toMemoryServiceError("Could not read server settings.", error)),
    );
    const vaultRoot = yield* checkVaultDirectory(settings.projectMemory.obsidianVaultPath);
    if (vaultRoot === null) {
      return yield* new MemoryServiceError({
        message: "Obsidian vault directory is not configured or does not exist.",
      });
    }

    return yield* writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* readProposalsQueueUnlocked(vaultRoot);
        const proposal = existing.find((item) => item.id === decoded.proposalId);
        if (proposal === undefined) {
          return yield* new MemoryServiceError({
            message: `Memory proposal "${decoded.proposalId}" was not found.`,
          });
        }

        const remaining = existing.filter((item) => item.id !== decoded.proposalId);

        if (decoded.action === "approve") {
          const targetPath = yield* assertSafeWriteTarget(vaultRoot, proposal.targetFile);
          const existingContent = (yield* readFileIfExists(targetPath)) ?? "";
          const now = yield* DateTime.now;
          const dateIso = DateTime.formatIso(now);
          const updatedContent = upsertMemoryMarkdownSection(existingContent, proposal, dateIso);
          yield* writeVaultFileAtomically(targetPath, updatedContent).pipe(
            Effect.mapError((error) =>
              toMemoryServiceError("Failed to write approved memory proposal.", error),
            ),
          );
          yield* writeProposalsQueueUnlocked(vaultRoot, remaining);
          if (proposal.kind === "skill" && Option.isSome(maybeSkillForge)) {
            yield* maybeSkillForge.value
              .crystallizeFromRun({
                name: proposal.title,
                description: truncateMemoryExcerpt(
                  proposal.content.replace(/\s+/g, " ").trim(),
                  200,
                ),
                triggers: tokenizeMemoryQuery(`${proposal.title} ${proposal.content}`).slice(0, 6),
                bodyMarkdown: proposal.content,
                scope: "project",
              })
              .pipe(Effect.ignore);
          }
          return {
            ok: true,
            writtenFile: proposal.targetFile,
            remainingCount: remaining.length,
          };
        }

        yield* writeProposalsQueueUnlocked(vaultRoot, remaining);
        return {
          ok: true,
          remainingCount: remaining.length,
        };
      }),
    );
  });

  const resolveEvalCaptureBaseDir = Effect.fn(
    "SelfImprovingMemoryService.resolveEvalCaptureBaseDir",
  )(function* (): Effect.fn.Return<string | null> {
    if (Option.isSome(maybeServerConfig)) {
      const stateRoot = path.resolve(maybeServerConfig.value.stateDir);
      const info = yield* fs.lstat(stateRoot).pipe(Effect.orElseSucceed(() => null));
      if (info !== null && info.type === "Directory") {
        return stateRoot;
      }
    }
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings !== null) {
      const vaultRoot = yield* checkVaultDirectory(settings.projectMemory.obsidianVaultPath);
      if (vaultRoot !== null) {
        return vaultRoot;
      }
    }
    return null;
  });

  const captureEvalCase: SelfImprovingMemoryService["Service"]["captureEvalCase"] = Effect.fn(
    "SelfImprovingMemoryService.captureEvalCase",
  )(function* (threadId, runId, evalOptions) {
    const baseDir = yield* resolveEvalCaptureBaseDir();
    if (baseDir === null) {
      return { written: false, filePath: null };
    }

    const now = yield* DateTime.now;
    const capturedAt = DateTime.formatIso(DateTime.toUtc(now));
    const dateYmd = capturedAt.slice(0, 10);
    if (!EVAL_CAPTURE_DATE_RE.test(dateYmd)) {
      return yield* new MemoryServiceError({
        message: `Invalid eval capture date "${dateYmd}".`,
      });
    }

    const relPath = `evals/captured/${dateYmd}.ndjson`;
    const targetPath = yield* assertSafeWriteTarget(baseDir, relPath);
    const transcript = yield* readTranscript(threadId);

    const rawPrompt =
      transcript?.messages
        .filter((msg) => msg.role === "user" && msg.text.trim().length > 0)
        .map((msg) => msg.text.trim())
        .slice(-2)
        .join("\n") ?? "";
    const sanitizedPrompt = redactMemorySecrets(rawPrompt).trim().slice(0, 1200);

    const failedCommand = transcript?.evidence?.failedCommands?.[0];
    const lastAssistant = transcript?.messages
      .slice()
      .reverse()
      .find((msg) => msg.role === "assistant" && msg.text.trim().length > 0);
    const rawSymptom =
      evalOptions?.symptom?.trim() ||
      (failedCommand
        ? `Command \`${failedCommand.command}\` failed${failedCommand.errorExcerpt ? `: ${failedCommand.errorExcerpt}` : ""}`
        : lastAssistant
          ? truncateMemoryExcerpt(lastAssistant.text, 240)
          : "Run failed or verification exhausted");
    const symptom = redactMemorySecrets(rawSymptom).trim();

    const checkSet = new Set<string>();
    for (const check of evalOptions?.expectedChecks ?? []) {
      const cleaned = redactMemorySecrets(check).trim();
      if (cleaned.length > 0) checkSet.add(cleaned);
    }
    for (const cmd of transcript?.evidence?.failedCommands ?? []) {
      const cleaned = redactMemorySecrets(cmd.command).trim();
      if (cleaned.length > 0) checkSet.add(cleaned);
    }
    for (const cmd of transcript?.evidence?.passedCommands ?? []) {
      const cleaned = redactMemorySecrets(cmd).trim();
      if (cleaned.length > 0) checkSet.add(cleaned);
    }
    const expectedChecks = Array.from(checkSet).slice(0, 8);

    const id = `eval-${hashMemoryContent(`${threadId}\0${runId ?? "none"}\0${capturedAt}`).slice(0, 12)}`;
    const encoded = yield* encodeCapturedEvalCaseJson({
      id,
      capturedAt,
      threadId,
      runId: runId ?? null,
      symptom,
      sanitizedPrompt,
      expectedChecks,
    }).pipe(
      Effect.mapError((error) =>
        toMemoryServiceError("Failed to encode captured eval case.", error),
      ),
    );
    const line = `${encoded}\n`;

    yield* writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const verifiedPath = yield* assertSafeWriteTarget(baseDir, relPath);
        const existing = (yield* readFileIfExists(verifiedPath)) ?? "";
        yield* writeVaultFileAtomically(verifiedPath, `${existing}${line}`).pipe(
          Effect.mapError((error) =>
            toMemoryServiceError("Failed to write captured eval case.", error),
          ),
        );
      }),
    );

    return { written: true, filePath: targetPath };
  });

  const startMilestoneSubscriber: SelfImprovingMemoryService["Service"]["startMilestoneSubscriber"] =
    Effect.gen(function* () {
      const events = yield* milestoneHub.subscribe({
        types: ["thread.run_settled", "verification.exhausted"],
      });
      yield* events.pipe(
        Stream.runForEach((event) => {
          const threadId = event.threadId;
          if (threadId === null) {
            return Effect.void;
          }

          if (event.type === "thread.run_settled") {
            if (event.outcome !== "completed" && event.outcome !== "failed") {
              return Effect.void;
            }
            const isFailure = event.outcome === "failed";
            return Effect.gen(function* () {
              const trackedSlugs = injectedSkillSlugsByThread.get(threadId) ?? [];
              if (Option.isSome(maybeSkillForge) && trackedSlugs.length > 0) {
                for (const slug of trackedSlugs) {
                  if (isFailure) {
                    yield* maybeSkillForge.value
                      .recordSkillOutcome(slug, "rollback", {
                        correctionNote:
                          "Run settled with failed outcome; verify prerequisites and checks.",
                      })
                      .pipe(Effect.ignore);
                  } else {
                    yield* maybeSkillForge.value
                      .recordSkillOutcome(slug, "success")
                      .pipe(Effect.ignore);
                  }
                }
              }

              const nowMs = yield* Clock.currentTimeMillis;
              const cooldownKey = isFailure ? `${threadId}:failure` : `${threadId}:completed`;
              const lastMs = lastConsolidatedByThread.get(cooldownKey);
              if (lastMs === undefined || nowMs - lastMs >= CONSOLIDATION_COOLDOWN_MS) {
                lastConsolidatedByThread.set(cooldownKey, nowMs);
                yield* consolidateThreadInternal(
                  { threadId },
                  isFailure ? { summary: "Thread run failed." } : undefined,
                ).pipe(Effect.ignore, Effect.forkScoped);
              }
              if (isFailure) {
                yield* captureEvalCase(threadId, event.runId).pipe(
                  Effect.ignore,
                  Effect.forkScoped,
                );
              }
            });
          }

          if (event.type === "verification.exhausted") {
            const summary =
              event.summary?.trim() || `Verification exhausted after ${event.attempts} attempt(s).`;
            return Effect.gen(function* () {
              const trackedSlugs = injectedSkillSlugsByThread.get(threadId) ?? [];
              if (Option.isSome(maybeSkillForge) && trackedSlugs.length > 0) {
                for (const slug of trackedSlugs) {
                  yield* maybeSkillForge.value
                    .recordSkillOutcome(slug, "rollback", { correctionNote: summary })
                    .pipe(Effect.ignore);
                }
              }

              const nowMs = yield* Clock.currentTimeMillis;
              const cooldownKey = `${threadId}:failure`;
              const lastMs = lastConsolidatedByThread.get(cooldownKey);
              if (lastMs === undefined || nowMs - lastMs >= CONSOLIDATION_COOLDOWN_MS) {
                lastConsolidatedByThread.set(cooldownKey, nowMs);
                yield* consolidateThreadInternal({ threadId }, { summary }).pipe(
                  Effect.ignore,
                  Effect.forkScoped,
                );
              }
              yield* captureEvalCase(threadId, event.runId, { symptom: summary }).pipe(
                Effect.ignore,
                Effect.forkScoped,
              );
            });
          }

          return Effect.void;
        }),
        Effect.forkScoped,
      );
    }).pipe(Effect.withSpan("SelfImprovingMemoryService.startMilestoneSubscriber"));

  return SelfImprovingMemoryService.of({
    retrieveContext,
    augmentPromptForThread,
    consolidateThread,
    saveMemory,
    listProposals,
    resolveProposal,
    captureEvalCase,
    startMilestoneSubscriber,
  });
});

export const makeLayerWithTranscriptReader = (
  transcriptReader?: TranscriptReader,
  options?: SelfImprovingMemoryServiceOptions,
): Layer.Layer<
  SelfImprovingMemoryService,
  never,
  | ServerSettings.ServerSettingsService
  | MilestoneHub.MilestoneHub
  | FileSystem.FileSystem
  | Path.Path
> => Layer.effect(SelfImprovingMemoryService, make(transcriptReader, options));
