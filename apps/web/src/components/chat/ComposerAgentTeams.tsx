import {
  AgentTeamProfileId,
  AuthSettingsWriteScope,
  type AgentTeamProfile,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { UsersRoundIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { applyNamedTeamTaskBrief, toggleTeamTaskBrief } from "./teamBrief";

type Editor = {
  id: AgentTeamProfileId;
  name: string;
  lead: ModelSelection;
  workers: ReadonlyArray<ModelSelection>;
  automaticRouting: boolean;
  guidance: string;
  parallel: string;
};

function modelKey({ instanceId, model }: ModelSelection): string {
  return JSON.stringify([instanceId, model]);
}

export function ComposerAgentTeams(props: {
  environmentId: EnvironmentId;
  entries: ReadonlyArray<ProviderInstanceEntry>;
  models: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  selection: ModelSelection;
  size: ComposerControlSize;
  disabled: boolean;
  briefActive: boolean;
  canApply: boolean;
  getModelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  onSelectLead: (instanceId: ProviderInstanceId, model: string) => void;
  onPromptEdit: (edit: (prompt: string) => string) => void;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const id = useId();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const profiles = useEnvironmentSettings(environmentId, (settings) => settings.agentTeamProfiles);
  const update = useAtomCommand(serverEnvironment.updateSettings, gt`Save team profile`);
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  // Deactivated instances may still have a cached model list.
  const choices = new Map(
    props.entries.flatMap((entry) =>
      entry.enabled && entry.isAvailable
        ? (props.models.get(entry.instanceId) ?? [])
            .filter((model) => !model.isUnavailable)
            .map((model) => {
              const selection = { instanceId: entry.instanceId, model: model.slug };
              return [
                modelKey(selection),
                { selection, label: `${entry.displayName} · ${model.name}` },
              ] as const;
            })
        : [],
    ),
  );
  const leadAllowed = (lead: ModelSelection) =>
    choices.has(modelKey(lead)) &&
    props.getModelDisabledReason(lead.instanceId, lead.model) === null;
  const modelLabel = (model: ModelSelection) =>
    choices.get(modelKey(model))?.label ?? `${model.instanceId} · ${model.model}`;
  const workerKeys = new Set(editor?.workers.map(modelKey));
  const parallel = editor?.parallel === "" ? undefined : Number(editor?.parallel);
  const validParallel =
    parallel === undefined || (Number.isInteger(parallel) && parallel >= 1 && parallel <= 24);
  const canSave = editor && editor.name.trim() && editor.workers.length > 0 && validParallel;

  const write = async (profileId: AgentTeamProfileId, profile: AgentTeamProfile | null) => {
    if (saving.current || !readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
    saving.current = true;
    setPending(true);
    await (async () => {
      const result = await update({
        environmentId,
        input: { patch: { agentTeamProfiles: { [profileId]: profile } } },
      });
      if (result._tag === "Success") setEditor(null);
    })().finally(() => {
      saving.current = false;
      setPending(false);
    });
  };
  const save = () => {
    if (!editor || !canSave) return;
    const guidance = editor.guidance.trim();
    void write(editor.id, {
      name: editor.name.trim(),
      lead: editor.lead,
      workers: editor.workers,
      ...(editor.automaticRouting ? { routingPolicy: "available" } : {}),
      ...(guidance ? { leadGuidance: guidance } : {}),
      ...(parallel === undefined ? {} : { maxParallelWorkers: parallel }),
    });
  };
  const edit = (profileId: AgentTeamProfileId, profile: AgentTeamProfile) =>
    setEditor({
      id: profileId,
      name: profile.name,
      lead: profile.lead,
      workers: profile.workers,
      automaticRouting: profile.routingPolicy === "available",
      guidance: profile.leadGuidance ?? "",
      parallel: profile.maxParallelWorkers?.toString() ?? "",
    });
  const apply = (profileId: AgentTeamProfileId, profile: AgentTeamProfile) => {
    if (!props.canApply || props.disabled || !leadAllowed(profile.lead)) return;
    props.onSelectLead(profile.lead.instanceId, profile.lead.model);
    props.onPromptEdit((prompt) => applyNamedTeamTaskBrief(prompt, profileId, profile));
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={<ComposerControl size={props.size} className="shrink-0" />}
        aria-pressed={props.briefActive}
      >
        <UsersRoundIcon className="size-4" />
        <span>{gt`Team task`}</span>
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Agent teams</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {editor ? (
            <>
              <div className="grid gap-1.5">
                <label htmlFor={id + "-name"} className="text-sm font-medium">
                  <T>Team name</T>
                </label>
                <Input
                  id={id + "-name"}
                  value={editor.name}
                  maxLength={80}
                  onChange={(event) => setEditor({ ...editor, name: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={id + "-lead"} className="text-sm font-medium">
                  <T>Lead model</T>
                </label>
                <Select<string>
                  value={modelKey(editor.lead)}
                  onValueChange={(key) => {
                    const choice = key === null ? undefined : choices.get(key);
                    if (choice) setEditor({ ...editor, lead: choice.selection });
                  }}
                >
                  <SelectTrigger id={id + "-lead"}>
                    <SelectValue>{modelLabel(editor.lead)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {[...choices].map(([key, choice]) => (
                      <SelectItem key={key} value={key}>
                        {choice.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={id + "-worker"} className="text-sm font-medium">
                  <T>Worker models</T>
                </label>
                {editor.workers.map((worker) => (
                  <div
                    key={modelKey(worker)}
                    className="flex items-center justify-between gap-2 text-sm"
                  >
                    <span className="min-w-0 truncate">{modelLabel(worker)}</span>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        setEditor({
                          ...editor,
                          workers: editor.workers.filter(
                            (model) => modelKey(model) !== modelKey(worker),
                          ),
                        })
                      }
                    >
                      <T>Remove</T>
                    </Button>
                  </div>
                ))}
                <Select<string>
                  value={null}
                  disabled={editor.workers.length >= 24}
                  onValueChange={(key) => {
                    const choice = key === null ? undefined : choices.get(key);
                    if (key && choice && !workerKeys.has(key)) {
                      setEditor({ ...editor, workers: [...editor.workers, choice.selection] });
                    }
                  }}
                >
                  <SelectTrigger id={id + "-worker"}>
                    <SelectValue>{gt`Add worker model`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {[...choices]
                      .filter(([key]) => !workerKeys.has(key))
                      .map(([key, choice]) => (
                        <SelectItem key={key} value={key}>
                          {choice.label}
                        </SelectItem>
                      ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="flex items-start justify-between gap-3">
                <div className="grid gap-1.5">
                  <span id={id + "-routing-label"} className="text-sm font-medium">
                    <T>Automatically choose worker models</T>
                  </span>
                  <p id={id + "-routing-description"} className="text-xs text-muted-foreground">
                    <T>
                      When enabled, tasks without a specified model use the first usable worker
                      model in list order.
                    </T>{" "}
                    <T>You can still specify a worker model.</T>
                  </p>
                </div>
                <Switch
                  aria-labelledby={id + "-routing-label"}
                  aria-describedby={id + "-routing-description"}
                  checked={editor.automaticRouting}
                  onCheckedChange={(checked) => setEditor({ ...editor, automaticRouting: checked })}
                />
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={id + "-parallel"} className="text-sm font-medium">
                  <T>Parallel worker limit</T>
                </label>
                <Input
                  id={id + "-parallel"}
                  type="number"
                  min={1}
                  max={24}
                  value={editor.parallel}
                  placeholder={gt`Unlimited`}
                  aria-invalid={!validParallel}
                  onChange={(event) => setEditor({ ...editor, parallel: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={id + "-guidance"} className="text-sm font-medium">
                  <T>Lead guidance</T>
                </label>
                <Textarea
                  id={id + "-guidance"}
                  value={editor.guidance}
                  maxLength={16_384}
                  onChange={(event) => setEditor({ ...editor, guidance: event.target.value })}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={pending} onClick={() => setEditor(null)}>
                  <T>Cancel</T>
                </Button>
                <Button disabled={pending || !canWrite || !canSave} onClick={save}>
                  <T>Save team profile</T>
                </Button>
              </div>
            </>
          ) : (
            <>
              {Object.entries(profiles).map(([profileId, profile]) => (
                <section key={profileId} className="space-y-2 rounded-lg border border-border p-3">
                  <div className="text-sm font-medium">{profile.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {modelLabel(profile.lead)}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!props.canApply || props.disabled || !leadAllowed(profile.lead)}
                      onClick={() => apply(AgentTeamProfileId.make(profileId), profile)}
                    >
                      <T>Use team</T>
                    </Button>
                    {canWrite ? (
                      <>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={pending}
                          onClick={() => edit(AgentTeamProfileId.make(profileId), profile)}
                        >
                          <T>Edit</T>
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={pending}
                          onClick={() => void write(AgentTeamProfileId.make(profileId), null)}
                        >
                          <T>Delete</T>
                        </Button>
                      </>
                    ) : null}
                  </div>
                </section>
              ))}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="outline"
                  disabled={props.disabled || !props.canApply}
                  title={gt`Add or remove team instructions in this draft`}
                  onClick={() => {
                    props.onPromptEdit(toggleTeamTaskBrief);
                    setOpen(false);
                  }}
                >
                  {props.briefActive ? gt`Remove team instructions` : gt`Use automatic team`}
                </Button>
                {canWrite ? (
                  <Button
                    onClick={() =>
                      setEditor({
                        id: AgentTeamProfileId.make(`team_${randomUUID()}`),
                        name: "",
                        lead: props.selection,
                        workers: [],
                        automaticRouting: false,
                        guidance: "",
                        parallel: "",
                      })
                    }
                  >
                    <T>New team</T>
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
