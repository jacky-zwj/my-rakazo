import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import { emulatorPairingLink } from "@rakazo/contracts";
import { emulatorPairingExpired, emulatorPairingInstructions } from "@rakazo/i18n/computer-usage";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  useCopyText,
} from "@rakazo/ui-web";
import { useMemo, useState } from "react";
import { createEmulatorPairingCode } from "../../lib/auth/user-devices";
import { useSave } from "../../lib/query/query";
import { Notice } from "../Notice";

export function EmulatorPairingButton({ origin }: { origin: string }) {
  const { t } = useLingui();
  const [pairing, setPairing] = useState<{ link: string; expiresAt: string } | "expired" | null>(
    null,
  );
  const [copied, copy, copyFailed, resetCopy] = useCopyText();
  const failure = t`Could not create an emulator pairing link`;
  const create = useSave({
    spaceId: null,
    sensitive: true,
    save: async () => {
      const { code, expiresAt } = await createEmulatorPairingCode();
      const link = emulatorPairingLink(origin, code);
      if (!link) throw new Error(failure);
      return { link, expiresAt };
    },
    failed: failure,
    onSaved: setPairing,
  });
  const expiryDelay = useMemo(
    () =>
      pairing && pairing !== "expired"
        ? Math.max(0, Date.parse(pairing.expiresAt) - Date.now())
        : null,
    [pairing],
  );
  useTimeout(expire, expiryDelay, pairing);

  function expire() {
    resetCopy();
    setPairing("expired");
  }

  function close() {
    resetCopy();
    setPairing(null);
  }

  function copyLink() {
    if (!pairing || pairing === "expired") return;
    if (Date.parse(pairing.expiresAt) <= Date.now()) expire();
    else void copy(pairing.link);
  }

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        disabled={create.pending}
        onClick={() => create.run(undefined)}
      >
        <Trans>Pair emulator</Trans>
      </Button>
      <Dialog
        open={pairing !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogTitle>
            <Trans>Pair emulator</Trans>
          </DialogTitle>
          <DialogDescription>
            {pairing === "expired" ? emulatorPairingExpired() : emulatorPairingInstructions()}
          </DialogDescription>
          {copyFailed ? (
            <Notice tone="error">
              <Trans>Could not copy the link</Trans>
            </Notice>
          ) : null}
          <DialogFooter>
            <Button variant="secondary" onClick={close}>
              <Trans>Done</Trans>
            </Button>
            {pairing && pairing !== "expired" ? (
              <Button onClick={copyLink}>
                {copied ? <Trans>Copied</Trans> : <Trans>Copy pairing link</Trans>}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
