import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, type ModelSelection, type ServerProvider } from "@t3tools/contracts";
import {
  DEFAULT_PLAN_BUILD_MODEL_PAIR,
  type PlanBuildModelPairConfig,
} from "@t3tools/contracts/settings";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "../../providerInstances";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";

function ModelPairSlotRow({
  environmentId,
  title,
  description,
  clearLabel,
  selection,
  providers,
  entries,
  firstSelectableEntry,
  readOnly,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly description: string;
  readonly clearLabel: string;
  readonly selection: ModelSelection | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly firstSelectableEntry: ProviderInstanceEntry | undefined;
  readonly readOnly: boolean;
  readonly onChange: (nextSelection: ModelSelection | null) => void;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const selectedEntry = selection
    ? entries.find((entry) => entry.instanceId === selection.instanceId)
    : undefined;

  return (
    <SettingsRow
      serverScoped
      settingKeys={["planBuildModelPair"]}
      title={title}
      description={description}
      resetAction={
        selection !== null ? (
          <SettingResetButton
            ariaLabel={clearLabel}
            disabled={readOnly}
            onClick={() => onChange(null)}
          />
        ) : null
      }
      control={
        selection === null ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="text-xs text-muted-foreground">
              <T>Uses thread model</T>
            </span>
            {firstSelectableEntry?.models[0] ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={readOnly}
                onClick={() => {
                  const firstModel = firstSelectableEntry.models[0];
                  if (firstModel) {
                    onChange(
                      createModelSelection(firstSelectableEntry.instanceId, firstModel.slug),
                    );
                  }
                }}
              >
                <T>Pick model</T>
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              disabled={readOnly}
              onInstanceModelChange={(instanceId, model) =>
                onChange(pickModelSelection(selection, instanceId, model))
              }
            />
            {selectedEntry ? (
              <TraitsPicker
                provider={selectedEntry.driverKind}
                models={selectedEntry.models}
                model={selection.model}
                modelOptions={selection.options ?? []}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                disabled={readOnly}
                onModelOptionsChange={(options) =>
                  onChange(createModelSelection(selection.instanceId, selection.model, options))
                }
              />
            ) : null}
          </div>
        )
      }
    />
  );
}

function EnvironmentPlanBuildModelPair({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));

  const pairConfig = settings.planBuildModelPair;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const firstSelectableEntry = entries.find((entry) => entry.enabled && entry.models.length > 0);
  const isCustomized =
    pairConfig.enabled || pairConfig.planModel !== null || pairConfig.buildModel !== null;

  const updatePairConfig = (patch: Partial<PlanBuildModelPairConfig>) => {
    updateSettings({
      planBuildModelPair: {
        ...pairConfig,
        ...patch,
      },
    });
  };

  return (
    <SettingsSection title={gt`Plan / Build model pair`}>
      <SettingsRow
        serverScoped
        settingKeys={["planBuildModelPair"]}
        title={gt`Auto-switch models by mode`}
        description={gt`Use separate models for Plan and Build modes when switching or handing off a plan.`}
        resetAction={
          isCustomized ? (
            <SettingResetButton
              ariaLabel={gt`Reset Plan / Build model pair to default`}
              disabled={readOnly}
              onClick={() => updateSettings({ planBuildModelPair: DEFAULT_PLAN_BUILD_MODEL_PAIR })}
            />
          ) : null
        }
        control={
          <Switch
            checked={pairConfig.enabled}
            disabled={readOnly}
            aria-label={gt`Auto-switch models by mode`}
            onCheckedChange={(checked) => updatePairConfig({ enabled: Boolean(checked) })}
          />
        }
      />

      {pairConfig.enabled ? (
        <>
          <ModelPairSlotRow
            environmentId={environmentId}
            title={gt`Plan model`}
            description={gt`Model used when switching into Plan mode.`}
            clearLabel={gt`Reset Plan model to thread default`}
            selection={pairConfig.planModel}
            providers={providers}
            entries={entries}
            firstSelectableEntry={firstSelectableEntry}
            readOnly={readOnly}
            onChange={(planModel) => updatePairConfig({ planModel })}
          />
          <ModelPairSlotRow
            environmentId={environmentId}
            title={gt`Build model`}
            description={gt`Model used when switching into Build mode or approving a plan.`}
            clearLabel={gt`Reset Build model to thread default`}
            selection={pairConfig.buildModel}
            providers={providers}
            entries={entries}
            firstSelectableEntry={firstSelectableEntry}
            readOnly={readOnly}
            onChange={(buildModel) => updatePairConfig({ buildModel })}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

export function PlanBuildModelPairSettings({
  environmentId: explicitEnvironmentId,
  readOnly = false,
}: {
  readonly environmentId?: EnvironmentId | null;
  readonly readOnly?: boolean;
} = {}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = explicitEnvironmentId ?? primaryEnvironmentId;

  if (environmentId === null) {
    return (
      <SettingsSection title={gt`Plan / Build model pair`}>
        <SettingsRow
          title={gt`Auto-switch models by mode`}
          description={gt`Connect an environment to configure Plan and Build models.`}
        />
      </SettingsSection>
    );
  }

  return <EnvironmentPlanBuildModelPair environmentId={environmentId} readOnly={readOnly} />;
}
