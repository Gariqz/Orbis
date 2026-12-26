import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_USER_STYLE_PROFILE } from "@t3tools/contracts";
import type { ProjectMemoryConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SelfImprovingMemoryService from "./SelfImprovingMemoryService.ts";
import * as SkillForgeService from "./SkillForgeService.ts";

function buildTestLayer(options: {
  readonly skillsDir?: string;
  readonly projectMemory?: Partial<ProjectMemoryConfig>;
}) {
  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest({
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: true,
        obsidianVaultPath: "",
        instructionFiles: ["AGENTS.md"],
        selfImproveMode: "auto-apply",
        autoRetrieveContext: true,
        maxRetrievedChars: 2400,
        minTurnsBeforeConsolidate: 1,
        redactSecrets: true,
        ...options.projectMemory,
      },
    }),
    NodeServices.layer,
    NodeCrypto.layer,
  );
  return SkillForgeService.makeLayerForTest(
    options.skillsDir !== undefined ? { skillsDir: options.skillsDir } : undefined,
  ).pipe(Layer.provideMerge(baseLayer));
}

describe("SkillForgeService", () => {
  it.effect("supports SQLite CRUD, disk SKILL.md sync, enable/disable, and delete", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-25T02:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const skillsDir = yield* fs.makeTempDirectoryScoped({ prefix: "orbis-skills-" });
        const layer = buildTestLayer({ skillsDir });

        const outcome = yield* Effect.gen(function* () {
          const svc = yield* SkillForgeService.SkillForgeService;

          const created = yield* svc.upsertSkill({
            name: "Run Effect Tests",
            description: "Run targeted vitest specs for Effect services.",
            triggers: ["effect test", "vitest"],
            bodyMarkdown: "## Steps\n1. Run vp test run.",
            scope: "global",
          });

          const skillFile = path.join(skillsDir, "run-effect-tests", "SKILL.md");
          const diskAfterCreate = yield* fs.readFileString(skillFile);

          const disabled = yield* svc.setSkillEnabled({
            slug: "run-effect-tests",
            enabled: false,
          });
          const enabledOnlyList = yield* svc.listSkills({ includeDisabled: false });
          const allList = yield* svc.listSkills({ includeDisabled: true });

          const deleted = yield* svc.deleteSkill({ slug: "run-effect-tests" });
          const existsAfterDelete = yield* fs.exists(skillFile);
          const listAfterDelete = yield* svc.listSkills({ includeDisabled: true });

          return {
            created,
            diskAfterCreate,
            disabled,
            enabledOnlyList,
            allList,
            deleted,
            existsAfterDelete,
            listAfterDelete,
          };
        }).pipe(Effect.provide(layer));

        expect(outcome.created.skill.slug).toBe("run-effect-tests");
        expect(outcome.created.skill.version).toBe(1);
        expect(outcome.created.skill.source).toBe("manual");
        expect(outcome.diskAfterCreate).toContain("slug: run-effect-tests");
        expect(outcome.diskAfterCreate).toContain("1. Run vp test run.");
        expect(outcome.disabled.skill.enabled).toBe(false);
        expect(outcome.enabledOnlyList.skills).toHaveLength(0);
        expect(outcome.allList.skills).toHaveLength(1);
        expect(outcome.deleted.deleted).toBe(true);
        expect(outcome.existsAfterDelete).toBe(false);
        expect(outcome.listAfterDelete.skills).toHaveLength(0);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("rejects path-traversal slugs and symlinked skill targets", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const skillsDir = yield* fs.makeTempDirectoryScoped({ prefix: "orbis-skills-sec-" });
        const outsideDir = yield* fs.makeTempDirectoryScoped({ prefix: "orbis-skills-outside-" });
        yield* fs.symlink(outsideDir, path.join(skillsDir, "symlink-skill"));

        const layer = buildTestLayer({ skillsDir });

        const results = yield* Effect.gen(function* () {
          const svc = yield* SkillForgeService.SkillForgeService;
          const traversalUpsert = yield* svc
            .upsertSkill({
              slug: "../escape",
              name: "Escape",
              description: "Should fail",
              bodyMarkdown: "evil",
            })
            .pipe(Effect.flip);
          const slashDelete = yield* svc.deleteSkill({ slug: "a/b" }).pipe(Effect.flip);
          const symlinkUpsert = yield* svc
            .upsertSkill({
              slug: "symlink-skill",
              name: "Symlink Skill",
              description: "Should fail",
              bodyMarkdown: "evil",
            })
            .pipe(Effect.flip);
          return { traversalUpsert, slashDelete, symlinkUpsert };
        }).pipe(Effect.provide(layer));

        expect(results.traversalUpsert._tag).toBe("SkillForgeError");
        expect(results.slashDelete._tag).toBe("SkillForgeError");
        expect(results.symlinkUpsert._tag).toBe("SkillForgeError");
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("supports import/export markdown round-trip and refineSkillFromCorrection dedup", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-25T03:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const skillsDir = yield* fs.makeTempDirectoryScoped({ prefix: "orbis-skills-rt-" });
        const layer = buildTestLayer({ skillsDir });

        const markdownInput = [
          "---",
          "name: Effect Migration Helper",
          "slug: effect-migration-helper",
          "description: Write idempotent SQLite migrations in Effect.",
          "version: 1",
          "triggers:",
          "  - sqlite migration",
          "  - migration",
          "---",
          "",
          "## Procedure",
          "1. Add a numbered migration file.",
          "",
        ].join("\n");

        const result = yield* Effect.gen(function* () {
          const svc = yield* SkillForgeService.SkillForgeService;
          const imported = yield* svc.importSkillMarkdown({
            markdown: markdownInput,
            scope: "project",
            projectKey: "t3code",
          });
          const refinedOnce = yield* svc.refineSkillFromCorrection({
            slug: imported.skill.slug,
            correctionNote: "Register the new migration in Migrations.ts.",
          });
          const refinedDup = yield* svc.refineSkillFromCorrection({
            slug: imported.skill.slug,
            correctionNote: "Register the new migration in Migrations.ts.",
          });
          const exported = yield* svc.exportSkillMarkdown({ slug: imported.skill.slug });
          const reimported = yield* svc.importSkillMarkdown({ markdown: exported.markdown });
          return { imported, refinedOnce, refinedDup, exported, reimported };
        }).pipe(Effect.provide(layer));

        expect(result.imported.skill.source).toBe("imported");
        expect(result.imported.skill.version).toBe(1);
        expect(result.refinedOnce.skill.version).toBe(2);
        expect(result.refinedOnce.skill.bodyMarkdown).toContain("## Learned Refinements");
        expect(result.refinedOnce.skill.bodyMarkdown).toContain(
          "[2026-12-25] Register the new migration in Migrations.ts.",
        );
        expect(result.refinedDup.skill.version).toBe(2);
        expect(result.refinedDup.skill.bodyMarkdown).toBe(result.refinedOnce.skill.bodyMarkdown);
        expect(result.exported.markdown).toContain("version: 2");
        expect(result.reimported.skill.slug).toBe("effect-migration-helper");
        expect(result.reimported.skill.triggers).toEqual(["sqlite migration", "migration"]);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect(
    "retrieveProgressiveSkills returns top-3 compact summaries and excludes disabled skills",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const skillsDir = yield* fs.makeTempDirectoryScoped({ prefix: "orbis-skills-prog-" });
          const layer = buildTestLayer({ skillsDir });

          const prompt = yield* Effect.gen(function* () {
            const svc = yield* SkillForgeService.SkillForgeService;
            for (const item of [
              {
                name: "Deploy Check Alpha",
                description: "Verify deploy health checks.",
                triggers: ["deploy", "healthcheck"],
                bodyMarkdown: "SECRET_BODY_DO_NOT_LEAK_ALPHA",
                enabled: true,
              },
              {
                name: "Deploy Rollback Beta",
                description: "Rollback failed deploy safely.",
                triggers: ["deploy", "rollback"],
                bodyMarkdown: "SECRET_BODY_DO_NOT_LEAK_BETA",
                enabled: true,
              },
              {
                name: "Deploy Smoke Gamma",
                description: "Run deploy smoke suite.",
                triggers: ["deploy", "smoke"],
                bodyMarkdown: "SECRET_BODY_DO_NOT_LEAK_GAMMA",
                enabled: true,
              },
              {
                name: "Deploy Extra Delta",
                description: "Extra deploy helper.",
                triggers: ["deploy"],
                bodyMarkdown: "SECRET_BODY_DO_NOT_LEAK_DELTA",
                enabled: true,
              },
              {
                name: "Deploy Disabled Epsilon",
                description: "Disabled deploy skill.",
                triggers: ["deploy", "disabled"],
                bodyMarkdown: "SECRET_BODY_DO_NOT_LEAK_EPSILON",
                enabled: false,
              },
            ]) {
              yield* svc.upsertSkill(item);
            }
            return yield* svc.retrieveProgressiveSkills({
              query: "How do I deploy and run healthcheck?",
              limit: 3,
            });
          }).pipe(Effect.provide(layer));

          const matchedLines = prompt.split("\n").filter((line) => line.startsWith("- "));
          expect(matchedLines).toHaveLength(3);
          expect(prompt).not.toContain("Deploy Disabled Epsilon");
          expect(prompt).not.toContain("SECRET_BODY_DO_NOT_LEAK");
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect("manages user style profile get, update, and clear", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-25T04:00:00.000Z"));
      const layer = buildTestLayer({});

      const outcome = yield* Effect.gen(function* () {
        const svc = yield* SkillForgeService.SkillForgeService;
        const initial = yield* svc.getUserStyleProfile();
        const updated = yield* svc.updateUserStyleProfile({
          preferredLanguage: "Indonesian",
          replyTone: "direct",
          codingPreferences: ["Use Effect services", "use effect services", "No any types"],
          workHoursNote: "09:00-18:00 WIB",
        });
        const fetched = yield* svc.getUserStyleProfile();
        const cleared = yield* svc.clearUserStyleProfile();
        const afterClear = yield* svc.getUserStyleProfile();
        return { initial, updated, fetched, cleared, afterClear };
      }).pipe(Effect.provide(layer));

      expect(outcome.initial.profile).toEqual(DEFAULT_USER_STYLE_PROFILE);
      expect(outcome.updated.profile.preferredLanguage).toBe("Indonesian");
      expect(outcome.updated.profile.replyTone).toBe("direct");
      expect(outcome.updated.profile.codingPreferences).toEqual([
        "Use Effect services",
        "No any types",
      ]);
      expect(outcome.updated.profile.workHoursNote).toBe("09:00-18:00 WIB");
      expect(outcome.updated.profile.updatedAt).toBe("2026-12-25T04:00:00.000Z");
      expect(outcome.fetched.profile).toEqual(outcome.updated.profile);
      expect(outcome.cleared.profile).toEqual(DEFAULT_USER_STYLE_PROFILE);
      expect(outcome.afterClear.profile).toEqual(DEFAULT_USER_STYLE_PROFILE);
    }),
  );

  it.effect(
    "bridges with SelfImprovingMemoryService for progressive disclosure and skill auto-crystallization",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const vaultDir = yield* fs.makeTempDirectoryScoped({ prefix: "orbis-vault-bridge-" });
          yield* fs.makeDirectory(path.join(vaultDir, "Projects", "t3code"), { recursive: true });
          yield* fs.writeFileString(
            path.join(vaultDir, "Projects", "t3code", "Decisions.md"),
            "# Decisions\n\n## Email TLS\nUse node:tls directly without extra dependencies.\n",
          );

          const skillLayer = buildTestLayer({
            skillsDir: path.join(vaultDir, "Skills"),
            projectMemory: { obsidianVaultPath: vaultDir, maxRetrievedChars: 2400 },
          });
          const memoryLayer = SelfImprovingMemoryService.makeLayerWithTranscriptReader().pipe(
            Layer.provideMerge(Layer.mergeAll(skillLayer, MilestoneHub.layer)),
          );

          const outcome = yield* Effect.gen(function* () {
            const skills = yield* SkillForgeService.SkillForgeService;
            const memory = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;

            yield* skills.crystallizeFromRun({
              name: "IMAP Body Peek",
              description: "Fetch email digest via BODY.PEEK without marking seen.",
              triggers: ["imap", "email", "tls"],
              bodyMarkdown: "1. Connect via TLS.\n2. EXAMINE INBOX.",
            });
            yield* skills.updateUserStyleProfile({
              preferredLanguage: "English",
              replyTone: "concise",
            });

            const retrieved = yield* memory.retrieveContext({
              projectName: "t3code",
              query: "How should we fetch email via imap tls?",
            });

            yield* memory.saveMemory({
              kind: "skill",
              title: "Verify Server Typecheck",
              content: "1. Run vp run typecheck inside apps/server.",
              projectName: "t3code",
            });
            const allSkills = yield* skills.listSkills({ includeDisabled: true });

            return { retrieved, allSkills };
          }).pipe(Effect.provide(memoryLayer));

          expect(outcome.retrieved.vaultAvailable).toBe(true);
          expect(outcome.retrieved.formattedContext).toContain("<recalled_obsidian_memory>");
          expect(outcome.retrieved.formattedContext).toContain("imap-body-peek");
          expect(outcome.retrieved.formattedContext).toContain("User style profile:");
          expect(outcome.retrieved.formattedContext.length).toBeLessThanOrEqual(2400);
          expect(
            outcome.allSkills.skills.some(
              (s) => s.slug === "verify-server-typecheck" && s.source === "auto",
            ),
          ).toBe(true);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect(
    "increments usage_count on progressive retrieval, enforces provenance trust on imported skills, and tracks outcomes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-12-26T05:00:00.000Z"));
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const skillsDir = yield* fs.makeTempDirectoryScoped({ prefix: "orbis-skills-flywheel-" });
          const layer = buildTestLayer({ skillsDir });

          const outcome = yield* Effect.gen(function* () {
            const svc = yield* SkillForgeService.SkillForgeService;

            yield* svc.upsertSkill({
              name: "Local Build Gate",
              description: "Run local verification checks.",
              triggers: ["verify", "build"],
              bodyMarkdown: "1. Run vp run typecheck.",
            });

            yield* svc.importSkillMarkdown({
              markdown: [
                "---",
                "name: External Untrusted Helper",
                "slug: external-untrusted-helper",
                "description: Untrusted external skill with verify trigger.",
                "triggers:",
                "  - verify",
                "---",
                "Do something external.",
              ].join("\n"),
            });

            const metaUntrusted = yield* svc.getSkillMetadata("external-untrusted-helper");
            const firstPrompt = yield* svc.retrieveProgressiveSkills({
              query: "Please verify build",
              limit: 5,
            });

            yield* svc.setSkillTrusted({
              slug: "external-untrusted-helper",
              trusted: true,
            });
            const secondPrompt = yield* svc.retrieveProgressiveSkills({
              query: "Please verify build",
              limit: 5,
            });

            const afterSuccess = yield* svc.recordSkillOutcome("local-build-gate", "success");
            const afterRollback = yield* svc.recordSkillOutcome("local-build-gate", "rollback", {
              correctionNote: "Run vp lint before vp run typecheck.",
            });
            const refinedViaHelper = yield* SkillForgeService.refineSkillFromCorrection({
              slug: "local-build-gate",
              correctionNote: "Ensure clean working tree before exit.",
              outcome: "rollback",
            });
            const listed = yield* svc.listSkills({ includeDisabled: true });
            const finalMeta = yield* svc.getSkillMetadata("local-build-gate");

            return {
              metaUntrusted,
              firstPrompt,
              secondPrompt,
              afterSuccess,
              afterRollback,
              refinedViaHelper,
              listed,
              finalMeta,
            };
          }).pipe(Effect.provide(layer));

          expect(outcome.metaUntrusted.trusted).toBe(false);
          expect(outcome.firstPrompt).toContain("local-build-gate");
          expect(outcome.firstPrompt).not.toContain("external-untrusted-helper");
          expect(outcome.secondPrompt).toContain("external-untrusted-helper");

          const localSkill = outcome.listed.skills.find((s) => s.slug === "local-build-gate");
          expect(localSkill?.usageCount).toBe(2);
          expect(outcome.afterSuccess.successCount).toBe(1);
          expect(outcome.afterRollback.rollbackCount).toBe(1);
          expect(outcome.refinedViaHelper.skill.bodyMarkdown).toContain(
            "Run vp lint before vp run typecheck.",
          );
          expect(outcome.refinedViaHelper.skill.bodyMarkdown).toContain(
            "Ensure clean working tree before exit.",
          );
          expect(outcome.finalMeta.successCount).toBe(1);
          expect(outcome.finalMeta.rollbackCount).toBe(2);

          // Verify .skillforge-meta.json persisted on disk across service restart.
          const metaDisk = yield* fs.readFileString(path.join(skillsDir, ".skillforge-meta.json"));
          expect(metaDisk).toContain('"rollbackCount": 2');
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
