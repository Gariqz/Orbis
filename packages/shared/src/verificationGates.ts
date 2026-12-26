import {
  MAX_VERIFICATION_AUTO_FIX_RETRIES,
  MAX_VERIFICATION_GATE_COMMANDS,
  type VerificationGateCommand,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";

export const STARTER_HTTP_ASSERTION_GATE: VerificationGateCommand = {
  id: "app-health",
  label: "App health",
  command: "http://localhost:5733",
  enabled: true,
  kind: "http",
  expectedStatus: 200,
};

export const STARTER_VISUAL_DIFF_GATE: VerificationGateCommand = {
  id: "visual-home",
  label: "Visual home diff",
  command: ".orbis/actual/home.png",
  baselinePath: ".orbis/baselines/home.png",
  maxDiffPercent: 1,
  kind: "visual",
  enabled: true,
};

export const STARTER_VERIFICATION_GATES: ReadonlyArray<VerificationGateCommand> = [
  {
    id: "typecheck",
    label: "Typecheck",
    command: "npm run typecheck",
    enabled: true,
  },
  {
    id: "lint",
    label: "Lint",
    command: "npm run lint",
    enabled: true,
  },
  {
    id: "test",
    label: "Test",
    command: "npm test",
    enabled: true,
  },
  {
    id: "build",
    label: "Build",
    command: "npm run build",
    enabled: true,
  },
];

const TYPECHECK_SCRIPT_KEYS = [
  "typecheck",
  "type-check",
  "check:types",
  "check-types",
  "tsc",
] as const;
const LINT_SCRIPT_KEYS = ["lint", "lint:check", "check:lint", "oxlint", "eslint"] as const;
const TEST_SCRIPT_KEYS = ["test", "test:unit", "test:run", "vitest"] as const;
const BUILD_SCRIPT_KEYS = ["build", "build:all"] as const;

function baseFileName(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const slashIndex = normalized.lastIndexOf("/");
  return slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
}

function detectJsPackageManager(fileSet: ReadonlySet<string>): {
  readonly runPrefix: string;
  readonly testCommand: string;
} {
  if (fileSet.has("pnpm-lock.yaml")) {
    return { runPrefix: "pnpm run ", testCommand: "pnpm test" };
  }
  if (fileSet.has("yarn.lock")) {
    return { runPrefix: "yarn ", testCommand: "yarn test" };
  }
  if (fileSet.has("bun.lock") || fileSet.has("bun.lockb")) {
    return { runPrefix: "bun run ", testCommand: "bun test" };
  }
  return { runPrefix: "npm run ", testCommand: "npm test" };
}

function pickFirstMatchingScript(
  scripts: Readonly<Record<string, string>>,
  candidates: ReadonlyArray<string>,
): string | null {
  for (const candidate of candidates) {
    const value = scripts[candidate];
    if (typeof value === "string" && value.trim().length > 0) {
      return candidate;
    }
  }
  return null;
}

export function suggestVerificationGatesFromFiles(
  fileNames: ReadonlyArray<string>,
  packageScripts?: Readonly<Record<string, string>>,
): ReadonlyArray<VerificationGateCommand> {
  const baseNames = new Set(fileNames.map((entry) => baseFileName(entry.trim())));
  const suggestions: Array<VerificationGateCommand> = [];
  const seenIds = new Set<string>();

  const pushGate = (gate: VerificationGateCommand) => {
    if (seenIds.has(gate.id) || suggestions.length >= MAX_VERIFICATION_GATE_COMMANDS) {
      return;
    }
    seenIds.add(gate.id);
    suggestions.push(gate);
  };

  const hasPackageJson = baseNames.has("package.json");
  if (hasPackageJson || packageScripts !== undefined) {
    const runner = detectJsPackageManager(baseNames);
    if (packageScripts !== undefined) {
      const typecheckScript = pickFirstMatchingScript(packageScripts, TYPECHECK_SCRIPT_KEYS);
      if (typecheckScript !== null) {
        pushGate({
          id: "typecheck",
          label: "Typecheck",
          command: `${runner.runPrefix}${typecheckScript}`,
          enabled: true,
        });
      }

      const lintScript = pickFirstMatchingScript(packageScripts, LINT_SCRIPT_KEYS);
      if (lintScript !== null) {
        pushGate({
          id: "lint",
          label: "Lint",
          command: `${runner.runPrefix}${lintScript}`,
          enabled: true,
        });
      }

      const testScript = pickFirstMatchingScript(packageScripts, TEST_SCRIPT_KEYS);
      if (testScript !== null) {
        pushGate({
          id: "test",
          label: "Test",
          command: testScript === "test" ? runner.testCommand : `${runner.runPrefix}${testScript}`,
          enabled: true,
        });
      }

      const buildScript = pickFirstMatchingScript(packageScripts, BUILD_SCRIPT_KEYS);
      if (buildScript !== null) {
        pushGate({
          id: "build",
          label: "Build",
          command: `${runner.runPrefix}${buildScript}`,
          enabled: true,
        });
      }
    } else {
      if (baseNames.has("tsconfig.json")) {
        pushGate({
          id: "typecheck",
          label: "Typecheck",
          command: `${runner.runPrefix}typecheck`,
          enabled: true,
        });
      }
      pushGate({
        id: "test",
        label: "Test",
        command: runner.testCommand,
        enabled: true,
      });
    }
  }

  if (baseNames.has("Cargo.toml")) {
    pushGate({
      id: "cargo-test",
      label: "Cargo test",
      command: "cargo test",
      enabled: true,
    });
  }

  if (baseNames.has("go.mod")) {
    pushGate({
      id: "go-vet",
      label: "Go vet",
      command: "go vet ./...",
      enabled: true,
    });
    pushGate({
      id: "go-test",
      label: "Go test",
      command: "go test ./...",
      enabled: true,
    });
  }

  if (baseNames.has("pyproject.toml") || baseNames.has("pytest.ini")) {
    pushGate({
      id: "pytest",
      label: "Pytest",
      command: "pytest",
      enabled: true,
    });
  }

  return suggestions;
}

export function getEnabledVerificationGates(
  gates: ReadonlyArray<VerificationGateCommand>,
): ReadonlyArray<VerificationGateCommand> {
  return gates.filter((gate) => gate.enabled && gate.command.trim().length > 0);
}

function clampRetries(maxRetries: number): number {
  if (!Number.isFinite(maxRetries)) return 0;
  return Math.max(0, Math.min(MAX_VERIFICATION_AUTO_FIX_RETRIES, Math.floor(maxRetries)));
}

function formatVisualCaptureDetails(gate: VerificationGateCommand): string {
  const captureUrl = gate.captureUrl?.trim();
  if (!captureUrl) {
    return "";
  }
  const width = gate.viewportWidth ?? 1280;
  const height = gate.viewportHeight ?? 800;
  return `, url ${captureUrl} ${width}x${height}`;
}

function formatGatePromptLine(gate: VerificationGateCommand, index: number): string {
  const label = gate.label.trim();
  const target = gate.command.trim();
  if (gate.kind === "http") {
    const expected = gate.expectedStatus !== undefined ? String(gate.expectedStatus) : "2xx";
    const forbid = gate.forbidText?.trim();
    const forbidClause =
      forbid !== undefined && forbid.length > 0 ? ` and does not contain "${forbid}"` : "";
    return `${index + 1}. ${label}: Verify HTTP GET ${target} returns ${expected}${forbidClause}`;
  }
  if (gate.kind === "visual") {
    const baseline = gate.baselinePath?.trim();
    const baselineDisplay = baseline && baseline.length > 0 ? baseline : "(default)";
    const maxDiff = gate.maxDiffPercent ?? 1;
    return `${index + 1}. ${label}: Visual diff: ${target} vs ${baselineDisplay} (max ${maxDiff}%${formatVisualCaptureDetails(gate)})`;
  }
  return `${index + 1}. ${label}: \`${target}\``;
}

function formatGateSummaryItem(gate: VerificationGateCommand): string {
  const target = gate.command.trim();
  if (gate.kind === "http") {
    const expected = gate.expectedStatus !== undefined ? String(gate.expectedStatus) : "2xx";
    return `\`HTTP GET ${target} (${expected})\``;
  }
  if (gate.kind === "visual") {
    const baseline = gate.baselinePath?.trim();
    const baselineDisplay = baseline && baseline.length > 0 ? baseline : "(default)";
    const maxDiff = gate.maxDiffPercent ?? 1;
    return `\`Visual diff: ${target} vs ${baselineDisplay} (max ${maxDiff}%${formatVisualCaptureDetails(gate)})\``;
  }
  return `\`${target}\``;
}

export function buildVerificationGatePrompt(input: {
  readonly gates: ReadonlyArray<VerificationGateCommand>;
  readonly maxRetries: number;
  readonly failedOutput?: string | undefined;
}): string {
  const enabledGates = getEnabledVerificationGates(input.gates);
  if (enabledGates.length === 0) {
    return "";
  }

  const retries = clampRetries(input.maxRetries);
  const gateLines = enabledGates.map(formatGatePromptLine);

  const lines = [
    "Run every enabled verification gate check below before declaring this task complete:",
    ...gateLines,
    "",
    "Requirements:",
    "- Execute each check after your final edit and report exact pass/fail counts and status or exit code for every gate.",
    retries > 0
      ? `- If any gate fails, diagnose the root cause, fix the code, and re-run the failing gates for up to ${retries} fix-and-verify ${retries === 1 ? "cycle" : "cycles"}. If failures persist after ${retries} ${retries === 1 ? "cycle" : "cycles"}, stop and report the exact failing output.`
      : "- If any gate fails, stop immediately and report the exact failing command and output without claiming completion.",
  ];

  const trimmedFailedOutput = input.failedOutput?.trim();
  if (trimmedFailedOutput) {
    lines.push("", "Previous failure output to resolve first:", "```", trimmedFailedOutput, "```");
  }

  return lines.join("\n");
}

export function buildBuildAutoVerifySuffix(
  config: VerificationGatesConfig,
  serverLoopActive = false,
): string | null {
  if (!config.enabled || !config.autoRunAfterBuild) {
    return null;
  }

  const enabledGates = getEnabledVerificationGates(config.commands);
  if (enabledGates.length === 0) {
    return null;
  }

  const commandList = enabledGates.map(formatGateSummaryItem).join(", ");
  if (serverLoopActive) {
    return `Server verification gates (${commandList}) will run automatically after this turn finishes.`;
  }

  const retries = clampRetries(config.maxAutoFixRetries);
  const retryClause =
    retries > 0
      ? `If any gate fails, fix the issue and re-run up to ${retries} ${retries === 1 ? "cycle" : "cycles"}.`
      : "Do not claim completion if any gate fails.";

  return `Before finishing, run these verification gates (${commandList}) and report exact pass/fail counts. ${retryClause}`;
}
