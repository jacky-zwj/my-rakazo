import { rpcQuery } from "../query/query";
import { useScreenQuery } from "../query/screen-query";

/** Whether the bot drives a phone: a bot works its phone or its computers, never both. */
export function useBotUsesPhone(botId: string) {
  const binding = useScreenQuery(rpcQuery("devices/emulatorBindingForBot", { botId }), {
    enabled: Boolean(botId),
  });
  return Boolean(binding.data?.deviceId && binding.data?.botId);
}
