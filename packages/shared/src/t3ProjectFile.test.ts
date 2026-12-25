import {
  ORBIS_PROJECT_FILE_NAME,
  ORBIS_PROJECT_FILE_SCHEMA_URL,
  PROJECT_FILE_NAMES,
  T3_PROJECT_FILE_NAME,
  T3_PROJECT_FILE_SCHEMA_URL,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  buildT3ProjectFileJsonSchema,
  parseT3ProjectFile,
  T3ProjectFileFromJson,
} from "./t3ProjectFile.ts";

const decodeJson = Schema.decodeUnknownSync(T3ProjectFileFromJson);

describe("T3ProjectFileFromJson", () => {
  it("decodes lenient JSONC with comments and trailing commas", () => {
    const decoded = decodeJson(`{
      // team scripts
      "iconPath": "assets/logo.svg",
      "scripts": [
        { "name": "Dev", "command": "pnpm dev", "stopOnSettle": true, },
      ],
    }`);

    expect(decoded.iconPath).toBe("assets/logo.svg");
    expect(decoded.scripts?.[0]).toEqual({ name: "Dev", command: "pnpm dev", stopOnSettle: true });
  });
});

describe("parseT3ProjectFile", () => {
  it("reads project defaults from JSONC with a URL in a block comment", () => {
    expect(
      parseT3ProjectFile(`{
        /* See https://t3.codes/schema/t3.json */
        "defaultThreadEnvMode": "worktree"
      }`),
    ).toEqual({ defaultThreadEnvMode: "worktree" });
  });
});

describe("PROJECT_FILE_NAMES", () => {
  it("checks orbis.json first and falls back to t3.json", () => {
    expect(PROJECT_FILE_NAMES).toEqual([ORBIS_PROJECT_FILE_NAME, T3_PROJECT_FILE_NAME]);
    expect(PROJECT_FILE_NAMES).toEqual(["orbis.json", "t3.json"]);
  });
});

describe("buildT3ProjectFileJsonSchema", () => {
  it("defaults $id to ORBIS_PROJECT_FILE_SCHEMA_URL", () => {
    const schema = buildT3ProjectFileJsonSchema();
    expect(schema.$id).toBe(ORBIS_PROJECT_FILE_SCHEMA_URL);
    expect(schema.title).toBe("Orbis project file");
  });

  it("uses an explicit schemaUrl override when provided", () => {
    const schema = buildT3ProjectFileJsonSchema(T3_PROJECT_FILE_SCHEMA_URL);
    expect(schema.$id).toBe(T3_PROJECT_FILE_SCHEMA_URL);
  });
});
