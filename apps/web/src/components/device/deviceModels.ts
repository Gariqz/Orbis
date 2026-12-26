import {
  resolveDeviceModelId,
  type DeviceAccessorySource,
  type DeviceModelSource,
} from "@t3tools/client-runtime/device/model";
import type { DevicePlatform } from "@t3tools/contracts";

export function deviceModel(platform: DevicePlatform, name: string): DeviceModelSource | null {
  // 3D GLB meshes are omitted from lightweight desktop bundles; keep model ID resolution wired.
  void resolveDeviceModelId(platform, name);
  return null;
}

export function deviceKeyboard(
  platform: DevicePlatform,
  name: string,
): DeviceAccessorySource | null {
  void resolveDeviceModelId(platform, name);
  return null;
}
