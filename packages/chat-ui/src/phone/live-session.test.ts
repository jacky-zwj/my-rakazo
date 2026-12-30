import { expect, it } from "vitest";
import { readPhoneSignal } from "./live-session.js";

function chunks(...text: string[]) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const part of text) controller.enqueue(new TextEncoder().encode(part));
        controller.close();
      },
    }),
  );
}

it("reads an answer across packet boundaries and ignores gateway keepalives", async () => {
  const answers: string[] = [];
  await readPhoneSignal(chunks("\n{", '"sdp":"answer"}', "\n\n"), (sdp) => answers.push(sdp));
  expect(answers).toEqual(["answer"]);
});
it("ends a projection when the gateway goes offline after the answer", async () => {
  const answers: string[] = [];
  await expect(
    readPhoneSignal(chunks('{"sdp":"answer"}\n{"error":"offline"}\n'), (sdp) => answers.push(sdp)),
  ).rejects.toThrow();
  expect(answers).toEqual(["answer"]);
});
