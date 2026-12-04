import "~/index.css";
import * as DateTime from "effect/DateTime";
import {
  AgentTeamProfileId,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  OrchestrationV2DispatchCommandError,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  type AgentTeamLifecycle,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  commandSucceeds: false,
  canResume: false,
  pauseCommand: vi.fn(),
  resumeCommand: vi.fn(),
  relatedShells: [] as unknown[],
  remoteShells: new Map<string, { title: string }>(),
  connectedEnvironment: null as EnvironmentId | null,
  family: null as OrchestrationV2ThreadFamily | null,
  familyQuery: {},
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  threadTitles: {} as Record<string, string>,
  archivedThreads: [] as unknown[],
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) =>
    atom === null
      ? { data: null, isSuccess: false, isPending: false }
      : {
          data: atom === state.familyQuery ? state.family : state.threadTitles,
          isSuccess: true,
          isPending: false,
        }) as never,
}));

vi.mock(import("../../state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadFamily: () => state.familyQuery as never,
    },
  };
});

const teamPermissionAtom = vi.hoisted(() => ({}));
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadEnvironment: {
      ...actual.threadEnvironment,
      pauseAgentTeam: {
        ...actual.threadEnvironment.pauseAgentTeam,
        permissionAtom: (() => teamPermissionAtom) as never,
      },
      resumeAgentTeam: {
        ...actual.threadEnvironment.resumeAgentTeam,
        permissionAtom: (() => teamPermissionAtom) as never,
      },
    },
  };
});

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: unknown) => atom === teamPermissionAtom && state.canResume) as never,
}));

vi.mock(import("../../state/entities"), () => ({
  useReopenedRemoteTasks: () => new Set(),
  useQuietThreadShell: ((ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null) as never,
  useQuietThreadProjection: ((ref: { environmentId: EnvironmentId } | null) =>
    ref === null
      ? null
      : { environmentId: ref.environmentId, projection: state.projection }) as never,
  useThreadRelationshipShells: (() =>
    state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells]) as never,
  useProjects: (() => []) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useAnyEnvironmentHiding: (() => false) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  // The click rule reads the client setting, whose module asks for these.
  useEnvironments: (() => []) as never,
  usePrimaryEnvironment: (() => null) as never,
  useEnvironment: ((id: EnvironmentId | null) =>
    id !== null && id === state.connectedEnvironment
      ? { label: "Linked machine", connection: { phase: "connected" } }
      : null) as never,
  useEnvironmentProviders: () => state.providers,
}));
vi.mock(import("../../state/peerLinks"), () => ({
  peerLinkEnvironment: { readThread: {} } as never,
  useLinkedEnvironments: (() => new Map()) as never,
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: (() => ({
    snapshots: [{ environmentId: "environment", snapshot: { threads: state.archivedThreads } }],
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { label: string }) =>
    command.label === "environment-data:commands:thread:pause-agent-team"
      ? state.pauseCommand
      : command.label === "environment-data:commands:thread:resume-agent-team"
        ? state.resumeCommand
        : async () =>
            state.commandSucceeds
              ? AsyncResult.success(undefined)
              : AsyncResult.failure(Cause.fail(new Error("Connection lost")))) as never,
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { applyOrchestrationV2ProjectionEvent } from "@t3tools/client-runtime/state/orchestration-v2-projection";

import { act, fakeTimers, render } from "../../../test/render";
import { isMacPlatform } from "../../lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { ScrollArea } from "../ui/scroll-area";
import { ToastProvider } from "../ui/toast";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("fork");

function setup() {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  state.commandSucceeds = false;
  state.canResume = false;
  state.pauseCommand.mockReset();
  state.resumeCommand.mockReset();
  state.relatedShells = [];
  state.remoteShells.clear();
  state.connectedEnvironment = null;
  state.family = null;
  state.providers = new Map();
  state.threadTitles = { source: "Source" };
  state.archivedThreads = [];
  state.projection = {
    thread: {
      id: threadId,
      title: "Fork",
      activeProviderThreadId: null,
      lineage: { parentThreadId: ThreadId.make("source"), relationshipToParent: "fork" },
      forkedFrom: null,
    },
    runs: [{ id: "run", ordinal: 1, status: "completed" }],
    subagents: [],
    contextTransfers: [],
    providerThreads: [],
    providerSessions: [{ id: "session", status: "ready" }],
  };
}

function teamProjection(lifecycle: AgentTeamLifecycle) {
  const projection = makeThreadProjectionFixture();
  const { id, modelSelection, providerInstanceId } = projection.thread;
  const rootRunId = RunId.make("team-root");
  return {
    ...projection,
    runs: [
      {
        id: rootRunId,
        threadId: id,
        ordinal: 1,
        agentTeamLifecycle: lifecycle,
        agentTeam: {
          profileId: AgentTeamProfileId.make("team_review"),
          rootRunId,
          profile: {
            name: "Review team",
            lead: modelSelection,
            workers: [modelSelection],
            maxParallelWorkers: 2,
          },
        },
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("team-message"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        requestedAt: projection.updatedAt,
        startedAt: projection.updatedAt,
        completedAt: projection.updatedAt,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
  } satisfies OrchestrationV2ThreadProjection;
}

function teamPanel(projection: OrchestrationV2ThreadProjection) {
  return (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />
  );
}

it("opens the lineage section for a named team before any task is delegated, in Chinese", async () => {
  setup();
  state.canResume = true;
  const projection = teamProjection({ status: "interrupted", generation: 2 });
  state.projection = projection;

  await using screen = await render(teamPanel(projection), { locale: "zh" });

  await expect.element(screen.getByText("Review team", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("团队已中断", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "恢复团队" })).toBeEnabled();
  await expect.element(screen.getByText("并行成员上限 · 2", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("暂无可显示的直属委派任务。")).toBeVisible();
});

it("shows interruption after refresh and resumes the canonical root until the stream confirms it", async () => {
  setup();
  state.canResume = true;
  const projection = teamProjection({ status: "interrupted", generation: 2 });
  const root = projection.runs[0]!;
  const { agentTeamLifecycle: _lifecycle, ...runFields } = root;
  const continuation = {
    ...runFields,
    id: RunId.make("continuation"),
    ordinal: 2,
  };
  state.projection = { ...projection, runs: [continuation] };
  await using screen = await render(teamPanel(projection));
  await expect.element(screen.getByText("Review team")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Resume team" })).not.toBeInTheDocument();

  const refreshed = { ...projection, runs: [root, continuation] };
  state.projection = refreshed;
  await screen.rerender(teamPanel(refreshed));
  const resume = screen.getByRole("button", { name: "Resume team" });
  await expect.element(screen.getByText("Team interrupted")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /pause/i })).not.toBeInTheDocument();

  const reply = Promise.withResolvers<unknown>();
  state.resumeCommand.mockReturnValueOnce(reply.promise);
  await resume.click();
  expect(state.resumeCommand).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { threadId: root.threadId, rootRunId: root.id, expectedGeneration: 2 },
  });
  const pending = screen.getByRole("button", { name: "Resuming team…" });
  await expect.element(pending).toBeDisabled();
  await act(() => reply.resolve(AsyncResult.success({ sequence: 1 })));
  await expect.element(screen.getByRole("button", { name: "Resume requested" })).toBeDisabled();

  const streamed = applyOrchestrationV2ProjectionEvent(refreshed, {
    type: "run.updated",
    id: EventId.make("team-resumed"),
    threadId: root.threadId,
    runId: root.id,
    providerInstanceId: root.providerInstanceId,
    occurredAt: projection.updatedAt,
    payload: { ...root, agentTeamLifecycle: { status: "running", generation: 3 } },
  })!;
  state.projection = streamed;
  await screen.rerender(teamPanel(streamed));
  await expect.element(screen.getByText("Team interrupted")).not.toBeInTheDocument();
  await expect.element(pending).not.toBeInTheDocument();
  await expect.element(resume).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Pause team" })).toBeEnabled();
});

it("waits for the projected pause and persists it on reload while the provider settles", async () => {
  setup();
  state.canResume = true;
  const projection = teamProjection({ status: "running", generation: 4 });
  const root = projection.runs[0]!;
  const { agentTeamLifecycle: _lifecycle, ...runFields } = root;
  const continuation = { ...runFields, id: RunId.make("team-continuation"), ordinal: 2 };
  const attempt: OrchestrationV2RunAttempt = {
    id: RunAttemptId.make("active-team-attempt"),
    runId: continuation.id,
    attemptOrdinal: 1,
    rootNodeId: NodeId.make("team-node"),
    providerInstanceId: root.providerInstanceId,
    providerThreadId: ProviderThreadId.make("team-provider-thread"),
    providerTurnId: null,
    reason: "initial",
    status: "interrupted",
    startedAt: projection.updatedAt,
    completedAt: projection.updatedAt,
    agentTeamNativeSettlement: "pending",
  };
  const initial = { ...projection, runs: [root, continuation], attempts: [attempt] };
  state.projection = initial;
  const reply = Promise.withResolvers<unknown>();
  state.pauseCommand.mockReturnValueOnce(reply.promise);
  const paused = applyOrchestrationV2ProjectionEvent(initial, {
    type: "run.updated",
    id: EventId.make("team-paused"),
    threadId: root.threadId,
    runId: root.id,
    providerInstanceId: root.providerInstanceId,
    occurredAt: projection.updatedAt,
    payload: { ...root, agentTeamLifecycle: { status: "paused", generation: 5 } },
  })!;

  {
    await using screen = await render(teamPanel(initial), { locale: "zh" });
    await screen.getByRole("button", { name: "暂停团队" }).click();
    expect(state.pauseCommand).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { threadId: root.threadId, rootRunId: root.id, expectedGeneration: 4 },
    });
    await expect.element(screen.getByRole("button", { name: "正在暂停团队…" })).toBeDisabled();
    await act(() => reply.resolve(AsyncResult.success({ sequence: 1 })));
    await expect.element(screen.getByRole("button", { name: "已请求暂停" })).toBeDisabled();
    await expect.element(screen.getByText("团队已暂停", { exact: true })).not.toBeInTheDocument();
    state.projection = paused;
    await screen.rerender(teamPanel(paused));
    await expect.element(screen.getByText("团队已暂停", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "恢复团队" })).toBeDisabled();
  }

  await using screen = await render(teamPanel(paused));
  const waiting = screen.getByText(
    "Waiting for the provider to confirm that team turns have ended.",
  );
  const resume = screen.getByRole("button", { name: "Resume team" });
  await expect.element(waiting).toBeVisible();
  await expect.element(resume).toBeDisabled();
  const settled = applyOrchestrationV2ProjectionEvent(paused, {
    type: "run-attempt.updated",
    id: EventId.make("provider-settled"),
    threadId: root.threadId,
    runId: continuation.id,
    providerInstanceId: root.providerInstanceId,
    occurredAt: projection.updatedAt,
    payload: { ...attempt, agentTeamNativeSettlement: "settled" },
  })!;
  state.projection = settled;
  await screen.rerender(teamPanel(settled));
  await expect.element(waiting).not.toBeInTheDocument();
  await expect.element(resume).toBeEnabled();
});

it("hides pause for read-only users and picks up a new generation after a stale request", async () => {
  setup();
  const running = teamProjection({ status: "running", generation: 4 });
  state.projection = running;
  await using screen = await render(teamPanel(running));
  const pause = screen.getByRole("button", { name: "Pause team" });
  await expect.element(pause).not.toBeInTheDocument();
  expect(state.pauseCommand).not.toHaveBeenCalled();

  state.canResume = true;
  await screen.rerender(teamPanel(running));
  state.pauseCommand.mockResolvedValueOnce(
    AsyncResult.failure(
      Cause.fail(
        new OrchestrationV2DispatchCommandError({
          commandId: CommandId.make("stale-pause"),
          commandType: "agent-team.pause",
          message: "The named agent team's status or generation changed.",
        }),
      ),
    ),
  );
  await pause.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not pause team");
  const refreshed = teamProjection({ status: "running", generation: 6 });
  state.projection = refreshed;
  await screen.rerender(teamPanel(refreshed));
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  state.pauseCommand.mockResolvedValueOnce(AsyncResult.success({ sequence: 2 }));
  await pause.click();
  expect(state.pauseCommand).toHaveBeenLastCalledWith({
    environmentId,
    input: { threadId: running.thread.id, rootRunId: running.runs[0]!.id, expectedGeneration: 6 },
  });
});

it("explains a resume blocked by provider settlement outside the current projection", async () => {
  setup();
  state.canResume = true;
  const projection = teamProjection({ status: "paused", generation: 5 });
  state.projection = projection;
  state.resumeCommand.mockResolvedValueOnce(
    AsyncResult.failure(
      Cause.fail(
        new OrchestrationV2DispatchCommandError({
          commandId: CommandId.make("blocked-resume"),
          commandType: "agent-team.resume",
          message: "The provider has not confirmed that all agent team turns have ended.",
        }),
      ),
    ),
  );
  await using screen = await render(teamPanel(projection));
  const resume = screen.getByRole("button", { name: "Resume team" });
  await resume.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "Resume was blocked while awaiting provider confirmation. Try again shortly.",
    );
  await expect.element(screen.getByText("Team paused")).toBeVisible();
  await expect.element(resume).toBeEnabled();
});

it("hides resume from read-only users and allows retry after a failed request", async () => {
  setup();
  const projection = teamProjection({ status: "interrupted", generation: 2 });
  state.projection = projection;
  await using screen = await render(teamPanel(projection));
  const resume = screen.getByRole("button", { name: "Resume team" });
  await expect.element(screen.getByText("Team interrupted")).toBeVisible();
  await expect.element(resume).not.toBeInTheDocument();
  expect(state.resumeCommand).not.toHaveBeenCalled();

  state.canResume = true;
  await screen.rerender(teamPanel(projection));
  state.resumeCommand.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Rejected"))));
  await resume.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not resume team");
  await expect.element(resume).toBeEnabled();
});

it.each([
  ["merge", "Could not merge back"],
  ["disconnect", "Could not disconnect agent session"],
])("reports a rejected %s command and clears the busy state", async (action, title) => {
  setup();
  await using screen = await render(
    <ToastProvider timeout={0}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </ToastProvider>,
  );

  if (action === "merge") {
    await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
  } else {
    await screen.getByRole("button", { name: "More thread actions" }).click();
    await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
  }

  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByRole("button", {
        name: action === "merge" ? "Merge back to source conversation" : "More thread actions",
      }),
    )
    .toBeEnabled();
});

it.each([
  ["merge", "Could not merge back"],
  ["disconnect", "Could not disconnect agent session"],
])("clears the previous %s error after a successful retry", async (action, title) => {
  setup();
  await using screen = await render(
    <ToastProvider timeout={0}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </ToastProvider>,
    { router: "/environment/fork" },
  );

  const runAction = async () => {
    if (action === "merge") {
      await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
    } else {
      await screen.getByRole("button", { name: "More thread actions" }).click();
      await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
    }
  };

  await runAction();
  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");

  state.commandSucceeds = true;
  await runAction();

  await expect.element(page.getByText(title, { exact: true })).not.toBeInTheDocument();
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe(
      action === "merge" ? "/environment/source" : "/environment/fork",
    );
  });
  if (action === "disconnect") {
    await expect.element(screen.getByRole("button", { name: "More thread actions" })).toBeEnabled();
  }
});

it("opens an idle child beside the thread, and in its place with the modifier", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("omitted-child");
  const environmentId = EnvironmentId.make("local");
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Idle child",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  const child = screen.getByRole("button", { name: /Idle child/ });
  await expect.element(child).toBeEnabled();
  const panelRef = scopeThreadRef(environmentId, projection.thread.id);
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef);
  await child.click();
  expect(panel()).toMatchObject({
    isOpen: true,
    activeSurfaceId: "thread:omitted-child",
    surfaces: [{ kind: "thread", threadId: childId }],
  });
  expect(screen.router?.state.location.pathname).toBe("/");
  // Idle children can be omitted from the shell; the route loads the child's own detail.
  await child.click({ modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"] });
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/local/omitted-child"),
  );
  expect(panel().surfaces).toHaveLength(1);
});

it("keeps focus on the list when Show more pages reveal the last rows", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const environmentId = EnvironmentId.make("local");
  const { updatedAt } = projection.thread;
  state.projection = {
    ...projection,
    subagents: Array.from({ length: 7 }, (_, index) => ({
      id: NodeId.make(`agent-${index}`),
      threadId: projection.thread.id,
      runId: null,
      parentNodeId: NodeId.make("parent"),
      origin: "app_owned",
      createdBy: "agent",
      driver: "codex",
      providerInstanceId: projection.thread.providerInstanceId,
      providerThreadId: null,
      childThreadId: ThreadId.make(`omitted-child-${index}`),
      nativeTaskRef: null,
      prompt: `Inspect the change part ${index}`,
      title: `Agent ${index}`,
      model: null,
      status: "completed",
      result: null,
      startedAt: null,
      completedAt: updatedAt,
      updatedAt,
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await screen.getByRole("button", { name: "Show 1 more" }).click();
  await expect.element(screen.getByRole("list", { name: "Related threads" })).toHaveFocus();
});

it("shows a lineage thread's full title in its tooltip", async () => {
  setup();
  const longTitle = "Compare the lineage tooltip against a title that the row truncates";
  const sourceThread = {
    ...(state.projection as { thread: Record<string, unknown> }).thread,
    id: "source",
    title: longTitle,
    lineage: { parentThreadId: null, relationshipToParent: null },
  };
  state.relatedShells = [sourceThread];
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
  );

  await userEvent.hover(page.getByText(longTitle, { exact: true }));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
});

it("shows the current Fast mode while a child runs and after its shell is omitted", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("opus-child");
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const model = "claude-opus-5-5";
  const title = "Opus child";
  const selection = (fastMode: boolean) => ({
    instanceId,
    model,
    options: [{ id: "fastMode", value: fastMode }],
  });
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: DateTime.formatIso(projection.thread.updatedAt),
    models: [
      {
        slug: model,
        name: "Opus 5.5",
        isCustom: false,
        capabilities: {
          optionDescriptors: [{ id: "fastMode", label: "Fast", type: "boolean" }],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  };
  state.providers.set(environmentId, [provider]);
  const running = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        childThreadId: childId,
        providerThreadId: null,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title,
        origin: "app_owned",
        createdBy: "agent",
        status: "running",
        driver: provider.driver,
        providerInstanceId: instanceId,
        model,
        modelSelection: selection(false),
        result: null,
        startedAt: projection.thread.updatedAt,
        completedAt: null,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  } satisfies OrchestrationV2ThreadProjection;
  state.projection = running;
  const childShell = (fastMode: boolean) =>
    makeThreadFixture({
      id: childId,
      title,
      providerInstanceId: instanceId,
      modelSelection: selection(fastMode),
      lineage: {
        parentThreadId: projection.thread.id,
        rootThreadId: projection.thread.id,
        relationshipToParent: "subagent",
      },
    }).source;
  const panel = () => (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />
  );

  state.relatedShells = [childShell(true)];
  await using screen = await render(panel());
  await userEvent.hover(screen.getByText(title, { exact: true }));
  const popup = page.getByText("Opus 5.5", { exact: true });
  const fast = page.getByText("Fast mode on", { exact: true });
  await expect.element(fast).toBeInTheDocument();

  state.relatedShells = [childShell(false)];
  await screen.rerender(panel());
  await expect.element(popup).toBeVisible();
  await expect.element(fast).not.toBeInTheDocument();

  state.relatedShells = [childShell(true)];
  await screen.rerender(panel());
  await expect.element(fast).toBeInTheDocument();

  state.projection = {
    ...running,
    subagents: running.subagents.map((agent) => ({
      ...agent,
      status: "completed",
      completedAt: projection.thread.updatedAt,
    })),
  } satisfies OrchestrationV2ThreadProjection;
  state.relatedShells = [];
  state.family = { snapshotSequence: 1, threads: [childShell(true)] };
  await screen.rerender(panel());
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await userEvent.hover(screen.getByText(title, { exact: true }));
  await expect.element(fast).toBeInTheDocument();
});

it("shows a side chat's full title in its tooltip", async () => {
  setup();
  const longTitle = "Side chat question with a title that the side chat row truncates";
  state.relatedShells = [
    {
      id: "side",
      title: longTitle,
      lineage: {
        parentThreadId: threadId,
        relationshipToParent: "fork",
        rootThreadId: threadId,
        sideChat: true,
      },
    },
  ];
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage={false}
      showSideChats
    />,
  );

  await userEvent.hover(page.getByText(longTitle, { exact: true }));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
});

it("shows a remote subagent's current title and falls back when disconnected", async () => {
  setup();
  const longTitle = "Investigate a remote subagent issue across linked environments";
  const remoteEnvId = EnvironmentId.make("remote-env");
  const remoteThreadId = ThreadId.make("remote-thread");
  const now = DateTime.makeUnsafe("2026-10-31T20:00:00.000Z");
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: longTitle,
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
        remoteChild: {
          environmentId: remoteEnvId,
          threadId: remoteThreadId,
          label: "Remote VM with a long machine name in the office",
        },
      },
    ],
  };
  const panel = () => (
    <div style={{ width: 320 }}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats={false}
      />
    </div>
  );
  await using screen = await render(panel(), { router: "/environment/fork" });

  // A finished remote task sits with the other finished agents, not in its own list.
  await expect
    .element(screen.getByRole("button", { name: new RegExp(longTitle) }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  const row = screen.getByRole("button", { name: new RegExp(longTitle) });
  // A long environment label must not squeeze the title out of the row.
  expect(
    page.getByText(longTitle, { exact: true }).element().getBoundingClientRect().width,
  ).toBeGreaterThan(0);
  await userEvent.hover(row);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
  // This client is not connected there, so the row reads the thread through this environment.
  expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
    "Read the thread on Remote VM with a long machine name in the office",
  );

  await row.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");

  const renamed = "Renamed remote child";
  state.connectedEnvironment = remoteEnvId;
  state.remoteShells.set(`${remoteEnvId}/${remoteThreadId}`, { title: renamed });
  await screen.rerender(panel());
  const renamedRow = screen.getByRole("button", { name: new RegExp(renamed) });
  await expect.element(renamedRow).toBeVisible();
  await userEvent.hover(screen.getByRole("button", { name: /Previous agents/ }));
  await userEvent.hover(renamedRow);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(renamed),
  );

  state.remoteShells.clear();
  state.threadTitles[remoteThreadId] = "Renamed idle remote child";
  await screen.rerender(panel());
  await expect
    .element(screen.getByRole("button", { name: /Renamed idle remote child/ }))
    .toBeVisible();
});

it("shows how long a running remote subagent has been running, as a local one does", async () => {
  setup();
  const remoteTitle = "Remote subagent running on a linked machine";
  using _timers = fakeTimers();
  vi.setSystemTime(new Date("2026-11-23T12:12:00.000Z"));
  const startedAt = DateTime.makeUnsafe("2026-11-23T12:00:00.000Z");
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "remote",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: remoteTitle,
        model: null,
        status: "running",
        result: null,
        startedAt,
        completedAt: null,
        updatedAt: startedAt,
        remoteChild: {
          environmentId: EnvironmentId.make("remote-env"),
          threadId: ThreadId.make("remote-thread"),
          label: "127x05",
        },
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  // Assert synchronously: expect.element polls on timers this test fakes.
  const row = screen.getByRole("button", { name: new RegExp(remoteTitle) });
  expect(row.element().textContent).toContain("12m");
});

it("explains why Merge back is unavailable before the fork completes a run", async () => {
  setup();
  state.projection = { ...(state.projection as Record<string, unknown>), runs: [] };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  const mergeBack = screen.getByRole("button", { name: "Merge back to source conversation" });
  await userEvent.hover(mergeBack);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      "Complete a run in this fork before merging it back",
    ),
  );

  state.commandSucceeds = true;
  await mergeBack.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
});

it("shows a delegated-from thread's full title in its tooltip even when its environment is unavailable", async () => {
  setup();
  const longTitle = "Parent task delegated from another machine that has a long description";
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    thread: {
      ...(state.projection as { thread: Record<string, unknown> }).thread,
      delegatedFrom: {
        environmentId: EnvironmentId.make("parent-env"),
        threadId: ThreadId.make("parent-thread"),
        title: longTitle,
      },
    },
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  const row = screen.getByRole("button", { name: new RegExp(longTitle) });
  await userEvent.hover(row);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
  expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
    "Delegated from a linked environment. Connect to it to open the parent thread.",
  );

  await row.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
});

it("hides a deleted fork and keeps unloaded and archived forks with their current titles", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.threadTitles = { "unloaded-fork": "Unloaded fork", "archived-fork": "Archived fork" };
  state.archivedThreads = [
    {
      ...projection.thread,
      id: ThreadId.make("archived-fork"),
      title: "Old archived title",
      archivedAt: projection.thread.updatedAt,
      lineage: { parentThreadId: projection.thread.id, relationshipToParent: "fork" },
    },
  ];
  state.projection = {
    ...projection,
    contextTransfers: ["deleted-fork", "unloaded-fork", "archived-fork"].map((id) => ({
      sourceThreadId: projection.thread.id,
      targetThreadId: ThreadId.make(id),
      status: "pending",
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await expect.element(screen.getByText("Unloaded fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Archived fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("deleted-fork", { exact: true })).not.toBeInTheDocument();
});

it("shares the hover delay between adjacent lineage rows", async () => {
  setup();
  state.relatedShells = [
    { id: "source", title: "First agent", lineage: { parentThreadId: null } },
    {
      id: "child",
      title: "Second agent",
      lineage: { parentThreadId: threadId, relationshipToParent: "fork", sideChat: false },
    },
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
  );
  using _timers = fakeTimers();
  const first = screen.getByRole("button", { name: /^First agent/ });
  const second = screen.getByRole("button", { name: /^Second agent/ });
  await userEvent.hover(first);
  await act(() => vi.advanceTimersByTime(200));
  expect(first.element()).toHaveAttribute("data-popup-open");
  await userEvent.hover(second);
  await act(() => vi.advanceTimersByTime(1));
  expect(second.element()).toHaveAttribute("data-popup-open");
});

it.each([1, 18])("continues scrolling the panel past a list of %i subagents", async (count) => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.projection = projection;
  state.relatedShells = Array.from({ length: count }, (_, index) => ({
    id: ThreadId.make(`subagent-${index}`),
    title: `Subagent ${index}`,
    forkedFrom: null,
    lineage: { parentThreadId: projection.thread.id, relationshipToParent: "subagent" },
    activityRunStatus: "running",
    status: "running",
  }));
  await using screen = await render(
    <div data-testid="panel" style={{ height: 320, width: 280 }}>
      <ScrollArea>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={projection.thread.id}
          showLineage
          showSideChats
        />
        <div style={{ height: 600 }} />
      </ScrollArea>
    </div>,
  );
  if (count > 6) {
    await screen.getByRole("button", { name: "Show 12 more" }).click();
    await expect.element(screen.getByText("Subagent 17", { exact: true })).toBeInTheDocument();
  }
  const list = screen.getByRole("list", { name: "Related threads" }).element();
  const viewport = screen
    .getByTestId("panel")
    .element()
    .querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
  list.scrollTop = list.scrollHeight;
  if (count > 6) expect(list.scrollTop).toBeGreaterThan(0);
  viewport.scrollTop = 0;
  await userEvent.wheel(list, { delta: { y: 300 } });
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
});

function makeSwitchedProviders() {
  const claudeId = ProviderInstanceId.make("claude_pool");
  const gemini1Id = ProviderInstanceId.make("antigravity");
  const gemini2Id = ProviderInstanceId.make("antigravity_2");
  const providers: ReadonlyArray<ServerProvider> = [
    {
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: gemini1Id,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Gemini 1",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: null },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: gemini2Id,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Gemini 2",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: null },
      ],
      slashCommands: [],
      skills: [],
    },
  ];
  return { claudeId, gemini2Id, providers };
}

it("updates the lineage row icon, badge, and hover card when a delegated child switches providers, including when omitted from the shell", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("switched-child");
  const title = "Switched child";
  const { claudeId, gemini2Id, providers } = makeSwitchedProviders();
  state.providers.set(environmentId, providers);
  const completedOnClaude = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("task:switched"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("node:parent"),
        createdBy: "agent",
        prompt: "Work",
        origin: "app_owned",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: claudeId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        title,
        model: "claude-opus-5-5",
        modelSelection: { instanceId: claudeId, model: "claude-opus-5-5" },
        status: "completed",
        result: "done",
        startedAt: projection.thread.createdAt,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  } satisfies OrchestrationV2ThreadProjection;
  const switchedChildShell = (status: "running" | "completed") => ({
    ...makeThreadFixture({
      id: childId,
      title,
      providerInstanceId: gemini2Id,
      modelSelection: { instanceId: gemini2Id, model: "gemini-4-neon" },
      lineage: {
        parentThreadId: projection.thread.id,
        rootThreadId: projection.thread.id,
        relationshipToParent: "subagent",
      },
    }).source,
    status,
    activityRunStatus: status === "running" ? ("running" as const) : null,
  });

  state.projection = completedOnClaude;
  state.relatedShells = [switchedChildShell("running")];
  const panel = () => (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />
  );
  await using screen = await render(panel());

  const activeRow = screen.getByRole("button", { name: new RegExp(title) });
  await expect.element(activeRow).toBeVisible();
  expect(activeRow.element().textContent).toContain("G2");
  expect(activeRow.element().querySelector('svg[viewBox="0 0 128 128"] image')).not.toBeNull();

  // Once idle and omitted from the shell, expanding Previous agents loads the family
  // so the row icon, badge, and hover card reflect Antigravity (G2) instead of Claude.
  state.relatedShells = [];
  state.family = { snapshotSequence: 2, threads: [switchedChildShell("completed")] };
  await screen.rerender(panel());
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  const previousRow = screen.getByRole("button", { name: new RegExp(title) });
  await expect.element(previousRow).toBeVisible();
  expect(previousRow.element().textContent).toContain("G2");
  expect(previousRow.element().querySelector('svg[viewBox="0 0 128 128"] image')).not.toBeNull();

  await userEvent.hover(previousRow);
  await vi.waitFor(() => {
    const popup = document.querySelector('[data-slot="tooltip-popup"]');
    expect(popup?.textContent).toContain("4 Neon · Gemini 2");
    expect(popup?.querySelector('svg[viewBox="0 0 128 128"] image')).not.toBeNull();
  });
});
