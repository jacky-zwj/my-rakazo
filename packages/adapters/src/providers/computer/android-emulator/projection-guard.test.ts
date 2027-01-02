import { expect, it } from "vitest";
import { checkProjection } from "./projection-guard.js";

function targetScreen(initiallyOpen: boolean, homeWorks = true) {
  let open = initiallyOpen;
  let launches = 0;
  const run = async (...args: string[]) => {
    if (args.includes("broadcast"))
      return Buffer.from(`Broadcast completed: result=${open ? 19873 : 0}`);
    if (args.includes("android.intent.category.HOME")) {
      launches++;
      if (homeWorks) open = false;
      return Buffer.alloc(0);
    }
    throw new Error("Unexpected target operation");
  };
  return { run, launches: () => launches };
}
it("opens the launcher only for an explicit recovery that still has control", async () => {
  const target = targetScreen(true);
  await expect(checkProjection(target.run)).rejects.toThrow("Close the projection");
  await expect(checkProjection(target.run, () => false)).rejects.toThrow("Close the projection");
  expect(target.launches()).toBe(0);
  await checkProjection(target.run, () => true);
  await checkProjection(target.run, () => true);
  expect(target.launches()).toBe(1);
});
it("keeps capture blocked if another activity prevents the launcher from appearing", async () => {
  const target = targetScreen(true, false);
  await expect(checkProjection(target.run, () => true)).rejects.toThrow("Close the projection");
});
