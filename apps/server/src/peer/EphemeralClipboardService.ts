import {
  ClipboardHandoffError,
  ClipboardHandoffItem,
  ClipboardLatestInput,
  ClipboardLatestResult,
  ClipboardPushInput,
  ClipboardPushResult,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { scrubSensitiveContent } from "@t3tools/shared/privacyFirewall";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

const MAX_ITEMS = 20;
const DEFAULT_TTL_MINUTES = 15;
const DEFAULT_LATEST_LIMIT = 10;
const MS_PER_MINUTE = 60_000;

interface ClipboardEntry {
  readonly item: ClipboardHandoffItem;
  readonly expiresAtMs: number;
}

export class EphemeralClipboardService extends Context.Service<
  EphemeralClipboardService,
  {
    readonly push: (
      input: ClipboardPushInput,
    ) => Effect.Effect<ClipboardPushResult, ClipboardHandoffError>;
    readonly latest: (
      input: ClipboardLatestInput,
    ) => Effect.Effect<ClipboardLatestResult, ClipboardHandoffError>;
  }
>()("t3/peer/EphemeralClipboardService") {}

const makeLayer = () =>
  Layer.effect(
    EphemeralClipboardService,
    Effect.gen(function* () {
      const secureRandom = yield* SecureRandom.SecureRandom;
      const bufferRef = yield* Ref.make<ReadonlyArray<ClipboardEntry>>([]);

      const push: EphemeralClipboardService["Service"]["push"] = Effect.fn(
        "EphemeralClipboardService.push",
      )(function* (input) {
        const nowMs = yield* Clock.currentTimeMillis;
        const ttlMinutes = Math.max(
          1,
          Math.min(60, Math.trunc(input.ttlMinutes ?? DEFAULT_TTL_MINUTES)),
        );
        const expiresAtMs = nowMs + ttlMinutes * MS_PER_MINUTE;
        const createdAt = DateTime.formatIso(DateTime.toUtc(DateTime.makeUnsafe(nowMs)));
        const expiresAt = DateTime.formatIso(DateTime.toUtc(DateTime.makeUnsafe(expiresAtMs)));

        const scrubbed = scrubSensitiveContent(input.text, { strict: true });
        const uuid = yield* secureRandom.uuidV4().pipe(
          Effect.mapError(
            (cause) =>
              new ClipboardHandoffError({
                message: "Failed to generate clipboard item id.",
                cause,
              }),
          ),
        );
        const id = TrimmedNonEmptyString.make(`clip_${uuid.replace(/-/g, "").slice(0, 12)}`);
        const sourceDevice = input.sourceDevice?.trim() || "This device";

        const item: ClipboardHandoffItem = {
          id,
          text: scrubbed.scrubbedText,
          sourceDevice,
          redactedCategories: scrubbed.redactedCategories,
          createdAt,
          expiresAt,
        };

        yield* Ref.update(bufferRef, (entries) =>
          [{ item, expiresAtMs }, ...entries.filter((entry) => entry.expiresAtMs > nowMs)].slice(
            0,
            MAX_ITEMS,
          ),
        );

        return { item } satisfies ClipboardPushResult;
      });

      const latest: EphemeralClipboardService["Service"]["latest"] = Effect.fn(
        "EphemeralClipboardService.latest",
      )(function* (input) {
        const nowMs = yield* Clock.currentTimeMillis;
        const limit = Math.max(
          1,
          Math.min(MAX_ITEMS, Math.trunc(input.limit ?? DEFAULT_LATEST_LIMIT)),
        );

        const active = yield* Ref.modify(bufferRef, (entries) => {
          const alive = entries.filter((entry) => entry.expiresAtMs > nowMs);
          return [alive, alive] as const;
        });

        return {
          items: active.slice(0, limit).map((entry) => entry.item),
        } satisfies ClipboardLatestResult;
      });

      return EphemeralClipboardService.of({
        push,
        latest,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = () => makeLayer();
