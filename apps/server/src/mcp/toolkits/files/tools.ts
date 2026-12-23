import {
  OrchestratorMcpFailure,
  PeerFileError,
  PeerFilesListInput,
  PeerFilesListResult,
  PeerFilesReadInput,
  PeerFilesReadResult,
  PeerFilesSearchInput,
  PeerFilesSearchResult,
  PeerFilesTransferInput,
  PeerFilesTransferResult,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as PeerFileService from "../../../peer/PeerFileService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [McpInvocationContext.McpInvocationContext, PeerFileService.PeerFileService];

const FilesToolFailure = Schema.Union([PeerFileError, OrchestratorMcpFailure]);

const FileListTool = Tool.make("t3_file_list", {
  description: "List workspace project files.",
  parameters: PeerFilesListInput,
  success: PeerFilesListResult,
  failure: FilesToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List files")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const FileSearchTool = Tool.make("t3_file_search", {
  description: "Search files across projects.",
  parameters: PeerFilesSearchInput,
  success: PeerFilesSearchResult,
  failure: FilesToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Search files")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const FileReadTool = Tool.make("t3_file_read", {
  description: "Read a workspace file excerpt.",
  parameters: PeerFilesReadInput,
  success: PeerFilesReadResult,
  failure: FilesToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read file")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const FileTransferTool = Tool.make("t3_file_transfer", {
  description: "Copy a file between projects.",
  parameters: PeerFilesTransferInput,
  success: PeerFilesTransferResult,
  failure: FilesToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Transfer file")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const FilesToolkit = Toolkit.make(
  FileListTool,
  FileSearchTool,
  FileReadTool,
  FileTransferTool,
);
