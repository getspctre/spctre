import { describe, expect, it } from "vitest";
import { getPolicyApprovalRoleSummary } from "../app/review/approval-panel";

describe("getPolicyApprovalRoleSummary", () => {
  it("separates the active reviewer's decision from the role's approval count", () => {
    const summary = getPolicyApprovalRoleSummary({
      role: "Security",
      actorId: "reviewer-2",
      approvals: [
        {
          reviewer: "Ada Reviewer",
          reviewerId: "reviewer-1",
          role: "Security",
          status: "APPROVED",
          reviewedAt: "2026-08-01T00:00:00.000Z",
        },
        {
          reviewer: "Grace Reviewer",
          reviewerId: "reviewer-2",
          role: "Security",
          status: "PENDING",
          reviewedAt: "2026-08-02T00:00:00.000Z",
        },
      ],
    });

    expect(summary.approvedCount).toBe(1);
    expect(summary.actorApproval).toMatchObject({ reviewerId: "reviewer-2", status: "PENDING" });
  });

  // `reviewer` is the display name wherever the principal has one, which is
  // every real reviewer. Matching it against the actor's id never succeeded, so
  // the console showed your own approval as PENDING and offered Approve again.
  it("finds the reviewer's own decision by principal id, not display name", () => {
    const summary = getPolicyApprovalRoleSummary({
      role: "Security",
      actorId: "71303524-aa70-4d6e-92a6-df0c32703983",
      approvals: [
        {
          reviewer: "Seed Security Reviewer",
          reviewerId: "71303524-aa70-4d6e-92a6-df0c32703983",
          role: "Security",
          status: "APPROVED",
          reviewedAt: "2026-12-22T00:00:00.000Z",
        },
      ],
    });

    expect(summary.actorApproval?.status).toBe("APPROVED");
  });
});
