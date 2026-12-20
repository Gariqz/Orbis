import type { AutonomyPolicyConfig } from "@t3tools/contracts/settings";

import { isLocalLoopbackHost, normalizeHostname } from "./hostClassification.ts";
import { parseUrl } from "./url.ts";

export type AutonomyCommandDecision = "allow" | "ask" | "deny";

export interface AutonomyCommandEvaluation {
  readonly decision: AutonomyCommandDecision;
  readonly matchedPattern: string | null;
}

function compilePattern(pattern: string): RegExp | null {
  const trimmed = pattern.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    return new RegExp(trimmed);
  } catch {
    return null;
  }
}

export function evaluateAutonomyCommand(
  command: string,
  policy: AutonomyPolicyConfig,
): AutonomyCommandEvaluation {
  if (!policy.enabled) {
    return { decision: "allow", matchedPattern: null };
  }

  for (const pattern of policy.denyCommandPatterns) {
    const regex = compilePattern(pattern);
    if (regex !== null && regex.test(command)) {
      return { decision: "deny", matchedPattern: pattern };
    }
  }

  for (const pattern of policy.askCommandPatterns) {
    const regex = compilePattern(pattern);
    if (regex !== null && regex.test(command)) {
      return { decision: "ask", matchedPattern: pattern };
    }
  }

  return { decision: "allow", matchedPattern: null };
}

function parseIpv4Parts(host: string): readonly [number, number, number, number] | null {
  const parts = host.split(".").map((segment) => (/^\d+$/.test(segment) ? Number(segment) : -1));
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return null;
  }
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

function parseIpv6Hextets(host: string): readonly number[] | null {
  if (!host.includes(":")) {
    return null;
  }
  const halves = host.split("::");
  if (halves.length > 2) {
    return null;
  }
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves[1] ? halves[1].split(":") : [];

  // Handle embedded IPv4 suffix like ::ffff:169.254.169.254
  const lastTail = tail.at(-1);
  if (lastTail !== undefined && lastTail.includes(".")) {
    const embedded = parseIpv4Parts(lastTail);
    if (embedded === null) {
      return null;
    }
    const expandedTail = [
      ...tail.slice(0, -1),
      ((embedded[0] << 8) | embedded[1]).toString(16),
      ((embedded[2] << 8) | embedded[3]).toString(16),
    ];
    return assembleIpv6Hextets(head, expandedTail, halves.length);
  }

  return assembleIpv6Hextets(head, tail, halves.length);
}

function assembleIpv6Hextets(
  head: ReadonlyArray<string>,
  tail: ReadonlyArray<string>,
  halvesCount: number,
): readonly number[] | null {
  if ([...head, ...tail].some((part) => !/^[\da-f]{1,4}$/u.test(part))) {
    return null;
  }
  const missing = 8 - head.length - tail.length;
  if ((halvesCount === 1 && missing !== 0) || (halvesCount === 2 && missing < 1)) {
    return null;
  }
  return [...head, ...Array.from({ length: missing }, () => "0"), ...tail].map((part) =>
    Number.parseInt(part, 16),
  );
}

function isCloudMetadataIpv4(parts: readonly [number, number, number, number]): boolean {
  return parts[0] === 169 && parts[1] === 254;
}

function isBlockedIpv4(
  parts: readonly [number, number, number, number],
  allowLoopback: boolean,
): boolean {
  if (isCloudMetadataIpv4(parts)) {
    return true;
  }
  if (parts[0] === 10) {
    return true;
  }
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) {
    return true;
  }
  if (parts[0] === 192 && parts[1] === 168) {
    return true;
  }
  if (parts[0] === 0) {
    return true;
  }
  if (parts[0] === 127) {
    return !allowLoopback;
  }
  return false;
}

function isMetadataHostname(normalizedHost: string): boolean {
  return (
    normalizedHost === "metadata.google.internal" ||
    normalizedHost.endsWith(".metadata.google.internal") ||
    normalizedHost === "metadata.goog" ||
    normalizedHost === "metadata"
  );
}

export function isCloudMetadataUrl(rawUrl: string): boolean {
  const parsed = parseUrl(rawUrl.trim());
  if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return false;
  }
  const normalized = normalizeHostname(parsed.hostname);
  if (isMetadataHostname(normalized)) {
    return true;
  }
  const ipv4 = parseIpv4Parts(normalized);
  if (ipv4 !== null) {
    return isCloudMetadataIpv4(ipv4);
  }
  const ipv6 = parseIpv6Hextets(normalized);
  if (ipv6 === null) {
    return false;
  }
  // IPv4-mapped ::ffff:169.254.0.0/16
  if (
    ipv6[0] === 0 &&
    ipv6[1] === 0 &&
    ipv6[2] === 0 &&
    ipv6[3] === 0 &&
    ipv6[4] === 0 &&
    ipv6[5] === 0xffff
  ) {
    const mapped: readonly [number, number, number, number] = [
      ipv6[6]! >>> 8,
      ipv6[6]! & 0xff,
      ipv6[7]! >>> 8,
      ipv6[7]! & 0xff,
    ];
    return isCloudMetadataIpv4(mapped);
  }
  // AWS EC2 IPv6 IMDS fd00:ec2::254
  return (
    ipv6[0] === 0xfd00 &&
    ipv6[1] === 0x0ec2 &&
    ipv6[2] === 0 &&
    ipv6[3] === 0 &&
    ipv6[4] === 0 &&
    ipv6[5] === 0 &&
    ipv6[6] === 0 &&
    ipv6[7] === 0x0254
  );
}

export function isBlockedPrivateOrMetadataUrl(rawUrl: string, allowLoopback = true): boolean {
  const parsed = parseUrl(rawUrl.trim());
  if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return true;
  }

  const normalized = normalizeHostname(parsed.hostname);
  if (normalized.length === 0 || isMetadataHostname(normalized)) {
    return true;
  }

  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    return !allowLoopback;
  }

  const ipv4 = parseIpv4Parts(normalized);
  if (ipv4 !== null) {
    return isBlockedIpv4(ipv4, allowLoopback);
  }

  const ipv6 = parseIpv6Hextets(normalized);
  if (ipv6 !== null) {
    // IPv4-mapped ::ffff:0:0/96
    if (
      ipv6[0] === 0 &&
      ipv6[1] === 0 &&
      ipv6[2] === 0 &&
      ipv6[3] === 0 &&
      ipv6[4] === 0 &&
      ipv6[5] === 0xffff
    ) {
      const mapped: readonly [number, number, number, number] = [
        ipv6[6]! >>> 8,
        ipv6[6]! & 0xff,
        ipv6[7]! >>> 8,
        ipv6[7]! & 0xff,
      ];
      return isBlockedIpv4(mapped, allowLoopback);
    }

    const isAllZero = ipv6.every((part) => part === 0);
    if (isAllZero) {
      return true;
    }

    const isIpv6Loopback = ipv6.slice(0, 7).every((part) => part === 0) && ipv6[7] === 1;
    if (isIpv6Loopback) {
      return !allowLoopback;
    }

    const first = ipv6[0]!;
    // fc00::/7 (unique local) and fe80::/10 (link-local)
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) {
      return true;
    }
    return false;
  }

  if (isLocalLoopbackHost(normalized)) {
    return !allowLoopback;
  }

  return false;
}

function normalizePathForContainment(inputPath: string, caseInsensitive: boolean): string {
  const forward = inputPath.replaceAll("\\", "/");
  const stripped = forward.length > 1 ? forward.replace(/\/+$/u, "") : forward;
  return caseInsensitive ? stripped.toLowerCase() : stripped;
}

export function isResolvedPathInsideRoot(
  resolvedTarget: string,
  resolvedRoot: string,
  options?: {
    readonly allowEqual?: boolean | undefined;
    readonly caseInsensitive?: boolean | undefined;
  },
): boolean {
  const caseInsensitive =
    options?.caseInsensitive ??
    (/^[a-zA-Z]:/.test(resolvedRoot) || resolvedRoot.startsWith("\\\\"));
  const target = normalizePathForContainment(resolvedTarget, caseInsensitive);
  const root = normalizePathForContainment(resolvedRoot, caseInsensitive);
  if (target.length === 0 || root.length === 0) {
    return false;
  }
  if (target === root) {
    return options?.allowEqual !== false;
  }
  const prefix = root === "/" ? "/" : `${root}/`;
  return target.startsWith(prefix);
}

export async function isPathInsideRootReal(
  targetPath: string,
  rootPath: string,
  resolveRealPath?: (candidatePath: string) => Promise<string>,
  options?: { readonly allowEqual?: boolean | undefined },
): Promise<boolean> {
  const trimmedTarget = targetPath.trim();
  const trimmedRoot = rootPath.trim();
  if (trimmedTarget.length === 0 || trimmedRoot.length === 0) {
    return false;
  }
  try {
    const resolvedRoot = resolveRealPath ? await resolveRealPath(trimmedRoot) : trimmedRoot;
    const resolvedTarget = resolveRealPath ? await resolveRealPath(trimmedTarget) : trimmedTarget;
    return isResolvedPathInsideRoot(resolvedTarget, resolvedRoot, options);
  } catch {
    return false;
  }
}
