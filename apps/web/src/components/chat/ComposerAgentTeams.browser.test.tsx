import {
  AgentTeamProfileId,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type AgentTeamProfile,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ComposerAgentTeams } from "./ComposerAgentTeams";

const state = vi.hoisted(() => ({
  profiles: {} as Record<AgentTeamProfileId, AgentTeamProfile | null>,
  update: vi.fn(),
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useEnvironmentSettings: () => state.profiles,
}));
vi.mock("../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => state.update,
}));

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("codex");
const selection = { instanceId, model: "gpt" };
const entries = deriveProviderInstanceEntries([
  {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  },
]);
const models = new Map([[instanceId, [{ slug: "gpt", name: "GPT", isCustom: false }]]]);

it("keeps the editor open after a failed save and lets the user retry", async () => {
  const profileId = AgentTeamProfileId.make("team_review");
  state.profiles = { [profileId]: { name: "Review", lead: selection, workers: [selection] } };
  const failedSave = Promise.withResolvers<{ _tag: "Failure" }>();
  state.update.mockReset().mockReturnValueOnce(failedSave.promise).mockResolvedValueOnce({
    _tag: "Success",
  });

  await using screen = await render(
    <ComposerAgentTeams
      environmentId={environmentId}
      entries={entries}
      models={models}
      selection={selection}
      size="sm"
      disabled={false}
      briefActive={false}
      canApply
      getModelDisabledReason={() => null}
      onSelectLead={vi.fn()}
      onPromptEdit={vi.fn()}
    />,
    { locale: "en" },
  );
  const dialog = page.getByRole("dialog");
  const edit = dialog.getByRole("button", { name: "Edit", exact: true });
  const name = dialog.getByRole("textbox", { name: "Team name" });
  const save = dialog.getByRole("button", { name: "Save team profile" });
  const cancel = dialog.getByRole("button", { name: "Cancel" });

  await screen.getByRole("button", { name: "Team task" }).click();
  await edit.click();
  await name.fill("Updated review");
  await save.click();
  await expect.element(save).toBeDisabled();
  await expect.element(cancel).toBeDisabled();
  expect(state.update).toHaveBeenCalledTimes(1);

  failedSave.resolve({ _tag: "Failure" });
  await expect.element(save).toBeEnabled();
  await expect.element(cancel).toBeEnabled();
  await expect.element(name).toHaveValue("Updated review");
  await save.click();
  await expect.element(edit).toBeVisible();
  expect(state.update).toHaveBeenCalledTimes(2);
  expect(state.update).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      patch: {
        agentTeamProfiles: {
          [profileId]: { name: "Updated review", lead: selection, workers: [selection] },
        },
      },
    },
  });
});

it("saves automatic routing, restores it on edit, and removes it when switched off", async () => {
  const legacyId = AgentTeamProfileId.make("team_legacy");
  const legacy = { name: "Legacy review", lead: selection, workers: [selection] };
  state.profiles = { [legacyId]: legacy };
  state.update.mockReset().mockImplementation(async ({ input }) => {
    state.profiles = { ...state.profiles, ...input.patch.agentTeamProfiles };
    return { _tag: "Success" };
  });

  await using screen = await render(
    <ComposerAgentTeams
      environmentId={environmentId}
      entries={entries}
      models={models}
      selection={selection}
      size="sm"
      disabled={false}
      briefActive={false}
      canApply
      getModelDisabledReason={() => null}
      onSelectLead={vi.fn()}
      onPromptEdit={vi.fn()}
    />,
    { locale: "zh" },
  );
  const teamTask = screen.getByRole("button", { name: "团队任务" });
  const dialog = page.getByRole("dialog");
  const routing = dialog.getByRole("switch", { name: "自动选择成员模型" });
  const save = dialog.getByRole("button", { name: "保存团队模板" });
  const editLegacy = dialog.getByRole("button", { name: "编辑", exact: true });

  await teamTask.click();
  await editLegacy.click();
  await expect.element(routing).not.toBeChecked();
  await dialog.getByRole("button", { name: "取消" }).click();

  await dialog.getByRole("button", { name: "新建团队" }).click();
  await expect.element(routing).not.toBeChecked();
  await expect
    .element(routing)
    .toHaveAccessibleDescription(/按列表顺序使用首个可用的成员模型。.*仍可手动指定成员模型。/);
  await dialog.getByRole("textbox", { name: "团队名称" }).fill("Automatic review");
  await dialog.getByRole("combobox", { name: "成员模型" }).click();
  await page.getByRole("option", { name: "Codex · GPT" }).click();
  await routing.click();
  await save.click();

  const profile = { ...legacy, name: "Automatic review" };
  const id = Object.keys(state.profiles).find((profileId) => profileId !== legacyId);
  expect(id).toBeDefined();
  expect(state.update).toHaveBeenNthCalledWith(1, {
    environmentId,
    input: { patch: { agentTeamProfiles: { [id!]: { ...profile, routingPolicy: "available" } } } },
  });

  const edit = dialog.getByRole("button", { name: "编辑", exact: true }).nth(1);
  await edit.click();
  await expect.element(routing).toBeChecked();
  await routing.click();
  await save.click();
  expect(state.update).toHaveBeenNthCalledWith(2, {
    environmentId,
    input: { patch: { agentTeamProfiles: { [id!]: profile } } },
  });
  await edit.click();
  await expect.element(routing).not.toBeChecked();
});
