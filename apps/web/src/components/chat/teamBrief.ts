import { AgentTeamProfileId, type AgentTeamProfile } from "@t3tools/contracts";

const TEAM_TASK_BRIEF = [
  "[T3 Team]",
  "Act as the team lead. Split independent parts of my task into focused assignments using T3's delegate_task tool when available.",
  "Give each child the context, file scope, expected result, and checks it needs. Children do not receive the parent conversation.",
  "Run independent investigations in parallel. Use isolated worktrees for parallel edits, or serialize edits that touch the same files. Keep the current permission mode.",
  "Wait for completion notifications, review the results, run the appropriate checks, and report the combined outcome and any remaining issues.",
  "[/T3 Team]",
].join("\n");

const PROFILE_LINE = "Saved team configuration: ";

function readNamedTeamBrief(prompt: string) {
  const namedPrefix = TEAM_TASK_BRIEF + "\n" + PROFILE_LINE;
  if (!prompt.startsWith(namedPrefix)) return undefined;
  const end = prompt.indexOf("\n", namedPrefix.length);
  if (end !== -1 && !prompt.startsWith("\n\n", end)) return undefined;
  try {
    const profile: unknown = JSON.parse(
      prompt.slice(namedPrefix.length, end === -1 ? undefined : end),
    );
    if (typeof profile !== "object" || profile === null || !("workerTargets" in profile)) {
      return undefined;
    }
    return { profile, length: end === -1 ? prompt.length : end + 2 };
  } catch {
    return undefined;
  }
}

function teamBriefLength(prompt: string): number {
  if (prompt === TEAM_TASK_BRIEF) return TEAM_TASK_BRIEF.length;
  if (prompt.startsWith(TEAM_TASK_BRIEF + "\n\n")) return TEAM_TASK_BRIEF.length + 2;
  return readNamedTeamBrief(prompt)?.length ?? 0;
}

export function namedTeamProfileId(prompt: string): AgentTeamProfileId | undefined {
  const profile = readNamedTeamBrief(prompt)?.profile;
  if (!profile || !("profileId" in profile) || typeof profile.profileId !== "string")
    return undefined;
  try {
    return AgentTeamProfileId.make(profile.profileId);
  } catch {
    return undefined;
  }
}

export function hasTeamTaskBrief(prompt: string): boolean {
  return teamBriefLength(prompt) > 0;
}

export function toggleTeamTaskBrief(prompt: string): string {
  const length = teamBriefLength(prompt);
  if (length > 0) return prompt.slice(length);
  return prompt.length === 0 ? TEAM_TASK_BRIEF : TEAM_TASK_BRIEF + "\n\n" + prompt;
}

export function applyNamedTeamTaskBrief(
  prompt: string,
  profileId: AgentTeamProfileId,
  profile: AgentTeamProfile,
): string {
  const workerTargets = profile.workers.map(({ instanceId, model, options }) => ({
    providerInstanceId: instanceId,
    model,
    ...(options ? { options } : {}),
  }));
  const body = JSON.stringify({
    profileId,
    name: profile.name,
    workerTargets,
    routingPolicy: profile.routingPolicy,
    maxParallelWorkers: profile.maxParallelWorkers,
    leadGuidance: profile.leadGuidance,
    assignmentRules:
      "Pass files for every delegate_task call. List relative paths the worker may edit. Use [] for the entire checkout. Set readOnly: true for reviews that must not change files, and dependsOn to the earlier task IDs required by this assignment." +
      (profile.routingPolicy === "available"
        ? " You may omit target to use the first usable worker in the listed order. To choose a specific worker model, pass its listed target explicitly."
        : ""),
  });
  const task = prompt.slice(teamBriefLength(prompt));
  return TEAM_TASK_BRIEF + "\n" + PROFILE_LINE + body + (task.length > 0 ? "\n\n" + task : "");
}
