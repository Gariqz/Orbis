import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type EmailDraftReply,
  type SkillForgeEntry,
  type WhatsAppContactState,
  type WhatsAppInboxMessage,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer } from "effect/ai";

import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as EmailGatewayService from "../../../workspace/EmailGatewayService.ts";
import * as SkillForgeService from "../../../workspace/SkillForgeService.ts";
import * as WhatsAppAutoReplyService from "../../../workspace/WhatsAppAutoReplyService.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { OrbisToolkit } from "./tools.ts";

const threadId = ThreadId.make("mcp-orbis-thread");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("mcp-orbis-environment"),
  requestNamespace: "mcp-orbis-session",
  thread: {
    threadId,
    providerSessionId: "mcp-orbis-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-orbis-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-orbis-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const layerOrbisServer = McpHttpServer.layerOrbisToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(NodeServices.layer),
);

const sampleSkill: SkillForgeEntry = {
  slug: "verify-build",
  name: "Verify Build",
  description: "Run typecheck and targeted tests.",
  triggers: ["verify", "typecheck"],
  bodyMarkdown: "1. Run vp run typecheck.",
  version: 1,
  scope: "global",
  projectKey: null,
  enabled: true,
  source: "manual",
  usageCount: 2,
  createdAt: "2026-12-27T00:00:00.000Z",
  updatedAt: "2026-12-27T00:00:00.000Z",
};

const sampleEmailDraft: EmailDraftReply = {
  id: "emdraft-1",
  uid: "42",
  fromAddress: "alice@example.com",
  subject: "Re: Invoice",
  originalSnippet: "Please confirm receipt.",
  draftBody: "Confirmed, thanks!",
  status: "pending",
  createdAt: "2026-12-27T00:00:00.000Z",
  sentAt: null,
};

const sampleWaMessages: ReadonlyArray<WhatsAppInboxMessage> = [
  {
    id: "wam_1",
    jid: "628111@s.whatsapp.net",
    contactName: "Budi",
    isGroup: false,
    direction: "in",
    messageType: "text",
    body: "Are we still on for 3pm?",
    mediaSummary: null,
    createdAt: "2026-12-27T05:00:00.000Z",
  },
  {
    id: "wam_2",
    jid: "628222@s.whatsapp.net",
    contactName: "Siti",
    isGroup: false,
    direction: "in",
    messageType: "text",
    body: "Thanks for the update!",
    mediaSummary: null,
    createdAt: "2026-12-27T03:00:00.000Z",
  },
];

const sampleWaContacts: ReadonlyArray<WhatsAppContactState> = [
  {
    jid: "628111@s.whatsapp.net",
    contactName: "Budi",
    pausedUntil: null,
    manualPause: false,
    repliesInWindow: 0,
    lastIncomingAt: "2026-12-27T05:00:00.000Z",
    lastReplyAt: "2026-12-27T04:00:00.000Z",
    updatedAt: "2026-12-27T05:00:00.000Z",
  },
  {
    jid: "628222@s.whatsapp.net",
    contactName: "Siti",
    pausedUntil: null,
    manualPause: false,
    repliesInWindow: 1,
    lastIncomingAt: "2026-12-27T03:00:00.000Z",
    lastReplyAt: "2026-12-27T03:30:00.000Z",
    updatedAt: "2026-12-27T03:30:00.000Z",
  },
];

function callOrbisTool(
  name: string,
  args: Record<string, unknown>,
  overrideScope: McpInvocationContext.McpInvocationScope = scope,
) {
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, overrideScope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });
}

it("advertises clean JSON schemas for all 6 orbis tools", () => {
  for (const tool of Object.values(OrbisToolkit.tools)) {
    const schema = advertisedJsonSchema(tool) as {
      type?: string;
      properties?: Record<string, unknown>;
    };
    expect(schema.type, tool.name).toBe("object");
    expect(schema.properties, tool.name).toBeDefined();
  }
});

it.effect("returns clean { available: false, message } when optional services are missing", () =>
  Effect.gen(function* () {
    const calls = [
      yield* callOrbisTool("orbis_skills_list", {}),
      yield* callOrbisTool("orbis_skills_upsert", {
        name: "Test Skill",
        description: "Desc",
        bodyMarkdown: "Body",
      }),
      yield* callOrbisTool("orbis_email_search", { query: "invoice" }),
      yield* callOrbisTool("orbis_email_draft", {
        to: "alice@example.com",
        subject: "Hello",
        body: "Draft text",
      }),
      yield* callOrbisTool("orbis_whatsapp_inbox", {}),
      yield* callOrbisTool("orbis_whatsapp_draft_reply", {
        chatId: "628111@s.whatsapp.net",
        body: "Draft reply",
      }),
    ];

    for (const res of calls) {
      expect(res.isError).toBe(false);
      expect(res.structuredContent).toMatchObject({
        available: false,
        message: expect.stringContaining("unavailable"),
      });
    }
  }).pipe(Effect.provide(layerOrbisServer)),
);

it.effect("enforces orchestration capability and read-only client guards", () =>
  Effect.gen(function* () {
    const noCapScope: McpInvocationContext.McpInvocationScope = {
      ...scope,
      capabilities: new Set(),
    };
    const readOnlyClientScope: McpInvocationContext.McpInvocationScope = {
      ...scope,
      client: {
        sessionId: "client-1",
        label: "Read-only test client",
        access: "read-only",
        linked: false,
      },
    };

    const readDenied = yield* callOrbisTool("orbis_skills_list", {}, noCapScope);
    expect(readDenied.isError).toBe(true);
    expect((readDenied.content[0] as { text: string }).text).toContain("capability_denied");

    const writeDenied = yield* callOrbisTool(
      "orbis_email_draft",
      { to: "alice@example.com", subject: "Hi", body: "Draft" },
      readOnlyClientScope,
    );
    expect(writeDenied.isError).toBe(true);
    expect((writeDenied.content[0] as { text: string }).text).toContain("capability_denied");
  }).pipe(Effect.provide(layerOrbisServer)),
);

it.effect(
  "executes SkillForge, EmailGateway (draft-only), and WhatsApp (draft-only) tools with mock services",
  () =>
    Effect.gen(function* () {
      let emailSendAttempted = false;
      let waApproveAttempted = false;
      let capturedEmailDraftInput: EmailGatewayService.EmailGatewayService["Service"]["createDraft"] extends (
        input: infer I,
      ) => unknown
        ? I | null
        : null = null;

      const mockSkillForge = SkillForgeService.SkillForgeService.of({
        listSkills: (query) =>
          Effect.succeed({
            skills: query?.query
              ? [sampleSkill, { ...sampleSkill, slug: "other", name: "Other" }].filter((s) =>
                  s.name.toLowerCase().includes(query.query!.toLowerCase()),
                )
              : [sampleSkill, { ...sampleSkill, slug: "second-skill", name: "Second Skill" }],
          }),
        upsertSkill: (input) =>
          Effect.succeed({
            skill: {
              ...sampleSkill,
              name: input.name,
              description: input.description,
              bodyMarkdown: input.bodyMarkdown,
              triggers: [...(input.triggers ?? [])],
              scope: input.scope ?? "global",
              enabled: input.enabled ?? true,
            },
          }),
        setSkillEnabled: () => Effect.die("unused"),
        deleteSkill: () => Effect.die("unused"),
        importSkillMarkdown: () => Effect.die("unused"),
        exportSkillMarkdown: () => Effect.die("unused"),
        crystallizeFromRun: () => Effect.die("unused"),
        refineSkillFromCorrection: () => Effect.die("unused"),
        recordSkillOutcome: () => Effect.die("unused"),
        setSkillTrusted: () => Effect.die("unused"),
        getSkillMetadata: () => Effect.die("unused"),
        retrieveProgressiveSkills: () => Effect.succeed(""),
        getUserStyleProfile: () => Effect.die("unused"),
        updateUserStyleProfile: () => Effect.die("unused"),
        clearUserStyleProfile: () => Effect.die("unused"),
      });

      const mockEmailGateway = EmailGatewayService.EmailGatewayService.of({
        fetchDigest: () =>
          Effect.succeed({
            enabled: true,
            fetchedAt: "2026-12-27T05:00:00.000Z",
            items: [
              {
                uid: "42",
                from: "billing@acme.test",
                subject: "March Invoice",
                date: "2026-12-27",
                snippet: "Please pay invoice #42.",
              },
              {
                uid: "43",
                from: "news@daily.test",
                subject: "Weekly Newsletter",
                date: "2026-12-27",
                snippet: "Top stories this week.",
              },
            ],
          }),
        listDrafts: () => Effect.succeed({ drafts: [] }),
        createDraft: (input) => {
          capturedEmailDraftInput = input;
          return Effect.succeed({
            draft: {
              ...sampleEmailDraft,
              uid: input.uid,
              fromAddress: input.fromAddress,
              subject: input.subject,
              draftBody: input.draftBody,
            },
          });
        },
        approveAndSendDraft: () => {
          emailSendAttempted = true;
          return Effect.die("must never auto-send");
        },
        dismissDraft: () => Effect.die("unused"),
      });

      const mockWhatsApp = WhatsAppAutoReplyService.WhatsAppAutoReplyService.of({
        handleIncomingMessage: () => Effect.void,
        recordHumanTakeover: () => Effect.void,
        bindTransport: () => Effect.void,
        listInbox: () =>
          Effect.succeed({
            messages: [...sampleWaMessages],
            contacts: [...sampleWaContacts],
            globalPaused: false,
            pendingDraftCount: 0,
            escalatedDraftCount: 0,
          }),
        listDrafts: () => Effect.succeed({ drafts: [], globalPaused: false }),
        approveDraft: () => {
          waApproveAttempted = true;
          return Effect.die("must never auto-send");
        },
        dismissDraft: () => Effect.die("unused"),
        setContactTakeover: () => Effect.die("unused"),
        setGlobalPause: () => Effect.die("unused"),
      });

      const withMocks = <A, E, R>(eff: Effect.Effect<A, E, R>) =>
        eff.pipe(
          Effect.provideService(SkillForgeService.SkillForgeService, mockSkillForge),
          Effect.provideService(EmailGatewayService.EmailGatewayService, mockEmailGateway),
          Effect.provideService(WhatsAppAutoReplyService.WhatsAppAutoReplyService, mockWhatsApp),
        );

      const skillsListRes = yield* withMocks(
        callOrbisTool("orbis_skills_list", { query: "verify", limit: 1 }),
      );
      expect(skillsListRes.isError).toBe(false);
      expect(skillsListRes.structuredContent).toMatchObject({
        available: true,
        totalCount: 1,
        skills: [{ slug: "verify-build" }],
      });

      const skillsUpsertRes = yield* withMocks(
        callOrbisTool("orbis_skills_upsert", {
          name: "Deploy Check",
          description: "Pre-deploy checklist",
          bodyMarkdown: "## Checklist\n1. Verify migrations.",
          triggers: ["deploy"],
          scope: "project",
          enabled: true,
        }),
      );
      expect(skillsUpsertRes.isError).toBe(false);
      expect(skillsUpsertRes.structuredContent).toMatchObject({
        available: true,
        skill: { name: "Deploy Check", scope: "project", triggers: ["deploy"] },
      });

      const emailSearchRes = yield* withMocks(
        callOrbisTool("orbis_email_search", { query: "invoice", limit: 5 }),
      );
      expect(emailSearchRes.isError).toBe(false);
      expect(emailSearchRes.structuredContent).toMatchObject({
        available: true,
        enabled: true,
        items: [{ uid: "42", subject: "March Invoice" }],
      });

      const emailDraftRes = yield* withMocks(
        callOrbisTool("orbis_email_draft", {
          to: "alice@example.com",
          subject: "Re: March Invoice",
          body: "Received, processing today.",
          replyToUid: "42",
        }),
      );
      expect(emailDraftRes.isError).toBe(false);
      expect(emailDraftRes.structuredContent).toMatchObject({
        available: true,
        draft: {
          uid: "42",
          fromAddress: "alice@example.com",
          status: "pending",
          sentAt: null,
        },
      });
      expect(capturedEmailDraftInput).toMatchObject({
        uid: "42",
        fromAddress: "alice@example.com",
        draftBody: "Received, processing today.",
      });
      expect(emailSendAttempted).toBe(false);

      const waInboxRes = yield* withMocks(
        callOrbisTool("orbis_whatsapp_inbox", { unreadOnly: true }),
      );
      expect(waInboxRes.isError).toBe(false);
      expect(waInboxRes.structuredContent).toMatchObject({
        available: true,
        messages: [{ id: "wam_1", jid: "628111@s.whatsapp.net" }],
      });

      const waDraftRes = yield* withMocks(
        callOrbisTool("orbis_whatsapp_draft_reply", {
          messageId: "wam_1",
          body: "Yes, see you at 3pm!",
        }),
      );
      expect(waDraftRes.isError).toBe(false);
      expect(waDraftRes.structuredContent).toMatchObject({
        available: true,
        persisted: true,
        draft: {
          jid: "628111@s.whatsapp.net",
          contactName: "Budi",
          incomingSummary: "Are we still on for 3pm?",
          draftText: "Yes, see you at 3pm!",
          source: "manual",
          status: "pending",
        },
      });
      expect(waApproveAttempted).toBe(false);

      const sql = yield* SqlClient.SqlClient;
      const savedRows = yield* sql<{ jid: string; draft_text: string; status: string }>`
      SELECT jid, draft_text, status FROM whatsapp_draft_replies
    `;
      expect(savedRows).toEqual([
        {
          jid: "628111@s.whatsapp.net",
          draft_text: "Yes, see you at 3pm!",
          status: "pending",
        },
      ]);
    }).pipe(
      Effect.provide(layerOrbisServer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
);
