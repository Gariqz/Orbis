import { describe, expect, it } from "vite-plus/test";

import {
  buildSingleHunkPatch,
  classifyDiffFileIntent,
  classifyDiffFileRisk,
  countViewedFiles,
  nextUnviewedFile,
  prevUnviewedFile,
  validateUnifiedHunkPatch,
} from "./diffReviewTriage.ts";

describe("classifyDiffFileRisk", () => {
  it("classifies auth, security, crypto, migrations, contracts, workflows, and delete-heavy diffs as high risk", () => {
    expect(classifyDiffFileRisk({ path: "apps/server/src/auth/RpcAuthorization.ts" })).toBe("high");
    expect(classifyDiffFileRisk({ path: "packages/contracts/src/git.ts" })).toBe("high");
    expect(classifyDiffFileRisk({ path: "apps/server/src/persistence/migrations/001.sql" })).toBe(
      "high",
    );
    expect(classifyDiffFileRisk({ path: ".github/workflows/ci.yml" })).toBe("high");
    expect(classifyDiffFileRisk({ path: "packages/shared/src/crypto/keys.ts" })).toBe("high");
    expect(
      classifyDiffFileRisk({
        path: "apps/server/src/core/engine.ts",
        additions: 4,
        deletions: 50,
      }),
    ).toBe("high");
    expect(
      classifyDiffFileRisk({
        path: "apps/server/src/core/legacy.ts",
        status: "deleted",
        additions: 0,
        deletions: 10,
      }),
    ).toBe("high");
  });

  it("classifies tests, docs, i18n, styles, and assets as low risk", () => {
    expect(classifyDiffFileRisk({ path: "packages/shared/src/diffReviewTriage.test.ts" })).toBe(
      "low",
    );
    expect(classifyDiffFileRisk({ path: "docs/internals/02_effect-services.md" })).toBe("low");
    expect(classifyDiffFileRisk({ path: "apps/web/src/i18n/translations/de.json" })).toBe("low");
    expect(classifyDiffFileRisk({ path: "apps/web/src/index.css" })).toBe("low");
    expect(classifyDiffFileRisk({ path: "apps/web/public/logo.png" })).toBe("low");
  });

  it("classifies core server/runtime/state logic as medium risk", () => {
    expect(classifyDiffFileRisk({ path: "apps/server/src/git/GitWorkflowService.ts" })).toBe(
      "medium",
    );
    expect(classifyDiffFileRisk({ path: "apps/web/src/components/DiffPanel.tsx" })).toBe("medium");
  });
});

describe("classifyDiffFileIntent", () => {
  it("groups files into the expected intent categories", () => {
    expect(classifyDiffFileIntent("apps/server/src/auth/RpcAuthorization.ts")).toBe(
      "security_and_data",
    );
    expect(classifyDiffFileIntent("packages/contracts/src/rpc.ts")).toBe("security_and_data");
    expect(classifyDiffFileIntent("apps/server/src/git/GitWorkflowService.ts")).toBe("core_logic");
    expect(classifyDiffFileIntent("apps/web/src/components/DiffPanel.tsx")).toBe("ui_and_copy");
    expect(classifyDiffFileIntent("apps/web/src/i18n/translations/fr.json")).toBe("ui_and_copy");
    expect(classifyDiffFileIntent("apps/web/src/components/DiffPanel.browser.test.tsx")).toBe(
      "tests_and_docs",
    );
    expect(classifyDiffFileIntent("README.md")).toBe("tests_and_docs");
    expect(classifyDiffFileIntent(".github/workflows/release.yml")).toBe("config_and_ci");
    expect(classifyDiffFileIntent("package.json")).toBe("config_and_ci");
  });

  it("classifies risk and intent together across permission and contract files", () => {
    expect(
      classifyDiffFileRisk({
        path: "packages/contracts/src/clientRpcPermissions.ts",
        additions: 5,
        deletions: 0,
      }),
    ).toBe("high");
    expect(classifyDiffFileIntent("packages/contracts/src/clientRpcPermissions.ts")).toBe(
      "security_and_data",
    );
  });
});

describe("buildSingleHunkPatch & validateUnifiedHunkPatch", () => {
  it("rejects traversal, absolute paths, empty paths, and .git targets", () => {
    const hunk = {
      deletionStart: 1,
      deletionCount: 1,
      additionStart: 1,
      additionCount: 1,
      lines: ["-a", "+b"],
    };
    for (const badPath of [
      "",
      "/etc/passwd",
      "../secret.ts",
      "src/../../secret.ts",
      ".git/config",
      "sub/.git/hooks/pre-commit",
      "C:\\Windows\\win.ini",
      "src/file\0.ts",
    ]) {
      expect(() =>
        buildSingleHunkPatch({ oldPath: badPath, newPath: badPath, changeType: "change" }, hunk),
      ).toThrow();
    }
    expect(() =>
      buildSingleHunkPatch(
        { oldPath: "apps/web/src/App.tsx", newPath: "apps/web/src/App.tsx", changeType: "change" },
        hunk,
      ),
    ).not.toThrow();
  });

  it("builds a valid unified diff patch for a modified file hunk", () => {
    const patch = buildSingleHunkPatch(
      { oldPath: "src/app.ts", newPath: "src/app.ts", changeType: "change" },
      {
        deletionStart: 10,
        deletionCount: 3,
        additionStart: 10,
        additionCount: 4,
        hunkContext: "function run() {",
        lines: [" const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = 4;", " return a;"],
      },
    );

    expect(patch).toBe(
      [
        "diff --git a/src/app.ts b/src/app.ts",
        "--- a/src/app.ts",
        "+++ b/src/app.ts",
        "@@ -10,3 +10,4 @@ function run() {",
        " const a = 1;",
        "-const b = 2;",
        "+const b = 3;",
        "+const c = 4;",
        " return a;",
        "",
      ].join("\n"),
    );
    expect(validateUnifiedHunkPatch(patch)).toEqual({ ok: true });
  });

  it("builds patches for new and deleted files and quotes special filenames", () => {
    const newPatch = buildSingleHunkPatch(
      { oldPath: "", newPath: "docs/my file.md", changeType: "new" },
      {
        deletionStart: 0,
        deletionCount: 0,
        additionStart: 1,
        additionCount: 1,
        lines: ["+hello"],
      },
    );
    expect(newPatch).toContain("new file mode 100644");
    expect(newPatch).toContain("--- /dev/null");
    expect(newPatch).toContain("+++ b/docs/my file.md");
    expect(validateUnifiedHunkPatch(newPatch)).toEqual({ ok: true });

    const deletedPatch = buildSingleHunkPatch(
      { oldPath: 'src/"quoted".ts', newPath: "", changeType: "deleted" },
      {
        deletionStart: 1,
        deletionCount: 1,
        additionStart: 0,
        additionCount: 0,
        lines: ["-bye"],
      },
    );
    expect(deletedPatch).toContain("deleted file mode 100644");
    expect(deletedPatch).toContain('--- "a/src/\\"quoted\\".ts"');
    expect(deletedPatch).toContain("+++ /dev/null");
    expect(validateUnifiedHunkPatch(deletedPatch)).toEqual({ ok: true });
  });

  it("rejects empty hunks, context-only hunks, invalid prefixes, and mismatched counts", () => {
    expect(() =>
      buildSingleHunkPatch(
        { oldPath: "a.ts", newPath: "a.ts" },
        { deletionStart: 1, deletionCount: 0, additionStart: 1, additionCount: 0, lines: [] },
      ),
    ).toThrow();

    expect(() =>
      buildSingleHunkPatch(
        { oldPath: "a.ts", newPath: "a.ts" },
        {
          deletionStart: 1,
          deletionCount: 1,
          additionStart: 1,
          additionCount: 1,
          lines: [" unchanged"],
        },
      ),
    ).toThrow();

    expect(() =>
      buildSingleHunkPatch(
        { oldPath: "a.ts", newPath: "a.ts" },
        {
          deletionStart: 1,
          deletionCount: 1,
          additionStart: 1,
          additionCount: 2,
          lines: ["-old", "+new"],
        },
      ),
    ).toThrow();

    expect(
      validateUnifiedHunkPatch(
        "diff --git a/../escape b/../escape\n--- a/../escape\n+++ b/../escape\n@@ -1 +1 @@\n-a\n+b\n",
      ).ok,
    ).toBe(false);
    expect(validateUnifiedHunkPatch("not a patch").ok).toBe(false);
  });
});

describe("review progress helpers", () => {
  const files = ["a.ts", "b.ts", "c.ts", "d.ts"];

  it("counts viewed files accurately without overcounting stale entries", () => {
    const viewed = new Set(["a.ts", "c.ts", "stale-file.ts"]);
    expect(countViewedFiles(files, viewed)).toEqual({
      viewed: 2,
      total: 4,
      remaining: 2,
    });
  });

  it("finds next and previous unviewed files with wraparound", () => {
    const viewed = new Set(["a.ts", "c.ts"]);
    expect(nextUnviewedFile(files, viewed, "a.ts")).toBe("b.ts");
    expect(nextUnviewedFile(files, viewed, "b.ts")).toBe("d.ts");
    expect(nextUnviewedFile(files, viewed, "d.ts")).toBe("b.ts");
    expect(nextUnviewedFile(files, viewed, null)).toBe("b.ts");

    expect(prevUnviewedFile(files, viewed, "d.ts")).toBe("b.ts");
    expect(prevUnviewedFile(files, viewed, "b.ts")).toBe("d.ts");
    expect(prevUnviewedFile(files, viewed, null)).toBe("d.ts");

    const allViewed = new Set(files);
    expect(nextUnviewedFile(files, allViewed, "a.ts")).toBeNull();
    expect(prevUnviewedFile(files, allViewed, "a.ts")).toBeNull();
    expect(nextUnviewedFile([], viewed, null)).toBeNull();
  });
});
