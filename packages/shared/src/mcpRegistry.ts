import type { McpServerConfig, McpServerName, McpServerVariable } from "@t3tools/contracts";

export const MCP_REGISTRY_CATEGORIES = [
  "code",
  "issues",
  "monitoring",
  "browser",
  "data",
  "docs",
  "communication",
  "design",
  "core",
] as const;

export type McpRegistryCategory = (typeof MCP_REGISTRY_CATEGORIES)[number];

export type McpRegistryFieldKind = "env" | "header" | "arg";

export interface McpRegistryFieldDescriptor {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly kind: McpRegistryFieldKind;
  readonly required: boolean;
  readonly sensitive: boolean;
  readonly placeholder?: string;
  readonly defaultValue?: string;
}

export type McpRegistryTransportTemplate =
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    }
  | {
      readonly type: "http";
      readonly url: string;
    };

export interface McpRegistryEntry {
  readonly id: McpServerName;
  readonly name: string;
  readonly description: string;
  readonly category: McpRegistryCategory;
  readonly transport: McpRegistryTransportTemplate;
  readonly fields: ReadonlyArray<McpRegistryFieldDescriptor>;
  readonly docsUrl: string;
}

export const MCP_REGISTRY_ENTRIES: ReadonlyArray<McpRegistryEntry> = [
  {
    id: "github" as McpServerName,
    name: "GitHub",
    description:
      "Search repositories, inspect pull requests, manage issues, and read commit history directly from agent turns.",
    category: "code",
    transport: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
    },
    fields: [
      {
        key: "GITHUB_PERSONAL_ACCESS_TOKEN",
        label: "Personal Access Token",
        description: "GitHub token with repository and issue access scopes.",
        kind: "env",
        required: true,
        sensitive: true,
        placeholder: "ghp_...",
      },
    ],
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/github",
  },
  {
    id: "linear" as McpServerName,
    name: "Linear",
    description:
      "Browse cycles, triage issues, update statuses, and link engineering specs to Linear tickets.",
    category: "issues",
    transport: {
      type: "http",
      url: "https://mcp.linear.app/mcp",
    },
    fields: [
      {
        key: "Authorization",
        label: "Authorization Header",
        description:
          "Optional Bearer token header (leave blank to sign in via OAuth on first use).",
        kind: "header",
        required: false,
        sensitive: true,
        placeholder: "Bearer lin_api_...",
      },
    ],
    docsUrl: "https://linear.app/docs/mcp",
  },
  {
    id: "sentry" as McpServerName,
    name: "Sentry",
    description:
      "Query production exceptions, stack traces, release health, and issue telemetry inside debugging sessions.",
    category: "monitoring",
    transport: {
      type: "http",
      url: "https://mcp.sentry.dev/mcp",
    },
    fields: [
      {
        key: "Authorization",
        label: "Authorization Header",
        description:
          "Optional Sentry Bearer token header (leave blank to sign in via OAuth on first use).",
        kind: "header",
        required: false,
        sensitive: true,
        placeholder: "Bearer sntrys_...",
      },
    ],
    docsUrl: "https://docs.sentry.io/product/sentry-mcp/",
  },
  {
    id: "playwright" as McpServerName,
    name: "Playwright",
    description:
      "Automate real browser navigation, DOM inspection, screenshots, and end-to-end UI verification.",
    category: "browser",
    transport: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@playwright/mcp@latest"],
    },
    fields: [],
    docsUrl: "https://github.com/microsoft/playwright-mcp",
  },
  {
    id: "postgres-sqlite" as McpServerName,
    name: "Postgres / SQLite",
    description:
      "Inspect database schemas, run read-only SQL diagnostics, and verify migrations against PostgreSQL or SQLite.",
    category: "data",
    transport: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-postgres"],
    },
    fields: [
      {
        key: "DATABASE_URL",
        label: "Connection String",
        description:
          "Database connection URI passed to the server (e.g. postgresql://... or ${DATABASE_URL}).",
        kind: "arg",
        required: true,
        sensitive: false,
        placeholder: "postgresql://localhost:5432/app",
      },
    ],
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/postgres",
  },
  {
    id: "context7" as McpServerName,
    name: "Context7",
    description:
      "Fetch up-to-date, version-accurate library documentation and API examples on demand.",
    category: "docs",
    transport: {
      type: "http",
      url: "https://mcp.context7.com/mcp",
    },
    fields: [
      {
        key: "CONTEXT7_API_KEY",
        label: "API Key",
        description: "Optional Context7 API key for higher request rate limits.",
        kind: "header",
        required: false,
        sensitive: true,
        placeholder: "ctx7sk-...",
      },
    ],
    docsUrl: "https://context7.com/docs",
  },
  {
    id: "notion" as McpServerName,
    name: "Notion",
    description:
      "Search workspace pages, read product specs, and update structured Notion databases.",
    category: "docs",
    transport: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@notionhq/notion-mcp-server"],
    },
    fields: [
      {
        key: "NOTION_TOKEN",
        label: "Integration Token",
        description: "Internal Notion integration secret with read/write content capabilities.",
        kind: "env",
        required: true,
        sensitive: true,
        placeholder: "ntn_...",
      },
    ],
    docsUrl: "https://github.com/makenotion/notion-mcp-server",
  },
  {
    id: "slack" as McpServerName,
    name: "Slack",
    description:
      "Read channel threads, search workspace history, and post status updates to Slack.",
    category: "communication",
    transport: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-slack"],
    },
    fields: [
      {
        key: "SLACK_BOT_TOKEN",
        label: "Bot User OAuth Token",
        description: "Slack Bot User OAuth token for API access.",
        kind: "env",
        required: true,
        sensitive: true,
        placeholder: "xoxb-...",
      },
      {
        key: "SLACK_TEAM_ID",
        label: "Workspace Team ID",
        description: "Slack workspace identifier (starts with T).",
        kind: "env",
        required: true,
        sensitive: false,
        placeholder: "T01234567",
      },
    ],
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/slack",
  },
  {
    id: "figma" as McpServerName,
    name: "Figma",
    description:
      "Inspect Figma frames, design tokens, component hierarchy, and layout measurements for pixel-accurate builds.",
    category: "design",
    transport: {
      type: "http",
      url: "https://mcp.figma.com/mcp",
    },
    fields: [
      {
        key: "Authorization",
        label: "Authorization Header",
        description:
          "Optional Bearer personal access token header (leave blank to sign in via OAuth).",
        kind: "header",
        required: false,
        sensitive: true,
        placeholder: "Bearer figd_...",
      },
    ],
    docsUrl: "https://help.figma.com/hc/en-us/articles/32132100833559",
  },
  {
    id: "filesystem" as McpServerName,
    name: "Filesystem",
    description:
      "Scoped directory read, write, search, and tree traversal inside an explicitly allowed root path.",
    category: "core",
    transport: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem"],
    },
    fields: [
      {
        key: "ALLOWED_PATH",
        label: "Allowed Root Directory",
        description: "Directory path the filesystem server is permitted to access.",
        kind: "arg",
        required: true,
        sensitive: false,
        defaultValue: ".",
        placeholder: "/path/to/workspace",
      },
    ],
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
  },
  {
    id: "memory" as McpServerName,
    name: "Memory",
    description:
      "Persistent local knowledge graph for retaining entities, relations, and observations across sessions.",
    category: "core",
    transport: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-memory"],
    },
    fields: [],
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
  },
  {
    id: "brave-search" as McpServerName,
    name: "Brave Search",
    description:
      "Real-time web and local search results for research, package discovery, and troubleshooting.",
    category: "core",
    transport: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-brave-search"],
    },
    fields: [
      {
        key: "BRAVE_API_KEY",
        label: "Brave Search API Key",
        description: "Brave Search API subscription token.",
        kind: "env",
        required: true,
        sensitive: true,
        placeholder: "BSA...",
      },
    ],
    docsUrl: "https://brave.com/search/api/",
  },
];

export function filterMcpRegistryEntries(input?: {
  readonly query?: string;
  readonly category?: McpRegistryCategory | "all";
  readonly entries?: ReadonlyArray<McpRegistryEntry>;
}): ReadonlyArray<McpRegistryEntry> {
  const entries = input?.entries ?? MCP_REGISTRY_ENTRIES;
  const category = input?.category ?? "all";
  const query = input?.query?.trim().toLowerCase() ?? "";

  return entries.filter((entry) => {
    if (category !== "all" && entry.category !== category) {
      return false;
    }
    if (query.length === 0) {
      return true;
    }
    return (
      entry.name.toLowerCase().includes(query) ||
      entry.id.toLowerCase().includes(query) ||
      entry.description.toLowerCase().includes(query) ||
      entry.category.toLowerCase().includes(query) ||
      entry.fields.some(
        (field) =>
          field.key.toLowerCase().includes(query) || field.label.toLowerCase().includes(query),
      )
    );
  });
}

export function buildMcpServerConfigFromEntry(
  entry: McpRegistryEntry,
  values: Readonly<Record<string, string>> = {},
  options?: { readonly enabled?: boolean },
): McpServerConfig {
  const env: McpServerVariable[] = [];
  const headers: McpServerVariable[] = [];
  const extraArgs: string[] = [];

  for (const field of entry.fields) {
    const raw = values[field.key] ?? field.defaultValue ?? "";
    const trimmed = raw.trim();
    if (field.required && trimmed.length === 0) {
      throw new Error(`Missing required field "${field.label}" (${field.key}) for ${entry.name}.`);
    }
    if (trimmed.length === 0) {
      continue;
    }
    if (field.kind === "arg") {
      extraArgs.push(trimmed);
    } else if (field.kind === "env") {
      env.push({
        name: field.key,
        value: trimmed,
        sensitive: field.sensitive,
      });
    } else {
      headers.push({
        name: field.key,
        value: trimmed,
        sensitive: field.sensitive,
      });
    }
  }

  const enabled = options?.enabled ?? true;
  if (entry.transport.type === "stdio") {
    return {
      enabled,
      transport: {
        type: "stdio",
        command: entry.transport.command,
        args: [...entry.transport.args, ...extraArgs],
        env,
      },
    };
  }

  return {
    enabled,
    transport: {
      type: "http",
      url: entry.transport.url,
      headers,
    },
  };
}
