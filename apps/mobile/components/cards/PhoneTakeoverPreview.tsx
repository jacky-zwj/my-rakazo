import {
  phoneSnapshotQueryOptions,
  usePhoneTakeover,
} from "@rakazo/chat-ui/phone-takeover-preview";
import type {
  PhoneActionResult,
  PhoneTakeoverAction,
  PhoneTakeoverApplyInput,
  PhoneTakeoverPreviewInput,
} from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { formRead, queryClient, rpcQuery, useSave } from "../../lib/query/query";
import { PhoneSnapshotControls } from "./phone-snapshot-controls";
export default function PhoneTakeoverPreview({
  input,
}: {
  input: Omit<PhoneTakeoverPreviewInput, "interactive">;
}) {
  const takeover = usePhoneTakeover();
  const { opened, interactive } = takeover;
  const read = useQuery(
    {
      ...formRead(
        rpcQuery("threads/phoneTakeoverPreview", {
          ...input,
          interactive,
        }),
      ),
      ...phoneSnapshotQueryOptions,
      enabled: opened,
    },
    queryClient,
  );
  const refresh = () => void read.refetch({ cancelRefetch: false });
  function settled(status: PhoneActionResult["status"]) {
    takeover.recordResult(status);
    refresh();
  }
  const save = useSave<PhoneTakeoverApplyInput, PhoneActionResult>({
    sensitive: true,
    save: (submission, send) => send("threads/phoneTakeoverApply", submission),
    onSaved: ({ status }) => settled(status),
    onFailed: () => settled("unknown"),
  });
  const presentation = takeover.present(read, save.pending);
  const { busy, controlFrame } = presentation;
  function applyAction(action: PhoneTakeoverAction) {
    if (!busy && controlFrame) {
      takeover.recordResult();
      save.run({ ...input, frameId: controlFrame, action });
    }
  }
  return (
    <PhoneSnapshotControls
      takeover={takeover}
      presentation={presentation}
      refresh={opened ? refresh : takeover.open}
      applyAction={applyAction}
    />
  );
}
