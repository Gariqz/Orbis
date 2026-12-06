import { Bug } from "lucide-react";
import { part, plural, T, useGT } from "gt-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

export interface CapturePreviewErrorsButtonProps {
  readonly errorCount: number;
  readonly disabled?: boolean | undefined;
  readonly onCaptureErrors: () => void;
}

export function CapturePreviewErrorsButton({
  errorCount,
  disabled,
  onCaptureErrors,
}: CapturePreviewErrorsButtonProps) {
  const gt = useGT();
  const hasErrors = errorCount > 0;
  const badgeLabel = errorCount > 99 ? "99+" : String(errorCount);
  const label = hasErrors
    ? gt`Fix ${plural(
        { count: errorCount },
        {
          one: part`${{ count: errorCount }} preview error`,
          other: part`${{ count: errorCount }} preview errors`,
        },
      )}`
    : gt`Send preview errors to chat`;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost"
          size={hasErrors ? "xs" : "icon-xs"}
          onClick={onCaptureErrors}
          disabled={disabled}
          aria-label={label}
          data-error-count={errorCount}
          type="button"
        />
      }
      label={hasErrors ? label : <T>Send preview errors to chat</T>}
    >
      <Bug className={hasErrors ? "text-destructive" : undefined} />
      {hasErrors ? (
        <Badge variant="error" size="sm">
          {badgeLabel}
        </Badge>
      ) : null}
    </SharedTooltipTrigger>
  );
}
