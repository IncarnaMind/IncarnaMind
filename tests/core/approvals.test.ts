import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { createApprovals } from "../../src/core/approvals";
import { createEventHub } from "../../src/core/events";
import { migrate, openDatabase } from "../../src/core/storage";
import { createTempDataFolder, nextEvent, queryDatabase, startCore } from "../helpers/core";
import { importSkill, simpleSkillMd, writeFolder } from "../helpers/skills";

describe("Approval policies", () => {
  test("policies follow the sync-ready rules: UUIDs, timestamps and soft deletes", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(db);
    try {
      const approvals = createApprovals({
        db,
        events: createEventHub(),
        now: () => new Date().toISOString(),
        owners: {
          connectors: () => new Map([["connector-1", "Tides"]]),
          skills: () => new Map(),
        },
      });
      const subject = { kind: "tool", connectorId: "connector-1", tool: "book_boat" } as const;
      const policy = approvals.set({ subject, policy: "always" });
      approvals.set({ subject, policy: "ask" });

      const rows = () =>
        queryDatabase<Record<string, string | null>>(
          dataDir,
          "SELECT id, subject_kind, subject_id, policy, created_at, updated_at, deleted_at FROM approval_policies",
        );
      // Changing the policy updates the one row.
      expect(rows()).toEqual([
        {
          id: policy?.id,
          subject_kind: "tool",
          subject_id: "connector-1:book_boat",
          policy: "ask",
          created_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
          updated_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
          deleted_at: null,
        },
      ]);
      expect(policy?.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );

      approvals.revoke(policy?.id as string);
      expect(rows()).toMatchObject([{ id: policy?.id, deleted_at: expect.any(String) }]);
    } finally {
      db.close();
    }
  });

  test("removing a subject's owner removes its policies and notifies listeners", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    try {
      const events = createEventHub();
      let present = true;
      const approvals = createApprovals({
        db,
        events,
        now: () => new Date().toISOString(),
        owners: {
          connectors: () => (present ? new Map([["connector-1", "Tides"]]) : new Map()),
          skills: () => new Map(),
        },
      });
      approvals.set({
        subject: { kind: "tool", connectorId: "connector-1", tool: "book_boat" },
        policy: "always",
      });
      const changed = new Promise<unknown>((resolve) => {
        const stop = events.on("approvals.changed", (list) => {
          stop();
          resolve(list);
        });
      });
      present = false;
      approvals.forgetConnector("connector-1");

      expect(await changed).toEqual([]);
      expect(approvals.list()).toEqual([]);
    } finally {
      db.close();
    }
  });

  test("a policy needs a subject that exists, and a valid value", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createTempDataFolder();
    const skill = await importSkill(
      core,
      await writeFolder(sources, "tide-tables", {
        "SKILL.md": simpleSkillMd("tide-tables", "Read tide tables."),
      }),
    );

    await expect(
      core.setApprovalPolicy({
        subject: { kind: "tool", connectorId: "no-such-connector", tool: "book_boat" },
        policy: "always",
      }),
    ).rejects.toThrow(/Connector doesn’t exist/);
    await expect(
      core.setApprovalPolicy({
        subject: { kind: "skill-script", skillId: skill.id },
        policy: "sometimes" as never,
      }),
    ).rejects.toThrow(/policy must be/);
    await expect(
      core.setApprovalPolicy({ subject: { kind: "plugin" } as never, policy: "always" }),
    ).rejects.toThrow(/subject.kind/);
    await expect(core.respondToApproval("no-such-request", "maybe" as never)).rejects.toThrow(
      /decision must be/,
    );
    // Answering a request that isn't waiting does nothing.
    await core.respondToApproval("no-such-request", "deny");
  });

  test("the policy model covers a template's script subject: always run, once the risk is accepted, listed under its name", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createTempDataFolder();
    const skill = await importSkill(
      core,
      await writeFolder(sources, "tide-tables", {
        "SKILL.md": simpleSkillMd("tide-tables", "Read tide tables."),
      }),
    );
    const subject = { kind: "skill-script", skillId: skill.id } as const;

    await expect(core.setApprovalPolicy({ subject, policy: "ask" })).rejects.toThrow(/always ask/);
    // "Always run" only after the User has confirmed the warning.
    await expect(core.setApprovalPolicy({ subject, policy: "always" })).rejects.toThrow(
      /Confirm the risk warning/,
    );
    expect(await core.listApprovalPolicies()).toEqual([]);
    const changed = nextEvent(core, "approvals.changed");
    expect(
      await core.setApprovalPolicy({ subject, policy: "always", riskAccepted: true }),
    ).toMatchObject({
      subject,
      policy: "always",
      ownerName: "tide-tables",
    });
    expect(await changed).toHaveLength(1);

    await core.removeSkill(skill.id);
    expect(await core.listApprovalPolicies()).toEqual([]);
  });
});
