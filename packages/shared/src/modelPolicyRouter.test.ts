import { describe, expect, it } from "vite-plus/test";

import { selectTurnModelPolicy } from "./modelPolicyRouter.ts";

describe("selectTurnModelPolicy", () => {
  it("preserves keep_warm model tier on warm threads and adjusts effort first", () => {
    const shortWarm = selectTurnModelPolicy({
      isWarmThread: true,
      interactionMode: "build",
      messageLength: 42,
      impactedFileCount: 1,
    });
    expect(shortWarm.modelTier).toBe("keep_warm");
    expect(shortWarm.effort).toBe("low");
    expect(shortWarm.softThrottled).toBe(false);

    const retryOneWarm = selectTurnModelPolicy({
      isWarmThread: true,
      interactionMode: "build",
      isVerificationFollowUp: true,
      verificationRetryAttempt: 1,
      messageLength: 320,
      impactedFileCount: 2,
    });
    expect(retryOneWarm.modelTier).toBe("keep_warm");
    expect(retryOneWarm.effort).toBe("low");

    const mediumWarm = selectTurnModelPolicy({
      isWarmThread: true,
      interactionMode: "build",
      messageLength: 420,
      impactedFileCount: 3,
    });
    expect(mediumWarm.modelTier).toBe("keep_warm");
    expect(mediumWarm.effort).toBe("medium");

    const complexWarm = selectTurnModelPolicy({
      isWarmThread: true,
      interactionMode: "plan",
      messageLength: 300,
      hasStackTrace: true,
      impactedFileCount: 6,
    });
    expect(complexWarm.modelTier).toBe("keep_warm");
    expect(complexWarm.effort).toBe("high");
    expect(complexWarm.softThrottled).toBe(false);
  });

  it("caps warm-thread effort at medium without breaking keep_warm when budget hits threshold", () => {
    const throttledWarmPlan = selectTurnModelPolicy({
      isWarmThread: true,
      interactionMode: "plan",
      messageLength: 500,
      hasStackTrace: true,
      impactedFileCount: 8,
      budgetUsagePercent: 80,
      warningThresholdPercent: 80,
      currentEffort: "xhigh",
    });

    expect(throttledWarmPlan.modelTier).toBe("keep_warm");
    expect(throttledWarmPlan.effort).toBe("medium");
    expect(throttledWarmPlan.softThrottled).toBe(true);
  });

  it("routes cold threads and delegated subtasks by complexity, role, and budget", () => {
    const lightweightRole = selectTurnModelPolicy({
      isWarmThread: false,
      isDelegatedSubtask: true,
      roleId: "researcher",
      interactionMode: "chat",
      messageLength: 350,
    });
    expect(lightweightRole.modelTier).toBe("fast_cheap");
    expect(lightweightRole.effort).toBe("low");
    expect(lightweightRole.softThrottled).toBe(false);

    const shortNewThread = selectTurnModelPolicy({
      isWarmThread: false,
      interactionMode: "chat",
      messageLength: 80,
    });
    expect(shortNewThread.modelTier).toBe("fast_cheap");
    expect(shortNewThread.effort).toBe("low");

    const standardTurn = selectTurnModelPolicy({
      isWarmThread: false,
      interactionMode: "build",
      messageLength: 350,
      impactedFileCount: 3,
      roleId: "coder",
    });
    expect(standardTurn.modelTier).toBe("standard");
    expect(standardTurn.effort).toBe("medium");
    expect(standardTurn.softThrottled).toBe(false);

    const flagshipPlan = selectTurnModelPolicy({
      isWarmThread: false,
      interactionMode: "plan",
      messageLength: 250,
      impactedFileCount: 5,
    });
    expect(flagshipPlan.modelTier).toBe("flagship");
    expect(flagshipPlan.effort).toBe("high");

    const throttledCold = selectTurnModelPolicy({
      isWarmThread: false,
      isDelegatedSubtask: true,
      interactionMode: "plan",
      hasStackTrace: true,
      impactedFileCount: 10,
      messageLength: 900,
      budgetUsagePercent: 92,
      warningThresholdPercent: 80,
    });
    expect(throttledCold.modelTier).toBe("fast_cheap");
    expect(throttledCold.effort).toBe("medium");
    expect(throttledCold.softThrottled).toBe(true);
  });

  it("is deterministic across repeated calls with identical signals", () => {
    const signals = {
      isWarmThread: false,
      interactionMode: "build",
      messageLength: 240,
      impactedFileCount: 3,
      budgetUsagePercent: 65,
      warningThresholdPercent: 80,
    } as const;
    const first = selectTurnModelPolicy(signals);
    for (let i = 0; i < 100; i += 1) {
      expect(selectTurnModelPolicy(signals)).toEqual(first);
    }
  });
});
