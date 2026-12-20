import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { TauriPreviewBridge, TauriPreviewWindowEntry } from "~/previewStateStore";

const mocks = vi.hoisted(() => ({
  isTauri: true,
  serverBrowser: false,
  windows: [] as TauriPreviewWindowEntry[],
  diagnosticsByTabId: {} as Record<
    string,
    { readonly consoleErrors: string[]; readonly failedRequests: string[] }
  >,
  open: vi.fn(),
  navigate: vi.fn(),
  reload: vi.fn(),
  close: vi.fn(),
  list: vi.fn(),
  getDiagnostics: vi.fn(),
  clearDiagnostics: vi.fn(),
}));

vi.mock("~/env", async (original) => ({
  ...(await original<typeof import("~/env")>()),
  get isTauri() {
    return mocks.isTauri;
  },
}));

vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useEnvironmentSupportsServerBrowser: () => mocks.serverBrowser,
  readEnvironmentSupportsServerBrowser: () => mocks.serverBrowser,
}));

vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
}));

vi.mock("./PreviewView", () => ({
  PreviewView: () => <div data-testid="mock-preview-view">PreviewView</div>,
}));

import { PreviewPanel } from "./PreviewPanel";

function installTauriPreviewBridge() {
  mocks.windows = [];
  mocks.diagnosticsByTabId = {};
  mocks.open.mockReset().mockImplementation(async (tabId: string, url: string) => {
    const entry: TauriPreviewWindowEntry = { tabId, label: `preview-${tabId}`, url };
    mocks.windows = [...mocks.windows.filter((item) => item.tabId !== tabId), entry];
    return entry;
  });
  mocks.navigate.mockReset().mockImplementation(async (tabId: string, url: string) => {
    const entry: TauriPreviewWindowEntry = { tabId, label: `preview-${tabId}`, url };
    mocks.windows = [...mocks.windows.filter((item) => item.tabId !== tabId), entry];
    return entry;
  });
  mocks.reload.mockReset().mockResolvedValue(undefined);
  mocks.close.mockReset().mockImplementation(async (tabId: string) => {
    mocks.windows = mocks.windows.filter((item) => item.tabId !== tabId);
    return true;
  });
  mocks.list.mockReset().mockImplementation(async () => mocks.windows);
  mocks.getDiagnostics
    .mockReset()
    .mockImplementation(
      async (tabId: string) =>
        mocks.diagnosticsByTabId[tabId] ?? { consoleErrors: [], failedRequests: [] },
    );
  mocks.clearDiagnostics.mockReset().mockResolvedValue(undefined);

  const bridge: TauriPreviewBridge = {
    open: mocks.open,
    navigate: mocks.navigate,
    reload: mocks.reload,
    close: mocks.close,
    list: mocks.list,
    getDiagnostics: mocks.getDiagnostics,
    clearDiagnostics: mocks.clearDiagnostics,
  };
  (window as Window & { __ORBIS_TAURI_PREVIEW__?: TauriPreviewBridge }).__ORBIS_TAURI_PREVIEW__ =
    bridge;
}

describe("PreviewPanel Tauri native preview controller", () => {
  it("opens, reloads, closes windows and forwards captured preview errors", async () => {
    mocks.isTauri = true;
    mocks.serverBrowser = false;
    installTauriPreviewBridge();
    const onSendPrompt = vi.fn();

    await using screen = await render(
      <PreviewPanel
        mode="inline"
        threadRef={{
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("thread-1"),
        }}
        visible
        onSendPrompt={onSendPrompt}
      />,
    );

    const urlInput = screen.getByRole("textbox", { name: "Preview URL" });
    await userEvent.clear(urlInput);
    await userEvent.type(urlInput, "http://localhost:4173");
    await userEvent.click(screen.getByRole("button", { name: "Open Preview Window" }));

    await vi.waitFor(() => {
      expect(mocks.open).toHaveBeenCalledTimes(1);
    });
    const openedTabId = mocks.open.mock.calls[0]![0] as string;
    expect(mocks.open).toHaveBeenCalledWith(openedTabId, "http://localhost:4173/", null);
    await expect.element(screen.getByText("http://localhost:4173/")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Reload" }));
    await vi.waitFor(() => {
      expect(mocks.reload).toHaveBeenCalledWith(openedTabId);
    });

    mocks.diagnosticsByTabId[openedTabId] = {
      consoleErrors: ["Uncaught TypeError: boom"],
      failedRequests: ["500 GET http://localhost:4173/api/data"],
    };
    await userEvent.click(screen.getByRole("button", { name: "Capture Preview Errors" }));
    await vi.waitFor(() => {
      expect(onSendPrompt).toHaveBeenCalledTimes(1);
    });
    const prompt = onSendPrompt.mock.calls[0]![0] as string;
    expect(prompt).toContain("Uncaught TypeError: boom");
    expect(prompt).toContain("500 GET http://localhost:4173/api/data");

    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await vi.waitFor(() => {
      expect(mocks.close).toHaveBeenCalledWith(openedTabId);
    });
    await expect
      .element(screen.getByText("Open a URL to launch a native desktop preview window."))
      .toBeVisible();
  });

  it("renders PreviewView when serverBrowser is available", async () => {
    mocks.isTauri = true;
    mocks.serverBrowser = true;
    installTauriPreviewBridge();

    await using screen = await render(
      <PreviewPanel
        mode="inline"
        threadRef={{
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("thread-1"),
        }}
        visible
      />,
    );

    await expect.element(screen.getByTestId("mock-preview-view")).toBeVisible();
  });
});
