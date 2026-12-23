import type { DesktopBridge, DesktopDroppedEntryInfo } from "@t3tools/contracts";

export const NATIVE_DROP_MAX_READ_BYTES = 32 * 1024 * 1024;

export interface NativeDragDropDetail {
  readonly kind?: "enter" | "over" | "drop" | "leave";
  readonly dropId?: string;
  readonly directories?: ReadonlyArray<string>;
  readonly files?: ReadonlyArray<string>;
  readonly entries?: ReadonlyArray<DesktopDroppedEntryInfo>;
  readonly x?: number;
  readonly y?: number;
}

export interface NativeDropRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface SkippedNativeDropFile {
  readonly path: string;
  readonly name: string;
  readonly reason: "too-large" | "directory" | "unreadable";
}

export interface ConvertedNativeDropFiles {
  readonly files: File[];
  readonly skipped: SkippedNativeDropFile[];
}

export function isPointInsideRect(
  x: unknown,
  y: unknown,
  rect: NativeDropRect | null | undefined,
): boolean {
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return false;
  }
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  if (base64.length === 0) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function dropPathBaseName(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? filePath;
}

export function resolveNativeDropFiles(
  detail: NativeDragDropDetail,
): Array<string | DesktopDroppedEntryInfo> {
  if (Array.isArray(detail.entries) && detail.entries.length > 0) {
    return detail.entries.filter((entry) => !entry.isDirectory);
  }
  return Array.isArray(detail.files) ? [...detail.files] : [];
}

export function resolveNativeDropDirectories(detail: NativeDragDropDetail): string[] {
  if (Array.isArray(detail.directories) && detail.directories.length > 0) {
    return [...detail.directories];
  }
  if (Array.isArray(detail.entries)) {
    return detail.entries.filter((entry) => entry.isDirectory).map((entry) => entry.path);
  }
  return [];
}

export async function droppedEntriesToBrowserFiles(
  dropId: string,
  files: ReadonlyArray<string | DesktopDroppedEntryInfo>,
  bridge: Pick<DesktopBridge, "readDroppedFileBytes"> | undefined,
): Promise<ConvertedNativeDropFiles> {
  const converted: File[] = [];
  const skipped: SkippedNativeDropFile[] = [];

  for (const item of files) {
    const path = typeof item === "string" ? item : item.path;
    const name =
      typeof item === "string" ? dropPathBaseName(item) : item.name || dropPathBaseName(item.path);
    if (typeof item !== "string" && item.isDirectory) {
      skipped.push({ path, name, reason: "directory" });
      continue;
    }
    if (typeof item !== "string" && item.sizeBytes > NATIVE_DROP_MAX_READ_BYTES) {
      skipped.push({ path, name, reason: "too-large" });
      continue;
    }
    if (!bridge?.readDroppedFileBytes) {
      skipped.push({ path, name, reason: "unreadable" });
      continue;
    }
    try {
      const payload = await bridge.readDroppedFileBytes(dropId, path);
      if (payload.sizeBytes > NATIVE_DROP_MAX_READ_BYTES) {
        skipped.push({ path, name: payload.name || name, reason: "too-large" });
        continue;
      }
      const bytes = base64ToUint8Array(payload.bytesBase64);
      if (bytes.byteLength > NATIVE_DROP_MAX_READ_BYTES) {
        skipped.push({ path, name: payload.name || name, reason: "too-large" });
        continue;
      }
      converted.push(
        new File([bytes], payload.name || name, {
          type: payload.mimeType || "application/octet-stream",
        }),
      );
    } catch {
      skipped.push({ path, name, reason: "unreadable" });
    }
  }

  return { files: converted, skipped };
}
