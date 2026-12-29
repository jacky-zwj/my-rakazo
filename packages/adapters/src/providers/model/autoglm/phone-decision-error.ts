import { ModelOutputError } from "@rakazo/adapter-kit";

export class PhoneDecisionFormatError extends ModelOutputError {
  constructor(readonly truncated: boolean) {
    super(
      truncated
        ? "The phone model ran out of output tokens"
        : "The phone model did not return one complete action",
    );
  }
}
