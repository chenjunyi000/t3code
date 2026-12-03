import type { AgentTeamProfile } from "@t3tools/contracts";

const TEAM_TASK_BRIEF = [
  "[T3 Team]",
  "Act as the team lead. Split independent parts of my task into focused assignments using T3's delegate_task tool when available.",
  "Give each child the context, file scope, expected result, and checks it needs. Children do not receive the parent conversation.",
  "Run independent investigations in parallel. Use isolated worktrees for parallel edits, or serialize edits that touch the same files. Keep the current permission mode.",
  "Wait for completion notifications, review the results, run the appropriate checks, and report the combined outcome and any remaining issues.",
  "[/T3 Team]",
].join("\n");

const PROFILE_LINE = "Saved team configuration: ";

function teamBriefLength(prompt: string): number {
  if (prompt === TEAM_TASK_BRIEF) return TEAM_TASK_BRIEF.length;
  if (prompt.startsWith(TEAM_TASK_BRIEF + "\n\n")) return TEAM_TASK_BRIEF.length + 2;
  const namedPrefix = TEAM_TASK_BRIEF + "\n" + PROFILE_LINE;
  if (!prompt.startsWith(namedPrefix)) return 0;
  const end = prompt.indexOf("\n", namedPrefix.length);
  if (end !== -1 && !prompt.startsWith("\n\n", end)) return 0;
  try {
    const profile: unknown = JSON.parse(
      prompt.slice(namedPrefix.length, end === -1 ? undefined : end),
    );
    if (typeof profile !== "object" || profile === null || !("workerTargets" in profile)) return 0;
    return end === -1 ? prompt.length : end + 2;
  } catch {
    return 0;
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

/** The brief is advisory until delegation is bound to a structured team run. */
export function applyNamedTeamTaskBrief(prompt: string, profile: AgentTeamProfile): string {
  const workerTargets = profile.workers.map(({ instanceId, model, options }) => ({
    providerInstanceId: instanceId,
    model,
    ...(options ? { options } : {}),
  }));
  const body = JSON.stringify({
    name: profile.name,
    workerTargets,
    maxParallelWorkers: profile.maxParallelWorkers,
    leadGuidance: profile.leadGuidance,
  });
  const task = prompt.slice(teamBriefLength(prompt));
  return TEAM_TASK_BRIEF + "\n" + PROFILE_LINE + body + (task.length > 0 ? "\n\n" + task : "");
}
