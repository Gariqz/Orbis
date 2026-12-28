import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type RepoMapAffectedFileSchema,
  type RepoMapImpactRadiusResult,
  type RepoMapSuggestedTestFileReason,
  type RepoMapSuggestedTestFileSchema,
} from "@t3tools/contracts";
import { T, part, plural, useGT, Var } from "gt-react";
import {
  AlertCircleIcon,
  FileCodeIcon,
  FlaskConicalIcon,
  GitForkIcon,
  NetworkIcon,
} from "lucide-react";
import { useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { cn } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";

const MAX_IMPACT_RADIUS_SEED_FILES = 200;
const IMPACT_RADIUS_DEPTH = 2;

const repoMapImpactRadiusCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:repo-map:impact-radius",
  tag: WS_METHODS.repoMapImpactRadius,
});

export interface DiffImpactMapDrawerProps {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly cwd: string | null | undefined;
  readonly filePaths: ReadonlyArray<string>;
  readonly onSelectFile?: ((relPath: string) => void) | undefined;
}

function SuggestedTestReasonLabel({ reason }: { readonly reason: RepoMapSuggestedTestFileReason }) {
  switch (reason) {
    case "direct_dependent":
      return <T>Direct</T>;
    case "transitive_dependent":
      return <T>Transitive</T>;
    case "naming_match":
      return <T>Name match</T>;
  }
}

function ImpactFileRow({
  filePath,
  badge,
  detail,
  onSelect,
}: {
  readonly filePath: string;
  readonly badge?: React.ReactNode;
  readonly detail?: string | undefined;
  readonly onSelect?: (() => void) | undefined;
}) {
  const rowContent = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate font-mono text-2xs text-foreground">{filePath}</span>
      </div>
      {badge ? <span className="shrink-0">{badge}</span> : null}
    </>
  );

  if (!onSelect) {
    return (
      <div className="flex flex-col gap-0.5 rounded-md border border-border/50 bg-muted/20 px-2 py-1.5">
        <div className="flex items-center justify-between gap-2">{rowContent}</div>
        {detail ? <p className="truncate text-3xs text-muted-foreground">{detail}</p> : null}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-0.5 rounded-md border border-border/50 bg-muted/20 px-2 py-1.5 text-left transition-colors",
        "hover:border-border hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
    >
      <div className="flex w-full items-center justify-between gap-2">{rowContent}</div>
      {detail ? <p className="w-full truncate text-3xs text-muted-foreground">{detail}</p> : null}
    </button>
  );
}

export function DiffImpactMapDrawer({
  environmentId,
  cwd,
  filePaths,
  onSelectFile,
}: DiffImpactMapDrawerProps) {
  const gt = useGT();
  const canReadImpactMap = useAtomValue(
    repoMapImpactRadiusCommand.permissionAtom(environmentId ?? null),
  );
  const runImpactRadius = useAtomCommand(repoMapImpactRadiusCommand);

  const normalizedFilePaths = Array.from(
    new Set(filePaths.map((filePath) => filePath.trim()).filter((filePath) => filePath.length > 0)),
  ).slice(0, MAX_IMPACT_RADIUS_SEED_FILES);
  const trimmedCwd = cwd?.trim() ?? "";
  const isDisabled =
    !environmentId ||
    trimmedCwd.length === 0 ||
    normalizedFilePaths.length === 0 ||
    !canReadImpactMap;

  const requestKey =
    environmentId && trimmedCwd.length > 0
      ? `${environmentId}:${trimmedCwd}:${normalizedFilePaths.join("\0")}`
      : null;

  const [open, setOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loadedState, setLoadedState] = useState<{
    readonly key: string;
    readonly result: RepoMapImpactRadiusResult;
  } | null>(null);

  const currentResult =
    loadedState !== null && loadedState.key === requestKey ? loadedState.result : null;

  const fetchImpactRadius = async () => {
    if (isDisabled || !environmentId || requestKey === null || isLoading) return;
    setIsLoading(true);
    setErrorMessage(null);
    let commandResult: Awaited<ReturnType<typeof runImpactRadius>>;
    try {
      commandResult = await runImpactRadius({
        environmentId,
        input: {
          workspaceRoot: trimmedCwd,
          changedFiles: normalizedFilePaths,
          maxDepth: IMPACT_RADIUS_DEPTH,
        },
      });
    } catch (error) {
      setIsLoading(false);
      setErrorMessage(
        error instanceof Error ? error.message : gt`Could not compute impact radius.`,
      );
      return;
    }
    setIsLoading(false);
    if (commandResult._tag === "Success") {
      setLoadedState({ key: requestKey, result: commandResult.value });
    } else if (!isAtomCommandInterrupted(commandResult)) {
      const error = squashAtomCommandFailure(commandResult);
      setErrorMessage(
        error instanceof Error ? error.message : gt`Could not compute impact radius.`,
      );
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen && !isDisabled && currentResult === null && !isLoading) {
      void fetchImpactRadius();
    }
  };

  const selectRelPath = (relPath: string) => {
    if (!onSelectFile) return;
    onSelectFile(relPath);
    setOpen(false);
  };

  const formatAffectedDetail = (file: RepoMapAffectedFileSchema): string | undefined => {
    const parts: string[] = [];
    if (file.via.trim().length > 0) {
      parts.push(gt`via ${{ via: file.via }}`);
    }
    if (file.matchedSymbols.length > 0) {
      parts.push(file.matchedSymbols.slice(0, 3).join(", "));
    } else if (file.edgeKinds.length > 0) {
      parts.push(file.edgeKinds.join(", "));
    }
    return parts.length > 0 ? parts.join(" · ") : undefined;
  };

  const seedFiles = currentResult?.seedFiles ?? [];
  const affectedFiles = currentResult?.affectedFiles ?? [];
  const suggestedTestFiles = currentResult?.suggestedTestFiles ?? [];
  const isEmptyResult =
    currentResult !== null &&
    seedFiles.length === 0 &&
    affectedFiles.length === 0 &&
    suggestedTestFiles.length === 0;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={isDisabled}
            aria-label={gt`Inspect diff impact map`}
          />
        }
      >
        <NetworkIcon className="size-3.5 text-muted-foreground" aria-hidden />
        <span>
          <T>Impact Map</T>
        </span>
        {currentResult && currentResult.totalAffected > 0 ? (
          <Badge size="sm" variant="info">
            {currentResult.totalAffected}
          </Badge>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" padding="compact">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <NetworkIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <PopoverTitle>
              <T>Impact Map</T>
            </PopoverTitle>
            {currentResult?.truncated ? (
              <Badge size="sm" variant="warning">
                <T>Truncated</T>
              </Badge>
            ) : null}
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={isDisabled || isLoading}
            aria-label={gt`Refresh impact map`}
            onClick={() => {
              void fetchImpactRadius();
            }}
          >
            <RefreshIcon size="sm" refreshing={isLoading} />
          </Button>
        </div>

        <div className="max-h-96 space-y-3 overflow-y-auto pt-2.5 text-xs">
          {isLoading && currentResult === null ? (
            <div className="flex items-center gap-2 py-6 text-muted-foreground">
              <Spinner className="size-3.5" aria-hidden />
              <span>
                <T>Tracing callers, dependents, and related tests…</T>
              </span>
            </div>
          ) : errorMessage !== null ? (
            <div className="space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5">
              <div className="flex items-start gap-2 text-destructive-foreground">
                <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <p className="min-w-0 wrap-break-word text-2xs">{errorMessage}</p>
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isDisabled || isLoading}
                onClick={() => {
                  void fetchImpactRadius();
                }}
              >
                <T>Retry</T>
              </Button>
            </div>
          ) : currentResult === null ? (
            <p className="py-4 text-center text-2xs text-muted-foreground">
              <T>Open to inspect files impacted within 2 hops.</T>
            </p>
          ) : isEmptyResult ? (
            <p className="py-4 text-center text-2xs text-muted-foreground">
              <T>No impacted files found within 2 hops.</T>
            </p>
          ) : (
            <>
              <section className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <FileCodeIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    <span>
                      <T>Direct edits</T>
                    </span>
                  </div>
                  <Badge size="sm" variant="secondary">
                    {seedFiles.length}
                  </Badge>
                </div>
                {seedFiles.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>No direct edits indexed.</T>
                  </p>
                ) : (
                  <div className="space-y-1">
                    {seedFiles.map((filePath) => (
                      <ImpactFileRow
                        key={`seed:${filePath}`}
                        filePath={filePath}
                        onSelect={onSelectFile ? () => selectRelPath(filePath) : undefined}
                      />
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <GitForkIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    <span>
                      <T>Callers &amp; dependents</T>
                    </span>
                  </div>
                  <Badge size="sm" variant={affectedFiles.length > 0 ? "info" : "secondary"}>
                    {affectedFiles.length}
                  </Badge>
                </div>
                {affectedFiles.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>No callers or dependents found within 2 hops.</T>
                  </p>
                ) : (
                  <div className="space-y-1">
                    {affectedFiles.map((file) => (
                      <ImpactFileRow
                        key={`affected:${file.filePath}`}
                        filePath={file.filePath}
                        detail={formatAffectedDetail(file)}
                        badge={
                          <Badge size="sm" variant="outline">
                            {gt`${plural(
                              { count: file.distance },
                              {
                                one: part`${{ count: file.distance }} hop`,
                                other: part`${{ count: file.distance }} hops`,
                              },
                            )}`}
                          </Badge>
                        }
                        onSelect={onSelectFile ? () => selectRelPath(file.filePath) : undefined}
                      />
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <FlaskConicalIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    <span>
                      <T>Related tests</T>
                    </span>
                  </div>
                  <Badge
                    size="sm"
                    variant={suggestedTestFiles.length > 0 ? "success" : "secondary"}
                  >
                    {suggestedTestFiles.length}
                  </Badge>
                </div>
                {suggestedTestFiles.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>No related tests suggested.</T>
                  </p>
                ) : (
                  <div className="space-y-1">
                    {suggestedTestFiles.map((testFile: RepoMapSuggestedTestFileSchema) => (
                      <ImpactFileRow
                        key={`test:${testFile.filePath}`}
                        filePath={testFile.filePath}
                        badge={
                          <Badge size="sm" variant="secondary">
                            <SuggestedTestReasonLabel reason={testFile.reason} />
                          </Badge>
                        }
                        onSelect={onSelectFile ? () => selectRelPath(testFile.filePath) : undefined}
                      />
                    ))}
                  </div>
                )}
              </section>

              {currentResult.totalAffected > affectedFiles.length ? (
                <p className="text-3xs text-muted-foreground">
                  <T>
                    Showing <Var>{affectedFiles.length}</Var> of{" "}
                    <Var>{currentResult.totalAffected}</Var> impacted files.
                  </T>
                </p>
              ) : null}
            </>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
