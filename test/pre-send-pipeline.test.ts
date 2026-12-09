import { describe, expect, it } from "vitest";
import {
  continueWith,
  PreSendPipeline,
  terminal,
  type StageOutcome,
} from "../src/app/pre-send-pipeline";
import { errorResult } from "../src/domain/errors";
import type { SendEmailResult } from "../src/domain/types";

function recordedStage(
  trace: string[],
  name: string,
): (value: string) => Promise<StageOutcome<string>> {
  return async (value) => {
    trace.push(name);
    return continueWith(`${value}:${name}`);
  };
}

describe("PreSendPipeline", () => {
  it("runs each stage once in declaration order and returns the final value", async () => {
    const trace: string[] = [];
    const pipeline = PreSendPipeline.start<string>()
      .then(recordedStage(trace, "first"))
      .then(recordedStage(trace, "second"))
      .then(recordedStage(trace, "third"));

    const outcome = await pipeline.run("input");

    expect(outcome).toEqual({
      kind: "continue",
      value: "input:first:second:third",
    });
    expect(trace).toEqual(["first", "second", "third"]);
  });

  it("stops at the first terminal outcome and returns it unchanged", async () => {
    const trace: string[] = [];
    const result: SendEmailResult = errorResult("request-1", "SENDER_NOT_ALLOWED");

    const pipeline = PreSendPipeline.start<string>()
      .then(recordedStage(trace, "reached"))
      .then(async () => {
        trace.push("terminal");
        return terminal(result);
      })
      .then(recordedStage(trace, "unreachable"));

    const outcome = await pipeline.run("input");

    expect(outcome).toEqual({ kind: "terminal", result });
    expect(trace).toEqual(["reached", "terminal"]);
  });

  it("propagates unexpected stage failures instead of reporting success", async () => {
    const pipeline = PreSendPipeline.start<string>().then(async () => {
      throw new Error("repository unavailable");
    });

    await expect(pipeline.run("input")).rejects.toThrow("repository unavailable");
  });

  it("keeps no state between runs", async () => {
    const pipeline = PreSendPipeline.start<string>().then(async (value) =>
      continueWith(value.toUpperCase()),
    );

    await expect(pipeline.run("first")).resolves.toEqual({
      kind: "continue",
      value: "FIRST",
    });
    await expect(pipeline.run("second")).resolves.toEqual({
      kind: "continue",
      value: "SECOND",
    });
  });
});
