import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { SidebarFolderDrop } from "./SidebarFolderDrop";

const mocks = vi.hoisted(() => ({
  open: vi.fn<() => Promise<{ ok: boolean; message?: string }>>(),
}));

vi.mock("../../hooks/useOpenLocalWorkspace", () => ({
  useOpenLocalWorkspace: () => ({
    ready: true,
    open: mocks.open,
  }),
}));

function dispatchNativeDragDrop(detail: {
  kind: "enter" | "over" | "drop" | "leave";
  directories?: ReadonlyArray<string>;
  files?: ReadonlyArray<string>;
  x?: number;
  y?: number;
}) {
  window.dispatchEvent(new CustomEvent("orbis:native-drag-drop", { detail }));
}

describe("SidebarFolderDrop", () => {
  it("handles native drag-drop bounds, folder activation, and file-only feedback", async () => {
    mocks.open.mockReset().mockResolvedValue({ ok: true });
    using _bridge = stubGlobal("desktopBridge", {
      getClientPlatform: () => "darwin",
      getPathForFile: () => "",
    });
    using toast = vi.spyOn(toastManager, "add");

    await using screen = await render(
      <div style={{ width: 240, height: 400, display: "flex", flexDirection: "column" }}>
        <SidebarFolderDrop>
          <div style={{ width: 240, height: 400 }}>Sidebar body</div>
        </SidebarFolderDrop>
      </div>,
    );

    const rect = screen.container.firstElementChild!.getBoundingClientRect();
    const insideX = rect.left + rect.width / 2;
    const insideY = rect.top + rect.height / 2;

    await act(() => {
      dispatchNativeDragDrop({
        kind: "enter",
        directories: ["/workspace/alpha"],
        files: [],
        x: insideX,
        y: insideY,
      });
    });
    await expect.element(page.getByText("Drop folders to add projects")).toBeVisible();

    await act(() => {
      dispatchNativeDragDrop({
        kind: "drop",
        directories: ["/workspace/alpha"],
        files: [],
        x: rect.right + 100,
        y: rect.bottom + 100,
      });
    });
    expect(mocks.open).not.toHaveBeenCalled();
    await expect.element(page.getByText("Drop folders to add projects")).not.toBeInTheDocument();

    await act(() => {
      dispatchNativeDragDrop({
        kind: "enter",
        directories: ["/workspace/alpha"],
        files: [],
        x: insideX,
        y: insideY,
      });
    });
    await act(() => {
      dispatchNativeDragDrop({
        kind: "drop",
        directories: ["/workspace/alpha"],
        files: [],
        x: insideX,
        y: insideY,
      });
    });
    await expect.poll(() => mocks.open.mock.calls.length).toBe(1);
    expect(mocks.open).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "open-workspace",
        workspaceRoot: "/workspace/alpha",
        platform: "darwin",
      }),
    );

    await act(() => {
      dispatchNativeDragDrop({
        kind: "drop",
        directories: [],
        files: ["/workspace/alpha/README.md"],
        x: insideX,
        y: insideY,
      });
    });
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "info",
        title: "Only folders can be added as projects",
      }),
    );
    expect(mocks.open).toHaveBeenCalledOnce();
  });
});
