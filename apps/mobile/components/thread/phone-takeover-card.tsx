import type { MessageBlock } from "@rakazo/contracts";
import { lazy, Suspense } from "react";

// Only a takeover's card loads it: its gestures bring in the native gesture handler.
const PhoneTakeoverPreview = lazy(() => import("../cards/PhoneTakeoverPreview"));

/** The live takeover card of a message's phone approval, while its owner can still answer. */
export function PhoneTakeoverCard({
  ask,
  runId,
  open,
}: {
  ask: Extract<MessageBlock, { kind: "ask" }>;
  runId?: string;
  open: boolean;
}) {
  if (!open || !ask.phoneTakeover || !ask.approvalEffectId || !runId) return null;
  return (
    <Suspense fallback={null}>
      <PhoneTakeoverPreview
        key={ask.approvalEffectId}
        input={{ runId, approvalEffectId: ask.approvalEffectId }}
      />
    </Suspense>
  );
}
