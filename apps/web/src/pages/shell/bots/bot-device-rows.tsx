import { Trans } from "@lingui/react/macro";
import type { Bot, ComputerMode } from "@rakazo/contracts";
import { ComputerAwake } from "../../../components/computers/ComputerAwake";
import { ComputerHomeVersions } from "../../../components/computers/ComputerHomeVersions";
import { BotDeviceRow } from "./bot-device-row";
import { SwitchRow } from "./bot-settings-sections";
import { BrowserRoutingSetting } from "./browser-routing-setting";

/** The device rows of a bot's settings: the device it drives, then how its computers are kept. */
export function BotDeviceRows({
  ids,
  bot,
  onPhone,
  mode,
  onModeChange,
  open,
  editable,
  disabled,
  onChanged,
}: {
  ids: string;
  bot: Bot;
  /** A bot with a phone has no computer rows: it drives one or the other, never both. */
  onPhone: boolean;
  mode: ComputerMode;
  onModeChange: (mode: ComputerMode) => void;
  /** The settings are open, so the rows that read object storage may load. */
  open: boolean;
  editable: boolean;
  disabled: boolean;
  /** Binding a phone also ends the bot's use of its owner's computer, so the bot is read again. */
  onChanged?: () => unknown;
}) {
  return (
    <>
      <BotDeviceRow ids={ids} bot={bot} disabled={disabled} onChanged={onChanged} />
      {onPhone ? null : (
        <>
          <SwitchRow
            id={`${ids}-own-computer`}
            label={<Trans>Own computer</Trans>}
            checked={mode === "dedicated"}
            disabled={disabled || bot.access === "selected"}
            onChange={(checked) => onModeChange(checked ? "dedicated" : "team")}
          />
          {/* Read only once the settings are open: listing versions reads object storage. */}
          {open && editable ? <ComputerAwake botId={bot.id} /> : null}
          {open ? <ComputerHomeVersions botId={bot.id} /> : null}
          {open ? <BrowserRoutingSetting key={bot.id} botId={bot.id} /> : null}
        </>
      )}
    </>
  );
}
