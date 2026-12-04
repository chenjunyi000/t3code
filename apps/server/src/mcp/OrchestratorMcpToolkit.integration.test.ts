import * as NodeURL from "node:url";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type AgentTeamProfile,
  AgentTeamProfileId,
  CommandId,
  EnvironmentId,
  EventId,
  isProviderNativeSubagentThread,
  MessageId,
  type ModelSelection,
  OrchestratorMcpDelegateTaskResult,
  OrchestratorMcpFailure,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpThreadReadResult,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HandoffTestkit from "../peer/handoff/ThreadHandoff.testkit.ts";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { McpSchema, McpServer } from "effect/ai";

import { CodexOrchestratorReplayHarness } from "../orchestration-v2/Adapters/CodexAdapterV2.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import {
  decodeProviderReplayNdjson,
  materializeReplayTranscriptWorkspace,
} from "@t3tools/provider-testing/replayTranscript";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";

const layerOrchestratorToolkit = McpHttpServer.layerOrchestratorToolkit.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
);

/** A task delegated here always has a local child thread. */
const localChild = (childThreadId: ThreadId | null): ThreadId => {
  if (childThreadId === null) throw new Error("expected a local delegated child");
  return childThreadId;
};

// Effect returns a declared tool failure as `isError` with its encoded payload
// as JSON text, never as `structuredContent`.

const parentThreadId = ThreadId.make("thread:mcp-orchestrator-parent");
const projectId = ProjectId.make("project:mcp-orchestrator");
const codexInstanceId = ProviderInstanceId.make("codex");
const codexModel = "gpt-5.4";
const parentPrompt = "Keep this parent turn active while orchestration tools are tested.";
const delegatedPrompt = "Inspect the delegated API boundary and return the result.";
const delegatedResult = "Delegated API boundary inspected.";
const cancellationPrompt = "Remain active until the parent cancels this delegated task.";
const queuedFollowupPrompt = "Complete the queued follow-up and return the final result.";
const queuedFollowupResult = "Queued delegated follow-up completed.";
const decodeThreadRead = Schema.decodeUnknownEffect(OrchestratorMcpThreadReadResult);
const longFollowupResult = "Long delegated follow-up line. ".repeat(1_500);

const decodeDelegateTaskResult = Schema.decodeUnknownEffect(OrchestratorMcpDelegateTaskResult);
const decodeFailure = Schema.decodeUnknownSync(OrchestratorMcpFailure);
const decodeThreadInterruptResult = Schema.decodeUnknownEffect(
  OrchestratorMcpThreadInterruptResult,
);
const decodeThreadSendResult = Schema.decodeUnknownEffect(OrchestratorMcpThreadSendResult);

const codexSelection = {
  instanceId: codexInstanceId,
  model: codexModel,
} satisfies ModelSelection;

const delegatedTaskStatusTranscriptFile = new URL(
  "../orchestration-v2/testkit/fixtures/delegated_task_status/codex_transcript.ndjson",
  import.meta.url,
);

const readDelegatedTaskStatusTranscript = Effect.fn("readDelegatedTaskStatusTranscript")(
  function* (followupResult: string) {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(NodeURL.fileURLToPath(delegatedTaskStatusTranscriptFile));
    // The recording names the parent, then the child, after the fixture's titles; this test's differ.
    const threadNames = ["MCP replay parent", delegatedPrompt];
    const transcript = yield* decodeProviderReplayNdjson(
      text
        .replaceAll(queuedFollowupResult, followupResult)
        .replace(
          /"name":"Replay fixture: delegated_task_status"/g,
          () => `"name":${JSON.stringify(threadNames.shift())}`,
        ),
    );
    // The recording ends when the recorder closes the app-server while the parent
    // turn is still open. This test keeps acting as that parent afterwards, and
    // replaying the exit would kill the shared process and fail the parent run.
    return {
      ...transcript,
      entries: transcript.entries.filter((entry) => entry.type !== "runtime_exit"),
    };
  },
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

function makeProviderSnapshot(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly optionDescriptors?: ReadonlyArray<ProviderOptionDescriptor>;
}): ServerProvider {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-06-17T00:00:00.000Z",
    models: [
      {
        slug: input.model,
        name: input.model,
        isCustom: false,
        capabilities:
          input.optionDescriptors === undefined
            ? null
            : { optionDescriptors: input.optionDescriptors },
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "orchestrator-mcp-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "orchestrator-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const layerMemorySecretStore = Layer.sync(ServerSecretStore.ServerSecretStore, () => {
  const stored = new Map<string, Uint8Array>();
  return ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.succeed(Option.fromNullishOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    create: (name, value) => Effect.sync(() => void stored.set(name, value)),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = stored.get(name);
        if (existing) return existing;
        const value = new Uint8Array(bytes).fill(7);
        stored.set(name, value);
        return value;
      }),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
});

const layerUnusedScheduledTaskStub = Layer.succeed(
  ScheduledTaskService.ScheduledTaskService,
  ScheduledTaskService.ScheduledTaskService.of({
    list: () => Effect.succeed({ tasks: [] }),
    subscribeList: () => Stream.succeed({ tasks: [] }),
    upsert: () => Effect.die("ScheduledTaskService.upsert is unused in this test"),
    setEnabled: () => Effect.die("ScheduledTaskService.setEnabled is unused in this test"),
    delete: () => Effect.die("ScheduledTaskService.delete is unused in this test"),
    deleteForThread: () => Effect.die("unused in this test"),
    moveThreadTasks: () => Effect.die("unused in this test"),
    runNow: () => Effect.die("ScheduledTaskService.runNow is unused in this test"),
    rotateWebhookToken: () => Effect.die("unused in this test"),
    listWebhookDeliveries: () => Effect.die("unused in this test"),
    getWebhookDelivery: () => Effect.die("unused in this test"),
    triggerWebhook: () => Effect.die("unused in this test"),
  }),
);

describe("orchestrator MCP toolkit", () => {
  it.live.each([
    { label: "binds team assignments and serializes failed worker replacement", routing: false },
    { label: "routes within the saved team roster and replays keyed requests", routing: true },
  ])("$label", ({ routing }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "mcp-assignment-" });
      const dbPath = path.join(cwd, "state.sqlite");
      const preparations = yield* Ref.make(0);
      const preflights = yield* Ref.make(0);
      const raced = yield* Deferred.make<void>();
      const firstPreflight = yield* Deferred.make<void>();
      const originalBound = yield* Deferred.make<void>();
      const firstReplacementPreflight = yield* Ref.make<number | undefined>(undefined);
      const replacementRaced = yield* Deferred.make<void>();
      const profileId = AgentTeamProfileId.make("team_assignments");
      const driver = ProviderDriverKind.make("codex");
      const blockedInstance = ProviderInstanceId.make("codex-worker-disabled");
      const leadProvider = makeProviderSnapshot({
        instanceId: codexInstanceId,
        driver,
        model: codexModel,
      });
      const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([leadProvider]);
      const layerAdapter = ProviderAdapterRegistry.layerFromAdapters(
        [codexInstanceId, blockedInstance].map(
          (instanceId): ProviderAdapter.ProviderAdapterV2["Service"] => ({
            instanceId,
            driver,
            getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
            planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
            openSession: () => Effect.die("The test does not start a provider process."),
          }),
        ),
      );
      const makeLayer = () => {
        const database = SqlitePersistence.layerFromPath(dbPath).pipe(
          Layer.provide(NodeServices.layer),
        );
        const orchestration = ProviderReplayHarness.layerWithRegistry(
          { name: "durable-assignment", runtimePolicyOverride: { cwd } },
          layerAdapter,
          { databaseLayer: database, runEffectWorker: false },
        );
        const threads = ThreadManagementService.layer.pipe(
          Layer.provide(orchestration),
          Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(database))),
        );
        return McpHttpServer.layerOrchestratorToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provideMerge(orchestration),
          Layer.provideMerge(threads),
          Layer.provide(layerAdapter),
          Layer.provide(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              isNonGitProject: () => Effect.succeed(true),
              childWorktreeRepositories: () =>
                Effect.gen(function* () {
                  const count = yield* Ref.updateAndGet(preflights, (value) => value + 1);
                  if (count === 1) yield* Deferred.succeed(firstPreflight, undefined);
                  if (count >= 3) yield* Deferred.succeed(raced, undefined);
                  yield* Deferred.await(raced);
                  if (count === 1) yield* Deferred.await(originalBound);
                  const replacementStart = yield* Ref.get(firstReplacementPreflight);
                  if (replacementStart !== undefined && count === replacementStart + 1) {
                    yield* Deferred.succeed(replacementRaced, undefined);
                  }
                  if (count === replacementStart) yield* Deferred.await(replacementRaced);
                  return undefined;
                }),
              prepareRun: () => Ref.update(preparations, (value) => value + 1),
            }),
          ),
          Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
          Layer.provide(
            Layer.mock(ProviderRegistry)({
              getProviders: Ref.get(providers),
              refreshInstance: () => Ref.get(providers),
              refreshWorkspaceSnapshot: () => Ref.get(providers),
            }),
          ),
          Layer.provide(layerUnusedScheduledTaskStub),
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({ workspaceScanDirectory: Effect.succeed }),
          ),
          Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
          Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
          Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
          Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
          Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
          Layer.provide(HandoffTestkit.layerUnused),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
      };
      const invoke = Effect.fnUntraced(function* (
        args: Record<string, unknown>,
        threadId = parentThreadId,
        session = "first-session",
        toolName: "delegate_task" | "task_cancel" = "delegate_task",
      ) {
        const server = yield* McpServer.McpServer;
        return yield* server.callTool({ name: toolName, arguments: args }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            environmentId: EnvironmentId.make("environment:assignments"),
            requestNamespace: session,
            thread: { threadId, providerSessionId: session, providerInstanceId: codexInstanceId },
            client: undefined,
            capabilities: new Set(["orchestration"] as const),
            issuedAt: 1,
          }),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      });
      const failureCode = (response: Effect.Success<ReturnType<typeof invoke>>) => {
        expect(response.isError).toBe(true);
        const [content] = response.content;
        return decodeFailure(content?.type === "text" ? JSON.parse(content.text) : undefined).code;
      };
      const openThread = Effect.fnUntraced(function* (threadId: ThreadId) {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`create:${threadId}`),
          threadId,
          projectId,
          title: "Assignment owner",
          modelSelection: codexSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
      });
      const defaultProfile = {
        name: "Assignment team",
        lead: codexSelection,
        workers: [codexSelection],
      };
      const startTeam = Effect.fnUntraced(function* (
        threadId: ThreadId,
        name: string,
        profile: AgentTeamProfile = defaultProfile,
      ) {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({
          agentTeamProfiles: { [profileId]: profile },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`start:${threadId}:${name}`),
          threadId,
          messageId: MessageId.make(`message:${threadId}:${name}`),
          text: "Run the team review.",
          attachments: [],
          context: { version: 1, records: [], agentTeamProfileId: profileId },
          dispatchMode: { type: "start_immediately" },
        });
      });
      if (routing) {
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          const disabled = { instanceId: blockedInstance, model: codexModel };
          const missing = { ...codexSelection, model: "removed-model" };
          const badOptions = {
            ...codexSelection,
            model: "worker-with-options",
            options: [{ id: "fast", value: "invalid" }],
          };
          const preferred = { ...codexSelection, model: "preferred-worker" };
          const backup = { ...codexSelection, model: "backup-worker" };
          const optionsModel = {
            slug: badOptions.model,
            name: badOptions.model,
            isCustom: false,
            capabilities: {
              optionDescriptors: [{ type: "boolean", id: "fast", label: "Fast mode" }],
            },
          } satisfies ServerProvider["models"][number];
          const setCatalog = (models: ReadonlyArray<string>) =>
            Ref.set(providers, [
              {
                ...leadProvider,
                models: [
                  ...leadProvider.models,
                  optionsModel,
                  ...models.map((slug) => ({
                    slug,
                    name: slug,
                    isCustom: false,
                    capabilities: null,
                  })),
                ],
              },
              { ...leadProvider, instanceId: blockedInstance },
            ]);
          yield* settings.updateSettings({
            providerInstances: { [blockedInstance]: { driver, enabled: true } },
            projectSettingsOverrides: {
              [projectId]: { providerInstances: { [blockedInstance]: { enabled: false } } },
            },
          });
          yield* setCatalog([preferred.model, backup.model]);
          yield* openThread(parentThreadId);
          yield* startTeam(parentThreadId, "routing", {
            ...defaultProfile,
            routingPolicy: "available",
            workers: [disabled, missing, badOptions, preferred, backup],
          });
          yield* settings.updateSettings({ agentTeamProfiles: { [profileId]: defaultProfile } });

          const base = { task: "Review the API.", files: [], readOnly: true };
          const keyed = { ...base, assignmentKey: "automatic" };
          const request = { ...base, clientRequestId: "automatic-client-request" };
          const routed = yield* decodeDelegateTaskResult((yield* invoke(keyed)).structuredContent);
          const requested = yield* decodeDelegateTaskResult(
            (yield* invoke(request)).structuredContent,
          );
          expect(routed.model).toBe(preferred.model);
          expect(requested.model).toBe(preferred.model);

          const selectedPreferred = {
            providerInstanceId: codexInstanceId,
            model: preferred.model,
          };
          expect(failureCode(yield* invoke({ ...keyed, target: selectedPreferred }))).toBe(
            "assignment_conflict",
          );
          expect(failureCode(yield* invoke({ ...request, target: selectedPreferred }))).toBe(
            "assignment_conflict",
          );
          expect(failureCode(yield* invoke({ ...base, target: { model: missing.model } }))).toBe(
            "model_unavailable",
          );
          const outsideRoster = yield* invoke({ ...base, target: { model: codexModel } });
          expect(failureCode(outsideRoster)).toBe("orchestration_error");
          expect(JSON.stringify(outsideRoster.content)).toContain("must be listed");
          const explicit = yield* invoke({ ...base, target: { model: backup.model } });
          expect((yield* decodeDelegateTaskResult(explicit.structuredContent)).model).toBe(
            backup.model,
          );

          yield* Ref.set(providers, [{ ...leadProvider, installed: false }]);
          for (const [args, original] of [
            [keyed, routed],
            [request, requested],
          ] as const) {
            const replay = yield* decodeDelegateTaskResult((yield* invoke(args)).structuredContent);
            expect(replay.taskId).toBe(original.taskId);
            expect(replay.model).toBe(preferred.model);
          }

          yield* setCatalog([backup.model]);
          const rerouted = yield* decodeDelegateTaskResult((yield* invoke(base)).structuredContent);
          expect(rerouted.model).toBe(backup.model);
          yield* setCatalog([]);
          const unavailable = yield* invoke(base);
          expect(failureCode(unavailable)).toBe("provider_unavailable");
          expect(JSON.stringify(unavailable.content)).toContain(
            "No worker in this run's agent team",
          );

          const legacyThread = ThreadId.make("thread:mcp-legacy-team");
          yield* setCatalog([backup.model]);
          yield* openThread(legacyThread);
          yield* startTeam(legacyThread, "legacy", {
            ...defaultProfile,
            workers: [missing, backup],
          });
          expect(failureCode(yield* invoke(base, legacyThread))).toBe("model_unavailable");
          const legacyOverride = yield* invoke(
            { ...base, target: { model: backup.model } },
            legacyThread,
          );
          expect((yield* decodeDelegateTaskResult(legacyOverride.structuredContent)).model).toBe(
            backup.model,
          );
        }).pipe(Effect.provide(makeLayer()), Effect.scoped);
        return;
      }
      const assignment = {
        assignmentKey: "review-api",
        task: "Review the API.",
        title: "API review",
        files: ["docs/", "src"],
        isolation: "worktree",
      };
      const equivalent = {
        ...assignment,
        assignmentKey: " review-api ",
        task: " Review the API. ",
        title: "API review\nExtra title text",
        files: ["src", "docs", "src"],
        dependsOn: [],
        readOnly: false,
        mode: "async",
        role: "general",
        runtimeMode: "inherit",
        interactionMode: "inherit",
        target: JSON.stringify({ model: codexModel, providerInstanceId: codexInstanceId }),
        clientRequestId: "independent-request-id",
      };
      const original = yield* Effect.gen(function* () {
        yield* openThread(parentThreadId);
        yield* startTeam(parentThreadId, "root");
        const invalid = yield* invoke({
          assignmentKey: assignment.assignmentKey,
          task: assignment.task,
        });
        expect(failureCode(invalid)).toBe("orchestration_error");

        const conflicting = yield* invoke({ ...assignment, task: "Use a different brief." }).pipe(
          Effect.forkScoped,
        );
        // Hold the conflicting call in workspace preflight while the equivalent calls commit.
        yield* Deferred.await(firstPreflight);
        const [first, second] = yield* Effect.all([invoke(assignment), invoke(equivalent)], {
          concurrency: "unbounded",
        }).pipe(Effect.ensuring(Deferred.succeed(originalBound, undefined)));
        expect(first.isError).toBeFalsy();
        expect(second.isError).toBeFalsy();
        const initial = yield* decodeDelegateTaskResult(first.structuredContent);
        const replay = yield* decodeDelegateTaskResult(second.structuredContent);
        expect(replay.taskId).toBe(initial.taskId);
        expect(replay.childThreadId).toBe(initial.childThreadId);
        expect(failureCode(yield* Fiber.join(conflicting))).toBe("assignment_conflict");
        expect(yield* Ref.get(preparations)).toBe(1);
        return initial;
      }).pipe(Effect.provide(makeLayer()), Effect.scoped);

      const abandoned = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const events = yield* EventSink.EventSinkV2;
        const parent = yield* orchestrator.getThreadRecords(parentThreadId, ["runs", "subagents"]);
        const [root] = parent.runs;
        expect(parent.subagents.map((task) => task.id)).toEqual([original.taskId]);
        const now = yield* DateTime.now;
        const reviewMessageId = MessageId.make("message:assignment-review");
        yield* events.writeWithEffects({
          events: [
            {
              id: EventId.make("assignment-owner-root-completed"),
              type: "run.updated",
              threadId: parentThreadId,
              runId: root!.id,
              occurredAt: now,
              payload: {
                ...root!,
                status: "completed",
                completedAt: now,
                delegatedCompletion: {
                  disposition: "open",
                  nextGeneration: 2,
                  delivery: {
                    generation: 1,
                    messageId: reviewMessageId,
                    taskIds: [original.taskId],
                  },
                },
              },
            },
          ],
          effects: [],
        });
        const turn = yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "agent",
          creationSource: "server",
          commandId: CommandId.make("start-assignment-review-turn"),
          threadId: parentThreadId,
          messageId: reviewMessageId,
          text: "Review the worker result.",
          attachments: [],
          delegatedCompletion: { parentRunId: root!.id, generation: 1, taskIds: [original.taskId] },
          dispatchMode: { type: "queue_after_active" },
        });
        const reviewRun = turn.storedEvents.find(
          ({ event }) => event.type === "run.created",
        )?.event;
        expect(reviewRun?.type === "run.created" && reviewRun.payload.agentTeam?.rootRunId).toBe(
          root!.id,
        );
        const replay = yield* invoke(equivalent, parentThreadId, "review-session");
        const result = yield* decodeDelegateTaskResult(replay.structuredContent);
        expect(result.taskId).toBe(original.taskId);
        expect(result.childThreadId).toBe(original.childThreadId);
        for (const changed of [
          { task: "Review another API." },
          { files: ["other"] },
          { readOnly: true },
          { dependsOn: [original.taskId] },
          { title: "A different title" },
          { isolation: "shared" },
          { runtimeMode: "approval-required" },
          { target: { model: "a different model" } },
        ]) {
          expect(failureCode(yield* invoke({ ...assignment, ...changed }))).toBe(
            "assignment_conflict",
          );
        }
        expect(yield* Ref.get(preparations)).toBe(1);
        expect(
          (yield* orchestrator.getThreadRecords(parentThreadId, ["subagents"])).subagents,
        ).toHaveLength(1);

        const legacy = { task: "Independent follow-up.", files: [] };
        const [legacyOne, legacyTwo] = yield* Effect.all([invoke(legacy), invoke(legacy)]);
        const firstLegacy = yield* decodeDelegateTaskResult(legacyOne.structuredContent);
        expect(firstLegacy.taskId).not.toBe(
          (yield* decodeDelegateTaskResult(legacyTwo.structuredContent)).taskId,
        );
        const separateOwner = yield* invoke(
          { ...assignment, isolation: "shared" },
          localChild(firstLegacy.childThreadId),
        );
        expect((yield* decodeDelegateTaskResult(separateOwner.structuredContent)).taskId).not.toBe(
          original.taskId,
        );

        const replacement = {
          task: "Redo the API review.",
          files: ["docs", "src"],
          isolation: "worktree",
          assignmentKey: "redo-review",
          replacement: { taskId: original.taskId },
        };
        const settleTask = Effect.fnUntraced(function* (
          taskId: typeof original.taskId,
          status: "completed" | "failed",
        ) {
          const { subagents } = yield* orchestrator.getThreadRecords(
            parentThreadId,
            ["subagents"],
            { subagentIds: [taskId] },
          );
          const task = subagents[0];
          if (task === undefined) return yield* Effect.die("The worker task is missing.");
          yield* events.writeWithEffects({
            events: [
              {
                id: EventId.make(`test-settle:${taskId}:${status}`),
                type: "subagent.updated",
                threadId: parentThreadId,
                nodeId: taskId,
                occurredAt: now,
                payload: { ...task, status, completedAt: now, updatedAt: now },
              },
            ],
            effects: [],
          });
        });
        expect(failureCode(yield* invoke(replacement))).toBe("orchestration_error");
        yield* settleTask(original.taskId, "completed");
        expect(failureCode(yield* invoke(replacement))).toBe("orchestration_error");
        const rejectedReview = {
          ...replacement,
          replacement: { ...replacement.replacement, failedReview: true },
        };
        expect(
          failureCode(yield* invoke(rejectedReview, localChild(firstLegacy.childThreadId))),
        ).toBe("orchestration_error");
        yield* Ref.set(firstReplacementPreflight, (yield* Ref.get(preflights)) + 1);
        const [retryOne, retryReplay] = yield* Effect.all(
          [invoke(rejectedReview), invoke(rejectedReview, parentThreadId, "second-session")],
          { concurrency: "unbounded" },
        );
        const secondAttempt = yield* decodeDelegateTaskResult(retryOne.structuredContent);
        expect((yield* decodeDelegateTaskResult(retryReplay.structuredContent)).taskId).toBe(
          secondAttempt.taskId,
        );
        expect(secondAttempt.taskId).not.toBe(original.taskId);
        expect(yield* Ref.get(preparations)).toBe(2);
        expect(
          failureCode(yield* invoke({ ...rejectedReview, assignmentKey: "another-key" })),
        ).toBe("orchestration_error");
        expect(
          failureCode(yield* invoke({ ...rejectedReview, task: "Different instructions." })),
        ).toBe("assignment_conflict");

        const downstreamResponse = yield* invoke({
          task: "Apply the review findings.",
          files: ["follow-up"],
          dependsOn: [original.taskId],
        });
        const downstream = yield* decodeDelegateTaskResult(downstreamResponse.structuredContent);
        const downstreamThread = localChild(downstream.childThreadId);
        if (downstream.childRunId === null) return yield* Effect.die("No downstream run created.");
        yield* orchestrator.dispatch({
          type: "queued-run.start",
          commandId: CommandId.make("start-dependent-before-replacement-finishes"),
          threadId: downstreamThread,
          runId: downstream.childRunId,
        });
        expect(
          (yield* orchestrator.getThreadRecords(downstreamThread, ["runs"])).runs[0]?.status,
        ).toBe("queued");

        yield* settleTask(secondAttempt.taskId, "failed");
        yield* orchestrator.resumeQueuedRuns;
        expect(
          (yield* orchestrator.getThreadRecords(downstreamThread, ["runs"])).runs[0]?.status,
        ).toBe("queued");
        const thirdRequest = {
          task: "Retry the failed review.",
          files: ["docs", "src"],
          replacement: { taskId: secondAttempt.taskId },
        };
        const thirdResponse = yield* invoke(thirdRequest);
        const thirdAttempt = yield* decodeDelegateTaskResult(thirdResponse.structuredContent);
        const thirdReplay = yield* invoke(thirdRequest);
        expect((yield* decodeDelegateTaskResult(thirdReplay.structuredContent)).taskId).toBe(
          thirdAttempt.taskId,
        );
        yield* settleTask(thirdAttempt.taskId, "failed");
        const overLimit = yield* invoke({
          ...thirdRequest,
          replacement: { taskId: thirdAttempt.taskId },
        });
        expect(failureCode(overLimit)).toBe("orchestration_error");
        expect(JSON.stringify(overLimit.content)).toContain("limit of 3 attempts");
        yield* orchestrator.resumeQueuedRuns;
        expect(
          (yield* orchestrator.getThreadRecords(downstreamThread, ["runs"])).runs[0]?.status,
        ).toBe("failed");
        const { subagents: attempts } = yield* orchestrator.getThreadRecords(
          parentThreadId,
          ["subagents"],
          { subagentIds: [original.taskId, secondAttempt.taskId, thirdAttempt.taskId] },
        );
        expect(attempts.find((task) => task.id === original.taskId)).toMatchObject({
          status: "completed",
          supersededByTaskId: secondAttempt.taskId,
        });
        expect(attempts.find((task) => task.id === secondAttempt.taskId)).toMatchObject({
          replacesTaskId: original.taskId,
          supersededByTaskId: thirdAttempt.taskId,
          assignmentAttempt: 2,
        });
        expect(attempts.find((task) => task.id === thirdAttempt.taskId)).toMatchObject({
          replacesTaskId: secondAttempt.taskId,
          assignmentAttempt: 3,
        });

        const attemptResponse = yield* invoke({
          task: "Inspect the API.",
          files: [],
          readOnly: true,
        });
        expect(attemptResponse.isError, JSON.stringify(attemptResponse.content)).not.toBe(true);
        const abandoned = yield* decodeDelegateTaskResult(attemptResponse.structuredContent);
        const abandonedThread = localChild(abandoned.childThreadId);
        const {
          runs: [attemptRun],
        } = yield* orchestrator.getThreadRecords(abandonedThread, ["runs"]);
        if (attemptRun === undefined) return yield* Effect.die("No worker run created.");
        const beforeFailure = yield* events.latestSequence();
        yield* events.writeWithEffects({
          events: [
            {
              id: EventId.make("fail-unreplaced-team-worker"),
              type: "run.updated",
              threadId: abandonedThread,
              runId: attemptRun.id,
              occurredAt: now,
              payload: { ...attemptRun, status: "failed", completedAt: now },
            },
          ],
          effects: [],
        });
        yield* events.stream({ afterSequence: beforeFailure, eventType: "subagent.updated" }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "subagent.updated" &&
              event.payload.id === abandoned.taskId &&
              event.payload.status === "failed",
          ),
          Stream.runHead,
        );
        const cancel = yield* invoke(
          { taskId: abandoned.taskId, clientRequestId: "abandon-team-worker" },
          parentThreadId,
          "review-session",
          "task_cancel",
        );
        expect(cancel.structuredContent).toMatchObject({
          taskId: abandoned.taskId,
          status: "failed",
        });

        if (reviewRun?.type !== "run.created") return yield* Effect.die("No review run created.");
        yield* events.writeWithEffects({
          events: [
            {
              id: EventId.make("assignment-owner-review-completed"),
              type: "run.updated",
              threadId: parentThreadId,
              runId: reviewRun.payload.id,
              occurredAt: now,
              payload: { ...reviewRun.payload, status: "completed", completedAt: now },
            },
          ],
          effects: [],
        });
        yield* startTeam(parentThreadId, "new-root");
        const foreignTeam = yield* invoke({ ...rejectedReview, isolation: "shared" });
        expect(failureCode(foreignTeam)).toBe("orchestration_error");
        expect(JSON.stringify(foreignTeam.content)).toContain("current named team task");
        const separateRoot = yield* invoke({ ...assignment, isolation: "shared" });
        expect((yield* decodeDelegateTaskResult(separateRoot.structuredContent)).taskId).not.toBe(
          original.taskId,
        );
        return abandoned.taskId;
      }).pipe(Effect.provide(makeLayer()), Effect.scoped);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { subagents } = yield* orchestrator.getThreadRecords(parentThreadId, ["subagents"], {
          subagentIds: [abandoned],
        });
        expect(subagents[0]).toMatchObject({
          id: abandoned,
          status: "failed",
          failureReviewClosed: true,
        });
      }).pipe(Effect.provide(makeLayer()), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live.each([
    { label: "distinct", result: queuedFollowupResult, latestSummary: queuedFollowupResult },
    { label: "identical", result: delegatedResult, latestSummary: null },
    { label: "emoji", result: "😀", latestSummary: "😀" },
    { label: "long", result: longFollowupResult, latestSummary: longFollowupResult },
  ])("reports $label child results", ({ result, latestSummary }) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("delegated-task-status");
      const rawTranscript = yield* readDelegatedTaskStatusTranscript(result);
      const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
        materializeReplayTranscriptWorkspace(rawTranscript, cwd),
      );
      const layerOrchestrator = ProviderReplayHarness.layerProviderReplay(
        {
          name: "delegated-task-status/codex",
          transcript,
          commands: [],
          runtimePolicyOverride: { cwd },
        },
        CodexOrchestratorReplayHarness,
      );
      // SQL spans carry no bound parameters, so this records which thread each tool read.
      const threadRecordReads: Array<{
        readonly threadId: ThreadId;
        readonly fields: ReadonlyArray<string>;
      }> = [];
      const layerOrchestration = Layer.merge(
        layerOrchestrator,
        Layer.effect(
          ThreadManagementService.ThreadManagementService,
          Effect.gen(function* () {
            const service = yield* ThreadManagementService.ThreadManagementService;
            return ThreadManagementService.ThreadManagementService.of({
              ...service,
              getThreadRecords: (threadId, fields, filter) =>
                Effect.sync(() => threadRecordReads.push({ threadId, fields })).pipe(
                  Effect.andThen(service.getThreadRecords(threadId, fields, filter)),
                ),
            });
          }),
        ).pipe(
          Layer.provide(
            ThreadManagementService.layer.pipe(
              Layer.provide(layerOrchestrator),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
              ),
            ),
          ),
        ),
      );
      const layerProviderRegistry = ProviderRegistryMock.layer([
        makeProviderSnapshot({
          instanceId: codexInstanceId,
          driver: ProviderDriverKind.make("codex"),
          model: codexModel,
        }),
      ]);
      const layerTest = layerOrchestratorToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(layerOrchestration),
        Layer.provide(
          CodexOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(transcript).pipe(
            Layer.provide(McpProviderSessions.layer),
          ),
        ),
        Layer.provide(layerProviderRegistry),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerUnusedScheduledTaskStub),
        Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
        Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
        Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
        Layer.provide(
          Layer.mock(ProjectService.ProjectService)({ workspaceScanDirectory: Effect.succeed }),
        ),
        Layer.provideMerge(
          SecretRequests.layer.pipe(
            Layer.provide(layerMemorySecretStore),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
            Layer.provide(layerOrchestration),
          ),
        ),
        Layer.provide(
          Layer.merge(
            Layer.mock(RemoteDelegation.RemoteDelegation)({}),
            HandoffTestkit.layerUnused,
          ),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const server = yield* McpServer.McpServer;
        const parentCreate = yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:mcp-replay-parent:create"),
          threadId: parentThreadId,
          projectId,
          title: "MCP replay parent",
          modelSelection: codexSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:mcp-replay-parent:start"),
          threadId: parentThreadId,
          messageId: MessageId.make("message:mcp-replay-parent:start"),
          text: parentPrompt,
          attachments: [],
          modelSelection: codexSelection,
          dispatchMode: { type: "start_immediately" },
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: parentCreate.sequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "provider-turn.updated" &&
                stored.event.payload.status === "running",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Parent provider turn did not start."),
                onSome: () => Effect.void,
              }),
            ),
          );

        const invocation: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("environment:mcp-replay"),
          requestNamespace: "mcp-provider-session-replay-parent",
          thread: {
            threadId: parentThreadId,
            providerSessionId: "mcp-provider-session-replay-parent",
            providerInstanceId: codexInstanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        const invoke = (name: string, args: Record<string, unknown>, scope = invocation) =>
          server
            .callTool({ name, arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, client),
            );

        const delegationStartSequence = yield* orchestrator.getThreadEventSequence(parentThreadId);
        const delegatedCall = yield* invoke("delegate_task", {
          task: delegatedPrompt,
          target: {
            providerInstanceId: codexInstanceId,
            model: codexModel,
          },
          mode: "async",
          clientRequestId: "delegate-codex-replay-1",
        });
        const delegatedStart = yield* decodeDelegateTaskResult(
          delegatedCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(delegatedStart.childRunId).not.toBeNull();
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: delegationStartSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "context-transfer.created" &&
                stored.event.payload.type === "subagent_result" &&
                stored.event.payload.sourceThreadId === delegatedStart.childThreadId &&
                stored.event.payload.sourcePoint.runId === delegatedStart.childRunId,
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Delegated result transfer was not created."),
                onSome: () => Effect.void,
              }),
            ),
          );
        const delegatedStatusCall = yield* invoke("task_status", {
          taskId: delegatedStart.taskId,
        });
        const delegated = yield* decodeDelegateTaskResult(
          delegatedStatusCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(delegated).toMatchObject({
          status: "completed",
          summary: delegatedResult,
          providerInstanceId: codexInstanceId,
          hasPendingChildRuns: false,
          latestTerminalRunId: delegated.childRunId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: null,
          latestTerminalResultContextTransferId: null,
        });
        expect(delegated.resultContextTransferId).not.toBeNull();

        const delegatedChild = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        expect(delegatedChild.thread.lineage.relationshipToParent).toBe("subagent");
        expect(isProviderNativeSubagentThread(delegatedChild.thread)).toBe(false);
        const followupStartSequence = yield* orchestrator.getThreadEventSequence(
          localChild(delegated.childThreadId),
        );
        const runningFollowupCall = yield* invoke("t3_thread_send", {
          threadId: localChild(delegated.childThreadId),
          message: cancellationPrompt,
          clientRequestId: "delegated-child-replay-running-1",
        });
        const runningFollowup = yield* decodeThreadSendResult(
          runningFollowupCall.structuredContent,
        ).pipe(Effect.orDie);
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: localChild(delegated.childThreadId),
            afterSequence: followupStartSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "provider-turn.updated" &&
                stored.event.payload.status === "running",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Follow-up provider turn did not start."),
                onSome: () => Effect.void,
              }),
            ),
          );

        const queuedFollowupCall = yield* invoke("t3_thread_send", {
          threadId: localChild(delegated.childThreadId),
          message: queuedFollowupPrompt,
          mode: "queue",
          clientRequestId: "delegated-child-replay-queued-1",
        });
        const queuedFollowup = yield* decodeThreadSendResult(
          queuedFollowupCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(queuedFollowup).toMatchObject({
          status: "queued",
          delivery: "queued",
        });

        const pendingProjection = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        const followupTasks = (yield* orchestrator.getThreadProjection(
          parentThreadId,
        )).subagents.filter(
          (task) => task.childThreadId === delegated.childThreadId && task.id !== delegated.taskId,
        );
        expect(followupTasks).toHaveLength(2);
        expect(followupTasks.every((task) => task.result === null)).toBe(true);
        expect(followupTasks.map((task) => task.id)).toEqual([
          runningFollowup.taskId,
          queuedFollowup.taskId,
        ]);
        expect(pendingProjection.runs.find((run) => run.id === delegated.childRunId)?.status).toBe(
          "completed",
        );
        expect(pendingProjection.runs.find((run) => run.id === runningFollowup.runId)?.status).toBe(
          "running",
        );
        expect(pendingProjection.runs.find((run) => run.id === queuedFollowup.runId)?.status).toBe(
          "queued",
        );
        expect(
          (yield* orchestrator.getThreadProjection(parentThreadId)).runs.some(
            (run) => run.status === "running",
          ),
        ).toBe(true);

        const pendingStatusCall = yield* invoke("task_status", {
          taskId: delegated.taskId,
        });
        const pendingStatus = yield* decodeDelegateTaskResult(
          pendingStatusCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(pendingStatus).toMatchObject({
          childRunId: delegated.childRunId,
          status: "completed",
          summary: delegatedResult,
          resultContextTransferId: delegated.resultContextTransferId,
          hasPendingChildRuns: true,
          latestTerminalRunId: delegated.childRunId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: null,
          latestTerminalResultContextTransferId: null,
        });

        const finalSequence = yield* orchestrator.getThreadEventSequence(
          localChild(delegated.childThreadId),
        );
        const interruptCall = yield* invoke("t3_thread_interrupt", {
          threadId: localChild(delegated.childThreadId),
          runId: runningFollowup.runId,
          reason: "Allow the queued replay follow-up to run.",
          clientRequestId: "interrupt-delegated-child-replay-1",
        });
        const interrupt = yield* decodeThreadInterruptResult(interruptCall.structuredContent).pipe(
          Effect.orDie,
        );
        expect(interrupt).toMatchObject({
          runId: runningFollowup.runId,
          status: "interrupt_requested",
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: localChild(delegated.childThreadId),
            afterSequence: finalSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "run.updated" &&
                stored.event.payload.id === queuedFollowup.runId &&
                stored.event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Queued follow-up did not complete."),
                onSome: () => Effect.void,
              }),
            ),
          );

        const finalProjection = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        expect(finalProjection.runs.find((run) => run.id === runningFollowup.runId)?.status).toBe(
          "interrupted",
        );
        expect(finalProjection.runs.find((run) => run.id === queuedFollowup.runId)?.status).toBe(
          "completed",
        );
        expect(
          finalProjection.turnItems.find(
            (item) => item.runId === runningFollowup.runId && item.type === "run_interrupt_result",
          ),
        ).toMatchObject({
          message: "Stopped by an agent: Allow the queued replay follow-up to run.",
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: finalSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.id === followupTasks[1]!.id &&
                stored.event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Follow-up task did not settle."),
                onSome: () => Effect.void,
              }),
            ),
          );
        const finishedParent = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[0]!.id)?.status,
        ).toBe("interrupted");
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[1]!.id),
        ).toMatchObject({
          status: "completed",
          result,
        });
        expect(
          finishedParent.contextTransfers.filter(
            (transfer) =>
              transfer.type === "subagent_result" &&
              transfer.sourceThreadId === delegated.childThreadId,
          ),
        ).toHaveLength(3);
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[1]!.id)
            ?.completionDelivery?.state,
        ).toBe("claimed");
        const finalStatusCall = yield* invoke("task_status", {
          taskId: delegated.taskId,
        });
        const finalStatus = yield* decodeDelegateTaskResult(finalStatusCall.structuredContent).pipe(
          Effect.orDie,
        );
        expect(finalStatus).toMatchObject({
          childRunId: delegated.childRunId,
          status: "completed",
          summary: delegatedResult,
          resultContextTransferId: delegated.resultContextTransferId,
          hasPendingChildRuns: false,
          latestTerminalRunId: queuedFollowup.runId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: latestSummary,
        });
        const followupTransfer = finishedParent.contextTransfers.find(
          (transfer) =>
            transfer.type === "subagent_result" &&
            transfer.sourcePoint.runId === queuedFollowup.runId,
        );
        expect(followupTransfer).toBeDefined();
        expect(finalStatus.latestTerminalResultContextTransferId).toBe(followupTransfer?.id);
        expect(finalStatus.latestTerminalResultContextTransferId).not.toBe(
          delegated.resultContextTransferId,
        );
        const transferReads: Array<string> = [];
        const messageReads: Array<string> = [];
        const runReads: Array<string> = [];
        const projectionTableReads: Array<string> = [];
        const acknowledgementReads: Array<string> = [];
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (endTime, exit) => {
              end(endTime, exit);
              const query = span.attributes.get("db.query.text");
              if (typeof query !== "string") return;
              let parent = Option.getOrUndefined(span.parent);
              while (parent?._tag === "Span") {
                if (
                  parent.name === "Orchestrator.dispatchDelegatedTaskCompletionDeliveryResolution"
                ) {
                  acknowledgementReads.push(query);
                  break;
                }
                parent = Option.getOrUndefined(parent.parent);
              }
              for (const [, table] of query.matchAll(/FROM orchestration_v2_projection_(\w+)/gi)) {
                projectionTableReads.push(table!);
              }
              if (/SELECT[\s\S]*FROM orchestration_v2_projection_context_transfers/i.test(query)) {
                transferReads.push(query);
              }
              if (/SELECT\s+payload_json\s+FROM orchestration_v2_projection_runs/i.test(query)) {
                runReads.push(query);
              }
              if (
                /SELECT\s+payload_json\s+FROM orchestration_v2_projection_messages/i.test(query)
              ) {
                messageReads.push(query);
              }
            };
            return span;
          },
        });
        const wait = yield* invoke(
          "t3_thread_wait",
          { threadId: delegated.childThreadId, runId: queuedFollowup.runId },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(wait.isError).not.toBe(true);
        const expectedWait = {
          threadId: delegated.childThreadId,
          runId: queuedFollowup.runId,
          status: "completed",
          timedOut: false,
        };
        expect(wait.structuredContent).toEqual(expectedWait);
        expect(messageReads).toEqual([]);
        expect(transferReads).toHaveLength(0);
        const settledWait = yield* invoke(
          "t3_thread_wait",
          {
            threadId: delegated.childThreadId,
            runId: queuedFollowup.runId,
            untilDelegatedWorkSettled: true,
          },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(settledWait.isError).not.toBe(true);
        expect(settledWait.structuredContent).toMatchObject({
          ...expectedWait,
          resultRun: { runId: queuedFollowup.runId, status: "completed" },
        });
        expect(messageReads.length).toBeGreaterThan(0);
        expect(
          messageReads.filter((query) => query.includes("$.notification.source.kind")),
        ).toHaveLength(1);
        // The orchestrator's restart-continuation guard still reads its own records.
        expect(
          messageReads.filter((query) => !query.includes("$.notification.source.kind")),
        ).toHaveLength(1);
        const parentlessRead = yield* invoke(
          "t3_thread_read",
          {
            threadId: delegated.childThreadId,
            limit: 100,
            maxCharsPerItem: result === "😀" ? 1 : 50_000,
          },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(parentlessRead.isError).not.toBe(true);
        expect(transferReads).toHaveLength(0);
        const afterParentlessRead = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          afterParentlessRead.subagents.find((task) => task.id === queuedFollowup.taskId)
            ?.completionDelivery?.state,
        ).toBe("claimed");

        const read = yield* invoke("t3_thread_read", {
          threadId: delegated.childThreadId,
          limit: 100,
          ...(result === "😀" ? { maxCharsPerItem: 1 } : {}),
        }).pipe(Effect.withTracer(tracer));
        expect(read.isError).not.toBe(true);
        expect(transferReads.length).toBeGreaterThan(0);
        const firstPage = yield* decodeThreadRead(read.structuredContent);
        const finalItem = firstPage.items.find((item) => item.text === result.slice(0, 500));
        expect(finalItem).toBeDefined();
        if (result.length > 500) {
          yield* invoke("t3_thread_read", {
            threadId: delegated.childThreadId,
            itemId: finalItem!.itemId,
            textOffset: result.length,
          });
        } else {
          expect(read.structuredContent).toEqual(parentlessRead.structuredContent);
        }
        let text = finalItem!.text ?? "";
        let nextTextOffset = finalItem?.nextTextOffset ?? null;
        while (nextTextOffset !== null) {
          const beforeContinuation = yield* orchestrator.getThreadProjection(parentThreadId);
          expect(
            beforeContinuation.subagents.find((task) => task.id === queuedFollowup.taskId)
              ?.completionDelivery?.state,
          ).toBe("claimed");
          const continuation = yield* invoke("t3_thread_read", {
            threadId: delegated.childThreadId,
            itemId: finalItem!.itemId,
            textOffset: nextTextOffset,
            maxCharsPerItem: 50_000,
          }).pipe(Effect.withTracer(tracer));
          const nextPage = yield* decodeThreadRead(continuation.structuredContent);
          text += nextPage.items[0]?.text ?? "";
          nextTextOffset = nextPage.items[0]?.nextTextOffset ?? null;
        }
        expect(text).toBe(result);
        // The acknowledgement reads the task and its spawning run by id, not the parent's history.
        expect(acknowledgementReads.length).toBeGreaterThan(0);
        expect(
          acknowledgementReads.filter(
            (query) =>
              /FROM orchestration_v2_projection_(nodes|run_attempts)\b/.test(query) ||
              (/FROM orchestration_v2_projection_runs\b/.test(query) &&
                !query.includes("AND run_id IN")) ||
              (/FROM orchestration_v2_projection_subagents\b/.test(query) &&
                !query.includes("AND subagent_id IN")),
          ),
        ).toEqual([]);
        const afterRead = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          afterRead.subagents.find((task) => task.id === queuedFollowup.taskId)?.completionDelivery
            ?.state,
        ).toBe("acknowledged");

        const messageReadsBeforeCapabilities = messageReads.length;
        const tableReadsBeforeCapabilities = projectionTableReads.length;
        const capabilities = yield* invoke("orchestrator_capabilities", {}).pipe(
          Effect.withTracer(tracer),
        );
        expect(capabilities.isError).not.toBe(true);
        expect(messageReads).toHaveLength(messageReadsBeforeCapabilities);
        // The caller check reads only the thread row, never its history.
        expect(new Set(projectionTableReads.slice(tableReadsBeforeCapabilities))).toEqual(
          new Set(["threads"]),
        );
        const runReadsBeforeStatus = runReads.length;
        const transferReadsBeforeStatus = transferReads.length;
        const threadRecordReadsBeforeStatus = threadRecordReads.length;
        const statusAgain = yield* invoke("task_status", { taskId: delegated.taskId }).pipe(
          Effect.withTracer(tracer),
        );
        expect(statusAgain.isError).not.toBe(true);
        // A task wait reads result transfers and runs from the child; the parent's stay unread.
        expect(runReads).toHaveLength(runReadsBeforeStatus + 1);
        expect(transferReads).toHaveLength(transferReadsBeforeStatus + 1);
        expect(
          threadRecordReads
            .slice(threadRecordReadsBeforeStatus)
            .filter(({ fields }) => fields.includes("runs") || fields.includes("contextTransfers"))
            .map(({ threadId }) => threadId),
        ).toEqual([delegated.childThreadId]);
      }).pipe(Effect.provide(layerTest));
    }),
  );
});
