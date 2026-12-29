import type { PhoneAction, PhoneObservation } from "@rakazo/adapter-kit";
import { expect, it } from "vitest";
import { initialPhoneNavigationProgress } from "./phone-navigation-checkpoint.js";
import { drivePhoneTask } from "./phone-task.js";

const launcher = "com.android.launcher";
const settings = "com.android.settings";

it.each([
  { proposed: "  ＳＥＴＴＩＮＧＳ  ", correction: undefined, launches: true },
  { proposed: "System Preferences", correction: settings, launches: true },
  { proposed: "Unbound app", correction: "com.example.unbound", launches: false },
])(
  "validates the phone model's launch proposal $proposed",
  async ({ proposed, correction, launches }) => {
    const actions: PhoneAction[] = [];
    let observations = 0;
    let foregroundApp = launcher;
    const result = drivePhoneTask({
      device: {
        async observe(): Promise<PhoneObservation> {
          return {
            frameId: String(++observations),
            foregroundApp,
            capturedAt: "2026-01-01T00:00:00.000Z",
            image: Uint8Array.of(1),
            mimeType: "image/png",
            width: 1,
            height: 1,
          };
        },
        async act(frameId, action) {
          expect(frameId).toBe(String(observations));
          actions.push(action);
          foregroundApp = settings;
          return { status: "applied" };
        },
      },
      signal: new AbortController().signal,
      apps: [{ name: "Settings", packageName: settings }],
      allowedPackages: new Set([launcher, settings]),
      retryDecisionError: () => false,
      checkpoint: { progress: initialPhoneNavigationProgress(true), save: async () => {} },
      async decide(frame, _signal, _progress, options) {
        if (frame.foregroundApp === settings)
          return { kind: "proposeCompletion", summary: "Settings is open." };
        if (options?.retryApp) {
          expect(frame.frameId).toBe("2");
          expect(actions).toHaveLength(0);
          return { kind: "launchApp", app: correction! };
        }
        expect(frame.frameId).toBe("1");
        return { kind: "launchApp", app: proposed };
      },
    });
    if (launches) {
      await expect(result).resolves.toMatchObject({ status: "completed", applied: 1 });
      expect(actions).toEqual([{ kind: "launchApp", app: "Settings" }]);
      expect(observations).toBe(correction ? 3 : 2);
    } else {
      await expect(result).rejects.toThrow("couldn't match that app");
      expect(actions).toEqual([]);
      expect(observations).toBe(2);
    }
  },
);
