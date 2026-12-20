import { DEFAULT_AGENT_ROLES, type AgentRoleConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { matchComposerRoleItems } from "./useComposerMenuItems";

describe("matchComposerRoleItems", () => {
  it("lists all enabled roles when the @ query is empty", () => {
    const roles: ReadonlyArray<AgentRoleConfig> = [
      ...DEFAULT_AGENT_ROLES,
      {
        ...DEFAULT_AGENT_ROLES[0]!,
        id: "disabled-role",
        name: "Disabled Role",
        enabled: false,
      },
    ];
    const items = matchComposerRoleItems(roles, "");
    expect(items.map((item) => item.label)).toContain("@architect");
    expect(items.map((item) => item.label)).toContain("@coder");
    expect(items.map((item) => item.label)).toContain("@reviewer");
    expect(items.map((item) => item.label)).toContain("@security");
    expect(items.map((item) => item.label)).not.toContain("@disabled-role");
  });

  it("ranks exact and prefix matches for @role queries", () => {
    const items = matchComposerRoleItems(DEFAULT_AGENT_ROLES, "sec");
    expect(items[0]).toMatchObject({
      type: "role",
      roleId: "security",
      label: "@security",
    });

    const archItems = matchComposerRoleItems(DEFAULT_AGENT_ROLES, "architect");
    expect(archItems[0]).toMatchObject({
      type: "role",
      roleId: "architect",
      label: "@architect",
    });
  });
});
