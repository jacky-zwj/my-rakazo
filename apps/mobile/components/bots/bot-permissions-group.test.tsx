// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BotPermissionsGroup } from "./bot-permissions-group";

vi.mock("../settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  SettingsSwitch: ({ label, value }: { label: string; value: boolean }) => (
    <input type="checkbox" aria-label={label} readOnly checked={value} />
  ),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(usesPhone?: boolean) {
  await act(async () =>
    root.render(
      <BotPermissionsGroup
        usesPhone={usesPhone}
        assistant={{
          primary: { value: false, pending: false, set: () => undefined },
          proactive: { value: false, pending: false, set: () => undefined },
          pending: false,
        }}
        disabledBuiltinTools={[]}
        onDisabledBuiltinToolsChange={() => undefined}
        dailyCheckIns={false}
        showDailyCheckIns
        onDailyCheckInsChange={() => undefined}
        crossSpaceCommunication={false}
        showCrossSpaceCommunication
        onCrossSpaceCommunicationChange={() => undefined}
        fleetManagement
        onFleetManagementChange={() => undefined}
        disabled={false}
      />,
    ),
  );
  await act(flush);
}
const computer = () =>
  container.querySelector<HTMLInputElement>('input[aria-label="Use my computer"]');

it("does not offer a bot with a phone the use of its owner's computer", async () => {
  await render();
  expect(computer()).not.toBeNull();
  await render(true);
  expect(computer()).toBeNull();
  // The other permissions stay.
  expect(container.querySelectorAll("input").length).toBeGreaterThan(0);
});
