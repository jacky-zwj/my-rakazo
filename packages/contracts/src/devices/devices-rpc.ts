import { oc } from "@orpc/contract";
import * as z from "zod";
import {
  DeviceGrantInput,
  DevicePhoneSchema,
  DeviceResultInput,
  DeviceTokenInput,
  DeviceWorkSchema,
} from "./device-actions.js";
import {
  emulatorBindingEdit,
  emulatorBindingTarget,
  emulatorBindingView,
} from "./phone-navigation.js";

/** The owner's devices: emulator binding management and the phone projection panel. */
export const devicesRpc = {
  devices: {
    emulatorBinding: oc.input(emulatorBindingTarget).output(emulatorBindingView),
    emulatorBindingForBot: oc
      .input(z.object({ botId: z.string().min(1).max(64) }))
      .output(emulatorBindingView.nullable()),
    setEmulatorBinding: oc.input(emulatorBindingEdit).output(z.object({ ok: z.literal(true) })),
    phone: oc.input(DeviceTokenInput).output(DevicePhoneSchema),
    grant: oc.input(DeviceGrantInput).output(DevicePhoneSchema),
    /** Claims the work waiting for this device and returns its commands. */
    claim: oc.input(DeviceTokenInput).output(z.object({ work: z.array(DeviceWorkSchema) })),
    result: oc.input(DeviceResultInput).output(z.object({ accepted: z.boolean() })),
  },
};
