import { AgentTeamProfileId, ProviderInstanceId, type AgentTeamProfile } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  applyNamedTeamTaskBrief,
  hasTeamTaskBrief,
  namedTeamProfileId,
  toggleTeamTaskBrief,
} from "./teamBrief";

const lead = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
const worker = { instanceId: ProviderInstanceId.make("deepseek"), model: "deepseek-v4" };
const reviewId = AgentTeamProfileId.make("team_review");
const buildId = AgentTeamProfileId.make("team_build");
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
    const applied = applyNamedTeamTaskBrief(draft, reviewId, profile);
    expect(hasTeamTaskBrief(applied)).toBe(true);
    expect(applied).toContain('"providerInstanceId":"deepseek"');
    expect(applied).toContain('"maxParallelWorkers":2');
    expect(applied).not.toContain('"routingPolicy"');
    expect(namedTeamProfileId(applied)).toBe(reviewId);
    expect(namedTeamProfileId(toggleTeamTaskBrief(applied))).toBeUndefined();
    expect(toggleTeamTaskBrief(applied)).toBe(draft);
  });

  it("includes ordered automatic routing and preserves explicit targets in the team brief", () => {
    const draft = "Review the changes.";
    const applied = applyNamedTeamTaskBrief(draft, reviewId, {
      ...profile,
      workers: [worker, lead],
      routingPolicy: "available",
    });
    const configuration = JSON.parse(
      applied
        .split("\n")
        .find((line) => line.startsWith("Saved team configuration: "))!
        .slice("Saved team configuration: ".length),
    );
    expect(configuration).toMatchObject({
      routingPolicy: "available",
      workerTargets: [
        { providerInstanceId: worker.instanceId, model: worker.model },
        { providerInstanceId: lead.instanceId, model: lead.model },
      ],
      assignmentRules: expect.stringContaining(
        "You may omit target to use the first usable worker",
      ),
    });
    expect(configuration.assignmentRules).toContain("pass its listed target explicitly");
    expect(namedTeamProfileId(applied)).toBe(reviewId);
    expect(toggleTeamTaskBrief(applied)).toBe(draft);
  });

  it("replaces the old instructions and roster instead of accumulating them", () => {
    const draft = "Check the changes.";
    const applied = applyNamedTeamTaskBrief(toggleTeamTaskBrief(draft), reviewId, profile);
    const next = applyNamedTeamTaskBrief(applied, buildId, {
      name: "Build",
      lead,
      workers: [lead],
    });
    expect(next).toContain('"providerInstanceId":"codex"');
    expect(next).not.toContain('"providerInstanceId":"deepseek"');
    expect(next).not.toContain("maxParallelWorkers");
    expect(namedTeamProfileId(next)).toBe(buildId);
    expect(toggleTeamTaskBrief(next)).toBe(draft);
  });

  it("does not recognize arbitrary text starting with an opening marker", () => {
    expect(hasTeamTaskBrief("[T3 Team]\nUser-written instructions")).toBe(false);
  });

  it("does not send a profile reference with an invalid ID", () => {
    const applied = applyNamedTeamTaskBrief("Task", reviewId, profile);
    expect(namedTeamProfileId(applied.replace('"team_review"', '"invalid id"'))).toBeUndefined();
  });
});
