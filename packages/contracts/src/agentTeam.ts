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
  routingPolicy: Schema.optionalKey(Schema.Literal("available")),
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

/** Stored on the lead's original run. Older team roots start at generation zero. */
export const AgentTeamLifecycle = Schema.Struct({
  status: Schema.Literals(["running", "paused", "interrupted"]),
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type AgentTeamLifecycle = typeof AgentTeamLifecycle.Type;

export const AgentTeamDependencyIds = Schema.Array(NodeId);

export const AgentTeamWorkerDependencies = Schema.Struct({
  parentThreadId: ThreadId,
  taskIds: AgentTeamDependencyIds,
});
export type AgentTeamWorkerDependencies = typeof AgentTeamWorkerDependencies.Type;

export const AgentTeamFilePaths = Schema.Array(
  Schema.String.check(
    Schema.makeFilter((path) => {
      const relative = path.replace(/\/$/u, "");
      return (
        (!/[\\:*?\0]/u.test(relative) &&
          relative.split("/").every((part) => part !== "" && part !== "." && part !== "..")) ||
        "Use relative file or directory paths without wildcards."
      );
    }),
  ),
);

export const AgentTeamWorkerScope = Schema.Struct({
  files: AgentTeamFilePaths,
  readOnly: Schema.Boolean,
  parentThreadId: ThreadId,
  workspaceKey: Schema.optionalKey(TrimmedNonEmptyString),
});
export type AgentTeamWorkerScope = typeof AgentTeamWorkerScope.Type;

function containsScopePath(scope: string, path: string): boolean {
  const root = scope.replace(/\/$/u, "");
  return path.replace(/\/$/u, "") === root || path.startsWith(`${root}/`);
}

export function agentTeamScopeAllowsChild(
  parent: AgentTeamWorkerScope,
  child: AgentTeamWorkerScope,
): boolean {
  if (child.readOnly) return true;
  if (parent.readOnly) return false;
  if (parent.files.length === 0) return true;
  return (
    child.files.length > 0 &&
    child.files.every((path) => parent.files.some((scope) => containsScopePath(scope, path)))
  );
}

export function agentTeamScopesOverlap(a: AgentTeamWorkerScope, b: AgentTeamWorkerScope): boolean {
  if (a.readOnly || b.readOnly) return false;
  if (a.files.length === 0 || b.files.length === 0) return true;
  const aPaths = a.files.map((path) => path.toLowerCase());
  const bPaths = b.files.map((path) => path.toLowerCase());
  return aPaths.some((left) =>
    bPaths.some((right) => containsScopePath(left, right) || containsScopePath(right, left)),
  );
}

export function isAgentTeamWorkerAllowed(
  snapshot: AgentTeamRunSnapshot,
  target: Pick<ModelSelection, "instanceId" | "model">,
): boolean {
  return snapshot.profile.workers.some(
    (worker) => worker.instanceId === target.instanceId && worker.model === target.model,
  );
}
