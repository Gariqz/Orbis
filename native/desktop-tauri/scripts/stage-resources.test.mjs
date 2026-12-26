import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  assertNodeBinaryArch,
  assertNoSymlinks,
  createStagePatchedDependencies,
  dereferenceSymlinks,
  parseCliArgs,
  parseWorkspaceMetadata,
  pruneNonRuntimeArtifacts,
  readPeMachine,
  resolveCatalogDependencies,
  shouldBundleNode,
  verifyManifestVersionParity,
  verifyStagedSpeechRuntime,
} from "./stage-resources.mjs";

function makeTempDir(prefix) {
  return NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
}

function createSyntheticPeBuffer(machine) {
  const peOffset = 0x80;
  const buf = Buffer.alloc(peOffset + 6);
  buf.writeUInt16LE(0x5a4d, 0); // "MZ"
  buf.writeUInt32LE(peOffset, 0x3c); // e_lfanew
  buf.writeUInt32LE(0x00004550, peOffset); // "PE\0\0"
  buf.writeUInt16LE(machine, peOffset + 4);
  return buf;
}

function writeFileTree(rootDir, relativePaths) {
  for (const rel of relativePaths) {
    const fullPath = NodePath.join(rootDir, rel);
    NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
    NodeFS.writeFileSync(fullPath, `content:${rel}`);
  }
}

NodeTest.describe("parseCliArgs and shouldBundleNode", () => {
  NodeTest.it("supports --target-arch space and equals forms and validates allowed values", () => {
    NodeAssert.equal(parseCliArgs([], "arm64").targetArch, "arm64");
    NodeAssert.equal(parseCliArgs(["--target-arch", "x64"], "arm64").targetArch, "x64");
    NodeAssert.equal(parseCliArgs(["--target-arch=arm64"], "x64").targetArch, "arm64");
    NodeAssert.equal(parseCliArgs(["--skip-build", "--bundle-node"]).skipBuild, true);
    NodeAssert.equal(parseCliArgs(["--skip-build", "--bundle-node"]).bundleNodeFlag, true);

    NodeAssert.throws(() => parseCliArgs(["--target-arch", "ia32"]), /Invalid --target-arch/);
    NodeAssert.throws(() => parseCliArgs(["--target-arch=universal"]), /Invalid --target-arch/);
    NodeAssert.throws(() => parseCliArgs(["--target-arch"]), /Missing value/);
  });

  NodeTest.it("enables bundleNode on win32 and darwin unless disabled", () => {
    NodeAssert.equal(shouldBundleNode("darwin", {}, undefined), true);
    NodeAssert.equal(shouldBundleNode("win32", {}, undefined), true);
    NodeAssert.equal(shouldBundleNode("linux", {}, undefined), false);
    NodeAssert.equal(shouldBundleNode("darwin", {}, "0"), false);
    NodeAssert.equal(shouldBundleNode("darwin", { bundleNodeFlag: true }, "0"), true);
    NodeAssert.equal(
      shouldBundleNode("darwin", { noBundleNodeFlag: true, bundleNodeFlag: true }, "1"),
      false,
    );
  });
});

NodeTest.describe("readPeMachine and assertNodeBinaryArch", () => {
  NodeTest.it("reads PE machine headers and validates x64, arm64, wrong arch, and non-PE", () => {
    const tempDir = makeTempDir("stage-res-pe-");
    try {
      const x64Path = NodePath.join(tempDir, "node-x64.exe");
      const arm64Path = NodePath.join(tempDir, "node-arm64.exe");
      const nonPePath = NodePath.join(tempDir, "not-pe.bin");
      const machoPath = NodePath.join(tempDir, "node-mac");

      NodeFS.writeFileSync(x64Path, createSyntheticPeBuffer(0x8664));
      NodeFS.writeFileSync(arm64Path, createSyntheticPeBuffer(0xaa64));
      NodeFS.writeFileSync(nonPePath, Buffer.from("not a pe binary at all"));
      NodeFS.writeFileSync(
        machoPath,
        Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]),
      );

      NodeAssert.equal(readPeMachine(x64Path), 0x8664);
      NodeAssert.equal(readPeMachine(arm64Path), 0xaa64);
      NodeAssert.doesNotThrow(() => assertNodeBinaryArch(x64Path, "win32", "x64"));
      NodeAssert.doesNotThrow(() => assertNodeBinaryArch(arm64Path, "win32", "arm64"));

      NodeAssert.throws(
        () => assertNodeBinaryArch(x64Path, "win32", "arm64"),
        /architecture mismatch/i,
      );
      NodeAssert.throws(
        () => assertNodeBinaryArch(arm64Path, "win32", "x64"),
        /architecture mismatch/i,
      );
      NodeAssert.throws(() => readPeMachine(nonPePath), /Not a valid PE binary/);
      NodeAssert.throws(
        () => assertNodeBinaryArch(nonPePath, "win32", "x64"),
        /Not a valid PE binary/,
      );

      NodeAssert.doesNotThrow(() => assertNodeBinaryArch(machoPath, "darwin", "arm64"));
      NodeAssert.throws(
        () => assertNodeBinaryArch(nonPePath, "darwin", "arm64"),
        /Mach-O magic header/,
      );
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

NodeTest.describe("parseWorkspaceMetadata", () => {
  NodeTest.it("parses catalog, overrides, and patchedDependencies from pnpm-workspace.yaml", () => {
    const sampleYaml = [
      "packages:",
      "  - apps/*",
      "",
      "allowBuilds:",
      "  node-pty: true",
      "",
      "catalog:",
      '  "@effect/platform-node": 4.1.6',
      "  undici: 8.12.4 # inline comment",
      "  vite: npm:@voidzero-dev/vite-plus-core@8.3.8001",
      "",
      "overrides:",
      "  node-pty: 1.2.0-beta.15",
      '  "undici@^8": "catalog:"',
      '  "dbus-next>usocket": "-"',
      "",
      "patchedDependencies:",
      "  # patch comment",
      "  node-pty@1.2.0-beta.15: patches/node-pty@1.2.0-beta.15.patch",
      '  "@cursor/sdk@1.5.3": patches/@cursor__sdk@1.5.3.patch',
      '  "@ff-labs/fff-node@0.11.0": patches/@ff-labs__fff-node@0.11.0.patch',
      "",
    ].join("\n");

    const parsed = parseWorkspaceMetadata(sampleYaml);
    NodeAssert.deepEqual(parsed.catalog, {
      "@effect/platform-node": "4.1.6",
      undici: "8.12.4",
      vite: "npm:@voidzero-dev/vite-plus-core@8.3.8001",
    });
    NodeAssert.deepEqual(parsed.overrides, {
      "node-pty": "1.2.0-beta.15",
      "undici@^8": "catalog:",
      "dbus-next>usocket": "-",
    });
    NodeAssert.deepEqual(parsed.patchedDependencies, {
      "node-pty@1.2.0-beta.15": "patches/node-pty@1.2.0-beta.15.patch",
      "@cursor/sdk@1.5.3": "patches/@cursor__sdk@1.5.3.patch",
      "@ff-labs/fff-node@0.11.0": "patches/@ff-labs__fff-node@0.11.0.patch",
    });

    const resolvedOverrides = resolveCatalogDependencies(parsed.overrides, parsed.catalog);
    NodeAssert.equal(resolvedOverrides["undici@^8"], "8.12.4");

    const filteredPatches = createStagePatchedDependencies(parsed.patchedDependencies, {
      "node-pty": "^1.2.0-beta.15",
      "@cursor/sdk": "1.5.3",
    });
    NodeAssert.deepEqual(filteredPatches, {
      "node-pty@1.2.0-beta.15": "patches/node-pty@1.2.0-beta.15.patch",
      "@cursor/sdk@1.5.3": "patches/@cursor__sdk@1.5.3.patch",
    });
  });
});

NodeTest.describe("pruneNonRuntimeArtifacts", () => {
  NodeTest.it(
    "removes conpty on darwin, koffi dev dirs, docs, maps, d.ts, tests, and empty dirs while preserving LICENSE.md",
    () => {
      const tempDir = makeTempDir("stage-res-prune-mac-");
      try {
        const nodeModules = NodePath.join(tempDir, "node_modules");
        writeFileTree(nodeModules, [
          "node-pty/lib/index.js",
          "node-pty/lib/index.js.map",
          "node-pty/lib/index.d.ts",
          "node-pty/src/unix/pty.cc",
          "node-pty/typings/node-pty.d.ts",
          "node-pty/scripts/post-install.js",
          "node-pty/prebuilds/darwin-arm64/pty.node",
          "node-pty/prebuilds/win32-x64/pty.node",
          "node-pty/third_party/conpty/1.25.260303002/win10-arm64/conpty.dll",
          "node-pty/third_party/conpty/1.25.260303002/win10-x64/OpenConsole.exe",
          "node-pty/README.md",
          "node-pty/LICENSE.md",
          "koffi/index.js",
          "koffi/src/koffi/index.js",
          "koffi/src/koffi/index.cjs",
          "koffi/doc/guide.md",
          "koffi/vendor/libffi/ffi.c",
          "koffi/build/koffi/darwin_arm64/koffi.node",
          "koffi/build/koffi/win32_x64/koffi.node",
          "zod/index.js",
          "zod/src/index.ts",
          "undici/index.js",
          "undici/docs/api.md",
          "undici/types/index.d.ts",
          "playwright-core/index.js",
          "playwright-core/bin/install.js",
          "playwright-core/lib/tools/cli.js",
          "playwright-core/lib/vite/index.js",
          "playwright-core/types/types.d.ts",
          "@cursor/sdk/dist/esm/index.js",
          "@cursor/sdk/dist/bundled/index.js",
          "@cursor/sdk/dist/cjs/index.js",
          "@statsig/client-core/index.js",
          "@statsig/client-core/src/__tests__/client.test.js",
          "@statsig/client-core/empty-parent/nested/only.d.mts",
        ]);

        pruneNonRuntimeArtifacts(nodeModules, { platform: "darwin", arch: "arm64" });

        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/third_party/conpty")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/third_party")),
          false,
        );
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/src")), false);
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/typings")), false);
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/scripts")), false);
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/lib/index.js.map")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/lib/index.d.ts")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/README.md")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/LICENSE.md")),
          true,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/lib/index.js")),
          true,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/prebuilds/darwin-arm64/pty.node")),
          true,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/prebuilds/win32-x64")),
          false,
        );

        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "koffi/src/koffi/index.js")),
          true,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "koffi/src/koffi/index.cjs")),
          true,
        );
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "koffi/doc")), false);
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "koffi/vendor")), false);
        NodeAssert.equal(
          NodeFS.existsSync(
            NodePath.join(nodeModules, "koffi/build/koffi/darwin_arm64/koffi.node"),
          ),
          true,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "koffi/build/koffi/win32_x64")),
          false,
        );

        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "zod/src")), false);
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "zod/index.js")), true);
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "undici/docs")), false);
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(nodeModules, "undici/types")), false);
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "playwright-core/bin")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "playwright-core/lib/tools")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "playwright-core/lib/vite")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "playwright-core/types")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "@cursor/sdk/dist/esm/index.js")),
          true,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "@cursor/sdk/dist/bundled")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "@cursor/sdk/dist/cjs")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "@statsig/client-core/src")),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "@statsig/client-core/empty-parent")),
          false,
        );
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  NodeTest.it(
    "keeps only matching win10-<arch> conpty dir and preserves build/Release/conpty on win32",
    () => {
      const tempDir = makeTempDir("stage-res-prune-win-");
      try {
        const nodeModules = NodePath.join(tempDir, "node_modules");
        writeFileTree(nodeModules, [
          "node-pty/lib/index.js",
          "node-pty/build/Release/conpty/conpty.dll",
          "node-pty/build/Release/conpty/OpenConsole.exe",
          "node-pty/third_party/conpty/1.25.260303002/win10-x64/conpty.dll",
          "node-pty/third_party/conpty/1.25.260303002/win10-arm64/conpty.dll",
        ]);

        pruneNonRuntimeArtifacts(nodeModules, { platform: "win32", arch: "x64" });

        NodeAssert.equal(
          NodeFS.existsSync(
            NodePath.join(
              nodeModules,
              "node-pty/third_party/conpty/1.25.260303002/win10-x64/conpty.dll",
            ),
          ),
          true,
        );
        NodeAssert.equal(
          NodeFS.existsSync(
            NodePath.join(nodeModules, "node-pty/third_party/conpty/1.25.260303002/win10-arm64"),
          ),
          false,
        );
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(nodeModules, "node-pty/build/Release/conpty/conpty.dll")),
          true,
        );
        NodeAssert.equal(
          NodeFS.existsSync(
            NodePath.join(nodeModules, "node-pty/build/Release/conpty/OpenConsole.exe"),
          ),
          true,
        );
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );
});

NodeTest.describe("dereferenceSymlinks and assertNoSymlinks", () => {
  NodeTest.it(
    "replaces symlinks with real copies while skipping .pnpm/.bin and asserts zero symlinks",
    () => {
      const tempDir = makeTempDir("stage-res-symlink-");
      try {
        const nodeModules = NodePath.join(tempDir, "node_modules");
        const pnpmStorePkg = NodePath.join(nodeModules, ".pnpm/foo@1.0.0/node_modules/foo");
        NodeFS.mkdirSync(pnpmStorePkg, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(pnpmStorePkg, "index.js"), "module.exports = 42;\n");

        const binDir = NodePath.join(nodeModules, ".bin");
        NodeFS.mkdirSync(binDir, { recursive: true });
        NodeFS.symlinkSync(NodePath.join(pnpmStorePkg, "index.js"), NodePath.join(binDir, "foo"));

        const hoistedFoo = NodePath.join(nodeModules, "foo");
        NodeFS.symlinkSync(pnpmStorePkg, hoistedFoo, "dir");

        NodeAssert.throws(() => assertNoSymlinks(tempDir), /Remaining symlinks detected/);

        dereferenceSymlinks(nodeModules);

        NodeAssert.equal(NodeFS.lstatSync(hoistedFoo).isSymbolicLink(), false);
        NodeAssert.equal(NodeFS.lstatSync(hoistedFoo).isDirectory(), true);
        NodeAssert.equal(
          NodeFS.readFileSync(NodePath.join(hoistedFoo, "index.js"), "utf8"),
          "module.exports = 42;\n",
        );
        NodeAssert.equal(NodeFS.lstatSync(NodePath.join(binDir, "foo")).isSymbolicLink(), true);

        NodeFS.rmSync(NodePath.join(nodeModules, ".pnpm"), { recursive: true, force: true });
        NodeFS.rmSync(NodePath.join(nodeModules, ".bin"), { recursive: true, force: true });

        NodeAssert.doesNotThrow(() => assertNoSymlinks(tempDir));
        NodeAssert.equal(
          NodeFS.readFileSync(NodePath.join(hoistedFoo, "index.js"), "utf8"),
          "module.exports = 42;\n",
        );
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );
});

NodeTest.describe("verifyStagedSpeechRuntime", () => {
  function writeStagedSpeechFixture(stagedDir, { includeKoffiSrc = true, transcribeBody } = {}) {
    const nm = NodePath.join(stagedDir, "node_modules");
    const koffiDir = NodePath.join(nm, "koffi");
    NodeFS.mkdirSync(NodePath.join(koffiDir, "src", "koffi"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(koffiDir, "package.json"),
      JSON.stringify({
        name: "koffi",
        type: "module",
        exports: { ".": { import: "./index.js", require: "./index.cjs" } },
      }),
    );
    NodeFS.writeFileSync(
      NodePath.join(koffiDir, "index.js"),
      'export { default } from "./src/koffi/index.js";\n',
    );
    if (includeKoffiSrc) {
      NodeFS.writeFileSync(
        NodePath.join(koffiDir, "src", "koffi", "index.js"),
        "export default { load: () => ({}) };\n",
      );
    } else {
      NodeFS.rmSync(NodePath.join(koffiDir, "src"), { recursive: true, force: true });
    }

    const transcribeDir = NodePath.join(nm, "transcribe-cpp", "dist");
    NodeFS.mkdirSync(transcribeDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(nm, "transcribe-cpp", "package.json"),
      JSON.stringify({
        name: "transcribe-cpp",
        type: "module",
        exports: { ".": { import: "./dist/index.js" } },
      }),
    );
    NodeFS.writeFileSync(
      NodePath.join(transcribeDir, "index.js"),
      transcribeBody ??
        'import koffi from "koffi";\nexport function getAvailableBackends() { return koffi ? [{ name: "CPU" }] : []; }\n',
    );
  }

  NodeTest.it("passes when koffi and transcribe-cpp load and return an array", () => {
    const tempDir = makeTempDir("stage-res-speech-ok-");
    try {
      writeStagedSpeechFixture(tempDir);
      NodeAssert.doesNotThrow(() => verifyStagedSpeechRuntime(tempDir, process.execPath));
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  NodeTest.it("fails loudly when koffi/src is missing or transcribe-cpp is broken", () => {
    const tempDir = makeTempDir("stage-res-speech-fail-");
    try {
      NodeAssert.throws(
        () => verifyStagedSpeechRuntime(tempDir, process.execPath),
        /missing transcribe-cpp entry/,
      );

      writeStagedSpeechFixture(tempDir, { includeKoffiSrc: false });
      NodeAssert.throws(
        () => verifyStagedSpeechRuntime(tempDir, process.execPath),
        /ERR_MODULE_NOT_FOUND|Cannot find module/,
      );

      writeStagedSpeechFixture(tempDir, {
        transcribeBody: "export function getAvailableBackends() { return null; }\n",
      });
      NodeAssert.throws(
        () => verifyStagedSpeechRuntime(tempDir, process.execPath),
        /Expected getAvailableBackends\(\) to return an array/,
      );
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

NodeTest.describe("verifyManifestVersionParity", () => {
  function writeManifestFixture(rootDir, overrides = {}) {
    const versions = {
      "apps/web/package.json": "0.5.1",
      "packages/contracts/package.json": "0.5.1",
      "apps/desktop/package.json": "0.5.1",
      "apps/server/package.json": "0.5.1",
      "native/desktop-tauri/tauri.conf.json": "0.5.1",
      "native/desktop-tauri/Cargo.toml": "0.5.1",
      ...overrides,
    };

    for (const [relPath, version] of Object.entries(versions)) {
      const fullPath = NodePath.join(rootDir, relPath);
      NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
      if (relPath.endsWith(".toml")) {
        NodeFS.writeFileSync(
          fullPath,
          `[package]\nname = "t3-code-tauri"\nversion = "${version}"\nedition = "2024"\n\n[dependencies]\nserde = { version = "1" }\n`,
        );
      } else {
        NodeFS.writeFileSync(fullPath, `${JSON.stringify({ name: relPath, version }, null, 2)}\n`);
      }
    }
  }

  NodeTest.it("returns the common version when all manifests match", () => {
    const tempDir = makeTempDir("stage-res-parity-ok-");
    try {
      writeManifestFixture(tempDir);
      NodeAssert.equal(verifyManifestVersionParity(tempDir), "0.5.1");
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  NodeTest.it("throws an error listing mismatched manifests when versions disagree", () => {
    const tempDir = makeTempDir("stage-res-parity-mismatch-");
    try {
      writeManifestFixture(tempDir, { "apps/web/package.json": "0.4.2" });
      NodeAssert.throws(
        () => verifyManifestVersionParity(tempDir),
        (error) => {
          NodeAssert.match(error.message, /apps\/web\/package\.json: 0\.4\.2/);
          NodeAssert.match(error.message, /packages\/contracts\/package\.json: 0\.5\.1/);
          NodeAssert.match(error.message, /native\/desktop-tauri\/Cargo\.toml: 0\.5\.1/);
          return true;
        },
      );
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
