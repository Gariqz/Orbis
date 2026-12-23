import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { expect, vi } from "vite-plus/test";

import * as ImageGenerationService from "./ImageGenerationService.ts";

const SAMPLE_PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAMPLE_PNG_BASE64 = Buffer.from(SAMPLE_PNG_BYTES).toString("base64");

describe("ImageGenerationService helpers", () => {
  it.each([
    ["1:1", { width: 1024, height: 1024 }],
    ["16:9", { width: 1280, height: 720 }],
    ["9:16", { width: 720, height: 1280 }],
    ["4:3", { width: 1024, height: 768 }],
    [undefined, { width: 1024, height: 1024 }],
  ] as const)("aspectRatioToDimensions(%s) returns %o", (ratio, expected) => {
    expect(ImageGenerationService.aspectRatioToDimensions(ratio)).toEqual(expected);
  });

  it.each([
    "http://localhost:8080",
    "https://127.0.0.1:8443/v1",
    "http://[::1]:7860/v1/images/generations",
  ])("validateLocalImageEndpoint allows loopback URL %s", (rawUrl) => {
    const parsed = ImageGenerationService.validateLocalImageEndpoint(rawUrl);
    expect(parsed.href).toContain(new URL(rawUrl).hostname);
  });

  it.each([
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.1:8080",
    "https://evil.com/v1/images/generations",
    "http://localhost.evil.com:8080",
    "http://127.0.0.2:8080",
    "http://user:pass@localhost:8080",
    "http://secret@127.0.0.1:8080",
    "http://:@localhost:8080",
    "ftp://localhost:21",
    "file:///etc/passwd",
    "not-a-url",
  ])("validateLocalImageEndpoint rejects unsafe target %s", (rawUrl) => {
    expect(() => ImageGenerationService.validateLocalImageEndpoint(rawUrl)).toThrow(
      ImageGenerationService.ImageGenerationError,
    );
  });

  it("selectImageGenProviders orders configured providers and excludes Pollinations unless opted in", () => {
    expect(
      ImageGenerationService.selectImageGenProviders("auto", {
        geminiApiKey: "gem-key",
        cloudflareAccountId: "cf-acct",
        cloudflareApiToken: "cf-tok",
        openaiApiKey: "oai-key",
        localEndpointOrBin: "http://127.0.0.1:7860",
      }),
    ).toEqual(["gemini", "cloudflare", "openai", "local"]);

    expect(
      ImageGenerationService.selectImageGenProviders("auto", {
        geminiApiKey: "gem-key",
        cloudflareAccountId: "cf-acct-only",
        allowKeylessPollinations: true,
      }),
    ).toEqual(["gemini", "pollinations"]);

    expect(
      ImageGenerationService.selectImageGenProviders("pollinations", {
        geminiApiKey: "gem-key",
        allowKeylessPollinations: false,
      }),
    ).toEqual(["pollinations"]);
  });
});

describe("ImageGenerationService adapters", () => {
  it.effect("gemini sends x-goog-api-key header (not query string) and decodes inlineData", () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        expect(url.origin + url.pathname).toBe(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
        );
        expect(url.search).toBe("");
        expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("gem-secret-key");
        expect(init?.redirect).toBe("error");
        const body = JSON.parse(await new Response(init?.body).text());
        expect(body).toEqual({
          contents: [{ parts: [{ text: "a calm lighthouse" }] }],
          generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
        });
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  { text: "Here is your image" },
                  { inlineData: { mimeType: "image/png", data: SAMPLE_PNG_BASE64 } },
                ],
              },
            },
          ],
        });
      });

      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(ImageGenerationService.makeLayerForTest({ fetch: upstream })),
      );
      const result = yield* service.generate({
        prompt: "a calm lighthouse",
        provider: "gemini",
        credentials: { geminiApiKey: "gem-secret-key" },
      });

      expect(result.provider).toBe("gemini");
      expect(result.mimeType).toBe("image/png");
      expect(result.fileName).toBe("generated-gemini.png");
      expect(result.bytes).toEqual(SAMPLE_PNG_BYTES);
    }),
  );

  it.effect("cloudflare supports both JSON base64 and raw binary image/* responses", () =>
    Effect.gen(function* () {
      const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
      const upstream = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(async (input, init) => {
          expect(String(input)).toBe(
            "https://api.cloudflare.com/client/v4/accounts/acct%2F1/ai/run/@cf/black-forest-labs/flux-1-schnell",
          );
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer cf-secret-token");
          const body = JSON.parse(await new Response(init?.body).text());
          expect(body).toEqual({ prompt: "mountain sunrise", num_steps: 4 });
          return Response.json({ success: true, result: { image: SAMPLE_PNG_BASE64 } });
        })
        .mockImplementationOnce(
          async () =>
            new Response(jpegBytes, {
              status: 200,
              headers: { "content-type": "image/jpeg; charset=binary" },
            }),
        );

      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(ImageGenerationService.makeLayerForTest({ fetch: upstream })),
      );
      const creds = { cloudflareAccountId: "acct/1", cloudflareApiToken: "cf-secret-token" };

      const jsonResult = yield* service.generate({
        prompt: "mountain sunrise",
        provider: "cloudflare",
        credentials: creds,
      });
      expect(jsonResult.provider).toBe("cloudflare");
      expect(jsonResult.mimeType).toBe("image/png");
      expect(jsonResult.bytes).toEqual(SAMPLE_PNG_BYTES);

      const binaryResult = yield* service.generate({
        prompt: "mountain sunrise",
        provider: "cloudflare",
        credentials: creds,
      });
      expect(binaryResult.provider).toBe("cloudflare");
      expect(binaryResult.mimeType).toBe("image/jpeg");
      expect(binaryResult.fileName).toBe("generated-cloudflare.jpg");
      expect(binaryResult.bytes).toEqual(jpegBytes);
    }),
  );

  it.effect("openai maps aspect ratios to supported sizes and decodes b64_json", () =>
    Effect.gen(function* () {
      const requestedSizes: Array<string> = [];
      const upstream = vi.fn<typeof fetch>(async (input, init) => {
        expect(String(input)).toBe("https://api.openai.com/v1/images/generations");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-openai-secret-999");
        const body = JSON.parse(await new Response(init?.body).text()) as {
          model: string;
          prompt: string;
          size: string;
        };
        expect(body.model).toBe("gpt-image-1");
        requestedSizes.push(body.size);
        return Response.json({ data: [{ b64_json: SAMPLE_PNG_BASE64 }] });
      });

      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(ImageGenerationService.makeLayerForTest({ fetch: upstream })),
      );

      const r1 = yield* service.generate({
        prompt: "cube",
        provider: "openai",
        aspectRatio: "1:1",
        credentials: { openaiApiKey: "sk-openai-secret-999" },
      });
      yield* service.generate({
        prompt: "banner",
        provider: "openai",
        aspectRatio: "16:9",
        credentials: { openaiApiKey: "sk-openai-secret-999" },
      });
      yield* service.generate({
        prompt: "poster",
        provider: "openai",
        aspectRatio: "9:16",
        credentials: { openaiApiKey: "sk-openai-secret-999" },
      });

      expect(requestedSizes).toEqual(["1024x1024", "1536x1024", "1024x1536"]);
      expect(r1.bytes).toEqual(SAMPLE_PNG_BYTES);
    }),
  );

  it.effect("pollinations validates image/* content-type and builds dimensions query", () =>
    Effect.gen(function* () {
      const upstream = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(async (input) => {
          expect(String(input)).toBe(
            "https://image.pollinations.ai/prompt/neon%20city?width=1280&height=720&nologo=true",
          );
          return new Response(SAMPLE_PNG_BYTES, {
            status: 200,
            headers: { "content-type": "image/webp" },
          });
        })
        .mockImplementationOnce(
          async () =>
            new Response("<html>error</html>", {
              status: 200,
              headers: { "content-type": "text/html" },
            }),
        );

      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(ImageGenerationService.makeLayerForTest({ fetch: upstream })),
      );

      const ok = yield* service.generate({
        prompt: "neon city",
        provider: "pollinations",
        aspectRatio: "16:9",
      });
      expect(ok.provider).toBe("pollinations");
      expect(ok.mimeType).toBe("image/webp");
      expect(ok.fileName).toBe("generated-pollinations.webp");

      const badContentType = yield* Effect.flip(
        service.generate({
          prompt: "neon city",
          provider: "pollinations",
        }),
      );
      expect(badContentType.provider).toBe("pollinations");
      expect(badContentType.message).toContain("image content-type");
    }),
  );

  it.effect("local loopback HTTP posts OpenAI-compatible payload and rejects SSRF targets", () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async (input, init) => {
        expect(String(input)).toBe("http://127.0.0.1:7860/v1/images/generations");
        const body = JSON.parse(await new Response(init?.body).text());
        expect(body).toEqual({
          prompt: "retro robot",
          size: "1024x768",
          response_format: "b64_json",
        });
        return Response.json({ data: [{ b64_json: SAMPLE_PNG_BASE64 }] });
      });

      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(ImageGenerationService.makeLayerForTest({ fetch: upstream })),
      );

      const result = yield* service.generate({
        prompt: "retro robot",
        provider: "local",
        aspectRatio: "4:3",
        credentials: { localEndpointOrBin: "http://127.0.0.1:7860" },
      });
      expect(result.provider).toBe("local");
      expect(result.bytes).toEqual(SAMPLE_PNG_BYTES);

      const ssrfFailure = yield* Effect.flip(
        service.generate({
          prompt: "retro robot",
          provider: "local",
          credentials: { localEndpointOrBin: "http://169.254.169.254/latest/meta-data" },
        }),
      );
      expect(ssrfFailure.provider).toBe("local");
      expect(upstream).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("local CLI runner passes args and cleans up temp directory after completion", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;
      let observedTempDir = "";
      let existedDuringRun = false;
      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(
          ImageGenerationService.makeLayerForTest({
            runLocalCli: ({ command, args, outputPath }) =>
              Effect.gen(function* () {
                expect(command).toBe("/usr/local/bin/mflux-generate");
                expect(args).toEqual([
                  "--prompt",
                  "forest cabin",
                  "--width",
                  "1024",
                  "--height",
                  "1024",
                  "--output",
                  outputPath,
                ]);
                observedTempDir = pathService.dirname(outputPath);
                existedDuringRun = yield* fileSystem.exists(observedTempDir).pipe(Effect.orDie);
                return SAMPLE_PNG_BYTES;
              }),
          }),
        ),
      );

      const result = yield* service.generate({
        prompt: "forest cabin",
        provider: "local",
        credentials: { localEndpointOrBin: "/usr/local/bin/mflux-generate" },
      });
      expect(result.provider).toBe("local");
      expect(result.bytes).toEqual(SAMPLE_PNG_BYTES);
      expect(existedDuringRun).toBe(true);
      expect(yield* fileSystem.exists(observedTempDir)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("ImageGenerationService safety and fallback", () => {
  it.effect("sanitizes secret tokens from upstream HTTP errors", () =>
    Effect.gen(function* () {
      const secretToken = "cf-super-secret-token-xyz";
      const mockClient = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              {
                errors: [
                  {
                    message: `Auth failed for ${secretToken} and Bearer another-tok and ?key=leaked-key`,
                  },
                ],
              },
              { status: 401 },
            ),
          ),
        ),
      );

      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(ImageGenerationService.makeLayerForTest({ httpClient: mockClient })),
      );

      const failure = yield* Effect.flip(
        service.generate({
          prompt: "cat",
          provider: "cloudflare",
          credentials: { cloudflareAccountId: "acct", cloudflareApiToken: secretToken },
        }),
      );

      expect(failure.status).toBe(401);
      expect(failure.message).not.toContain(secretToken);
      expect(failure.message).not.toContain("another-tok");
      expect(failure.message).not.toContain("leaked-key");
      expect(failure.message).toContain("[REDACTED]");
    }),
  );

  it.effect("rejects generated images larger than 15 MiB", () =>
    Effect.gen(function* () {
      const oversizedBytes = new Uint8Array(ImageGenerationService.MAX_GENERATED_IMAGE_BYTES + 1);
      const upstream = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(
          async () =>
            new Response(SAMPLE_PNG_BYTES, {
              status: 200,
              headers: {
                "content-type": "image/png",
                "content-length": String(ImageGenerationService.MAX_GENERATED_IMAGE_BYTES + 1),
              },
            }),
        )
        .mockImplementationOnce(
          async () =>
            new Response(oversizedBytes, {
              status: 200,
              headers: { "content-type": "image/png" },
            }),
        );

      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(ImageGenerationService.makeLayerForTest({ fetch: upstream })),
      );

      const headerRejected = yield* Effect.flip(
        service.generate({
          prompt: "huge",
          provider: "pollinations",
        }),
      );
      expect(headerRejected.message).toContain("exceeds");

      const bodyRejected = yield* Effect.flip(
        service.generate({
          prompt: "huge",
          provider: "pollinations",
        }),
      );
      expect(bodyRejected.message).toContain("exceeds");
    }),
  );

  it.effect("auto mode falls through from failing provider to the next configured provider", () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.includes("generativelanguage.googleapis.com")) {
          return Response.json(
            { error: { message: "quota exceeded for gem-secret" } },
            { status: 429 },
          );
        }
        if (url.includes("api.cloudflare.com")) {
          return Response.json({ success: true, result: { image: SAMPLE_PNG_BASE64 } });
        }
        return new Response("unexpected", { status: 500 });
      });

      const service = yield* ImageGenerationService.ImageGenerationService.pipe(
        Effect.provide(ImageGenerationService.makeLayerForTest({ fetch: upstream })),
      );

      const result = yield* service.generate({
        prompt: "ocean wave",
        provider: "auto",
        credentials: {
          geminiApiKey: "gem-secret",
          cloudflareAccountId: "acct-1",
          cloudflareApiToken: "cf-tok",
        },
      });

      expect(result.provider).toBe("cloudflare");
      expect(result.bytes).toEqual(SAMPLE_PNG_BYTES);
      expect(upstream).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect(
    "auto mode returns combined error when all fail, or setup guidance when none configured",
    () =>
      Effect.gen(function* () {
        const upstream = vi.fn<typeof fetch>(async () =>
          Response.json({ error: { message: "upstream down gem-key-1" } }, { status: 503 }),
        );

        const service = yield* ImageGenerationService.ImageGenerationService.pipe(
          Effect.provide(ImageGenerationService.makeLayerForTest({ fetch: upstream })),
        );

        const unconfigured = yield* Effect.flip(
          service.generate({ prompt: "tree", provider: "auto", credentials: {} }),
        );
        expect(unconfigured.message).toContain("Cloudflare");
        expect(unconfigured.message).toContain("Gemini");
        expect(unconfigured.message).toContain("OpenAI");
        expect(unconfigured.message).toContain("Pollinations");

        const allFailed = yield* Effect.flip(
          service.generate({
            prompt: "tree",
            provider: "auto",
            credentials: {
              geminiApiKey: "gem-key-1",
              openaiApiKey: "oai-key-2",
            },
          }),
        );
        expect(allFailed.message).toContain("[gemini]");
        expect(allFailed.message).toContain("[openai]");
        expect(allFailed.message).not.toContain("gem-key-1");
        expect(allFailed.message).not.toContain("oai-key-2");
      }),
  );
});
