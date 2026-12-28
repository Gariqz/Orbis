import { it } from "@effect/vitest";
import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect } from "vite-plus/test";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TextGenerators from "./TextGenerators.ts";

const NOW_MS = Date.parse("2026-12-27T12:00:00Z");

function makeSnapshot(
  overrides: Partial<ServerProvider> & {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
  },
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    availability: "available",
    supportsTextGeneration: true,
    version: null,
    checkedAt: "2026-12-27T12:00:00Z",
    models: [
      {
        slug: "qwen2.5-coder:7b",
        name: "Qwen 2.5 Coder 7B",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("selectHybridLocalOllamaFallback", () => {
  const ollamaId = ProviderInstanceId.make("ollama");
  const ollamaDriver = ProviderDriverKind.make("ollama");
  const codexId = ProviderInstanceId.make("codex");
  const codexDriver = ProviderDriverKind.make("codex");

  it("picks the first ready local Ollama snapshot with models[0].slug for background text generation", () => {
    const snapshots = [
      makeSnapshot({ instanceId: codexId, driver: codexDriver }),
      makeSnapshot({
        instanceId: ollamaId,
        driver: ollamaDriver,
        models: [
          {
            slug: "qwen2.5-coder:7b",
            name: "Qwen 2.5 Coder 7B",
            isCustom: false,
            capabilities: null,
          },
          {
            slug: "llama3.2:3b",
            name: "Llama 3.2 3B",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
    ];

    for (const op of [
      "generateThreadTitle",
      "generateBranchName",
      "generateCommitMessage",
      "generatePrContent",
      "generateTranscriptionPostProcessing",
    ] as const) {
      expect(TextGeneration.selectHybridLocalOllamaFallback(snapshots, op, NOW_MS)).toEqual({
        instanceId: ollamaId,
        model: "qwen2.5-coder:7b",
      });
    }
  });

  it("skips generateReviewGuide even when local Ollama is ready", () => {
    const snapshots = [makeSnapshot({ instanceId: ollamaId, driver: ollamaDriver })];
    expect(
      TextGeneration.selectHybridLocalOllamaFallback(snapshots, "generateReviewGuide", NOW_MS),
    ).toBeUndefined();
  });

  it("skips disabled, unauthenticated, error, unavailable, non-text-gen, exhausted, and empty-model Ollama snapshots", () => {
    const readySecondOllama = ProviderInstanceId.make("ollama-secondary");
    const candidates: ReadonlyArray<ServerProvider> = [
      makeSnapshot({
        instanceId: ProviderInstanceId.make("ollama-disabled"),
        driver: ollamaDriver,
        enabled: false,
      }),
      makeSnapshot({
        instanceId: ProviderInstanceId.make("ollama-uninstalled"),
        driver: ollamaDriver,
        installed: false,
      }),
      makeSnapshot({
        instanceId: ProviderInstanceId.make("ollama-unauth"),
        driver: ollamaDriver,
        auth: { status: "unauthenticated" },
      }),
      makeSnapshot({
        instanceId: ProviderInstanceId.make("ollama-error"),
        driver: ollamaDriver,
        status: "error",
      }),
      makeSnapshot({
        instanceId: ProviderInstanceId.make("ollama-unavailable"),
        driver: ollamaDriver,
        availability: "unavailable",
      }),
      makeSnapshot({
        instanceId: ProviderInstanceId.make("ollama-no-textgen"),
        driver: ollamaDriver,
        supportsTextGeneration: false,
      }),
      makeSnapshot({
        instanceId: ProviderInstanceId.make("ollama-empty-models"),
        driver: ollamaDriver,
        models: [],
      }),
      makeSnapshot({
        instanceId: ProviderInstanceId.make("ollama-exhausted"),
        driver: ollamaDriver,
        usageLimits: {
          checkedAt: "2026-12-27T12:00:00Z",
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "Usage",
              usedPercent: 100,
              resetsAt: "2026-12-27T13:00:00Z",
            },
          ],
        },
      }),
    ];

    expect(
      TextGeneration.selectHybridLocalOllamaFallback(candidates, "generateThreadTitle", NOW_MS),
    ).toBeUndefined();

    const withReadyFallback = [
      ...candidates,
      makeSnapshot({
        instanceId: readySecondOllama,
        driver: ollamaDriver,
        models: [
          {
            slug: "qwen2.5-coder:3b",
            name: "Qwen 2.5 Coder 3B",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
    ];
    expect(
      TextGeneration.selectHybridLocalOllamaFallback(
        withReadyFallback,
        "generateThreadTitle",
        NOW_MS,
      ),
    ).toEqual({
      instanceId: readySecondOllama,
      model: "qwen2.5-coder:3b",
    });
  });

  it("skips models whose supportsTextGeneration is false and falls forward to the first capable model", () => {
    const snapshots = [
      makeSnapshot({
        instanceId: ollamaId,
        driver: ollamaDriver,
        models: [
          {
            slug: "embed-only",
            name: "Embed Only",
            isCustom: false,
            supportsTextGeneration: false,
            capabilities: null,
          },
          {
            slug: "qwen2.5-coder:14b",
            name: "Qwen 2.5 Coder 14B",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
    ];

    expect(
      TextGeneration.selectHybridLocalOllamaFallback(snapshots, "generateCommitMessage", NOW_MS),
    ).toEqual({
      instanceId: ollamaId,
      model: "qwen2.5-coder:14b",
    });
  });
});

describe("TextGeneration hybrid local Ollama fallback integration", () => {
  it.effect(
    "routes unusable or exhausted cloud text generation to ready local Ollama before cloud fallback",
    () =>
      Effect.gen(function* () {
        const codexId = ProviderInstanceId.make("codex");
        const claudeId = ProviderInstanceId.make("claudeAgent");
        const ollamaId = ProviderInstanceId.make("ollama");
        const projectId = ProjectId.make("project-1");

        const calls: ModelSelection[] = [];
        const makeInstance = (snapshot: ServerProvider): ProviderInstance =>
          ({
            instanceId: snapshot.instanceId,
            driverKind: snapshot.driver,
            continuationIdentity: {
              driverKind: snapshot.driver,
              continuationKey: snapshot.instanceId,
            },
            displayName: undefined,
            enabled: snapshot.enabled,
            snapshot: {
              getSnapshot: Effect.succeed(snapshot),
            } as ProviderInstance["snapshot"],
            orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
            textGeneration: TextGeneration.TextGeneration.of({
              generateCommitMessage: (input) =>
                Effect.sync(() => {
                  calls.push(input.modelSelection);
                  return { subject: "chore: local commit", body: "" };
                }),
              generatePrContent: () => Effect.die("unused"),
              generateBranchName: () => Effect.die("unused"),
              generateReviewGuide: (input) =>
                Effect.sync(() => {
                  calls.push(input.modelSelection);
                  return {} as TextGeneration.ReviewGuideGenerationResult;
                }),
              generateTranscriptionPostProcessing: () => Effect.die("unused"),
              generateThreadTitle: (input) =>
                Effect.sync(() => {
                  calls.push(input.modelSelection);
                  return { title: "Local Ollama Title" };
                }),
            }),
          }) satisfies ProviderInstance;

        const instances = [
          makeInstance(
            makeSnapshot({
              instanceId: codexId,
              driver: ProviderDriverKind.make("codex"),
              enabled: false,
            }),
          ),
          makeInstance(
            makeSnapshot({
              instanceId: claudeId,
              driver: ProviderDriverKind.make("claudeAgent"),
            }),
          ),
          makeInstance(
            makeSnapshot({
              instanceId: ollamaId,
              driver: ProviderDriverKind.make("ollama"),
              models: [
                {
                  slug: "qwen2.5-coder:7b",
                  name: "Qwen 2.5 Coder 7B",
                  isCustom: false,
                  capabilities: null,
                },
              ],
            }),
          ),
        ];

        const service = yield* TextGeneration.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
                listInstances: Effect.succeed(instances),
                getInstance: (id) =>
                  Effect.succeed(instances.find((candidate) => candidate.instanceId === id)),
              }),
              ServerSettings.layerTest({}),
              Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
              Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
                resolveLink: () => Effect.die("unused"),
              }),
              ProviderInstallationGate.layer,
            ),
          ),
        );

        const title = yield* service.generateThreadTitle({
          cwd: "/tmp",
          message: "fix auth bug",
          linkedContext: "",
          modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          projectId,
        });
        expect(title).toEqual({ title: "Local Ollama Title" });

        // Review guides still skip Ollama and fall back to an investigating cloud agent.
        yield* service.generateReviewGuide({
          cwd: "/tmp",
          projectCwd: "/tmp",
          number: 1,
          title: "Change",
          description: "",
          baseBranch: "main",
          baseCommit: "abc",
          settledReview: "",
          modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          projectId,
        });

        expect(calls).toEqual([
          { instanceId: ollamaId, model: "qwen2.5-coder:7b" },
          {
            instanceId: claudeId,
            model:
              DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[ProviderDriverKind.make("claudeAgent")],
          },
        ]);
      }),
  );
});
