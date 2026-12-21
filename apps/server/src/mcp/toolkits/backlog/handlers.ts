import { TaskBacklogError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as EventHookService from "../../../scheduledTasks/EventHookService.ts";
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
  t3_event_hook_manage: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const hookOpt = yield* Effect.serviceOption(EventHookService.EventHookService);
      if (Option.isNone(hookOpt)) {
        return yield* new TaskBacklogError({ message: "Event hook service is unavailable." });
      }
      if (input.action === "list") {
        const res = yield* hookOpt.value.list(
          input.projectId === undefined ? {} : { projectId: input.projectId },
        );
        return { hooks: res.hooks };
      }
      if (input.action === "delete") {
        if (input.id === undefined) {
          return yield* new TaskBacklogError({
            message: "id is required to delete an event hook.",
          });
        }
        const res = yield* hookOpt.value.remove({ id: input.id });
        return { deleted: res.deleted };
      }
      if (
        input.projectId === undefined ||
        input.kind === undefined ||
        input.promptTemplate === undefined
      ) {
        return yield* new TaskBacklogError({
          message: "projectId, kind, and promptTemplate are required to upsert an event hook.",
        });
      }
      const hook = yield* hookOpt.value.upsert({
        ...(input.id === undefined ? {} : { id: input.id }),
        projectId: input.projectId,
        kind: input.kind,
        enabled: input.enabled ?? true,
        promptTemplate: input.promptTemplate,
        ...(input.useWorktree === undefined ? {} : { useWorktree: input.useWorktree }),
        ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
      });
      return { hook };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BacklogToolkit.tools>;

export const layer = McpToolAccess.toLayer(BacklogToolkit, handlers);
