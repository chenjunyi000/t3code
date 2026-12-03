import * as Schema from "effect/Schema";
import { NodeId, RunId, ThreadId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const AgentTeamProfileId = Schema.String.check(
  Schema.isPattern(/^team_[a-z0-9][a-z0-9_-]{0,58}$/u),
).pipe(Schema.brand("AgentTeamProfileId"));
export type AgentTeamProfileId = typeof AgentTeamProfileId.Type;

/** The worker selection includes provider instance so accounts can share a model ID. */
export const AgentTeamProfile = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  lead: ModelSelection,
  workers: Schema.Array(ModelSelection)
    .check(Schema.isMinLength(1), Schema.isMaxLength(24))
    .check(
      Schema.makeFilter((workers) => {
        const keys = new Set(
          workers.map(({ instanceId, model }) => JSON.stringify([instanceId, model])),
        );
        return (
          keys.size === workers.length ||
          "Each worker model must be unique within its provider instance."
        );
      }),
    ),
  leadGuidance: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(16_384))),
  /** Omitted means no preset cap. The runtime's safety and permission limits still apply. */
  maxParallelWorkers: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 })),
  ),
});
export type AgentTeamProfile = typeof AgentTeamProfile.Type;

/** An immutable copy taken when a team task is accepted. */
export const AgentTeamRunSnapshot = Schema.Struct({
  profileId: AgentTeamProfileId,
  profile: AgentTeamProfile,
  rootRunId: Schema.optionalKey(RunId),
});
export type AgentTeamRunSnapshot = typeof AgentTeamRunSnapshot.Type;

export const AgentTeamDependencyIds = Schema.Array(NodeId);

export const AgentTeamWorkerDependencies = Schema.Struct({
  parentThreadId: ThreadId,
  taskIds: AgentTeamDependencyIds,
});
export type AgentTeamWorkerDependencies = typeof AgentTeamWorkerDependencies.Type;

export function isAgentTeamWorkerAllowed(
  snapshot: AgentTeamRunSnapshot,
  target: Pick<ModelSelection, "instanceId" | "model">,
): boolean {
  return snapshot.profile.workers.some(
    (worker) => worker.instanceId === target.instanceId && worker.model === target.model,
  );
}
