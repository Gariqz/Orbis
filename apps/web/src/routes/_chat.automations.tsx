import { EnvironmentId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  AutomationsPage,
  type AutomationsSearch,
  type AutomationsTab,
} from "../components/automations/AutomationsPage";

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeScheduledTaskId = Schema.decodeUnknownOption(ScheduledTaskId);
const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const AUTOMATION_TABS = new Set<AutomationsTab>([
  "flows",
  "skills",
  "schedules",
  "hooks",
  "backlog",
  "history",
  "channels",
  "life",
]);

function parseAutomationsTab(value: unknown): AutomationsTab | undefined {
  return typeof value === "string" && AUTOMATION_TABS.has(value as AutomationsTab)
    ? (value as AutomationsTab)
    : undefined;
}

export const Route = createFileRoute("/_chat/automations")({
  validateSearch: (raw: Record<string, unknown>): AutomationsSearch => ({
    tab: parseAutomationsTab(raw.tab),
    env: Option.getOrUndefined(decodeEnvironmentId(raw.env)),
    taskId: Option.getOrUndefined(decodeScheduledTaskId(raw.taskId)),
    new:
      raw.new === true || raw.new === "true" || raw.new === "1" || raw.new === 1 ? true : undefined,
    threadId: Option.getOrUndefined(decodeThreadId(raw.threadId)),
  }),
  component: AutomationsPage,
});
