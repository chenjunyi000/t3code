const TEAM_TASK_BRIEF = [
  "[T3 Team]",
  "Act as the team lead. Split independent parts of my task into focused assignments using T3's delegate_task tool when available.",
  "Give each child the context, file scope, expected result, and checks it needs. Children do not receive the parent conversation.",
  "Run independent investigations in parallel. Use isolated worktrees for parallel edits, or serialize edits that touch the same files. Keep the current permission mode.",
  "Wait for completion notifications, review the results, run the appropriate checks, and report the combined outcome and any remaining issues.",
  "[/T3 Team]",
].join("\n");

export function hasTeamTaskBrief(prompt: string): boolean {
  return prompt === TEAM_TASK_BRIEF || prompt.startsWith(TEAM_TASK_BRIEF + "\n\n");
}

export function toggleTeamTaskBrief(prompt: string): string {
  if (hasTeamTaskBrief(prompt)) return prompt.slice(TEAM_TASK_BRIEF.length + 2);
  return prompt.length === 0 ? TEAM_TASK_BRIEF : TEAM_TASK_BRIEF + "\n\n" + prompt;
}
