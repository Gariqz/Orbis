import { createFileRoute } from "@tanstack/react-router";

import { AgentRolesSettingsPanel } from "../components/settings/AgentRolesSettings";

function SettingsAgentRolesRoute() {
  return <AgentRolesSettingsPanel />;
}

export const Route = createFileRoute("/_chat/settings/agent-roles")({
  component: SettingsAgentRolesRoute,
});
