import { createFileRoute } from "@tanstack/react-router";

import { McpMarketplacePanel } from "../components/settings/McpMarketplacePanel";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function SettingsIntegrationsRoute() {
  return (
    <SettingsPageContainer>
      <McpMarketplacePanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/integrations")({
  component: SettingsIntegrationsRoute,
});
