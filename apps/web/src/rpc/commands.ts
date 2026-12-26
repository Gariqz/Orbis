import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

export const usageFleetAggregate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:usage-fleet-aggregate",
  tag: WS_METHODS.usageFleetAggregate,
});

export const workspaceSuggestChecks = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:workspace:suggest-checks",
  tag: WS_METHODS.workspaceSuggestChecks,
  concurrency: {
    mode: "latest",
    key: ({ environmentId, input }) => `${environmentId}:${input.cwd}`,
  },
});
