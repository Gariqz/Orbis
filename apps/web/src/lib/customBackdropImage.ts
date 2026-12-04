export const CUSTOM_BACKDROP_STORAGE_KEY = "t3code.customBackdropImage.v1";

const MAX_SOURCE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_BACKDROP_EDGE_PX = 1920;
const MAX_BACKDROP_DATA_URL_LENGTH = 2_000_000;

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function isValidCustomBackdropDataUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("data:image/") &&
    !value.includes('"') &&
    !value.includes("\n") &&
    !value.includes("\r") &&
    !value.includes(")")
  );
}

/** Reads and validates the persisted custom backdrop data URL from `localStorage`. */
export function readCustomBackdropImage(): string | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(CUSTOM_BACKDROP_STORAGE_KEY);
    return isValidCustomBackdropDataUrl(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Persists (or clears when `null`) the custom backdrop data URL and notifies active subscribers. */
export function writeCustomBackdropImage(dataUrl: string | null): void {
  try {
    if (typeof window !== "undefined") {
      if (dataUrl === null) {
        window.localStorage.removeItem(CUSTOM_BACKDROP_STORAGE_KEY);
      } else if (isValidCustomBackdropDataUrl(dataUrl)) {
        window.localStorage.setItem(CUSTOM_BACKDROP_STORAGE_KEY, dataUrl);
      } else {
        throw new Error("Invalid custom backdrop image payload.");
      }
    }
  } finally {
    notifyListeners();
  }
}

/** Subscribes to custom backdrop updates both in-tab and across tabs. */
export function subscribeCustomBackdropImage(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === CUSTOM_BACKDROP_STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener("storage", handleStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", handleStorage);
  };
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("Could not decode image file."));
        return;
      }
      const image = new Image();
      image.onerror = () => reject(new Error("Unsupported or corrupt image file."));
      image.onload = () => resolve(image);
      image.src = result;
    };
    reader.readAsDataURL(file);
  });
}

function encodeCanvasBackdrop(canvas: HTMLCanvasElement, quality: number): string {
  const webp = canvas.toDataURL("image/webp", quality);
  if (webp.startsWith("data:image/webp")) {
    return webp;
  }
  return canvas.toDataURL("image/jpeg", quality);
}

/** Resizes and compresses a user-selected image file into a safe `data:image/` URL for `localStorage`. */
export async function processCustomBackdropImageFile(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Please select a PNG, JPEG, WebP, AVIF, or GIF image.");
  }
  if (file.size > MAX_SOURCE_FILE_BYTES) {
    throw new Error("Image file is too large (max 25 MB).");
  }

  let width = 0;
  let height = 0;
  let drawSource: CanvasImageSource;
  let cleanup: (() => void) | undefined;

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    width = bitmap.width;
    height = bitmap.height;
    drawSource = bitmap;
    cleanup = () => bitmap.close();
  } else {
    const image = await loadImageElement(file);
    width = image.naturalWidth || image.width;
    height = image.naturalHeight || image.height;
    drawSource = image;
  }

  try {
    if (width <= 0 || height <= 0) {
      throw new Error("Image dimensions could not be read.");
    }
    const scale = Math.min(1, MAX_BACKDROP_EDGE_PX / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Canvas 2D context is unavailable.");
    }
    context.drawImage(drawSource, 0, 0, targetWidth, targetHeight);

    let dataUrl = encodeCanvasBackdrop(canvas, 0.82);
    if (dataUrl.length > MAX_BACKDROP_DATA_URL_LENGTH) {
      dataUrl = encodeCanvasBackdrop(canvas, 0.68);
    }
    if (dataUrl.length > MAX_BACKDROP_DATA_URL_LENGTH) {
      throw new Error("Processed image is still too large to save locally.");
    }
    if (!isValidCustomBackdropDataUrl(dataUrl)) {
      throw new Error("Processed image produced an invalid format.");
    }
    return dataUrl;
  } finally {
    cleanup?.();
  }
}
