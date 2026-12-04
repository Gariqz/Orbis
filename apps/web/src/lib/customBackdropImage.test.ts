import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  CUSTOM_BACKDROP_STORAGE_KEY,
  readCustomBackdropImage,
  subscribeCustomBackdropImage,
  writeCustomBackdropImage,
} from "./customBackdropImage";

function installMockWindow() {
  const store = new Map<string, string>();
  const target = new EventTarget();
  const mockWindow = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  vi.stubGlobal("window", mockWindow);
  return { store, mockWindow };
}

describe("customBackdropImage", () => {
  let store: Map<string, string>;
  let mockWindow: ReturnType<typeof installMockWindow>["mockWindow"];

  beforeEach(() => {
    const installed = installMockWindow();
    store = installed.store;
    mockWindow = installed.mockWindow;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("round-trips valid image data URLs and clears on null", () => {
    const sample = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
    expect(readCustomBackdropImage()).toBeNull();

    writeCustomBackdropImage(sample);
    expect(readCustomBackdropImage()).toBe(sample);

    writeCustomBackdropImage(null);
    expect(readCustomBackdropImage()).toBeNull();
  });

  it("rejects non-image values and CSS-injection characters", () => {
    for (const unsafe of [
      "https://example.com/bg.png",
      'data:image/png;base64,abc") ; background: red',
      "data:image/png;base64,abc\nbackground: red",
      "data:image/png;base64,abc)",
      "not-an-image",
    ]) {
      store.set(CUSTOM_BACKDROP_STORAGE_KEY, unsafe);
      expect(readCustomBackdropImage()).toBeNull();
      expect(() => writeCustomBackdropImage(unsafe)).toThrow();
    }
  });

  it("notifies listeners on in-tab writes and cross-tab storage events", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeCustomBackdropImage(listener);

    writeCustomBackdropImage("data:image/png;base64,AAAA");
    expect(listener).toHaveBeenCalledTimes(1);

    const matchingEvent = Object.assign(new Event("storage"), {
      key: CUSTOM_BACKDROP_STORAGE_KEY,
    });
    mockWindow.dispatchEvent(matchingEvent);
    expect(listener).toHaveBeenCalledTimes(2);

    const unrelatedEvent = Object.assign(new Event("storage"), { key: "other-key" });
    mockWindow.dispatchEvent(unrelatedEvent);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    writeCustomBackdropImage(null);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
