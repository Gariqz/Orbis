import * as Effect from "effect/Effect";

import * as TaskBacklogService from "../../../scheduledTasks/TaskBacklogService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BacklogToolkit } from "./tools.ts";

const handlers = {
  t3_backlog_enqueue: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const backlog = yield* TaskBacklogService.TaskBacklogService;
      return yield* backlog.enqueue(input);
    }),
  ),
  t3_backlog_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const backlog = yield* TaskBacklogService.TaskBacklogService;
      return yield* backlog.list(input);
    }),
  ),
  t3_backlog_cancel: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const backlog = yield* TaskBacklogService.TaskBacklogService;
      return yield* backlog.cancel(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BacklogToolkit.tools>;

export const layer = McpToolAccess.toLayer(BacklogToolkit, handlers);
