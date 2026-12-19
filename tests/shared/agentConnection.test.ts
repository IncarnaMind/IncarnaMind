import { expect, test } from "vitest";
import { SHOW_AGENT_CONNECTION } from "../../src/shared/agentConnection";

test("outside-agent connections are offered in every public-alpha build", () => {
  expect(SHOW_AGENT_CONNECTION).toBe(true);
});
