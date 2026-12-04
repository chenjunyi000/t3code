import { T, useGT } from "gt-react";
import { UsersIcon } from "lucide-react";
import { useState } from "react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import type { AppModelOption } from "../../modelSelection";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { LimitWindows, ResetCredits } from "../usage/UsageLimits";
import { ComposerControl } from "./ComposerControl";

export function resolveCodexAccountModel(
  models: ReadonlyArray<AppModelOption>,
  currentModel: string,
  isAllowed: (model: string) => boolean,
): string | undefined {
  const available = models.filter((model) => !model.isUnavailable && isAllowed(model.slug));
  return (
    available.find((model) => model.slug === currentModel) ??
    available.find((model) => model.isDefault && !model.isLegacy) ??
    available.find((model) => !model.isLegacy) ??
    available[0]
  )?.slug;
}

export function ComposerCodexAccounts({
  environmentId,
  accounts,
  selectedInstanceId,
  selectedModel,
  modelOptionsByInstance,
  disabled,
  size,
  getModelDisabledReason,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly accounts: ReadonlyArray<ProviderInstanceEntry>;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly selectedModel: string;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly disabled: boolean;
  readonly size: "xs" | "sm";
  readonly getModelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  readonly onSelect: (instanceId: ProviderInstanceId, model: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(0);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setNow(Date.now());
        setOpen(next);
      }}
    >
      <DialogTrigger
        render={<ComposerControl size={size} className="shrink-0" />}
        aria-label={gt`Codex accounts`}
        title={gt`Codex accounts`}
      >
        <UsersIcon className="size-4" />
        <span className="hidden whitespace-nowrap lg:inline">{gt`Codex accounts`}</span>
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Codex accounts</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {accounts.map((account) => {
            const { instanceId, snapshot, displayName } = account;
            const current = instanceId === selectedInstanceId;
            const email = snapshot.auth.email;
            const workspaceId = snapshot.auth.workspaceId;
            const limits = snapshot.usageLimits;
            const model = isProviderInstancePickerReady(account)
              ? resolveCodexAccountModel(
                  modelOptionsByInstance.get(instanceId) ?? [],
                  selectedModel,
                  (slug) => getModelDisabledReason(instanceId, slug) === null,
                )
              : undefined;
            return (
              <section key={instanceId} className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{displayName}</div>
                    {email && email !== displayName ? (
                      <div className="truncate text-xs text-muted-foreground">{email}</div>
                    ) : null}
                  </div>
                  {current ? (
                    <span className="text-xs text-muted-foreground">
                      <T>Current</T>
                    </span>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={disabled || !model}
                      aria-label={gt`Switch to ${{ account: displayName }}`}
                      onClick={() => {
                        if (disabled || !model) return;
                        onSelect(instanceId, model);
                        setOpen(false);
                      }}
                    >
                      <T>Switch account</T>
                    </Button>
                  )}
                </div>
                {limits && limits.windows.length > 0 ? (
                  <LimitWindows
                    driver={snapshot.driver}
                    windows={limits.windows}
                    now={now}
                    compact
                  />
                ) : null}
                {email && snapshot.auth.status === "authenticated" && limits?.resetCredits ? (
                  <ResetCredits
                    key={JSON.stringify([email, workspaceId])}
                    environmentId={environmentId}
                    input={{
                      instanceId,
                      expectedAccountEmail: email,
                      ...(workspaceId ? { expectedAccountWorkspaceId: workspaceId } : {}),
                    }}
                    accountLabel={email === displayName ? displayName : `${displayName} · ${email}`}
                    credits={limits.resetCredits}
                    now={now}
                  />
                ) : null}
              </section>
            );
          })}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
