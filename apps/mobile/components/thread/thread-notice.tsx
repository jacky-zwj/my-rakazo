import type { MessageBlock } from "@rakazo/contracts";
import { threadNoticeText } from "@rakazo/i18n/approval-action";
import { typeScale } from "@rakazo/ui-tokens";
import { Text } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { MessageActionProps } from "./message-bubble";

/** A thread's notice, such as a phone task its owner stopped: centred under the messages. */
export function ThreadNotice({
  notice,
  ...actionProps
}: { notice: Extract<MessageBlock, { kind: "meta" }> } & MessageActionProps) {
  return (
    <Text
      {...actionProps}
      style={{
        ...typeScale.secondary,
        color: mobileTokens().mutedForeground,
        textAlign: "center",
      }}
    >
      {threadNoticeText(notice)}
    </Text>
  );
}
