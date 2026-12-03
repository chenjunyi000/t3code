import { ProviderInstanceId, type AgentTeamProfile } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { applyNamedTeamTaskBrief, hasTeamTaskBrief, toggleTeamTaskBrief } from "./teamBrief";

const lead = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
const worker = { instanceId: ProviderInstanceId.make("deepseek"), model: "deepseek-v4" };
const profile: AgentTeamProfile = {
  name: "Review",
  lead,
  workers: [worker],
  leadGuidance: "Review the evidence.\nKeep the working tree clean.",
  maxParallelWorkers: 2,
};

describe("named team drafts", () => {
  it("keeps the user's draft unchanged when adding and removing a team", () => {
    const draft = "  核对额度。\n\n保留原格式。\n";
    const applied = applyNamedTeamTaskBrief(draft, profile);
    expect(hasTeamTaskBrief(applied)).toBe(true);
    expect(applied).toContain('"providerInstanceId":"deepseek"');
    expect(applied).toContain('"maxParallelWorkers":2');
    expect(toggleTeamTaskBrief(applied)).toBe(draft);
  });

  it("replaces the old instructions and roster instead of accumulating them", () => {
    const draft = "Check the changes.";
    const applied = applyNamedTeamTaskBrief(toggleTeamTaskBrief(draft), profile);
    const next = applyNamedTeamTaskBrief(applied, { name: "Build", lead, workers: [lead] });
    expect(next).toContain('"providerInstanceId":"codex"');
    expect(next).not.toContain('"providerInstanceId":"deepseek"');
    expect(next).not.toContain("maxParallelWorkers");
    expect(toggleTeamTaskBrief(next)).toBe(draft);
  });

  it("does not recognize arbitrary text starting with an opening marker", () => {
    expect(hasTeamTaskBrief("[T3 Team]\nUser-written instructions")).toBe(false);
  });
});
