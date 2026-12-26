import {
  DEFAULT_USER_STYLE_PROFILE,
  SkillForgeEntry,
  SkillForgeError,
  type SkillForgeScope,
  type SkillForgeSource,
  type SkillsDeleteInput,
  type SkillsDeleteResult,
  type SkillsExportMarkdownInput,
  type SkillsExportMarkdownResult,
  type SkillsImportMarkdownInput,
  type SkillsImportMarkdownResult,
  type SkillsListInput,
  type SkillsListResult,
  type SkillsSetEnabledInput,
  type SkillsSetEnabledResult,
  type SkillsUpsertInput,
  type SkillsUpsertResult,
  UserStyleProfile,
  type UserStyleProfileClearResult,
  type UserStyleProfileGetResult,
  type UserStyleProfileUpdateInput,
  type UserStyleProfileUpdateResult,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import {
  formatProgressiveSkillsPrompt,
  mergeSkillCorrection,
  parseAgentSkillMarkdown,
  selectProgressiveSkills,
  serializeAgentSkillMarkdown,
  slugifySkillName,
} from "@t3tools/shared/skillForge";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";

const MAX_TRIGGERS = 32;
const MAX_CODING_PREFERENCES = 50;
const SKILL_METADATA_FILE = ".skillforge-meta.json";

export type SkillForgeOutcome = "success" | "rollback";

const SkillOutcomeMetaEntry = Schema.Struct({
  slug: Schema.String,
  trusted: Schema.Boolean,
  successCount: Schema.Number,
  rollbackCount: Schema.Number,
  lastOutcome: Schema.NullOr(Schema.Literals(["success", "rollback"])),
  lastOutcomeAt: Schema.NullOr(Schema.String),
});
export type SkillOutcomeMetadata = typeof SkillOutcomeMetaEntry.Type;

const SkillMetaStoreSchema = Schema.Record(Schema.String, SkillOutcomeMetaEntry);
const decodeSkillMetaStore = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SkillMetaStoreSchema),
);
const encodeSkillMetaStore = Schema.encodeUnknownEffect(fromJsonStringPretty(SkillMetaStoreSchema));

const SkillForgeDbRow = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  triggers_json: Schema.String,
  body_markdown: Schema.String,
  version: Schema.Number,
  scope: Schema.String,
  project_key: Schema.NullOr(Schema.String),
  enabled: Schema.Number,
  source: Schema.String,
  usage_count: Schema.Number,
  created_at: Schema.String,
  updated_at: Schema.String,
});
type SkillForgeDbRow = typeof SkillForgeDbRow.Type;

const UserStyleProfileDbRow = Schema.Struct({
  profile_json: Schema.String,
  updated_at: Schema.String,
});

const decodeSkillForgeEntry = Schema.decodeUnknownEffect(SkillForgeEntry);
const decodeUserStyleProfile = Schema.decodeUnknownEffect(UserStyleProfile);
const decodeSkillForgeRows = Schema.decodeUnknownEffect(Schema.Array(SkillForgeDbRow));
const decodeUserStyleProfileRows = Schema.decodeUnknownEffect(Schema.Array(UserStyleProfileDbRow));
const decodeTriggersJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeTriggersJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeUserStyleProfileJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(UserStyleProfile),
);
const encodeUserStyleProfileJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(UserStyleProfile),
);
const decodeSkillScope = Schema.decodeUnknownOption(Schema.Literals(["global", "project"]));
const decodeSkillSource = Schema.decodeUnknownOption(
  Schema.Literals(["auto", "manual", "imported"]),
);

const isSkillForgeError = Schema.is(SkillForgeError);

function toSkillForgeError(fallback: string, cause: unknown): SkillForgeError {
  if (isSkillForgeError(cause)) return cause;
  return new SkillForgeError({ message: fallback, cause });
}

function normalizeTriggers(triggers: ReadonlyArray<string> | undefined): ReadonlyArray<string> {
  if (!triggers || triggers.length === 0) return [];
  const seen = new Set<string>();
  const result: Array<string> = [];
  for (const raw of triggers) {
    const trimmed = raw.trim().slice(0, 120);
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= MAX_TRIGGERS) break;
  }
  return result;
}

function normalizeCodingPreferences(prefs: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: Array<string> = [];
  for (const raw of prefs) {
    const trimmed = raw.trim().slice(0, 200);
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= MAX_CODING_PREFERENCES) break;
  }
  return result;
}

function validateSafeSlug(rawSlug: string): Effect.Effect<string, SkillForgeError> {
  const trimmed = rawSlug.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 64 ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  ) {
    return Effect.fail(new SkillForgeError({ message: `Invalid skill slug "${rawSlug}".` }));
  }
  const normalized = slugifySkillName(trimmed);
  if (normalized !== trimmed) {
    return Effect.fail(
      new SkillForgeError({
        message: `Skill slug "${rawSlug}" must be lowercase alphanumeric with hyphens.`,
      }),
    );
  }
  return Effect.succeed(normalized);
}

export interface SkillForgeServiceTestOptions {
  readonly skillsDir?: string | undefined;
}

export interface SkillForgeListQuery extends SkillsListInput {
  readonly query?: string | undefined;
  readonly enabledOnly?: boolean | undefined;
}

export interface SkillForgeCrystallizeInput {
  readonly name: string;
  readonly description: string;
  readonly triggers?: ReadonlyArray<string> | undefined;
  readonly bodyMarkdown: string;
  readonly scope?: SkillForgeScope | undefined;
  readonly projectKey?: string | null | undefined;
}

export interface SkillForgeRefineCorrectionInput {
  readonly slug: string;
  readonly correctionNote: string;
}

export interface SkillForgeRetrieveProgressiveInput {
  readonly query: string;
  readonly limit?: number | undefined;
  readonly scope?: SkillForgeScope | undefined;
  readonly projectKey?: string | null | undefined;
}

export interface SkillForgeSetTrustedInput {
  readonly slug: string;
  readonly trusted: boolean;
}

export interface SkillForgeRecordOutcomeOptions {
  readonly correctionNote?: string | undefined;
}

export class SkillForgeService extends Context.Service<
  SkillForgeService,
  {
    readonly listSkills: (
      input?: SkillForgeListQuery,
    ) => Effect.Effect<SkillsListResult, SkillForgeError>;
    readonly upsertSkill: (
      input: SkillsUpsertInput,
    ) => Effect.Effect<SkillsUpsertResult, SkillForgeError>;
    readonly setSkillEnabled: (
      input: SkillsSetEnabledInput,
    ) => Effect.Effect<SkillsSetEnabledResult, SkillForgeError>;
    readonly deleteSkill: (
      input: SkillsDeleteInput,
    ) => Effect.Effect<SkillsDeleteResult, SkillForgeError>;
    readonly importSkillMarkdown: (
      input: SkillsImportMarkdownInput & { readonly trusted?: boolean | undefined },
    ) => Effect.Effect<SkillsImportMarkdownResult, SkillForgeError>;
    readonly exportSkillMarkdown: (
      input: SkillsExportMarkdownInput,
    ) => Effect.Effect<SkillsExportMarkdownResult, SkillForgeError>;
    readonly crystallizeFromRun: (
      input: SkillForgeCrystallizeInput,
    ) => Effect.Effect<SkillsUpsertResult, SkillForgeError>;
    readonly refineSkillFromCorrection: (
      input: SkillForgeRefineCorrectionInput,
    ) => Effect.Effect<SkillsUpsertResult, SkillForgeError>;
    readonly recordSkillOutcome: (
      slug: string,
      outcome: SkillForgeOutcome,
      options?: SkillForgeRecordOutcomeOptions,
    ) => Effect.Effect<SkillOutcomeMetadata, SkillForgeError>;
    readonly setSkillTrusted: (
      input: SkillForgeSetTrustedInput,
    ) => Effect.Effect<SkillOutcomeMetadata, SkillForgeError>;
    readonly getSkillMetadata: (
      slug: string,
    ) => Effect.Effect<SkillOutcomeMetadata, SkillForgeError>;
    readonly retrieveProgressiveSkills: (
      input: SkillForgeRetrieveProgressiveInput,
    ) => Effect.Effect<string, SkillForgeError>;
    readonly getUserStyleProfile: () => Effect.Effect<UserStyleProfileGetResult, SkillForgeError>;
    readonly updateUserStyleProfile: (
      patch: UserStyleProfileUpdateInput,
    ) => Effect.Effect<UserStyleProfileUpdateResult, SkillForgeError>;
    readonly clearUserStyleProfile: () => Effect.Effect<
      UserStyleProfileClearResult,
      SkillForgeError
    >;
  }
>()("t3/workspace/SkillForgeService") {}

const makeLayer = (options?: SkillForgeServiceTestOptions) =>
  Layer.effect(
    SkillForgeService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
      const writeSemaphore = yield* Semaphore.make(1);
      const metadataCache = new Map<string, SkillOutcomeMetadata>();
      let loadedMetaRoot: string | null = null;

      const decodeRowToEntry = Effect.fnUntraced(function* (
        row: SkillForgeDbRow,
      ): Effect.fn.Return<SkillForgeEntry, SkillForgeError> {
        const triggers = yield* decodeTriggersJson(row.triggers_json).pipe(
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>),
        );
        const scope = Option.getOrElse(decodeSkillScope(row.scope), () => "global" as const);
        const source = Option.getOrElse(decodeSkillSource(row.source), () => "manual" as const);
        return yield* decodeSkillForgeEntry({
          slug: row.slug,
          name: row.name,
          description: row.description,
          triggers: [...triggers],
          bodyMarkdown: row.body_markdown,
          version: Math.max(1, Math.trunc(row.version)),
          scope,
          projectKey: row.project_key,
          enabled: row.enabled !== 0,
          source,
          usageCount: Math.max(0, Math.trunc(row.usage_count)),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }).pipe(
          Effect.mapError((cause) =>
            toSkillForgeError(`Failed to decode skill entry "${row.slug}".`, cause),
          ),
        );
      });

      const resolveSkillsRoot = Effect.fn("SkillForgeService.resolveSkillsRoot")(function* () {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) => toSkillForgeError("Failed to read server settings.", cause)),
        );
        const rawVault = settings.projectMemory.obsidianVaultPath.trim();
        if (rawVault.length > 0) {
          const resolvedVault = path.resolve(rawVault);
          const vaultInfo = yield* fs.lstat(resolvedVault).pipe(Effect.orElseSucceed(() => null));
          if (vaultInfo !== null && vaultInfo.type === "Directory") {
            return path.join(resolvedVault, "Skills");
          }
        }
        if (options?.skillsDir !== undefined && options.skillsDir.trim().length > 0) {
          return path.resolve(options.skillsDir.trim());
        }
        if (Option.isSome(serverConfigOpt)) {
          return path.join(path.resolve(serverConfigOpt.value.stateDir), "skills");
        }
        return null;
      });

      const resolveSafeSkillFilePath = Effect.fn("SkillForgeService.resolveSafeSkillFilePath")(
        function* (skillsRoot: string, slug: string): Effect.fn.Return<string, SkillForgeError> {
          const safeSlug = yield* validateSafeSlug(slug);
          const resolvedRoot = path.resolve(skillsRoot);
          const relPath = path.join(safeSlug, "SKILL.md");
          const maybeTarget = path.resolveWithin(resolvedRoot, relPath);
          if (Option.isNone(maybeTarget) || maybeTarget.value === resolvedRoot) {
            return yield* new SkillForgeError({
              message: `Skill path for "${safeSlug}" escapes skills root.`,
            });
          }
          const dirPath = path.join(resolvedRoot, safeSlug);
          for (const candidate of [resolvedRoot, dirPath, maybeTarget.value]) {
            const info = yield* fs.lstat(candidate).pipe(Effect.orElseSucceed(() => null));
            if (info !== null && info.type === "SymbolicLink") {
              return yield* new SkillForgeError({
                message: `Skill path for "${safeSlug}" cannot target a symbolic link.`,
              });
            }
          }
          return maybeTarget.value;
        },
      );

      const resolveSafeMetaFilePath = Effect.fn("SkillForgeService.resolveSafeMetaFilePath")(
        function* (skillsRoot: string): Effect.fn.Return<string, SkillForgeError> {
          const resolvedRoot = path.resolve(skillsRoot);
          const maybeTarget = path.resolveWithin(resolvedRoot, SKILL_METADATA_FILE);
          if (Option.isNone(maybeTarget) || maybeTarget.value === resolvedRoot) {
            return yield* new SkillForgeError({
              message: "Skill metadata path escapes skills root.",
            });
          }
          for (const candidate of [resolvedRoot, maybeTarget.value]) {
            const info = yield* fs.lstat(candidate).pipe(Effect.orElseSucceed(() => null));
            if (info !== null && info.type === "SymbolicLink") {
              return yield* new SkillForgeError({
                message: "Skill metadata path cannot target a symbolic link.",
              });
            }
          }
          return maybeTarget.value;
        },
      );

      const defaultMetaFor = (slug: string, source: SkillForgeSource): SkillOutcomeMetadata => ({
        slug,
        trusted: source !== "imported",
        successCount: 0,
        rollbackCount: 0,
        lastOutcome: null,
        lastOutcomeAt: null,
      });

      const loadMetadataUnlocked = Effect.fn("SkillForgeService.loadMetadataUnlocked")(
        function* (): Effect.fn.Return<void, SkillForgeError> {
          const skillsRoot = yield* resolveSkillsRoot();
          if (skillsRoot === null || loadedMetaRoot === skillsRoot) {
            return;
          }
          const metaPath = yield* resolveSafeMetaFilePath(skillsRoot);
          const raw = yield* fs.readFileString(metaPath).pipe(Effect.orElseSucceed(() => null));
          if (raw !== null && raw.trim().length > 0) {
            const decoded = yield* decodeSkillMetaStore(raw).pipe(
              Effect.orElseSucceed(() => ({}) as Record<string, SkillOutcomeMetadata>),
            );
            for (const [slug, entry] of Object.entries(decoded)) {
              if (!metadataCache.has(slug)) {
                metadataCache.set(slug, entry);
              }
            }
          }
          loadedMetaRoot = skillsRoot;
        },
      );

      const persistMetadataUnlocked = Effect.fn("SkillForgeService.persistMetadataUnlocked")(
        function* (): Effect.fn.Return<void, SkillForgeError> {
          const skillsRoot = yield* resolveSkillsRoot();
          if (skillsRoot === null) {
            return;
          }
          const metaPath = yield* resolveSafeMetaFilePath(skillsRoot);
          const record: Record<string, SkillOutcomeMetadata> = {};
          for (const [slug, entry] of metadataCache.entries()) {
            record[slug] = entry;
          }
          const encoded = yield* encodeSkillMetaStore(record).pipe(
            Effect.mapError((cause) =>
              toSkillForgeError("Failed to serialize SkillForge metadata.", cause),
            ),
          );
          yield* writeFileStringAtomically({
            filePath: metaPath,
            contents: `${encoded}\n`,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.mapError((cause) =>
              toSkillForgeError("Failed to write SkillForge metadata.", cause),
            ),
          );
          loadedMetaRoot = skillsRoot;
        },
      );

      const syncSkillMarkdownToDisk = Effect.fn("SkillForgeService.syncSkillMarkdownToDisk")(
        function* (skill: SkillForgeEntry): Effect.fn.Return<void, SkillForgeError> {
          const skillsRoot = yield* resolveSkillsRoot();
          if (skillsRoot === null) return;
          const filePath = yield* resolveSafeSkillFilePath(skillsRoot, skill.slug);
          const markdown = serializeAgentSkillMarkdown(skill);
          yield* writeFileStringAtomically({ filePath, contents: markdown }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.mapError((cause) =>
              toSkillForgeError(`Failed to sync SKILL.md for "${skill.slug}".`, cause),
            ),
          );
        },
      );

      const removeSkillMarkdownFromDisk = Effect.fn(
        "SkillForgeService.removeSkillMarkdownFromDisk",
      )(function* (slug: string): Effect.fn.Return<void, SkillForgeError> {
        const skillsRoot = yield* resolveSkillsRoot();
        if (skillsRoot === null) return;
        const filePath = yield* resolveSafeSkillFilePath(skillsRoot, slug);
        yield* fs.remove(filePath).pipe(
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.void,
          ),
          Effect.mapError((cause) =>
            toSkillForgeError(`Failed to remove SKILL.md for "${slug}".`, cause),
          ),
        );
        const dirPath = path.dirname(filePath);
        const remaining = yield* fs.readDirectory(dirPath).pipe(Effect.orElseSucceed(() => null));
        if (remaining !== null && remaining.length === 0) {
          yield* fs.remove(dirPath).pipe(Effect.ignore);
        }
      });

      const getSkillRowBySlug = Effect.fnUntraced(function* (
        slug: string,
      ): Effect.fn.Return<SkillForgeEntry | null, SkillForgeError> {
        const raw = yield* sql`
          SELECT
            slug,
            name,
            description,
            triggers_json,
            body_markdown,
            version,
            scope,
            project_key,
            enabled,
            source,
            usage_count,
            created_at,
            updated_at
          FROM skill_forge_entries
          WHERE slug = ${slug}
          LIMIT 1
        `.pipe(
          Effect.mapError((cause) => toSkillForgeError(`Failed to load skill "${slug}".`, cause)),
        );
        const rows = yield* decodeSkillForgeRows(raw).pipe(
          Effect.mapError((cause) => toSkillForgeError(`Failed to decode skill "${slug}".`, cause)),
        );
        const row = rows[0];
        if (!row) return null;
        return yield* decodeRowToEntry(row);
      });

      const persistUpsertUnlocked = Effect.fn("SkillForgeService.persistUpsertUnlocked")(
        function* (input: {
          readonly slug: string;
          readonly name: string;
          readonly description: string;
          readonly triggers: ReadonlyArray<string>;
          readonly bodyMarkdown: string;
          readonly scope?: SkillForgeScope | undefined;
          readonly projectKey?: string | null | undefined;
          readonly enabled?: boolean | undefined;
          readonly source?: SkillForgeSource | undefined;
          readonly explicitVersion?: number | undefined;
          readonly trusted?: boolean | undefined;
        }): Effect.fn.Return<SkillForgeEntry, SkillForgeError> {
          const cleanName = input.name.trim();
          if (cleanName.length === 0) {
            return yield* new SkillForgeError({ message: "Skill name must be non-empty." });
          }

          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(DateTime.toUtc(now));
          const existing = yield* getSkillRowBySlug(input.slug);

          const nextVersion =
            input.explicitVersion !== undefined
              ? Math.max(1, Math.trunc(input.explicitVersion))
              : existing !== null
                ? existing.version + 1
                : 1;
          const nextScope = input.scope ?? existing?.scope ?? "global";
          const nextProjectKey =
            input.projectKey !== undefined ? input.projectKey : (existing?.projectKey ?? null);
          const nextEnabled = input.enabled ?? existing?.enabled ?? true;
          const nextSource = input.source ?? existing?.source ?? "manual";
          const nextUsageCount = existing?.usageCount ?? 0;
          const nextCreatedAt = existing?.createdAt ?? nowIso;
          const cleanTriggers = normalizeTriggers(input.triggers);
          const triggersJson = yield* encodeTriggersJson([...cleanTriggers]).pipe(
            Effect.mapError((cause) =>
              toSkillForgeError("Failed to serialize skill triggers.", cause),
            ),
          );

          const entry = yield* decodeSkillForgeEntry({
            slug: input.slug,
            name: cleanName.slice(0, 120),
            description: input.description.trim().slice(0, 1000),
            triggers: [...cleanTriggers],
            bodyMarkdown: input.bodyMarkdown.slice(0, 50_000),
            version: nextVersion,
            scope: nextScope,
            projectKey: nextProjectKey,
            enabled: nextEnabled,
            source: nextSource,
            usageCount: nextUsageCount,
            createdAt: nextCreatedAt,
            updatedAt: nowIso,
          }).pipe(
            Effect.mapError((cause) =>
              toSkillForgeError(`Invalid skill entry "${input.slug}".`, cause),
            ),
          );

          yield* sql`
            INSERT INTO skill_forge_entries (
              slug,
              name,
              description,
              triggers_json,
              body_markdown,
              version,
              scope,
              project_key,
              enabled,
              source,
              usage_count,
              created_at,
              updated_at
            ) VALUES (
              ${entry.slug},
              ${entry.name},
              ${entry.description},
              ${triggersJson},
              ${entry.bodyMarkdown},
              ${entry.version},
              ${entry.scope},
              ${entry.projectKey},
              ${entry.enabled ? 1 : 0},
              ${entry.source},
              ${entry.usageCount},
              ${entry.createdAt},
              ${entry.updatedAt}
            )
            ON CONFLICT(slug) DO UPDATE SET
              name = excluded.name,
              description = excluded.description,
              triggers_json = excluded.triggers_json,
              body_markdown = excluded.body_markdown,
              version = excluded.version,
              scope = excluded.scope,
              project_key = excluded.project_key,
              enabled = excluded.enabled,
              source = excluded.source,
              updated_at = excluded.updated_at
          `.pipe(
            Effect.mapError((cause) =>
              toSkillForgeError(`Failed to persist skill "${entry.slug}".`, cause),
            ),
          );

          yield* syncSkillMarkdownToDisk(entry);
          yield* loadMetadataUnlocked();
          const priorMeta =
            metadataCache.get(entry.slug) ?? defaultMetaFor(entry.slug, entry.source);
          const nextTrusted =
            input.trusted !== undefined
              ? input.trusted
              : entry.source === "imported"
                ? false
                : priorMeta.trusted;
          metadataCache.set(entry.slug, {
            ...priorMeta,
            slug: entry.slug,
            trusted: nextTrusted,
          });
          yield* persistMetadataUnlocked();
          return entry;
        },
      );

      const listSkills: SkillForgeService["Service"]["listSkills"] = Effect.fn(
        "SkillForgeService.listSkills",
      )(function* (input) {
        const raw = yield* sql`
          SELECT
            slug,
            name,
            description,
            triggers_json,
            body_markdown,
            version,
            scope,
            project_key,
            enabled,
            source,
            usage_count,
            created_at,
            updated_at
          FROM skill_forge_entries
          ORDER BY updated_at DESC, slug ASC
        `.pipe(
          Effect.mapError((cause) => toSkillForgeError("Failed to list SkillForge skills.", cause)),
        );

        const rows = yield* decodeSkillForgeRows(raw).pipe(
          Effect.mapError((cause) => toSkillForgeError("Failed to decode SkillForge rows.", cause)),
        );

        const includeDisabled =
          input?.enabledOnly !== undefined ? !input.enabledOnly : (input?.includeDisabled ?? false);
        const entries: Array<SkillForgeEntry> = [];
        for (const row of rows) {
          const entry = yield* decodeRowToEntry(row);
          if (!includeDisabled && !entry.enabled) continue;
          if (input?.scope !== undefined && entry.scope !== input.scope) continue;
          if (input?.projectKey !== undefined && entry.projectKey !== input.projectKey) continue;
          entries.push(entry);
        }

        const queryText = input?.query?.trim() ?? "";
        if (queryText.length > 0) {
          const normalizedQuery = queryText.toLowerCase();
          const filtered = entries.filter(
            (entry) =>
              entry.slug.toLowerCase().includes(normalizedQuery) ||
              entry.name.toLowerCase().includes(normalizedQuery) ||
              entry.description.toLowerCase().includes(normalizedQuery) ||
              entry.triggers.some((t) => t.toLowerCase().includes(normalizedQuery)),
          );
          return { skills: filtered };
        }

        return { skills: entries };
      });

      const upsertSkill: SkillForgeService["Service"]["upsertSkill"] = Effect.fn(
        "SkillForgeService.upsertSkill",
      )(function* (input) {
        const resolvedSlug =
          input.slug !== undefined
            ? yield* validateSafeSlug(input.slug)
            : slugifySkillName(input.name);
        return yield* writeSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const skill = yield* persistUpsertUnlocked({
              slug: resolvedSlug,
              name: input.name,
              description: input.description,
              triggers: input.triggers ?? [],
              bodyMarkdown: input.bodyMarkdown,
              scope: input.scope,
              projectKey: input.projectKey,
              enabled: input.enabled,
              source: input.source,
              trusted: (input.source ?? "manual") !== "imported",
            });
            return { skill };
          }),
        );
      });

      const setSkillEnabled: SkillForgeService["Service"]["setSkillEnabled"] = Effect.fn(
        "SkillForgeService.setSkillEnabled",
      )(function* (input) {
        const safeSlug = yield* validateSafeSlug(input.slug);
        return yield* writeSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const existing = yield* getSkillRowBySlug(safeSlug);
            if (existing === null) {
              return yield* new SkillForgeError({ message: `Skill "${safeSlug}" was not found.` });
            }
            const now = yield* DateTime.now;
            const updatedAt = DateTime.formatIso(DateTime.toUtc(now));
            yield* sql`
              UPDATE skill_forge_entries
              SET enabled = ${input.enabled ? 1 : 0},
                  updated_at = ${updatedAt}
              WHERE slug = ${safeSlug}
            `.pipe(
              Effect.mapError((cause) =>
                toSkillForgeError(`Failed to update enabled state for "${safeSlug}".`, cause),
              ),
            );
            const updated: SkillForgeEntry = {
              ...existing,
              enabled: input.enabled,
              updatedAt,
            };
            yield* syncSkillMarkdownToDisk(updated);
            return { skill: updated };
          }),
        );
      });

      const deleteSkill: SkillForgeService["Service"]["deleteSkill"] = Effect.fn(
        "SkillForgeService.deleteSkill",
      )(function* (input) {
        const safeSlug = yield* validateSafeSlug(input.slug);
        return yield* writeSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const existing = yield* getSkillRowBySlug(safeSlug);
            if (existing === null) {
              yield* removeSkillMarkdownFromDisk(safeSlug);
              return { deleted: false };
            }
            yield* sql`
              DELETE FROM skill_forge_entries
              WHERE slug = ${safeSlug}
            `.pipe(
              Effect.mapError((cause) =>
                toSkillForgeError(`Failed to delete skill "${safeSlug}".`, cause),
              ),
            );
            yield* removeSkillMarkdownFromDisk(safeSlug);
            yield* loadMetadataUnlocked();
            if (metadataCache.delete(safeSlug)) {
              yield* persistMetadataUnlocked();
            }
            return { deleted: true };
          }),
        );
      });

      const importSkillMarkdown: SkillForgeService["Service"]["importSkillMarkdown"] = Effect.fn(
        "SkillForgeService.importSkillMarkdown",
      )(function* (input) {
        const parsed = parseAgentSkillMarkdown(input.markdown);
        if (!parsed.ok) {
          return yield* new SkillForgeError({ message: parsed.reason });
        }
        const safeSlug = yield* validateSafeSlug(parsed.skill.slug);
        return yield* writeSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const existing = yield* getSkillRowBySlug(safeSlug);
            const skill = yield* persistUpsertUnlocked({
              slug: safeSlug,
              name: parsed.skill.name,
              description: parsed.skill.description,
              triggers: parsed.skill.triggers,
              bodyMarkdown: parsed.skill.bodyMarkdown,
              scope: input.scope ?? existing?.scope ?? "global",
              projectKey:
                input.projectKey !== undefined ? input.projectKey : (existing?.projectKey ?? null),
              enabled: input.enabled ?? existing?.enabled ?? true,
              source: "imported",
              trusted: input.trusted === true,
              explicitVersion:
                existing !== null
                  ? Math.max(existing.version + 1, parsed.skill.version)
                  : parsed.skill.version,
            });
            return { skill };
          }),
        );
      });

      const exportSkillMarkdown: SkillForgeService["Service"]["exportSkillMarkdown"] = Effect.fn(
        "SkillForgeService.exportSkillMarkdown",
      )(function* (input) {
        const safeSlug = yield* validateSafeSlug(input.slug);
        const existing = yield* getSkillRowBySlug(safeSlug);
        if (existing === null) {
          return yield* new SkillForgeError({ message: `Skill "${safeSlug}" was not found.` });
        }
        return {
          slug: existing.slug,
          markdown: serializeAgentSkillMarkdown(existing),
        };
      });

      const crystallizeFromRun: SkillForgeService["Service"]["crystallizeFromRun"] = Effect.fn(
        "SkillForgeService.crystallizeFromRun",
      )(function* (input) {
        const safeSlug = slugifySkillName(input.name);
        return yield* writeSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const skill = yield* persistUpsertUnlocked({
              slug: safeSlug,
              name: input.name,
              description: input.description,
              triggers: input.triggers ?? [],
              bodyMarkdown: input.bodyMarkdown,
              scope: input.scope ?? "project",
              projectKey: input.projectKey ?? null,
              enabled: true,
              source: "auto",
              trusted: true,
            });
            return { skill };
          }),
        );
      });

      const applyRefinementUnlocked = Effect.fn("SkillForgeService.applyRefinementUnlocked")(
        function* (
          existing: SkillForgeEntry,
          correctionNote: string,
        ): Effect.fn.Return<SkillForgeEntry, SkillForgeError> {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(DateTime.toUtc(now));
          const mergedBody = mergeSkillCorrection(existing.bodyMarkdown, correctionNote, nowIso);
          if (mergedBody === existing.bodyMarkdown) {
            return existing;
          }
          const priorMeta =
            metadataCache.get(existing.slug) ?? defaultMetaFor(existing.slug, existing.source);
          return yield* persistUpsertUnlocked({
            slug: existing.slug,
            name: existing.name,
            description: existing.description,
            triggers: existing.triggers,
            bodyMarkdown: mergedBody,
            scope: existing.scope,
            projectKey: existing.projectKey,
            enabled: existing.enabled,
            source: existing.source,
            explicitVersion: existing.version + 1,
            trusted: priorMeta.trusted,
          });
        },
      );

      const refineSkillFromCorrection: SkillForgeService["Service"]["refineSkillFromCorrection"] =
        Effect.fn("SkillForgeService.refineSkillFromCorrection")(function* (input) {
          const safeSlug = yield* validateSafeSlug(input.slug);
          return yield* writeSemaphore.withPermits(1)(
            Effect.gen(function* () {
              const existing = yield* getSkillRowBySlug(safeSlug);
              if (existing === null) {
                return yield* new SkillForgeError({
                  message: `Skill "${safeSlug}" was not found.`,
                });
              }
              yield* loadMetadataUnlocked();
              const skill = yield* applyRefinementUnlocked(existing, input.correctionNote);
              return { skill };
            }),
          );
        });

      const recordSkillOutcome: SkillForgeService["Service"]["recordSkillOutcome"] = Effect.fn(
        "SkillForgeService.recordSkillOutcome",
      )(function* (slug, outcome, outcomeOptions) {
        const safeSlug = yield* validateSafeSlug(slug);
        return yield* writeSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const existing = yield* getSkillRowBySlug(safeSlug);
            if (existing === null) {
              return yield* new SkillForgeError({
                message: `Skill "${safeSlug}" was not found.`,
              });
            }
            yield* loadMetadataUnlocked();
            const now = yield* DateTime.now;
            const nowIso = DateTime.formatIso(DateTime.toUtc(now));
            const prior = metadataCache.get(safeSlug) ?? defaultMetaFor(safeSlug, existing.source);
            const nextMeta: SkillOutcomeMetadata = {
              slug: safeSlug,
              trusted: prior.trusted,
              successCount: outcome === "success" ? prior.successCount + 1 : prior.successCount,
              rollbackCount: outcome === "rollback" ? prior.rollbackCount + 1 : prior.rollbackCount,
              lastOutcome: outcome,
              lastOutcomeAt: nowIso,
            };
            metadataCache.set(safeSlug, nextMeta);
            yield* persistMetadataUnlocked();

            const note = outcomeOptions?.correctionNote?.trim();
            if (outcome === "rollback" && note && note.length > 0) {
              yield* applyRefinementUnlocked(existing, note);
            }
            return nextMeta;
          }),
        );
      });

      const setSkillTrusted: SkillForgeService["Service"]["setSkillTrusted"] = Effect.fn(
        "SkillForgeService.setSkillTrusted",
      )(function* (input) {
        const safeSlug = yield* validateSafeSlug(input.slug);
        return yield* writeSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const existing = yield* getSkillRowBySlug(safeSlug);
            if (existing === null) {
              return yield* new SkillForgeError({
                message: `Skill "${safeSlug}" was not found.`,
              });
            }
            yield* loadMetadataUnlocked();
            const prior = metadataCache.get(safeSlug) ?? defaultMetaFor(safeSlug, existing.source);
            const nextMeta: SkillOutcomeMetadata = {
              ...prior,
              slug: safeSlug,
              trusted: input.trusted,
            };
            metadataCache.set(safeSlug, nextMeta);
            yield* persistMetadataUnlocked();
            return nextMeta;
          }),
        );
      });

      const getSkillMetadata: SkillForgeService["Service"]["getSkillMetadata"] = Effect.fn(
        "SkillForgeService.getSkillMetadata",
      )(function* (slug) {
        const safeSlug = yield* validateSafeSlug(slug);
        const existing = yield* getSkillRowBySlug(safeSlug);
        if (existing === null) {
          return yield* new SkillForgeError({
            message: `Skill "${safeSlug}" was not found.`,
          });
        }
        yield* loadMetadataUnlocked();
        return metadataCache.get(safeSlug) ?? defaultMetaFor(safeSlug, existing.source);
      });

      const retrieveProgressiveSkills: SkillForgeService["Service"]["retrieveProgressiveSkills"] =
        Effect.fn("SkillForgeService.retrieveProgressiveSkills")(function* (input) {
          const { skills } = yield* listSkills({
            enabledOnly: true,
            ...(input.scope !== undefined ? { scope: input.scope } : {}),
            ...(input.projectKey !== undefined ? { projectKey: input.projectKey } : {}),
          });
          yield* loadMetadataUnlocked();
          const trustedSkills = skills.filter((skill) => {
            const meta = metadataCache.get(skill.slug);
            return meta !== undefined ? meta.trusted : skill.source !== "imported";
          });
          const limit = input.limit ?? 3;
          const selected = selectProgressiveSkills(input.query, trustedSkills, limit);
          if (selected.length > 0) {
            const selectedSlugs = selected.map((skill) => skill.slug);
            yield* sql`
              UPDATE skill_forge_entries
              SET usage_count = usage_count + 1
              WHERE slug IN ${sql.in(selectedSlugs)}
            `.pipe(
              Effect.mapError((cause) =>
                toSkillForgeError("Failed to increment skill usage counts.", cause),
              ),
            );
          }
          return formatProgressiveSkillsPrompt(selected);
        });

      const getUserStyleProfile: SkillForgeService["Service"]["getUserStyleProfile"] = Effect.fn(
        "SkillForgeService.getUserStyleProfile",
      )(function* () {
        const raw = yield* sql`
          SELECT profile_json, updated_at
          FROM user_style_profile
          WHERE id = 1
          LIMIT 1
        `.pipe(
          Effect.mapError((cause) =>
            toSkillForgeError("Failed to read user style profile.", cause),
          ),
        );
        const rows = yield* decodeUserStyleProfileRows(raw).pipe(
          Effect.mapError((cause) =>
            toSkillForgeError("Failed to decode user style profile row.", cause),
          ),
        );
        const row = rows[0];
        if (!row) {
          return { profile: DEFAULT_USER_STYLE_PROFILE };
        }
        const decoded = yield* decodeUserStyleProfileJson(row.profile_json).pipe(
          Effect.mapError((cause) =>
            toSkillForgeError("Failed to parse stored user style profile.", cause),
          ),
        );
        return {
          profile: {
            ...decoded,
            updatedAt: decoded.updatedAt || row.updated_at,
          },
        };
      });

      const updateUserStyleProfile: SkillForgeService["Service"]["updateUserStyleProfile"] =
        Effect.fn("SkillForgeService.updateUserStyleProfile")(function* (patch) {
          return yield* writeSemaphore.withPermits(1)(
            Effect.gen(function* () {
              const { profile: current } = yield* getUserStyleProfile();
              const now = yield* DateTime.now;
              const nowIso = DateTime.formatIso(DateTime.toUtc(now));

              const nextProfile = yield* decodeUserStyleProfile({
                preferredLanguage:
                  patch.preferredLanguage !== undefined
                    ? patch.preferredLanguage.trim() || "auto"
                    : current.preferredLanguage,
                replyTone:
                  patch.replyTone !== undefined
                    ? patch.replyTone.trim() || "concise"
                    : current.replyTone,
                codingPreferences:
                  patch.codingPreferences !== undefined
                    ? [...normalizeCodingPreferences(patch.codingPreferences)]
                    : [...current.codingPreferences],
                workHoursNote:
                  patch.workHoursNote !== undefined ? patch.workHoursNote : current.workHoursNote,
                updatedAt: nowIso,
              }).pipe(
                Effect.mapError((cause) =>
                  toSkillForgeError("Invalid user style profile update.", cause),
                ),
              );

              const profileJson = yield* encodeUserStyleProfileJson(nextProfile).pipe(
                Effect.mapError((cause) =>
                  toSkillForgeError("Failed to serialize user style profile.", cause),
                ),
              );

              yield* sql`
                INSERT INTO user_style_profile (id, profile_json, updated_at)
                VALUES (1, ${profileJson}, ${nowIso})
                ON CONFLICT(id) DO UPDATE SET
                  profile_json = excluded.profile_json,
                  updated_at = excluded.updated_at
              `.pipe(
                Effect.mapError((cause) =>
                  toSkillForgeError("Failed to persist user style profile.", cause),
                ),
              );

              return { profile: nextProfile };
            }),
          );
        });

      const clearUserStyleProfile: SkillForgeService["Service"]["clearUserStyleProfile"] =
        Effect.fn("SkillForgeService.clearUserStyleProfile")(function* () {
          return yield* writeSemaphore.withPermits(1)(
            Effect.gen(function* () {
              yield* sql`
                DELETE FROM user_style_profile
                WHERE id = 1
              `.pipe(
                Effect.mapError((cause) =>
                  toSkillForgeError("Failed to clear user style profile.", cause),
                ),
              );
              return { profile: DEFAULT_USER_STYLE_PROFILE };
            }),
          );
        });

      return SkillForgeService.of({
        listSkills,
        upsertSkill,
        setSkillEnabled,
        deleteSkill,
        importSkillMarkdown,
        exportSkillMarkdown,
        crystallizeFromRun,
        refineSkillFromCorrection,
        recordSkillOutcome,
        setSkillTrusted,
        getSkillMetadata,
        retrieveProgressiveSkills,
        getUserStyleProfile,
        updateUserStyleProfile,
        clearUserStyleProfile,
      });
    }),
  );

export const refineSkillFromCorrection = Effect.fn("SkillForgeService.refineSkillFromCorrection")(
  function* (
    input: SkillForgeRefineCorrectionInput & {
      readonly outcome?: SkillForgeOutcome | undefined;
    },
  ): Effect.fn.Return<SkillsUpsertResult, SkillForgeError, SkillForgeService> {
    const svc = yield* SkillForgeService;
    if (input.outcome !== undefined) {
      yield* svc.recordSkillOutcome(input.slug, input.outcome);
    }
    return yield* svc.refineSkillFromCorrection({
      slug: input.slug,
      correctionNote: input.correctionNote,
    });
  },
);

export const layer = makeLayer();

export const makeLayerForTest = (options?: SkillForgeServiceTestOptions) => makeLayer(options);
