import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { COST_BUDGET_EXCEEDED_CODE } from "@t3tools/shared/costBudgets";
import { describe, expect, it, vi } from "vite-plus/test";

import { costBudgetBlockedBannerItem } from "./CostBudgetBlockedBanner";

interface ActionButtonProps {
  readonly children?: ReactNode;
  readonly disabled?: boolean | undefined;
  readonly variant?: string | undefined;
  readonly size?: string | undefined;
  readonly onClick?: () => void;
}

function collectActionButtons(actions: ReactNode): Array<ReactElement<ActionButtonProps>> {
  if (!isValidElement<{ readonly children?: ReactNode }>(actions)) {
    return [];
  }
  return Children.toArray(actions.props.children).filter(
    (child): child is ReactElement<ActionButtonProps> => isValidElement<ActionButtonProps>(child),
  );
}

describe("costBudgetBlockedBannerItem", () => {
  it("builds an attention error banner with stripped description and action handlers", () => {
    const onOverrideSend = vi.fn();
    const onOpenUsage = vi.fn();
    const onDismiss = vi.fn();

    const item = costBudgetBlockedBannerItem({
      message: `Monthly hard cost budget exceeded ($125.00 / $100.00). Raise or disable the cap in Usage -> Cost budget, or retry with override. [${COST_BUDGET_EXCEEDED_CODE}]`,
      onOverrideSend,
      onOpenUsage,
      onDismiss,
    });

    expect(item.id).toBe("cost-budget-blocked");
    expect(item.variant).toBe("error");
    expect(item.group).toBe("attention");
    expect(item.title).toBe("Monthly hard cost budget reached");
    expect(item.description).toBe(
      "Monthly hard cost budget exceeded ($125.00 / $100.00). Raise or disable the cap in Usage -> Cost budget, or retry with override.",
    );
    expect(item.dismissLabel).toBe("Dismiss cost budget notice");

    const buttons = collectActionButtons(item.actions);
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.props.children).toBe("Send once (override)");
    expect(buttons[0]?.props.variant).toBe("outline");
    expect(buttons[0]?.props.size).toBe("xs");
    expect(buttons[0]?.props.disabled).toBeUndefined();
    expect(buttons[1]?.props.children).toBe("Open Usage");
    expect(buttons[1]?.props.variant).toBe("ghost");
    expect(buttons[1]?.props.size).toBe("xs");

    buttons[0]?.props.onClick?.();
    buttons[1]?.props.onClick?.();
    item.onDismiss?.();

    expect(onOverrideSend).toHaveBeenCalledTimes(1);
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("disables the override action while retrying", () => {
    const item = costBudgetBlockedBannerItem({
      message: `Budget exceeded [${COST_BUDGET_EXCEEDED_CODE}]`,
      retrying: true,
      onOverrideSend: vi.fn(),
      onOpenUsage: vi.fn(),
      onDismiss: vi.fn(),
    });

    const buttons = collectActionButtons(item.actions);
    expect(buttons[0]?.props.disabled).toBe(true);
    expect(item.description).toBe("Budget exceeded");
  });
});
