import { useAtomValue } from "@effect/atom-react";
import {
  isAgentTeamResumeAwaitingProvider,
  type PauseAgentTeamInput,
} from "@t3tools/client-runtime/operations";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { ThreadTurnSubagents } from "@t3tools/client-runtime/state/thread-subagents";
import { selectThreadTeamRun } from "@t3tools/client-runtime/state/threads";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ThreadId,
} from "@t3tools/contracts";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SheetHeader } from "../../components/ui/SheetHeader";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SubagentRow } from "./SubagentRow";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import { SubagentStopButton } from "./SubagentStopButton";
import { ThreadWorkflowGroup } from "./ThreadWorkflowGroup";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  orderAgentsSheetRows,
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "./threadAgentsPresentation";
import { useLinkedThreadReach } from "../../state/linkedThread";

import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { useOpenLinkedThreadRead } from "./useOpenLinkedThread";

type AgentsTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

const EMPTY_TURN_SUBAGENTS_ATOM = Atom.make<ThreadTurnSubagents | null>(null).pipe(
  Atom.withLabel("mobile-thread-turn-subagents:empty"),
);
const EMPTY_THREAD_DETAIL_ATOM = Atom.make(null);

export function useThreadTeamRun(target: AgentsTarget | null) {
  const detail = useAtomValue(
    target === null ? EMPTY_THREAD_DETAIL_ATOM : environmentThreadDetails.quietThreadAtom(target),
  );
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  return useMemo(
    () => (target === null ? null : selectThreadTeamRun(target, detail, hiddenKeys)),
    [target, detail, hiddenKeys],
  );
}

export function useThreadTurnSubagents(target: AgentsTarget | null): ThreadTurnSubagents | null {
  return useAtomValue(
    target === null
      ? EMPTY_TURN_SUBAGENTS_ATOM
      : environmentThreadDetails.turnSubagentsAtom(target),
  );
}

function AgentTeamLifecycleControl({
  action,
  environmentId,
  input,
  settling,
}: {
  readonly action: "pause" | "resume";
  readonly environmentId: EnvironmentId;
  readonly input: PauseAgentTeamInput;
  readonly settling: boolean;
}) {
  const gt = useGT();
  const pausing = action === "pause";
  const command = pausing ? threadEnvironment.pauseAgentTeam : threadEnvironment.resumeAgentTeam;
  const allowed = useAtomValue(command.permissionAtom(environmentId));
  const runCommand = useAtomCommand(command);
  const [status, setStatus] = useState<"idle" | "pending" | "submitted" | "settling" | "error">(
    "idle",
  );
  if (!allowed) return null;

  const busy = status === "pending" || status === "submitted";
  const label =
    status === "submitted"
      ? pausing
        ? gt`Pause requested`
        : gt`Resume requested`
      : status === "pending"
        ? pausing
          ? gt`Pausing team…`
          : gt`Resuming team…`
        : pausing
          ? gt`Pause team`
          : gt`Resume team`;

  async function handleAction() {
    if (busy || settling) return;
    setStatus("pending");
    const result = await runCommand({ environmentId, input });
    setStatus(
      result._tag === "Success"
        ? "submitted"
        : isAgentTeamResumeAwaitingProvider(result.cause)
          ? "settling"
          : "error",
    );
  }

  const error =
    status === "settling" && !settling
      ? gt`Resume was blocked while awaiting provider confirmation. Try again shortly.`
      : status === "error"
        ? pausing
          ? gt`Could not pause team`
          : gt`Could not resume team`
        : null;

  return (
    <>
      <Button
        size="compact"
        label={label}
        disabled={busy || settling}
        loading={status === "pending"}
        onPress={() => void handleAction()}
      />
      {error === null ? null : (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      )}
    </>
  );
}

export function ThreadAgentsSheet({ route }: StaticScreenProps<AgentsTarget>) {
  const target = route.params;
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const openLinkedRead = useOpenLinkedThreadRead();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const messages = useMessages();
  const turn = useThreadTurnSubagents(target);
  const teamRun = useThreadTeamRun(target);
  const teamAction =
    teamRun?.pause != null
      ? ({ action: "pause", input: teamRun.pause } as const)
      : teamRun?.resume != null
        ? ({ action: "resume", input: teamRun.resume } as const)
        : null;
  const subagents = useMemo(() => {
    const ordinary = turn?.subagents ?? [];
    if (teamRun === null) return ordinary;
    const ids = new Set(ordinary.map((task) => task.id));
    return [...ordinary, ...teamRun.tasks.filter((task) => !ids.has(task.id))];
  }, [turn, teamRun]);
  const hasLiveAgent =
    (turn?.liveCount ?? 0) > 0 ||
    (teamRun?.tasks.some((agent) => isOrchestrationV2WorkActive(agent.status)) ?? false);
  const workflowGroups = useMemo(
    () =>
      new Map(
        deriveWorkflowGroups(projectedSubagentsToRuntime(subagents), messages).map((group) => [
          group.workflow.id,
          group,
        ]),
      ),
    [messages, subagents],
  );

  const openChildThread = (child: SubagentThreadTarget, title: string | null = null) => {
    void Haptics.selectionAsync();
    if (child.linked !== undefined) {
      openLinkedRead(child, child.linked, title, { source: target, replace: true });
      return;
    }
    if (
      openInspector(target, {
        type: "thread",
        environmentId: child.environmentId,
        threadId: child.threadId,
      })
    )
      return;
    // Replace this leaf sheet so the child enters the workspace stack expected by Home's Back button.
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: child.environmentId,
        threadId: child.threadId,
      }),
    );
  };

  const content = (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      // UIKit must inset content beneath the floating translucent iOS header.
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-5 pb-6"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {teamRun === null ? null : (
        <View className="gap-1 border-b border-border py-3.5">
          <Text className="text-base font-semibold text-foreground">
            {teamRun.snapshot.profile.name}
          </Text>
          {teamRun.lifecycle?.status === "interrupted" ? (
            <Text className="text-sm text-foreground-muted">{gt`Team interrupted`}</Text>
          ) : teamRun.lifecycle?.status === "paused" ? (
            <Text className="text-sm text-foreground-muted">{gt`Team paused`}</Text>
          ) : null}
          {teamRun.settling ? (
            <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
              {gt`Waiting for the provider to confirm that team turns have ended.`}
            </Text>
          ) : null}
          {teamAction === null ? null : (
            <AgentTeamLifecycleControl
              key={JSON.stringify([
                target.environmentId,
                target.threadId,
                teamRun.rootRunId,
                teamAction.action,
                teamAction.input.expectedGeneration,
              ])}
              environmentId={target.environmentId}
              action={teamAction.action}
              input={teamAction.input}
              settling={teamRun.settling}
            />
          )}
          <Text className="text-sm text-foreground-muted">
            <T>
              Lead · <Var>{teamRun.snapshot.profile.lead.model}</Var>
            </T>
          </Text>
          <Text className="text-sm text-foreground-muted">
            {teamRun.snapshot.profile.maxParallelWorkers === undefined ? (
              <T>No team worker limit set</T>
            ) : (
              <T>
                Parallel worker limit · <Var>{teamRun.snapshot.profile.maxParallelWorkers}</Var>
              </T>
            )}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {teamRun.tasks.length === 0 ? (
              <T>No direct delegated tasks to show.</T>
            ) : (
              <T>
                Direct tasks: <Var>{teamRun.counts.unfinished}</Var> unfinished,{" "}
                <Var>{teamRun.counts.completed}</Var> completed, <Var>{teamRun.counts.failed}</Var>{" "}
                failed, <Var>{teamRun.counts.stopped}</Var> stopped
              </T>
            )}
          </Text>
        </View>
      )}
      {subagents.length === 0 ? (
        teamRun === null ? (
          <Text className="pt-6 text-center text-sm text-foreground-muted">
            <T>No agents in this turn.</T>
          </Text>
        ) : null
      ) : (
        orderAgentsSheetRows(subagents).map((subagent) => {
          const group = workflowGroups.get(subagent.id);
          return group === undefined ? (
            <View key={subagent.id} className="border-b border-border">
              <AgentRow
                subagent={subagent}
                environmentId={target.environmentId}
                tickSeconds={hasLiveAgent}
                onOpen={openChildThread}
              />
            </View>
          ) : (
            <ThreadWorkflowGroup
              key={subagent.id}
              environmentId={target.environmentId}
              subagent={subagent}
              group={group}
              onOpen={(threadId) =>
                openChildThread({ environmentId: target.environmentId, threadId })
              }
            />
          );
        })
      )}
    </ScrollView>
  );

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Agents`} onClose={() => navigation.goBack()} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}

function AgentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: OrchestrationV2Subagent;
  readonly tickSeconds: boolean;
  readonly onOpen: (child: SubagentThreadTarget, title: string | null) => void;
}) {
  const { subagent } = props;
  const gt = useGT();
  const reach = useLinkedThreadReach(props.environmentId, [subagent]);
  const target = subagentThreadTarget(
    subagent,
    props.environmentId,
    reach.ownConnection,
    reach.isLinked,
  );

  const row = (
    <View className="py-3.5">
      <SubagentRow
        environmentId={props.environmentId}
        subagent={subagent}
        canOpenRemote={target !== null}
        elapsed={<AgentElapsed subagent={subagent} tickSeconds={props.tickSeconds} />}
      />
    </View>
  );

  const content =
    target === null ? (
      <View
        accessible
        className="min-w-0 flex-1"
        accessibilityHint={gt`Provider-managed agent. Its work appears in the transcript.`}
      >
        {row}
      </View>
    ) : (
      <Pressable
        accessibilityRole="link"
        accessibilityHint={
          target.linked === undefined
            ? gt`Opens this agent's thread`
            : gt`Opens a read-only view of this agent's thread on ${{ label: target.linked.label }}`
        }
        onPress={() => props.onOpen(target, subagent.title)}
        className="min-w-0 flex-1 active:opacity-70"
      >
        {row}
      </Pressable>
    );

  return (
    <View className="flex-row items-center">
      {content}
      <SubagentStopButton environmentId={props.environmentId} subagent={subagent} />
    </View>
  );
}

function AgentElapsed(props: {
  readonly subagent: OrchestrationV2Subagent;
  readonly tickSeconds: boolean;
}) {
  const elapsed = useSubagentElapsed(props.subagent, props.tickSeconds);
  return elapsed === null ? null : (
    <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{elapsed}</Text>
  );
}

function useSubagentElapsed(
  subagent: Pick<OrchestrationV2Subagent, "status" | "startedAt" | "completedAt">,
  tickSeconds: boolean,
): string | null {
  const running = isOrchestrationV2WorkActive(subagent.status);
  const nowMs = useVisibleSecondClock(tickSeconds && running);
  const messages = useMessages();
  const elapsedMs = deriveSubagentElapsedMs(
    {
      status: subagent.status,
      startedAt: subagent.startedAt === null ? null : DateTime.formatIso(subagent.startedAt),
      completedAt: subagent.completedAt === null ? null : DateTime.formatIso(subagent.completedAt),
    },
    nowMs,
  );
  return elapsedMs === null || elapsedMs === 0 ? null : formatDuration(elapsedMs, messages);
}
