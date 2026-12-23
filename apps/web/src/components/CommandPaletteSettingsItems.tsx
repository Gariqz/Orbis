import { useLocation, useNavigate } from "@tanstack/react-router";
import { mFallback, useGT, useMessages } from "gt-react";
import { CompassIcon, SettingsIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";
import {
  settingsForThisPlatform,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
} from "./settings/settingsSearch";
import { useAvailableSettingsSearchItems } from "./settings/useAvailableSettingsSearchItems";

const NO_SETTINGS_ITEMS: ReadonlyArray<CommandPaletteActionItem> = [];

/**
 * Every setting as a palette row, so settings get the palette's word starts and typo
 * tolerance. Its own hook so the compiler keeps the rows across keystrokes. Only a search
 * lists settings, so opening the palette does not translate them.
 */
export function useCommandPaletteSettingsItems(
  searching: boolean,
): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const availableSettingsSearchItems = useAvailableSettingsSearchItems();
  if (!searching) return NO_SETTINGS_ITEMS;
  const guidedSetupItem: CommandPaletteActionItem = {
    kind: "action",
    value: "setting:rerun-guided-setup",
    searchTerms: [
      gt`Re-run guided setup`,
      "Re-run guided setup",
      gt`onboarding`,
      "onboarding",
      gt`setup wizard`,
      "setup wizard",
      gt`welcome`,
      "welcome",
    ],
    title: gt`Re-run guided setup`,
    description: gt`Preferences · AI & Projects · Voice · Phone`,
    icon: <CompassIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/welcome" });
    },
  };
  return [
    guidedSetupItem,
    ...settingsForThisPlatform(availableSettingsSearchItems).map((item) => ({
      kind: "action" as const,
      value: `setting:${item.id}`,
      // Matches the English and the displayed language, like the settings search.
      searchTerms: [
        item.title,
        SETTINGS_SECTION_LABELS[item.to],
        SETTINGS_NAV_LABELS[item.to],
        ...(item.searchTerms ?? []),
      ].flatMap((term) => [messages(term), mFallback(term)]),
      title: messages(item.title),
      description: gt`Settings · ${{ section: messages(SETTINGS_SECTION_LABELS[item.to]) }}`,
      ...(item.secondary ? { secondary: true } : {}),
      icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: item.to,
          hash: item.targetId ?? item.id,
          replace: pathname === item.to,
          hashScrollIntoView: false,
        });
      },
    })),
  ];
}
