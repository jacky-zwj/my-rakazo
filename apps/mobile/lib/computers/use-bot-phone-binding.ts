import { rpcQuery } from "../query/query";
import { useScreenQuery } from "../query/screen-query";

/** Whether the bot drives a phone: a bot works its phone or its computers, never both. */
export function useBotPhoneBinding(botId: string) {
  return useScreenQuery(rpcQuery("devices/emulatorBindingForBot", { botId }), {
    enabled: Boolean(botId),
  });
}
