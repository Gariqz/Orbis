import { msg } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { stripCostBudgetErrorCode } from "@t3tools/shared/costBudgets";

import { m, type MessageResolver } from "../../i18n/messages";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function costBudgetBlockedBannerItem(
  props: {
    readonly message: string;
    readonly retrying?: boolean | undefined;
    readonly onOverrideSend: () => void;
    readonly onOpenUsage: () => void;
    readonly onDismiss: () => void;
  },
  resolve: MessageResolver = m,
): ComposerBannerStackItem {
  return {
    id: "cost-budget-blocked",
    variant: "error",
    group: "attention",
    icon: <ShieldAlertIcon />,
    title: resolve(msg("Monthly hard cost budget reached")),
    description: stripCostBudgetErrorCode(props.message),
    actions: (
      <>
        <Button
          size="xs"
          variant="outline"
          disabled={props.retrying}
          onClick={props.onOverrideSend}
        >
          {resolve(msg("Send once (override)"))}
        </Button>
        <Button size="xs" variant="ghost" onClick={props.onOpenUsage}>
          {resolve(msg("Open Usage"))}
        </Button>
      </>
    ),
    dismissLabel: resolve(msg("Dismiss cost budget notice")),
    onDismiss: props.onDismiss,
  };
}
