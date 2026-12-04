import {
  NodeId,
  PlanId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Subagent,
  type ServerProvider,
} from "@t3tools/contracts";
import type { AgentRoleConfig, AgentRoleId } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { TaskListPlan, TimelineEntry } from "../../session-logic";
import { deriveLiveWorkSummary, deriveTaskCompanionModel } from "./taskCompanion.logic";

const runId = RunId.make("run:1");
const threadId = ThreadId.make("thread:1");
const providerInstanceId = ProviderInstanceId.make("antigravity");
const codexInstanceId = ProviderInstanceId.make("codex");

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: providerInstanceId,
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-03T10:00:00.000Z",
    version: "1.0.0",
    installedVersion: "1.0.0",
    supportsCustomModels: false,
    models: [
      {
        slug: "gemini-pro-orchestrator-neon",
        name: "Orchestrator (Neon)",
        shortName: "Orchestrator (Neon)",
      },
    ],
  },
  {
    instanceId: codexInstanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-03T10:00:00.000Z",
    version: "1.0.0",
    installedVersion: "1.0.0",
    supportsCustomModels: false,
    models: [{ slug: "gpt-5.3-codex", name: "GPT-5.3 Codex", shortName: "GPT-5.3 Codex" }],
  },
] as unknown as ReadonlyArray<ServerProvider>;

const roles: ReadonlyArray<AgentRoleConfig> = [
  {
    id: "reviewer" as AgentRoleId,
    name: "Reviewer",
    description: "Code audit",
    modelSelection: null,
    interactionMode: "plan",
    isolation: "shared",
    instructions: "",
    color: "guest",
    enabled: true,
  },
];

function makeWorkEntry(
  id: string,
  opts: {
    itemType?: "file_change" | "command_execution" | "file_search" | "reasoning";
    requestKind?: string;
    toolLifecycleStatus?: "inProgress" | "completed";
    label: string;
  },
): TimelineEntry {
  return {
    id,
    kind: "work",
    createdAt: "2026-12-03T10:00:00.000Z",
    entry: {
      id,
      createdAt: "2026-12-03T10:00:00.000Z",
      runId,
      label: opts.label,
      tone: opts.itemType === "reasoning" ? "thinking" : "tool",
      ...(opts.itemType === undefined ? {} : { itemType: opts.itemType }),
      ...(opts.requestKind === undefined ? {} : { requestKind: opts.requestKind }),
      ...(opts.toolLifecycleStatus === undefined
        ? {}
        : { toolLifecycleStatus: opts.toolLifecycleStatus }),
    },
  };
}

describe("taskCompanion.logic", () => {
  it("derives pose and asymptotic progress from live work entries", () => {
    const entries: ReadonlyArray<TimelineEntry> = [
      makeWorkEntry("w1", {
        itemType: "file_search",
        requestKind: "file-read",
        toolLifecycleStatus: "completed",
        label: "Searched apps/web",
      }),
      makeWorkEntry("w2", {
        itemType: "file_change",
        requestKind: "file-change",
        toolLifecycleStatus: "inProgress",
        label: "Editing DesktopWindow.ts",
      }),
    ];

    const liveWork = deriveLiveWorkSummary(entries, runId);
    expect(liveWork.completedTools).toBe(1);
    expect(liveWork.activeActionText).toBe("Editing DesktopWindow.ts");

    const model = deriveTaskCompanionModel({
      isCompacting: false,
      isPreparingWorktree: false,
      awaitingUser: false,
      liveWork,
      taskList: null,
      subagents: [],
      latestRunId: runId,
      agentRoles: roles,
      providers,
      orchestratorModelSelection: {
        instanceId: providerInstanceId,
        model: "gemini-pro-orchestrator-neon",
      },
      interactionMode: "default",
    });

    expect(model.pose).toBe("coding");
    expect(model.phaseLabel).toBe("Coding");
    expect(model.completedTools).toBe(1);
    expect(model.orchestrator.modelLabel).toBe("Orchestrator (Neon)");
    expect(model.actionText).toBe("Editing DesktopWindow.ts");
    expect(model.progressRatio).toBeGreaterThan(0.2);
    expect(model.progressRatio).toBeLessThan(0.95);
  });

  it("uses task list step ratio, overrides pose for active subagents, and parses role badges", () => {
    const taskList: TaskListPlan = {
      id: PlanId.make("plan:1"),
      threadId,
      runId,
      nodeId: NodeId.make("node:1"),
      kind: "todo_list",
      status: "active",
      steps: [
        { id: "1", text: "Wire tokens", status: "completed" },
        { id: "2", text: "Audit diff", status: "running" },
        { id: "3", text: "Build DMG", status: "pending" },
        { id: "4", text: "Verify", status: "pending" },
      ],
    };

    const subagent = {
      id: NodeId.make("node:sub1"),
      threadId,
      runId,
      parentNodeId: NodeId.make("node:root"),
      origin: "app_owned",
      createdBy: "agent",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: codexInstanceId,
      providerThreadId: null,
      childThreadId: ThreadId.make("thread:child1"),
      nativeTaskRef: null,
      prompt: "Review",
      title: "[Reviewer] Check security",
      model: "gpt-5.3-codex",
      status: "running",
      result: null,
      startedAt: DateTime.makeUnsafe("2026-12-03T10:01:00.000Z"),
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-12-03T10:01:05.000Z"),
    } as unknown as OrchestrationV2Subagent;

    const model = deriveTaskCompanionModel({
      isCompacting: false,
      isPreparingWorktree: false,
      awaitingUser: false,
      liveWork: {
        completedTools: 0,
        activeItemType: null,
        activeRequestKind: null,
        activeActionText: null,
      },
      taskList,
      subagents: [subagent],
      latestRunId: runId,
      agentRoles: roles,
      providers,
      orchestratorModelSelection: {
        instanceId: providerInstanceId,
        model: "gemini-pro-orchestrator-neon",
      },
      interactionMode: "plan",
    });

    expect(model.pose).toBe("orchestrating");
    expect(model.phaseLabel).toBe("Orchestrating");
    expect(model.completedSteps).toBe(1);
    expect(model.totalSteps).toBe(4);
    expect(model.progressRatio).toBeCloseTo(0.375, 3);
    expect(model.actionText).toBe("Audit diff");
    expect(model.squad).toHaveLength(1);
    expect(model.squad[0]?.roleName).toBe("Reviewer");
    expect(model.squad[0]?.roleColor).toBe("guest");
    expect(model.squad[0]?.title).toBe("Check security");
    expect(model.squad[0]?.modelLabel).toBe("GPT-5.3 Codex");
  });

  it("prioritizes waiting pose over subagents when awaiting user input", () => {
    const model = deriveTaskCompanionModel({
      isCompacting: false,
      isPreparingWorktree: false,
      awaitingUser: true,
      liveWork: {
        completedTools: 3,
        activeItemType: "command_execution",
        activeRequestKind: "command",
        activeActionText: "Running tests",
      },
      taskList: null,
      subagents: [],
      latestRunId: runId,
      agentRoles: [],
      providers,
      orchestratorModelSelection: null,
      interactionMode: "default",
    });

    expect(model.pose).toBe("waiting");
    expect(model.phaseLabel).toBe("Waiting");
    expect(model.completedTools).toBe(3);
  });
});
