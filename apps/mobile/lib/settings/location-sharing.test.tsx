// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../query/query";
import { useLocationSharing } from "./location-sharing";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  permission: vi.fn(),
  reporting: vi.fn(),
  failed: vi.fn(),
}));
vi.mock("../api/api", () => ({
  rpc: mocks.rpc,
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async () => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: {},
  }),
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("../devices/location-report", () => ({
  requestLocationPermission: (...args: unknown[]) => mocks.permission(...args),
  setLocationReporting: (...args: unknown[]) => mocks.reporting(...args),
}));

const off = { enabled: false, updatedAt: null };
const on = { enabled: true, updatedAt: "2026-12-27T09:00:00.000Z" };

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  mocks.permission.mockReset().mockResolvedValue(undefined);
  mocks.reporting.mockReset().mockResolvedValue(undefined);
  mocks.rpc.mockReset().mockImplementation(async (proc: string) => {
    if (proc === "location/status") return off;
    throw new Error(`Unexpected ${proc}`);
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function settle() {
  await act(flush);
}
/** The switch as a screen shows it: held on while its change is under way. */
function Harness() {
  const location = useLocationSharing({ onFailed: mocks.failed });
  return location.read ? (
    <input
      type="checkbox"
      aria-label="Share this phone's location"
      checked={location.reporting}
      disabled={location.pending}
      onChange={() => location.set(!location.reporting)}
    />
  ) : null;
}
const sharing = () =>
  container.querySelector<HTMLInputElement>('input[aria-label="Share this phone\'s location"]')!;
/** Holds the phone's first fix so a test decides how turning sharing on ends. */
function holdFirstFix() {
  let finish!: (outcome?: Error) => void;
  mocks.reporting.mockImplementation((on: boolean) =>
    on
      ? new Promise<void>((resolve, reject) => {
          finish = (outcome) => (outcome ? reject(outcome) : resolve());
        })
      : undefined,
  );
  return async (outcome?: Error) => {
    await act(async () => finish(outcome));
    await settle();
  };
}

it("shares the location only once the system allows it and the phone's first fix is out", async () => {
  mocks.rpc.mockResolvedValue(off);
  const firstFix = holdFirstFix();
  await act(async () => root.render(<Harness />));
  await settle();
  expect(sharing().checked).toBe(false);

  await act(async () => sharing().click());
  expect(mocks.permission).toHaveBeenCalledOnce();
  expect(mocks.reporting.mock.calls).toEqual([[true, expect.any(Function)]]);
  // Held on while the phone finds its first fix, so the switch never offers the old state.
  expect(sharing().checked).toBe(true);
  expect(sharing().disabled).toBe(true);

  mocks.rpc.mockResolvedValue(on);
  await firstFix();
  expect(sharing().checked).toBe(true);
  expect(sharing().disabled).toBe(false);
  expect(mocks.failed).not.toHaveBeenCalled();
});

it("asks for nothing more and leaves sharing off when the phone may not report where it is", async () => {
  mocks.rpc.mockResolvedValue(off);
  const refusal = new Error("Allow Rakazo to use this phone's location in the system settings.");
  mocks.permission.mockRejectedValue(refusal);
  await act(async () => root.render(<Harness />));
  await settle();
  await act(async () => sharing().click());
  await settle();
  expect(mocks.reporting).not.toHaveBeenCalled();
  expect(sharing().checked).toBe(false);
  expect(sharing().disabled).toBe(false);
  expect(mocks.failed.mock.calls).toEqual([[refusal, true]]);
});

it("forgets the location on the server when sharing is turned off", async () => {
  mocks.rpc.mockResolvedValue(on);
  await act(async () => root.render(<Harness />));
  await settle();
  expect(sharing().checked).toBe(true);

  mocks.rpc.mockResolvedValue(off);
  await act(async () => sharing().click());
  expect(mocks.reporting.mock.calls).toEqual([[false, expect.any(Function)]]);
  expect(sharing().checked).toBe(false);
  expect(mocks.failed).not.toHaveBeenCalled();
});

it("keeps the switch away when the server's answer cannot be read", async () => {
  mocks.rpc.mockImplementation(async (proc: string) => {
    if (proc === "location/status") throw new Error("Server said no");
    throw new Error(`Unexpected ${proc}`);
  });
  await act(async () => root.render(<Harness />));
  await settle();
  expect(sharing()).toBeNull();
});
