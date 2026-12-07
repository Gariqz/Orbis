import {
  MemoryConsolidateInput,
  type MemoryConsolidateResult,
  MemoryProposal,
  MemoryProposalResolveInput,
  type MemoryProposalResolveResult,
  type MemoryProposalsListResult,
  MemoryRetrieveInput,
  type MemoryRetrieveResult,
  MemoryServiceError,
  type ProjectId,
  type ThreadId,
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
  computeTokenJaccard,
  extractMemoryCandidatesFromTranscript,
  formatRetrievedMemoryContext,
  scoreAndSelectMemorySnippets,
  upsertMemoryMarkdownSection,
  type MemoryMarkdownChunk,
  type TranscriptMemoryMessage,
} from "@t3tools/shared/selfImprovingMemory";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";

const MAX_VAULT_FILES = 250;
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
}

export type TranscriptReader = (threadId: ThreadId) => Effect.Effect<TranscriptPayload | null>;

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
    readonly listProposals: () => Effect.Effect<MemoryProposalsListResult, MemoryServiceError>;
    readonly resolveProposal: (
      input: MemoryProposalResolveInput,
    ) => Effect.Effect<MemoryProposalResolveResult, MemoryServiceError>;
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
) {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const milestoneHub = yield* MilestoneHub.MilestoneHub;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const maybeThreadManagement = yield* Effect.serviceOption(
    ThreadManagement.ThreadManagementService,
  );
  const maybeProjectStore = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);

  const writeSemaphore = yield* Semaphore.make(1);
  const lastConsolidatedByThread = new Map<string, number>();

  const writeVaultFileAtomically = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const checkVaultDirectory = Effect.fn("SelfImprovingMemoryService.checkVaultDirectory")(
    function* (rawVaultPath: string): Effect.fn.Return<string | null> {
      const trimmed = rawVaultPath.trim();
      if (trimmed.length === 0) {
        return null;
      }
      const resolved = path.resolve(trimmed);
      const info = yield* fs.stat(resolved).pipe(Effect.orElseSucceed(() => null));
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
      .getThreadRecords(threadId, ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null) {
      return null;
    }
    const projectName = yield* resolveProjectNameForThread(threadId);
    const messages: TranscriptMemoryMessage[] = [];
    for (const message of records.messages) {
      const text = message.text.trim();
      if (text.length === 0) continue;
      messages.push({ role: message.role, text });
    }
    return { projectName, messages };
  });

  const readFileIfExists = (filePath: string) =>
    fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => null));

  const readProposalsQueueUnlocked = Effect.fn(
    "SelfImprovingMemoryService.readProposalsQueueUnlocked",
  )(function* (
    vaultRoot: string,
  ): Effect.fn.Return<ReadonlyArray<MemoryProposal>, MemoryServiceError> {
    const jsonPath = yield* resolveInsideVault(path, vaultRoot, INBOX_JSON_REL_PATH);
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
    const jsonPath = yield* resolveInsideVault(path, vaultRoot, INBOX_JSON_REL_PATH);
    const mdPath = yield* resolveInsideVault(path, vaultRoot, INBOX_MD_REL_PATH);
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

  const scanVaultChunks = Effect.fn("SelfImprovingMemoryService.scanVaultChunks")(function* (
    vaultRoot: string,
  ): Effect.fn.Return<ReadonlyArray<MemoryMarkdownChunk>> {
    const chunks: MemoryMarkdownChunk[] = [];
    const queue: Array<string> = [""];
    let scannedFiles = 0;

    while (queue.length > 0 && scannedFiles < MAX_VAULT_FILES) {
      const relDir = queue.shift()!;
      const absDir = relDir.length === 0 ? vaultRoot : path.join(vaultRoot, relDir);
      const entries = yield* fs.readDirectory(absDir).pipe(Effect.orElseSucceed(() => null));
      if (entries === null) {
        continue;
      }

      const sortedEntries = [...entries].toSorted((a, b) => a.localeCompare(b));
      for (const entryName of sortedEntries) {
        if (scannedFiles >= MAX_VAULT_FILES) {
          break;
        }
        const nextRel = relDir.length === 0 ? entryName : path.join(relDir, entryName);
        const nextAbs = path.join(vaultRoot, nextRel);
        const info = yield* fs.stat(nextAbs).pipe(Effect.orElseSucceed(() => null));
        if (info === null) {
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
        if (ByteSize.toBigInt(info.size) > MAX_VAULT_FILE_BYTES) {
          continue;
        }

        scannedFiles += 1;
        const content = yield* readFileIfExists(nextAbs);
        if (content === null) {
          continue;
        }
        const updatedAt = Option.match(info.mtime, {
          onNone: () => "",
          onSome: (date) => date.toISOString(),
        });
        const relativePosix = nextRel.split(path.sep).join("/");
        for (const chunk of chunkMarkdownByHeadings(nextAbs, relativePosix, content, updatedAt)) {
          chunks.push(chunk);
        }
      }
    }

    return chunks;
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
    if (vaultRoot === null) {
      return {
        vaultAvailable: false,
        snippets: [],
        formattedContext: "",
      };
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const chunks = yield* scanVaultChunks(vaultRoot);
    const maxChars =
      decoded.maxChars ??
      settings.projectMemory.maxRetrievedChars ??
      DEFAULT_PROJECT_MEMORY_MAX_RETRIEVED_CHARS;
    const snippets = scoreAndSelectMemorySnippets(chunks, {
      query: decoded.query,
      projectName: decoded.projectName,
      maxChars,
      nowMs,
    });

    return {
      vaultAvailable: true,
      snippets: [...snippets],
      formattedContext: formatRetrievedMemoryContext(snippets),
    };
  });

  const augmentPromptForThread: SelfImprovingMemoryService["Service"]["augmentPromptForThread"] =
    Effect.fn("SelfImprovingMemoryService.augmentPromptForThread")(function* (input) {
      if (input.text.trim().length === 0 || input.text.includes("<recalled_obsidian_memory>")) {
        return input.text;
      }

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null) {
        return input.text;
      }

      const pm = settings.projectMemory;
      if (
        !pm.enabled ||
        pm.autoRetrieveContext === false ||
        pm.obsidianVaultPath.trim().length === 0
      ) {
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

      if (
        Option.isNone(maybeResult) ||
        !maybeResult.value.vaultAvailable ||
        maybeResult.value.formattedContext.length === 0
      ) {
        return input.text;
      }

      return `${maybeResult.value.formattedContext}\n\n${input.text}`;
    });

  const consolidateThread: SelfImprovingMemoryService["Service"]["consolidateThread"] = Effect.fn(
    "SelfImprovingMemoryService.consolidateThread",
  )(function* (input) {
    const decoded = yield* decodeMemoryConsolidateInput(input).pipe(
      Effect.mapError((error) => toMemoryServiceError("Invalid memory consolidate input.", error)),
    );
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((error) => toMemoryServiceError("Could not read server settings.", error)),
    );

    const pm = settings.projectMemory;
    const mode =
      decoded.modeOverride ?? pm.selfImproveMode ?? DEFAULT_PROJECT_MEMORY_SELF_IMPROVE_MODE;

    if (!pm.enabled) {
      return {
        mode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Project memory is disabled.",
      };
    }
    if (mode === "off") {
      return {
        mode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Self-improving memory mode is off.",
      };
    }
    if (pm.obsidianVaultPath.trim().length === 0) {
      return {
        mode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Obsidian vault path is not configured.",
      };
    }

    const vaultRoot = yield* checkVaultDirectory(pm.obsidianVaultPath);
    if (vaultRoot === null) {
      return {
        mode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Obsidian vault directory does not exist.",
      };
    }

    const transcript = yield* readTranscript(decoded.threadId);
    if (transcript === null || transcript.messages.length === 0) {
      return {
        mode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: "Thread transcript is unavailable or empty.",
      };
    }

    const minTurns =
      pm.minTurnsBeforeConsolidate ?? DEFAULT_PROJECT_MEMORY_MIN_TURNS_BEFORE_CONSOLIDATE;
    const userTurnCount = transcript.messages.filter(
      (message) => message.role === "user" && message.text.trim().length > 0,
    ).length;
    if (userTurnCount < minTurns) {
      return {
        mode,
        extractedCount: 0,
        writtenFiles: [],
        proposals: [],
        skippedReason: `Thread has ${userTurnCount} user turn(s), below minimum ${minTurns}.`,
      };
    }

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
          const content = yield* readFileIfExists(absPath);
          if (content !== null && content.trim().length > 0) {
            existingCorpus.push(content);
          }
        }

        const existingQueue =
          mode === "review-queue" ? yield* readProposalsQueueUnlocked(vaultRoot) : [];
        for (const queued of existingQueue) {
          existingCorpus.push(queued.content);
        }

        const candidates = extractMemoryCandidatesFromTranscript(transcript.messages, {
          projectName,
          threadId: decoded.threadId,
          dateIso,
          redactSecrets: pm.redactSecrets,
          existingCorpus,
        });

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
            const absPath = yield* resolveInsideVault(path, vaultRoot, proposal.targetFile);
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
          const targetPath = yield* resolveInsideVault(path, vaultRoot, proposal.targetFile);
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

  const startMilestoneSubscriber: SelfImprovingMemoryService["Service"]["startMilestoneSubscriber"] =
    Effect.gen(function* () {
      const events = yield* milestoneHub.subscribe({ types: ["thread.run_settled"] });
      yield* events.pipe(
        Stream.runForEach((event) => {
          if (event.type !== "thread.run_settled" || event.outcome !== "completed") {
            return Effect.void;
          }
          const threadId = event.threadId;
          if (threadId === null) {
            return Effect.void;
          }
          return Effect.gen(function* () {
            const nowMs = yield* Clock.currentTimeMillis;
            const lastMs = lastConsolidatedByThread.get(threadId);
            if (lastMs !== undefined && nowMs - lastMs < CONSOLIDATION_COOLDOWN_MS) {
              return;
            }
            lastConsolidatedByThread.set(threadId, nowMs);
            yield* consolidateThread({ threadId }).pipe(Effect.ignore, Effect.forkScoped);
          });
        }),
        Effect.forkScoped,
      );
    }).pipe(Effect.withSpan("SelfImprovingMemoryService.startMilestoneSubscriber"));

  return SelfImprovingMemoryService.of({
    retrieveContext,
    augmentPromptForThread,
    consolidateThread,
    listProposals,
    resolveProposal,
    startMilestoneSubscriber,
  });
});

export const makeLayerWithTranscriptReader = (
  transcriptReader?: TranscriptReader,
): Layer.Layer<
  SelfImprovingMemoryService,
  never,
  | ServerSettings.ServerSettingsService
  | MilestoneHub.MilestoneHub
  | FileSystem.FileSystem
  | Path.Path
> => Layer.effect(SelfImprovingMemoryService, make(transcriptReader));

export const layer = makeLayerWithTranscriptReader();
