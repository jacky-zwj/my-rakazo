import { Trans, useLingui } from "@lingui/react/macro";
import type { EmulatorBindingEdit, UserEmulatorSummary } from "@rakazo/contracts";
import { emulatorBindingProblem } from "@rakazo/i18n/computer-usage";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  FormActions,
  OptionSelect,
  Spinner,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { Notice } from "../Notice";

export function EmulatorBindingDialog({
  emulator,
  onClose,
  onChanged,
}: {
  emulator: UserEmulatorSummary;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useLingui();
  const id = useId();
  const [picked, setPicked] = useState<string>();
  const queries = useSpaceQueries();
  const read = useQuery({
    ...queries.devices.emulatorBinding.queryOptions({ input: { deviceId: emulator.deviceId } }),
    gcTime: 0,
    retry: false,
  });
  const data = read.data;
  const problem = data && emulatorBindingProblem(data.state);
  const botId = picked ?? data?.botId;
  const save = useSave({
    save: (input: EmulatorBindingEdit, rpc) => rpc.devices.setEmulatorBinding(input),
    failed: t`Could not change the emulator binding`,
    onSaved: async () => {
      await onChanged();
      toast.success(t`Saved`);
      onClose();
    },
  });
  const selected = data?.bots.find((bot) => bot.id === botId);
  function apply(next: string | null) {
    if (!data || read.isFetching) return;
    save.run({
      deviceId: emulator.deviceId,
      expectedBindingId: data.bindingId,
      botId: next,
      modelKey: next ? data.model?.key : undefined,
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.pending) onClose();
      }}
    >
      <DialogContent>
        <DialogTitle className="break-words pe-8">{t`Binding for ${emulator.name}`}</DialogTitle>
        {read.isError ? (
          <Notice tone="error">
            <Trans>Could not load</Trans>{" "}
            <Button variant="secondary" size="xs" onClick={() => void read.refetch()}>
              <Trans>Retry</Trans>
            </Button>
          </Notice>
        ) : !data ? (
          <Spinner />
        ) : problem ? (
          <Notice tone="warning">{problem}</Notice>
        ) : !data.bots.length ? (
          <Notice tone="warning">
            <Trans>No available bots in this space</Trans>
          </Notice>
        ) : (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={id}>
                <Trans>Bot</Trans>
              </FieldLabel>
              <OptionSelect
                id={id}
                value={selected?.id ?? null}
                placeholder={t`Choose a bot`}
                options={data.bots.map(({ id, name }) => ({ value: id, label: name }))}
                onValueChange={setPicked}
                disabled={save.pending || read.isFetching}
              />
            </Field>
            <dl className="text-body-sm">
              <dt>
                <Trans>Computer model</Trans>
              </dt>
              <dd className="break-words text-muted-foreground">{data.model?.label}</dd>
            </dl>
          </FieldGroup>
        )}
        <FormActions
          destructive={
            data?.bindingId && !read.isError ? (
              <Button
                variant="destructive-secondary"
                disabled={save.pending || read.isFetching}
                onClick={() => apply(null)}
              >
                <Trans>Unbind</Trans>
              </Button>
            ) : null
          }
        >
          <Button variant="secondary" disabled={save.pending} onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            disabled={!selected || !data?.model || read.isError || read.isFetching || save.pending}
            onClick={() => selected && apply(selected.id)}
          >
            <Trans>Save</Trans>
          </Button>
        </FormActions>
      </DialogContent>
    </Dialog>
  );
}
