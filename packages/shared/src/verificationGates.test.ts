import {
  DEFAULT_VERIFICATION_GATES,
  MAX_VERIFICATION_GATE_COMMANDS,
  type VerificationGateCommand,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  buildBuildAutoVerifySuffix,
  buildVerificationGatePrompt,
  STARTER_VERIFICATION_GATES,
  STARTER_VISUAL_DIFF_GATE,
  suggestVerificationGatesFromFiles,
} from "./verificationGates.ts";

describe("STARTER_VERIFICATION_GATES", () => {
  it("provides typecheck, lint, test, and build presets", () => {
    expect(STARTER_VERIFICATION_GATES.map((gate) => gate.id)).toEqual([
      "typecheck",
      "lint",
      "test",
      "build",
    ]);
    for (const gate of STARTER_VERIFICATION_GATES) {
      expect(gate.label.trim().length).toBeGreaterThan(0);
      expect(gate.command.trim().length).toBeGreaterThan(0);
      expect(gate.enabled).toBe(true);
    }
  });

  it("provides STARTER_VISUAL_DIFF_GATE with expected defaults", () => {
    expect(STARTER_VISUAL_DIFF_GATE).toEqual({
      id: "visual-home",
      label: "Visual home diff",
      command: ".orbis/actual/home.png",
      baselinePath: ".orbis/baselines/home.png",
      maxDiffPercent: 1,
      kind: "visual",
      enabled: true,
    });
  });
});

describe("suggestVerificationGatesFromFiles", () => {
  it("detects JS/TS gates from package.json scripts and lockfile", () => {
    const gates = suggestVerificationGatesFromFiles(
      ["package.json", "pnpm-lock.yaml", "tsconfig.json"],
      {
        typecheck: "tsgo --noEmit",
        lint: "oxlint",
        test: "vitest run",
        build: "vite build",
      },
    );

    expect(gates).toEqual([
      { id: "typecheck", label: "Typecheck", command: "pnpm run typecheck", enabled: true },
      { id: "lint", label: "Lint", command: "pnpm run lint", enabled: true },
      { id: "test", label: "Test", command: "pnpm test", enabled: true },
      { id: "build", label: "Build", command: "pnpm run build", enabled: true },
    ]);
  });

  it("includes only scripts that exist when packageScripts is partial", () => {
    const gates = suggestVerificationGatesFromFiles(["package.json", "bun.lock"], {
      "type-check": "tsc --noEmit",
      "test:unit": "bun test",
    });

    expect(gates).toEqual([
      { id: "typecheck", label: "Typecheck", command: "bun run type-check", enabled: true },
      { id: "test", label: "Test", command: "bun run test:unit", enabled: true },
    ]);
  });

  it("detects Rust, Go, and Python projects alongside JS/TS", () => {
    const gates = suggestVerificationGatesFromFiles(
      ["Cargo.toml", "go.mod", "pyproject.toml", "package.json"],
      { test: "vitest" },
    );

    expect(gates).toEqual([
      { id: "test", label: "Test", command: "npm test", enabled: true },
      { id: "cargo-test", label: "Cargo test", command: "cargo test", enabled: true },
      { id: "go-vet", label: "Go vet", command: "go vet ./...", enabled: true },
      { id: "go-test", label: "Go test", command: "go test ./...", enabled: true },
      { id: "pytest", label: "Pytest", command: "pytest", enabled: true },
    ]);
  });

  it("detects Go modules from go.mod with go vet before go test", () => {
    const gates = suggestVerificationGatesFromFiles(["cmd/api/main.go", "go.mod"]);

    expect(gates).toEqual([
      { id: "go-vet", label: "Go vet", command: "go vet ./...", enabled: true },
      { id: "go-test", label: "Go test", command: "go test ./...", enabled: true },
    ]);
  });

  it("returns no gates when no supported project markers exist and respects max limit", () => {
    expect(suggestVerificationGatesFromFiles(["README.md", "src/main.txt"])).toEqual([]);
    const gates = suggestVerificationGatesFromFiles([
      "package.json",
      "Cargo.toml",
      "go.mod",
      "pyproject.toml",
      "tsconfig.json",
    ]);
    expect(gates.length).toBeLessThanOrEqual(MAX_VERIFICATION_GATE_COMMANDS);
  });
});

describe("buildVerificationGatePrompt", () => {
  const sampleGates: ReadonlyArray<VerificationGateCommand> = [
    { id: "typecheck", label: "Typecheck", command: "vp run typecheck", enabled: true },
    { id: "lint", label: "Lint", command: "vp lint", enabled: false },
    { id: "test", label: "Tests", command: "vp test run", enabled: true },
  ];

  it("lists enabled gates, pass/fail reporting, retry cycles, and failed output", () => {
    const prompt = buildVerificationGatePrompt({
      gates: sampleGates,
      maxRetries: 3,
      failedOutput: "FAIL src/foo.test.ts > expected 1 to be 2",
    });

    expect(prompt).toContain("vp run typecheck");
    expect(prompt).toContain("vp test run");
    expect(prompt).not.toContain("vp lint");
    expect(prompt).toContain("pass/fail counts");
    expect(prompt).toContain("3 fix-and-verify cycles");
    expect(prompt).toContain("FAIL src/foo.test.ts > expected 1 to be 2");
  });

  it("handles zero maxRetries and returns empty string when no gates are enabled", () => {
    const zeroRetryPrompt = buildVerificationGatePrompt({
      gates: [sampleGates[0]!],
      maxRetries: 0,
    });
    expect(zeroRetryPrompt).toContain("stop immediately");

    expect(
      buildVerificationGatePrompt({
        gates: [{ id: "lint", label: "Lint", command: "vp lint", enabled: false }],
        maxRetries: 2,
      }),
    ).toBe("");
  });

  it("formats visual diff gates with baseline and maxDiffPercent", () => {
    const prompt = buildVerificationGatePrompt({
      gates: [
        STARTER_VISUAL_DIFF_GATE,
        {
          id: "visual-default",
          label: "Visual default",
          command: "shots/actual.png",
          kind: "visual",
          enabled: true,
        },
        {
          id: "visual-capture",
          label: "Visual capture",
          command: "shots/usage.png",
          baselinePath: "shots/usage-base.png",
          captureUrl: "http://localhost:5733/usage",
          kind: "visual",
          enabled: true,
        },
        {
          id: "visual-custom-vp",
          label: "Visual mobile",
          command: "shots/mobile.png",
          baselinePath: "shots/mobile-base.png",
          captureUrl: "http://localhost:5733/mobile",
          viewportWidth: 390,
          viewportHeight: 844,
          maxDiffPercent: 0.5,
          kind: "visual",
          enabled: true,
        },
      ],
      maxRetries: 1,
    });

    expect(prompt).toContain(
      "Visual diff: .orbis/actual/home.png vs .orbis/baselines/home.png (max 1%)",
    );
    expect(prompt).toContain("Visual diff: shots/actual.png vs (default) (max 1%)");
    expect(prompt).toContain(
      "Visual diff: shots/usage.png vs shots/usage-base.png (max 1%, url http://localhost:5733/usage 1280x800)",
    );
    expect(prompt).toContain(
      "Visual diff: shots/mobile.png vs shots/mobile-base.png (max 0.5%, url http://localhost:5733/mobile 390x844)",
    );
  });
});

describe("buildBuildAutoVerifySuffix", () => {
  const enabledGate: VerificationGateCommand = {
    id: "test",
    label: "Test",
    command: "vp test run",
    enabled: true,
  };

  it("returns null when verification gates or autoRunAfterBuild are disabled or empty", () => {
    expect(buildBuildAutoVerifySuffix(DEFAULT_VERIFICATION_GATES)).toBeNull();

    const disabledMaster: VerificationGatesConfig = {
      enabled: false,
      autoRunAfterBuild: true,
      maxAutoFixRetries: 2,
      commands: [enabledGate],
    };
    expect(buildBuildAutoVerifySuffix(disabledMaster)).toBeNull();

    const disabledAutoRun: VerificationGatesConfig = {
      enabled: true,
      autoRunAfterBuild: false,
      maxAutoFixRetries: 2,
      commands: [enabledGate],
    };
    expect(buildBuildAutoVerifySuffix(disabledAutoRun)).toBeNull();

    const onlyDisabledCommands: VerificationGatesConfig = {
      enabled: true,
      autoRunAfterBuild: true,
      maxAutoFixRetries: 2,
      commands: [{ ...enabledGate, enabled: false }],
    };
    expect(buildBuildAutoVerifySuffix(onlyDisabledCommands)).toBeNull();
  });

  it("returns a compact suffix when enabled and autoRunAfterBuild have active gates", () => {
    const config: VerificationGatesConfig = {
      enabled: true,
      autoRunAfterBuild: true,
      maxAutoFixRetries: 2,
      commands: [
        enabledGate,
        { id: "lint", label: "Lint", command: "vp lint", enabled: false },
        { id: "typecheck", label: "Typecheck", command: "vp run typecheck", enabled: true },
      ],
    };

    const suffix = buildBuildAutoVerifySuffix(config);
    expect(suffix).not.toBeNull();
    expect(suffix).toContain("`vp test run`");
    expect(suffix).toContain("`vp run typecheck`");
    expect(suffix).not.toContain("vp lint");
    expect(suffix).toContain("pass/fail counts");
    expect(suffix).toContain("2 cycles");

    const visualConfig: VerificationGatesConfig = {
      enabled: true,
      autoRunAfterBuild: true,
      maxAutoFixRetries: 1,
      commands: [
        {
          id: "visual-capture",
          label: "Visual capture",
          command: "shots/actual.png",
          baselinePath: "shots/base.png",
          captureUrl: "http://localhost:5733/usage",
          viewportWidth: 1440,
          viewportHeight: 900,
          kind: "visual",
          enabled: true,
        },
      ],
    };
    const visualSuffix = buildBuildAutoVerifySuffix(visualConfig);
    expect(visualSuffix).toContain(
      "`Visual diff: shots/actual.png vs shots/base.png (max 1%, url http://localhost:5733/usage 1440x900)`",
    );
  });
});
