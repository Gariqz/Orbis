import * as NodeModule from "node:module";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

it.layer(NodeServices.layer)("baileys bundle smoke", (it) => {
  it.effect("ships baileys-core WASM assets on disk", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const serverRequire = NodeModule.createRequire(import.meta.url);
      const baileysRequire = NodeModule.createRequire(
        serverRequire.resolve("@whiskeysockets/baileys/package.json"),
      );
      const baileysCoreEntry = baileysRequire.resolve("@whiskeysockets/baileys-core");
      const wasmDir = path.join(path.dirname(baileysCoreEntry), "wasm");

      for (const fileName of ["simd.wasm", "nosimd.wasm"] as const) {
        const assetPath = path.join(wasmDir, fileName);
        assert.isTrue(yield* fs.exists(assetPath), `expected ${assetPath} to exist`);
        const stat = yield* fs.stat(assetPath);
        assert.equal(stat.type, "File");
        assert.isAbove(Number(stat.size), 0);
      }
    }),
  );

  it.effect("imports @whiskeysockets/baileys without WasmAssetReadError", () =>
    Effect.gen(function* () {
      const baileys = yield* Effect.promise(() => import("@whiskeysockets/baileys"));

      assert.equal(typeof baileys.makeWASocket, "function");
      assert.equal(typeof baileys.useMultiFileAuthState, "function");
      assert.equal(typeof baileys.makeCacheableSignalKeyStore, "function");
    }),
  );
});
