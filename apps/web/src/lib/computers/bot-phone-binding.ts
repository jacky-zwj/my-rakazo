import type { EmulatorBindingView } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../query/query";

/** The phone bound to a bot: one bot to a phone, and one phone to a bot. */
export function useBotPhoneBinding(botId: string | undefined) {
  const queries = useSpaceQueries();
  return useQuery({
    ...queries.devices.emulatorBindingForBot.queryOptions({ input: { botId: botId ?? "" } }),
    enabled: Boolean(botId),
  });
}

/** The bot's phone binding, when it has one in this space. */
export function boundPhone(view: EmulatorBindingView | null | undefined) {
  return view?.deviceId && view.botId && view.bindingId
    ? { deviceId: view.deviceId, botId: view.botId, bindingId: view.bindingId }
    : null;
}
