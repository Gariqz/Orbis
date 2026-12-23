import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationPlatform,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { FolderPlusIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";

import { useOpenLocalWorkspace } from "../../hooks/useOpenLocalWorkspace";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  isPointInsideRect,
  type NativeDragDropDetail,
  resolveNativeDropDirectories,
  resolveNativeDropFiles,
} from "../../lib/nativeDragDrop";
import { randomUUID } from "../../lib/utils";
import { resolveDroppedFolderPath } from "../chat/folderDrop";
import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { setFileDragActive } from "../Sidebar.logic";
import { toastManager } from "../ui/toast";
import { stackedThreadToast } from "../ui/toastHelpers";

const isActivationPlatform = Schema.is(DesktopAppActivationPlatform);

function isFileDrag(event: DragEvent) {
  return event.dataTransfer.types.includes("Files");
}

/**
 * Folders dropped from the OS file manager open as projects, like `t3 <dir>`.
 * Thread rows take file drops for themselves by calling preventDefault first;
 * this zone then stays hidden and only picks up folders from the drop.
 * Browsers expose no absolute paths, so only the desktop app can add them.
 */
export function SidebarFolderDrop(props: { children: ReactNode }) {
  const gt = useGT();
  const [isActive, setIsActive] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nativeDragHasFoldersRef = useRef(false);
  const openLocalWorkspace = useOpenLocalWorkspace();
  const bridge = window.desktopBridge;
  const setActive = (active: boolean) => setFileDragActive(setIsActive, active);

  const showFilesOnlyToast = () => {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: gt`Only folders can be added as projects`,
        description: gt`Drop files on a thread to attach them.`,
      }),
    );
  };

  const addFolderEntries = async (
    entries: ReadonlyArray<{ readonly name: string; readonly workspaceRoot: string | null }>,
  ) => {
    if (bridge === undefined) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt`Dropping folders needs the desktop app`,
          description: gt`Browsers do not share folder paths. Use Add project to choose a folder.`,
        }),
      );
      return;
    }
    const platform = bridge.getClientPlatform();
    if (!openLocalWorkspace.ready || !isActivationPlatform(platform)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`This computer's server is not connected yet`,
          description: gt`Try again when it connects.`,
        }),
      );
      return;
    }
    // One at a time, so the last folder is the one left open.
    for (const entry of entries) {
      const response =
        entry.workspaceRoot === null
          ? null
          : await openLocalWorkspace.open({
              version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
              requestId: randomUUID(),
              type: "open-workspace",
              workspaceRoot: entry.workspaceRoot,
              platform,
            });
      if (response?.ok) continue;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not add "${{ name: entry.name }}"`,
          description: response?.message ?? gt`Orbis could not read the folder's path.`,
        }),
      );
    }
  };

  const addFolders = async (folders: File[]) => {
    await addFolderEntries(
      folders.map((folder) => ({
        name: folder.name,
        workspaceRoot: resolveDroppedFolderPath(folder, bridge?.getPathForFile),
      })),
    );
  };

  const isInsideContainer = (x: unknown, y: unknown) => {
    const container = containerRef.current;
    if (!isPointInsideRect(x, y, container?.getBoundingClientRect())) {
      return false;
    }
    if (typeof document !== "undefined" && typeof x === "number" && typeof y === "number") {
      const hit = document.elementFromPoint(x, y);
      if (
        hit !== null &&
        (!container?.contains(hit) ||
          hit.closest("[data-chat-workspace-drop-target], [data-file-browser-panel]") !== null)
      ) {
        return false;
      }
    }
    return true;
  };

  const handleNativeDragDrop = useStableCallback((event: Event) => {
    const detail = (event as CustomEvent<NativeDragDropDetail>).detail;
    if (!detail || typeof detail !== "object") return;
    const directories = resolveNativeDropDirectories(detail);
    const files = resolveNativeDropFiles(detail);
    switch (detail.kind) {
      case "enter": {
        nativeDragHasFoldersRef.current = directories.length > 0;
        setActive(nativeDragHasFoldersRef.current && isInsideContainer(detail.x, detail.y));
        break;
      }
      case "over": {
        setActive(nativeDragHasFoldersRef.current && isInsideContainer(detail.x, detail.y));
        break;
      }
      case "leave": {
        nativeDragHasFoldersRef.current = false;
        setActive(false);
        break;
      }
      case "drop": {
        nativeDragHasFoldersRef.current = false;
        setActive(false);
        if (!isInsideContainer(detail.x, detail.y)) break;
        if (directories.length > 0) {
          void addFolderEntries(
            directories.map((dir) => ({
              name: dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir,
              workspaceRoot: dir,
            })),
          );
        } else if (files.length > 0) {
          showFilesOnlyToast();
        }
        break;
      }
    }
  });

  const hasDesktopBridge = bridge !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native Tauri window drag-drop events forwarded by tauriBridge.js
  useEffect(() => {
    if (!hasDesktopBridge) return;
    window.addEventListener("orbis:native-drag-drop", handleNativeDragDrop);
    return () => {
      window.removeEventListener("orbis:native-drag-drop", handleNativeDragDrop);
    };
  }, [hasDesktopBridge, handleNativeDragDrop]);

  const onDragOver = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    if (event.defaultPrevented) {
      setActive(false);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setActive(true);
  };

  return (
    <div
      ref={containerRef}
      data-sidebar-folder-drop="true"
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!isFileDrag(event)) return;
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setActive(false);
      }}
      onDrop={(event) => {
        if (!isFileDrag(event)) return;
        const claimedByRow = event.defaultPrevented;
        event.preventDefault();
        setActive(false);
        const { files, folders } = splitTransferredFiles(event.dataTransfer);
        if (folders.length > 0) void addFolders(folders);
        if (files.length > 0 && !claimedByRow) {
          showFilesOnlyToast();
        }
      }}
    >
      {props.children}
      {isActive ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-1.5 z-30 flex flex-col items-center justify-center gap-2 rounded-lg px-4 text-center bg-sidebar/90 text-sm text-sidebar-foreground ring-1 ring-inset ring-primary/70"
        >
          <FolderPlusIcon className="size-5 text-sidebar-muted-foreground" />
          {bridge === undefined
            ? gt`Dropping folders needs the desktop app`
            : gt`Drop folders to add projects`}
        </div>
      ) : null}
    </div>
  );
}
