import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { ApprovalGatewaySettings } from "../components/settings/ApprovalGatewaySettings";
import { MessagingGatewaysSettings } from "../components/settings/MessagingGatewaysSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { useEnvironmentScope } from "../state/session";

function SettingsGatewaysRoute() {
  const { scope, environment } = useSettingsScope();
  const connected = environment?.connection.phase === "connected";
  const environmentId = connected ? environment.environmentId : null;
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const readOnly = projectScoped || (environmentId !== null && !canWriteSettings);

  return (
    <SettingsPageContainer>
      <div className="space-y-8">
        <MessagingGatewaysSettings environmentId={environmentId} readOnly={readOnly} />
        <ApprovalGatewaySettings environmentId={environmentId} />
      </div>
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/gateways")({
  component: SettingsGatewaysRoute,
});
