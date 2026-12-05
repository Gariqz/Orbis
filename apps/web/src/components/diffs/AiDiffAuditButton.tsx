import { T, useGT } from "gt-react";
import { ChevronDownIcon, FileSearchIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { buildAiDiffAuditPrompt, type AiDiffAuditFocus } from "./aiDiffAudit.logic";

export interface AiDiffAuditButtonProps {
  readonly files: ReadonlyArray<string>;
  readonly additions?: number;
  readonly deletions?: number;
  readonly commitSha?: string | null;
  readonly disabled?: boolean;
  readonly onTriggerAudit: (prompt: string) => void;
}

export function AiDiffAuditButton({
  files,
  additions,
  deletions,
  commitSha,
  disabled = false,
  onTriggerAudit,
}: AiDiffAuditButtonProps) {
  const gt = useGT();
  const isDisabled = disabled || files.length === 0;

  const triggerAudit = (focus: AiDiffAuditFocus) => {
    if (isDisabled) return;
    onTriggerAudit(
      buildAiDiffAuditPrompt({
        files,
        ...(additions !== undefined ? { additions } : {}),
        ...(deletions !== undefined ? { deletions } : {}),
        ...(commitSha !== undefined ? { commitSha } : {}),
        focus,
      }),
    );
  };

  return (
    <Menu>
      <MenuTrigger
        render={<Button size="xs" variant="ghost" disabled={isDisabled} />}
        aria-label={gt`Run AI diff audit`}
      >
        <ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden />
        <span>
          <T>AI Audit</T>
        </span>
        <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => triggerAudit("full")}>
          <ShieldCheckIcon aria-hidden />
          <span>
            <T>Full audit (Review + Security)</T>
          </span>
        </MenuItem>
        <MenuItem onClick={() => triggerAudit("security")}>
          <ShieldAlertIcon aria-hidden />
          <span>
            <T>Security audit</T>
          </span>
        </MenuItem>
        <MenuItem onClick={() => triggerAudit("review")}>
          <FileSearchIcon aria-hidden />
          <span>
            <T>Code review audit</T>
          </span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
