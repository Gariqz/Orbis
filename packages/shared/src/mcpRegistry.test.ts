import { McpServerConfig, McpServerName } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMcpServerConfigFromEntry,
  filterMcpRegistryEntries,
  MCP_REGISTRY_CATEGORIES,
  MCP_REGISTRY_ENTRIES,
} from "./mcpRegistry.ts";

const isMcpServerName = Schema.is(McpServerName);
const decodeMcpServerConfig = Schema.decodeUnknownSync(McpServerConfig);

describe("mcpRegistry", () => {
  it("contains all 12 curated servers with valid IDs and categories", () => {
    expect(MCP_REGISTRY_ENTRIES).toHaveLength(12);
    const ids = new Set(MCP_REGISTRY_ENTRIES.map((entry) => entry.id));
    expect(ids.size).toBe(12);
    for (const expectedId of [
      "github",
      "linear",
      "sentry",
      "playwright",
      "postgres-sqlite",
      "context7",
      "notion",
      "slack",
      "figma",
      "filesystem",
      "memory",
      "brave-search",
    ]) {
      expect(ids.has(expectedId as McpServerName)).toBe(true);
    }
    for (const entry of MCP_REGISTRY_ENTRIES) {
      expect(isMcpServerName(entry.id)).toBe(true);
      expect(MCP_REGISTRY_CATEGORIES).toContain(entry.category);
      expect(entry.description.length).toBeGreaterThan(10);
    }
    // Every declared category is represented.
    for (const category of MCP_REGISTRY_CATEGORIES) {
      expect(MCP_REGISTRY_ENTRIES.some((entry) => entry.category === category)).toBe(true);
    }
  });

  it("never embeds hardcoded tokens or secrets in catalog templates", () => {
    for (const entry of MCP_REGISTRY_ENTRIES) {
      expect(
        entry.fields.every((field) => !field.sensitive || field.defaultValue === undefined),
      ).toBe(true);
      if (entry.transport.type === "stdio") {
        expect(entry.transport.args.join(" ")).not.toMatch(/ghp_|xoxb-|ntn_|sntrys_/);
      } else {
        expect(entry.transport.url.startsWith("https://")).toBe(true);
      }
    }
  });

  it("filters entries by category and search query", () => {
    expect(filterMcpRegistryEntries()).toHaveLength(12);
    expect(filterMcpRegistryEntries({ category: "core" }).map((entry) => entry.id)).toEqual([
      "filesystem",
      "memory",
      "brave-search",
    ]);
    expect(filterMcpRegistryEntries({ query: "stack traces" }).map((entry) => entry.id)).toEqual([
      "sentry",
    ]);
    expect(filterMcpRegistryEntries({ query: "SLACK_TEAM_ID" }).map((entry) => entry.id)).toEqual([
      "slack",
    ]);
    expect(
      filterMcpRegistryEntries({ category: "docs", query: "notion" }).map((entry) => entry.id),
    ).toEqual(["notion"]);
    expect(filterMcpRegistryEntries({ category: "code", query: "notion" })).toEqual([]);
  });

  it("builds valid McpServerConfig objects and enforces required fields", () => {
    const playwright = MCP_REGISTRY_ENTRIES.find((entry) => entry.id === "playwright")!;
    const playwrightConfig = decodeMcpServerConfig(buildMcpServerConfigFromEntry(playwright));
    expect(playwrightConfig).toEqual({
      enabled: true,
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "@playwright/mcp@latest"],
        env: [],
      },
    });

    const github = MCP_REGISTRY_ENTRIES.find((entry) => entry.id === "github")!;
    expect(() => buildMcpServerConfigFromEntry(github, {})).toThrow(/Personal Access Token/);
    const githubConfig = decodeMcpServerConfig(
      buildMcpServerConfigFromEntry(github, { GITHUB_PERSONAL_ACCESS_TOKEN: "test-token-value" }),
    );
    expect(githubConfig).toEqual({
      enabled: true,
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: [
          {
            name: "GITHUB_PERSONAL_ACCESS_TOKEN",
            value: "test-token-value",
            sensitive: true,
          },
        ],
      },
    });

    const linear = MCP_REGISTRY_ENTRIES.find((entry) => entry.id === "linear")!;
    expect(decodeMcpServerConfig(buildMcpServerConfigFromEntry(linear))).toEqual({
      enabled: true,
      transport: {
        type: "http",
        url: "https://mcp.linear.app/mcp",
        headers: [],
      },
    });
    expect(
      decodeMcpServerConfig(
        buildMcpServerConfigFromEntry(
          linear,
          { Authorization: "Bearer lin-secret" },
          { enabled: false },
        ),
      ),
    ).toEqual({
      enabled: false,
      transport: {
        type: "http",
        url: "https://mcp.linear.app/mcp",
        headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
      },
    });

    const filesystem = MCP_REGISTRY_ENTRIES.find((entry) => entry.id === "filesystem")!;
    expect(
      decodeMcpServerConfig(
        buildMcpServerConfigFromEntry(filesystem, { ALLOWED_PATH: "/srv/app" }),
      ),
    ).toEqual({
      enabled: true,
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/srv/app"],
        env: [],
      },
    });
  });
});
