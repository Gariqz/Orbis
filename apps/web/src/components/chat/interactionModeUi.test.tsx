import { describe, expect, it } from "vite-plus/test";
import {
  interactionModeFrameClassName,
  interactionModeSendButtonClassName,
  interactionModeSurfaceClassName,
} from "./interactionModeUi";

describe("interactionModeUi", () => {
  it("gives Build ('default') mode semantic info styling distinct from Plan mode", () => {
    expect(interactionModeFrameClassName("default")).toContain("ring-info/");
    expect(interactionModeSurfaceClassName("default")).toBe("bg-info-surface");
    expect(interactionModeSendButtonClassName("default")).toContain("bg-info!");

    expect(interactionModeFrameClassName("plan")).toContain("ring-warning/");
    expect(interactionModeSurfaceClassName("plan")).toBe("bg-warning-surface");
    expect(interactionModeSendButtonClassName("plan")).toContain("bg-warning!");
  });
});
