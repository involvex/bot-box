import { describe, expect, test } from "bun:test";
import { TaskQueue, workspaceForAgent } from "../src/executor.ts";

describe("TaskQueue", () => {
  test("defaults to pending when approval is ask", () => {
    const q = new TaskQueue("ask");
    const event = q.enqueue("t1", "a1", "run tests");
    expect(event).toMatchObject({ type: "queue_status", status: "pending" });
  });

  test("auto-approves when mode is allow", () => {
    const q = new TaskQueue("allow");
    const event = q.enqueue("t1", "a1", "run tests");
    expect(event).toMatchObject({ status: "approved" });
  });
});

describe("workspaceForAgent", () => {
  test("joins root and agent id", () => {
    expect(workspaceForAgent("/tmp/ws", "agent_1")).toBe("/tmp/ws/agent_1");
  });
});
