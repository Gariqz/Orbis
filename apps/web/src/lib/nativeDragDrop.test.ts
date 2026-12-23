import type { DesktopDroppedEntryInfo } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  NATIVE_DROP_MAX_READ_BYTES,
  base64ToUint8Array,
  droppedEntriesToBrowserFiles,
  isPointInsideRect,
  resolveNativeDropDirectories,
  resolveNativeDropFiles,
} from "./nativeDragDrop";

describe("nativeDragDrop", () => {
  it("hit-tests points inside and outside a bounding rect", () => {
    const rect = { left: 100, right: 300, top: 50, bottom: 250, width: 200, height: 200 };

    expect(isPointInsideRect(150, 100, rect)).toBe(true);
    expect(isPointInsideRect(100, 50, rect)).toBe(true);
    expect(isPointInsideRect(300, 250, rect)).toBe(true);

    expect(isPointInsideRect(99.9, 100, rect)).toBe(false);
    expect(isPointInsideRect(300.1, 100, rect)).toBe(false);
    expect(isPointInsideRect(150, 49.9, rect)).toBe(false);
    expect(isPointInsideRect(150, 250.1, rect)).toBe(false);

    expect(isPointInsideRect(Number.NaN, 100, rect)).toBe(false);
    expect(isPointInsideRect("150", 100, rect)).toBe(false);
    expect(isPointInsideRect(150, 100, null)).toBe(false);
    expect(
      isPointInsideRect(0, 0, { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
    ).toBe(false);
  });

  it("decodes base64 payloads into Uint8Array", () => {
    expect(Array.from(base64ToUint8Array(""))).toEqual([]);
    expect(Array.from(base64ToUint8Array(btoa("hello")))).toEqual([104, 101, 108, 108, 111]);
    expect(Array.from(base64ToUint8Array("AAH/"))).toEqual([0, 1, 255]);
  });

  it("resolves files and directories from entries or legacy path arrays", () => {
    const entries: DesktopDroppedEntryInfo[] = [
      {
        path: "/tmp/src",
        name: "src",
        sizeBytes: 0,
        mimeType: "inode/directory",
        isDirectory: true,
      },
      {
        path: "/tmp/notes.md",
        name: "notes.md",
        sizeBytes: 12,
        mimeType: "text/markdown",
        isDirectory: false,
      },
    ];

    expect(resolveNativeDropFiles({ entries })).toEqual([entries[1]]);
    expect(resolveNativeDropDirectories({ entries })).toEqual(["/tmp/src"]);
    expect(resolveNativeDropFiles({ files: ["/tmp/a.ts"] })).toEqual(["/tmp/a.ts"]);
    expect(resolveNativeDropDirectories({ directories: ["/tmp/dir"] })).toEqual(["/tmp/dir"]);
  });

  it("converts multiple dropped entries into browser File objects", async () => {
    const readDroppedFileBytes = vi.fn(async (_dropId: string, filePath: string) => {
      if (filePath === "/tmp/app.ts") {
        return {
          path: filePath,
          name: "app.ts",
          mimeType: "text/typescript",
          sizeBytes: 12,
          bytesBase64: btoa("export {};\n"),
        };
      }
      return {
        path: filePath,
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4,
        bytesBase64: "JVBERg==",
      };
    });

    const result = await droppedEntriesToBrowserFiles(
      "drop-1",
      [
        {
          path: "/tmp/app.ts",
          name: "app.ts",
          sizeBytes: 11,
          mimeType: "text/typescript",
          isDirectory: false,
        },
        "/tmp/report.pdf",
      ],
      { readDroppedFileBytes },
    );

    expect(result.skipped).toEqual([]);
    expect(result.files).toHaveLength(2);
    expect(result.files[0]!.name).toBe("app.ts");
    expect(result.files[0]!.type).toBe("text/typescript");
    expect(await result.files[0]!.text()).toBe("export {};\n");
    expect(result.files[1]!.name).toBe("report.pdf");
    expect(result.files[1]!.type).toBe("application/pdf");
    expect(readDroppedFileBytes).toHaveBeenCalledTimes(2);
  });

  it("skips oversized, directory, and unreadable files without blocking valid files", async () => {
    const readDroppedFileBytes = vi.fn(async (_dropId: string, filePath: string) => {
      if (filePath === "/tmp/broken.log") {
        throw new Error("permission denied");
      }
      if (filePath === "/tmp/sneaky-huge.bin") {
        return {
          path: filePath,
          name: "sneaky-huge.bin",
          mimeType: "application/octet-stream",
          sizeBytes: NATIVE_DROP_MAX_READ_BYTES + 1,
          bytesBase64: "",
        };
      }
      return {
        path: filePath,
        name: "valid.json",
        mimeType: "application/json",
        sizeBytes: 2,
        bytesBase64: btoa("{}"),
      };
    });

    const result = await droppedEntriesToBrowserFiles(
      "drop-2",
      [
        {
          path: "/tmp/huge.zip",
          name: "huge.zip",
          sizeBytes: NATIVE_DROP_MAX_READ_BYTES + 1,
          mimeType: "application/zip",
          isDirectory: false,
        },
        {
          path: "/tmp/folder",
          name: "folder",
          sizeBytes: 0,
          mimeType: "inode/directory",
          isDirectory: true,
        },
        {
          path: "/tmp/broken.log",
          name: "broken.log",
          sizeBytes: 100,
          mimeType: "text/plain",
          isDirectory: false,
        },
        "/tmp/sneaky-huge.bin",
        {
          path: "/tmp/valid.json",
          name: "valid.json",
          sizeBytes: 2,
          mimeType: "application/json",
          isDirectory: false,
        },
      ],
      { readDroppedFileBytes },
    );

    expect(result.files.map((file) => file.name)).toEqual(["valid.json"]);
    expect(result.skipped).toEqual([
      { path: "/tmp/huge.zip", name: "huge.zip", reason: "too-large" },
      { path: "/tmp/folder", name: "folder", reason: "directory" },
      { path: "/tmp/broken.log", name: "broken.log", reason: "unreadable" },
      { path: "/tmp/sneaky-huge.bin", name: "sneaky-huge.bin", reason: "too-large" },
    ]);
    // Oversized metadata entries and directories never hit IPC.
    expect(readDroppedFileBytes).toHaveBeenCalledTimes(3);
  });
});
