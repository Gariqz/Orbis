import {
  CalendarError,
  LifeCaptureError,
  OrchestratorMcpFailure,
  ProactivePredictionError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CalendarService from "../../../calendar/CalendarService.ts";
import * as LifeCaptureService from "../../../life/LifeCaptureService.ts";
import * as ProactivePredictionService from "../../../life/ProactivePredictionService.ts";
import * as TimeTravelRecallService from "../../../life/TimeTravelRecallService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { LifeToolkit } from "./tools.ts";

const handlers = {
  t3_life_capture: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot capture life entries.",
        });
      }
      const life = yield* LifeCaptureService.LifeCaptureService;
      return yield* life.capture({
        ...input,
        source: input.source ?? "mcp",
      });
    }),
  ),
  t3_life_recap: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot read life recaps.",
        });
      }
      const life = yield* LifeCaptureService.LifeCaptureService;
      return yield* life.recap(input);
    }),
  ),
  t3_life_undo: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot undo life captures.",
        });
      }
      const life = yield* LifeCaptureService.LifeCaptureService;
      return yield* life.undo(input);
    }),
  ),
  t3_calendar_upcoming: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot read calendar events.",
        });
      }
      const calendarOpt = yield* Effect.serviceOption(CalendarService.CalendarService);
      const calendar = yield* Effect.fromOption(calendarOpt).pipe(
        Effect.mapError(() => new CalendarError({ message: "Calendar service is unavailable." })),
      );
      return yield* calendar.getUpcoming(input);
    }),
  ),
  t3_life_predictions: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot read proactive predictions.",
        });
      }
      const predictionOpt = yield* Effect.serviceOption(
        ProactivePredictionService.ProactivePredictionService,
      );
      const predictions = yield* Effect.fromOption(predictionOpt).pipe(
        Effect.mapError(
          () =>
            new ProactivePredictionError({
              message: "Proactive prediction service is unavailable.",
            }),
        ),
      );
      return yield* predictions.list(input);
    }),
  ),
  t3_life_recall: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot recall life or memory context.",
        });
      }
      const recallOpt = yield* Effect.serviceOption(
        TimeTravelRecallService.TimeTravelRecallService,
      );
      const recallService = yield* Effect.fromOption(recallOpt).pipe(
        Effect.mapError(
          () => new LifeCaptureError({ message: "Time-travel recall service is unavailable." }),
        ),
      );
      return yield* recallService.recall(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LifeToolkit.tools>;

export const layer = McpToolAccess.toLayer(LifeToolkit, handlers);
