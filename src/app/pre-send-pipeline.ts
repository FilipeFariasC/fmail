import type { SendEmailResult } from "../domain/types";

export type StageOutcome<Output> =
  | { readonly kind: "continue"; readonly value: Output }
  | { readonly kind: "terminal"; readonly result: SendEmailResult };

export function continueWith<Output>(value: Output): StageOutcome<Output> {
  return { kind: "continue", value };
}

export function terminal<Output = never>(result: SendEmailResult): StageOutcome<Output> {
  return { kind: "terminal", result };
}

// A small, statically composed chain: every step receives the previous step's
// output and either continues or ends the chain with a terminal result.
// Unexpected failures are not caught here; entrypoints must map them to a
// bounded internal error instead of treating them as a successful validation.
export class PreSendPipeline<Input, Output> {
  private constructor(private readonly execute: (input: Input) => Promise<StageOutcome<Output>>) {}

  static start<Input>(): PreSendPipeline<Input, Input> {
    return new PreSendPipeline((input) => Promise.resolve(continueWith(input)));
  }

  then<Next>(
    step: (input: Output) => StageOutcome<Next> | Promise<StageOutcome<Next>>,
  ): PreSendPipeline<Input, Next> {
    return new PreSendPipeline(async (input) => {
      const outcome = await this.execute(input);
      if (outcome.kind === "terminal") {
        return outcome;
      }
      return step(outcome.value);
    });
  }

  run(input: Input): Promise<StageOutcome<Output>> {
    return this.execute(input);
  }
}
