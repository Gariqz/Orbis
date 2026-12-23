import { msg, useGT, useMessages } from "gt-react";
import { QrCodeIcon } from "lucide-react";

import { MOBILE_APP_URL } from "../../branding";
import { AndroidIcon } from "../Icons";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function MobileAppSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const pwaUrl =
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:")
      ? window.location.origin
      : MOBILE_APP_URL;

  const targets = [
    {
      id: "pwa",
      label: msg("Instant QR PWA"),
      title: msg("Instant QR PWA"),
      hint: msg("Scan with your phone camera, then Add to Home Screen."),
      actionLabel: msg("Open Web App"),
      qrTitle: msg("Orbis PWA link"),
      url: pwaUrl,
      Icon: QrCodeIcon,
    },
    {
      id: "apk",
      label: msg("Android APK"),
      title: msg("Android APK"),
      hint: msg("Scan to download the latest Orbis Android APK from GitHub Releases."),
      actionLabel: msg("Open Releases"),
      qrTitle: msg("Orbis Android APK link"),
      url: MOBILE_APP_URL,
      Icon: AndroidIcon,
    },
  ] as const;

  return (
    <SettingsRow
      {...searchableSetting("mobile-app")}
      description={gt`Open Orbis as an instant QR PWA on any phone, or download the Android APK.`}
      control={
        <div className="flex flex-wrap items-center gap-2">
          {targets.map(({ id, label, title, hint, actionLabel, qrTitle, url, Icon }) => (
            <Popover key={id}>
              <PopoverTrigger render={<Button size="sm" variant="outline" />}>
                <Icon />
                {m(label)}
              </PopoverTrigger>
              <PopoverPopup align="end">
                <div className="flex flex-col items-center gap-3">
                  <PopoverTitle>{m(title)}</PopoverTitle>
                  <p className="max-w-56 text-center text-xs text-muted-foreground">{m(hint)}</p>
                  <div className="rounded-lg bg-white p-1.5">
                    <QRCodeSvg value={url} size={128} level="M" marginSize={1} title={m(qrTitle)} />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    render={<a href={url} target="_blank" rel="noreferrer noopener" />}
                  >
                    {m(actionLabel)}
                  </Button>
                </div>
              </PopoverPopup>
            </Popover>
          ))}
        </div>
      }
    />
  );
}
