import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type AdvertisedEndpoint,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { MOBILE_APP_URL } from "~/branding";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m as resolveMessage, type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { authEnvironment } from "~/state/auth";
import { desktopNetworkAccessStateAtom } from "~/state/desktopNetworkAccess";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { AndroidIcon } from "../Icons";
import {
  isQrShareableEndpoint,
  isTailscaleHttpsEndpoint,
  resolveAdvertisedEndpointPairingUrl,
  resolveCurrentOriginPairingUrl,
} from "../settings/ConnectionsSettings.logic";
import { resolveDesktopPairingUrl, resolveHostedPairingUrl } from "../settings/pairingUrls";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { QRCodeSvg } from "../ui/qr-code";

type PhoneSetupTab = "instant" | "apk";

interface ResolvedQrTarget {
  readonly url: string;
  readonly label: string;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function pickPreferredPairingUrl(
  input: {
    readonly credential: string;
    readonly advertisedEndpoints: ReadonlyArray<AdvertisedEndpoint>;
    readonly serverExposureEndpointUrl: string | null | undefined;
    readonly serverConfig: ServerConfig | null;
  },
  resolve: MessageResolver,
): ResolvedQrTarget | null {
  const { credential, advertisedEndpoints, serverExposureEndpointUrl, serverConfig } = input;

  const shareableAdvertised = advertisedEndpoints.filter(isQrShareableEndpoint);
  const prioritizedAdvertised = [...shareableAdvertised].toSorted((left, right) => {
    const leftTailscale = isTailscaleHttpsEndpoint(left) || isHttpsUrl(left.httpBaseUrl) ? 0 : 1;
    const rightTailscale = isTailscaleHttpsEndpoint(right) || isHttpsUrl(right.httpBaseUrl) ? 0 : 1;
    if (leftTailscale !== rightTailscale) return leftTailscale - rightTailscale;
    if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
    return 0;
  });

  if (prioritizedAdvertised[0]) {
    const chosen = prioritizedAdvertised[0];
    return {
      url: resolveAdvertisedEndpointPairingUrl(chosen, credential),
      label: chosen.label,
    };
  }

  if (serverExposureEndpointUrl) {
    const url =
      resolveHostedPairingUrl(serverExposureEndpointUrl, credential) ??
      resolveDesktopPairingUrl(serverExposureEndpointUrl, credential);
    return {
      url,
      label: isHttpsUrl(serverExposureEndpointUrl)
        ? resolve(msg("HTTPS"))
        : resolve(msg("Network")),
    };
  }

  const directEndpoints = [...(serverConfig?.directEndpoints ?? [])].toSorted((left, right) => {
    const leftScore = left.kind === "tailnet" || isHttpsUrl(left.httpBaseUrl) ? 0 : 1;
    const rightScore = right.kind === "tailnet" || isHttpsUrl(right.httpBaseUrl) ? 0 : 1;
    return leftScore - rightScore;
  });

  if (directEndpoints[0]) {
    const chosen = directEndpoints[0];
    const url =
      resolveHostedPairingUrl(chosen.httpBaseUrl, credential) ??
      resolveDesktopPairingUrl(chosen.httpBaseUrl, credential);
    return {
      url,
      label: chosen.kind === "tailnet" ? resolve(msg("Tailscale")) : resolve(msg("Local network")),
    };
  }

  const currentOriginUrl = resolveCurrentOriginPairingUrl(credential);
  if (currentOriginUrl) {
    return {
      url: currentOriginUrl,
      label: isHttpsUrl(currentOriginUrl) ? resolve(msg("HTTPS")) : resolve(msg("Current URL")),
    };
  }

  return null;
}

export function WelcomeStepPhone({
  environmentId,
  serverConfig,
  showCloudPhoneConnect,
  cloudPhoneNode,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverConfig: ServerConfig | null;
  readonly showCloudPhoneConnect: boolean;
  readonly cloudPhoneNode?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [tab, setTab] = useState<PhoneSetupTab>("instant");
  const instantTabId = useId();
  const apkTabId = useId();
  const instantPanelId = useId();
  const apkPanelId = useId();
  const instantTabRef = useRef<HTMLButtonElement>(null);
  const apkTabRef = useRef<HTMLButtonElement>(null);

  const hasDesktopAccessBridge =
    typeof window !== "undefined" &&
    typeof window.desktopBridge?.getAdvertisedEndpoints === "function" &&
    typeof window.desktopBridge?.getServerExposureState === "function";

  const desktopNetworkAccess = useEnvironmentQuery(
    hasDesktopAccessBridge ? desktopNetworkAccessStateAtom : null,
    messages,
  );
  const advertisedEndpoints = desktopNetworkAccess.data?.advertisedEndpoints ?? [];
  const serverExposureEndpointUrl = desktopNetworkAccess.data?.serverExposureState?.endpointUrl;

  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });

  const [credential, setCredential] = useState<string | null>(null);
  const [minting, setMinting] = useState(false);
  const [mintError, setMintError] = useState("");
  const autoMintedRef = useRef(false);

  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const resolvedQr = credential
    ? pickPreferredPairingUrl(
        {
          credential,
          advertisedEndpoints,
          serverExposureEndpointUrl,
          serverConfig,
        },
        messages,
      )
    : null;

  const hasPotentialEndpoint =
    advertisedEndpoints.some(isQrShareableEndpoint) ||
    Boolean(serverExposureEndpointUrl) ||
    (serverConfig?.directEndpoints?.length ?? 0) > 0 ||
    (typeof window !== "undefined" && resolveCurrentOriginPairingUrl("probe") !== null);

  const generateQrCode = useStableCallback(async () => {
    if (minting) return;
    if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) {
      setMintError(gt`This connection cannot create phone pairing links.`);
      return;
    }
    const scopes = AuthStandardClientScopes.filter((scope) =>
      readEnvironmentScope(environmentId, scope),
    );
    if (scopes.length === 0) {
      setMintError(gt`This connection lacks permissions for phone pairing.`);
      return;
    }

    setMinting(true);
    setMintError("");
    const result = await createPairingCredential({
      environmentId,
      input: { label: gt`Phone`, scopes },
    });
    if (result._tag === "Success") {
      setCredential(result.value.credential);
    } else if (!isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setMintError(
        cause instanceof Error
          ? (thrownErrorMessage(cause, resolveMessage) ?? cause.message)
          : gt`Could not generate pairing QR code.`,
      );
    }
    setMinting(false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-mints one pairing QR code when Step 4 mounts with a shareable endpoint
  useEffect(() => {
    if (autoMintedRef.current || !canWriteAccess || !hasPotentialEndpoint) return;
    autoMintedRef.current = true;
    void generateQrCode();
  }, [canWriteAccess, generateQrCode, hasPotentialEndpoint]);

  const selectTab = (next: PhoneSetupTab, moveFocus = false) => {
    setTab(next);
    if (moveFocus) {
      const ref = next === "instant" ? instantTabRef : apkTabRef;
      ref.current?.focus();
    }
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowRight": {
        event.preventDefault();
        selectTab(tab === "instant" ? "apk" : "instant", true);
        break;
      }
      case "Home": {
        event.preventDefault();
        selectTab("instant", true);
        break;
      }
      case "End": {
        event.preventDefault();
        selectTab("apk", true);
        break;
      }
    }
  };

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label={gt`Phone setup options`}
        className="inline-flex w-full flex-wrap items-center gap-1 rounded-xl bg-muted/50 p-1 sm:w-auto"
      >
        <button
          ref={instantTabRef}
          id={instantTabId}
          type="button"
          role="tab"
          aria-selected={tab === "instant"}
          aria-controls={instantPanelId}
          tabIndex={tab === "instant" ? 0 : -1}
          onClick={() => selectTab("instant")}
          onKeyDown={handleTabKeyDown}
          className={cn(
            "inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:flex-initial",
            tab === "instant"
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <SmartphoneIcon className="size-3.5" aria-hidden />
          <T>Instant Phone App (iPhone &amp; Android, 10s)</T>
        </button>
        <button
          ref={apkTabRef}
          id={apkTabId}
          type="button"
          role="tab"
          aria-selected={tab === "apk"}
          aria-controls={apkPanelId}
          tabIndex={tab === "apk" ? 0 : -1}
          onClick={() => selectTab("apk")}
          onKeyDown={handleTabKeyDown}
          className={cn(
            "inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:flex-initial",
            tab === "apk"
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <AndroidIcon className="size-3.5" aria-hidden />
          <T>Android APK &amp; Mobile App</T>
        </button>
      </div>

      <div
        role="tabpanel"
        id={instantPanelId}
        aria-labelledby={instantTabId}
        hidden={tab !== "instant"}
        className="rounded-xl border border-border/60 bg-card/40 p-5"
      >
        {resolvedQr ? (
          <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
            <div className="shrink-0 rounded-xl bg-white p-3 shadow-xs">
              <QRCodeSvg
                value={resolvedQr.url}
                size={160}
                level="M"
                marginSize={1}
                title={gt`Scan to pair Orbis on your phone`}
              />
            </div>
            <div className="min-w-0 flex-1 space-y-3 text-center sm:text-left">
              <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                <h2 className="text-sm font-medium text-foreground">
                  <T>Pair instantly with one scan</T>
                </h2>
                <Badge variant="secondary" size="sm">
                  <Var>{resolvedQr.label}</Var>
                </Badge>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                <T>Scan with your phone camera, then tap Share → Add to Home Screen.</T>
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(resolvedQr.url)}
                >
                  {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                  {isCopied ? <T>Copied</T> : <T>Copy link</T>}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-muted"
                  disabled={minting}
                  onClick={() => void generateQrCode()}
                >
                  <RefreshCwIcon aria-hidden />
                  <T>New QR code</T>
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-medium text-foreground">
                  <T>Open Orbis on your phone browser</T>
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  {hasPotentialEndpoint ? (
                    <T>Generate a one-time QR code to open and sign in automatically.</T>
                  ) : (
                    <T>
                      Turn on Tailscale HTTPS or Network access in Sharing &amp; access so your
                      phone can reach this computer over QR.
                    </T>
                  )}
                </p>
                {mintError ? <p className="mt-1 text-xs text-destructive">{mintError}</p> : null}
              </div>
              {hasPotentialEndpoint ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={minting || !canWriteAccess}
                  onClick={() => void generateQrCode()}
                >
                  <QrCodeIcon aria-hidden />
                  {minting ? <T>Generating…</T> : <T>Generate QR Code</T>}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  render={<Link to="/settings/access" />}
                >
                  <T>Open Sharing &amp; access</T>
                </Button>
              )}
            </div>

            {showCloudPhoneConnect && cloudPhoneNode ? (
              <div className="border-t border-border/50 pt-3">{cloudPhoneNode}</div>
            ) : null}
          </div>
        )}
      </div>

      <div
        role="tabpanel"
        id={apkPanelId}
        aria-labelledby={apkTabId}
        hidden={tab !== "apk"}
        className="rounded-xl border border-border/60 bg-card/40 p-5"
      >
        <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
          <div className="shrink-0 rounded-xl bg-white p-3 shadow-xs">
            <QRCodeSvg
              value={MOBILE_APP_URL}
              size={156}
              level="M"
              marginSize={1}
              title={gt`Orbis Android APK download`}
            />
          </div>
          <div className="min-w-0 flex-1 space-y-3 text-center sm:text-left">
            <h2 className="text-sm font-medium text-foreground">
              <T>Android APK &amp; Mobile App</T>
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              <T>
                Scan on Android to download the latest APK directly from GitHub Releases. On iPhone
                or iPad, use the Instant Phone App tab instead (no App Store needed).
              </T>
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              <Button
                size="sm"
                variant="outline"
                render={<a href={MOBILE_APP_URL} target="_blank" rel="noreferrer noopener" />}
              >
                <ExternalLinkIcon aria-hidden />
                <T>Download Android APK</T>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
