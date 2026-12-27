import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, EmulatorBindingEdit, UserEmulatorSummary } from "@rakazo/contracts";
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
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { userDevicesQuery } from "../../../components/computers/ComputerDeviceSettings";
import { Notice } from "../../../components/Notice";
import { boundPhone, useBotPhoneBinding } from "../../../lib/computers/bot-phone-binding";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";

/**
 * A bot drives its phone or computers, never both. Computers are shared by every bot that uses
 * them; a phone belongs to one bot, so only a phone no bot holds can be picked.
 */
/** A bot drives its phone or computers, never both; this is where its owner chooses. */
export function BotDeviceRow({
  ids,
  bot,
  disabled,
  onChanged,
}: {
  ids: string;
  bot: Bot;
  disabled: boolean;
  /** Binding a phone also ends the bot's use of its owner's computer, so the bot is read again. */
  onChanged?: () => unknown;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const binding = useBotPhoneBinding(bot.id);
  const devicesQuery = userDevicesQuery(useQueryUserId());
  const emulators = useQuery(devicesQuery).data?.emulators ?? [];
  const bound = boundPhone(binding.data);
  const phone = emulators.find(({ deviceId }) => deviceId === bound?.deviceId);
  const [choosing, setChoosing] = useState(false);
  const [unbinding, setUnbinding] = useState(false);
  const unbind = useSave({
    save: (input: EmulatorBindingEdit, rpc) => rpc.devices.setEmulatorBinding(input),
    failed: t`Could not unbind the phone`,
    stale: [
      queries.devices.emulatorBindingForBot.queryOptions({ input: { botId: bot.id } }).queryKey,
      devicesQuery.queryKey,
    ],
    onSaved: () => onChanged?.(),
  });
  return (
    <div className="py-2">
      <Field orientation="horizontal" className="min-h-10 justify-between gap-3">
        <FieldLabel htmlFor={`${ids}-device`} className="font-normal text-foreground">
          <Trans>Device</Trans>
          {phone ? <span className="ms-2 text-muted-foreground">{phone.name}</span> : null}
        </FieldLabel>
        <OptionSelect
          id={`${ids}-device`}
          className="w-fit max-w-2/3"
          value={bound ? "phone" : "computer"}
          disabled={disabled || binding.isPending || unbind.pending}
          onValueChange={(next) => {
            if (next === "phone" && !bound) setChoosing(true);
            else if (next === "computer" && bound) setUnbinding(true);
          }}
          options={[
            { value: "computer", label: t`Computer` },
            { value: "phone", label: t`Phone` },
          ]}
        />
      </Field>
      {choosing ? (
        <BotPhoneDialog
          bot={bot}
          phones={emulators.filter(({ botName }) => !botName)}
          onChanged={onChanged}
          onClose={() => setChoosing(false)}
        />
      ) : null}
      {unbinding && bound ? (
        <ConfirmDialog
          onCancel={() => setUnbinding(false)}
          title={t`Unbind ${phone?.name ?? "this phone"}?`}
          description={t`This bot will use computers instead of this phone.`}
          confirmLabel={t`Unbind`}
          busy={unbind.pending}
          onConfirm={() => {
            setUnbinding(false);
            unbind.run({
              deviceId: bound.deviceId,
              expectedBindingId: bound.bindingId,
              botId: null,
            });
          }}
        />
      ) : null}
    </div>
  );
}

function BotPhoneDialog({
  bot,
  phones,
  onChanged,
  onClose,
}: {
  bot: Bot;
  phones: readonly UserEmulatorSummary[];
  onChanged?: () => unknown;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const [picked, setPicked] = useState<string>();
  const queries = useSpaceQueries();
  const read = useQuery({
    ...queries.devices.emulatorBinding.queryOptions({ input: { deviceId: picked ?? "" } }),
    enabled: Boolean(picked),
    gcTime: 0,
    retry: false,
  });
  const devicesQuery = userDevicesQuery(useQueryUserId());
  const save = useSave({
    save: (input: EmulatorBindingEdit, rpc) => rpc.devices.setEmulatorBinding(input),
    failed: t`Could not bind the phone`,
    stale: [
      queries.devices.emulatorBindingForBot.queryOptions({ input: { botId: bot.id } }).queryKey,
      devicesQuery.queryKey,
    ],
    onSaved: () => {
      toast.success(t`Saved`);
      return onChanged?.();
    },
  });
  const setup = read.data;
  const problem = setup && emulatorBindingProblem(setup.state);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.pending) onClose();
      }}
    >
      <DialogContent>
        <DialogTitle className="break-words pe-8">{t`Bind a phone to ${bot.name}`}</DialogTitle>
        {phones.length === 0 ? (
          <Notice tone="warning">
            <Trans>
              Every paired phone belongs to one bot. Pair another under Computers &amp; phones.
            </Trans>
          </Notice>
        ) : read.isError ? (
          <Notice tone="error">
            <Trans>Could not load</Trans>{" "}
            <Button variant="secondary" size="xs" onClick={() => void read.refetch()}>
              <Trans>Retry</Trans>
            </Button>
          </Notice>
        ) : (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={id}>
                <Trans>Phone</Trans>
              </FieldLabel>
              <OptionSelect
                id={id}
                value={picked ?? null}
                placeholder={t`Choose a phone`}
                options={phones.map(({ deviceId, name }) => ({ value: deviceId, label: name }))}
                onValueChange={setPicked}
                disabled={save.pending}
              />
            </Field>
            {problem ? (
              <Notice tone="warning">{problem}</Notice>
            ) : setup?.model ? (
              <dl className="text-body-sm">
                <dt>
                  <Trans>Computer model</Trans>
                </dt>
                <dd className="break-words text-muted-foreground">{setup.model.label}</dd>
              </dl>
            ) : picked ? (
              <Spinner />
            ) : null}
          </FieldGroup>
        )}
        <FormActions>
          <Button variant="secondary" disabled={save.pending} onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          {phones.length && !read.isError ? (
            <Button
              disabled={!picked || !setup?.model || read.isFetching || save.pending}
              onClick={() =>
                picked &&
                setup?.model &&
                save.run({
                  deviceId: picked,
                  expectedBindingId: null,
                  botId: bot.id,
                  modelKey: setup.model.key,
                })
              }
            >
              <Trans>Save</Trans>
            </Button>
          ) : null}
        </FormActions>
      </DialogContent>
    </Dialog>
  );
}
