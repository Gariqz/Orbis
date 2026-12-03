import { describe, expect, it } from "vite-plus/test";
import {
  interactionModeFrameClassName,
  interactionModeSendButtonClassName,
  interactionModeSurfaceClassName,
} from "./interactionModeUi";

describe("interactionModeUi", () => {
  it("gives Build ('default') mode semantic emerald styling distinct from Plan mode", () => {
    expect(interactionModeFrameClassName("default")).toContain("ring-success/");
    expect(interactionModeSurfaceClassName("default")).toBe("bg-success-surface");
    expect(interactionModeSendButtonClassName("default")).toContain("bg-success!");

    expect(interactionModeFrameClassName("plan")).toContain("ring-warning/");
    expect(interactionModeSurfaceClassName("plan")).toBe("bg-warning-surface");
    expect(interactionModeSendButtonClassName("plan")).toContain("bg-warning!");
  });
});
