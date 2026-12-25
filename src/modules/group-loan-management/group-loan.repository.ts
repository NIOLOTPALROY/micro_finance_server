import { pool } from "../../shared/database/pool";
import type { PoolClient } from "pg";

export interface LoanGroupMemberView {
  id: string;
  name: string;
  memberSince: string;
  savingsBalance: number | null;
  kycStatus: "Verified" | "Pending";
  isLeader: boolean;
  isTreasurer: boolean;
}

export interface LoanGroupView {
  id: string;
  number: string;
  name: string;
  branch: string;
  meetingDay: string;
  formedOn: string;
  status: "Eligible" | "Review required" | "Inactive";
  leaderId?: string;
  treasurerId?: string;
  assignedAgentId?: string;
  assignedAgentName?: string;
  center?: string;
  meetingTime?: string;
  meetingPlace?: string;
  members: LoanGroupMemberView[];
}

export interface GroupLoanAccountView {
  id: string;
  groupId: string;
  groupName: string;
  branch: string;
  principal: number;
  outstanding: number;
  instalment: number;
  frequency: "Weekly" | "Fortnightly" | "Monthly";
  nextDue: string;
  daysOverdue: number;
  status: "Active" | "Overdue" | "Closed";
}

export interface GroupLoanApplicationInput {
  applicantName: string;
  groupId: string;
  leaderMemberId: string;
  requestedAmount: number;
  purpose: string;
  applicationDate: string;
  assignedEmployee: string;
  applicationData: Record<string, unknown>;
}

type GroupLoanApplicationSaveInput = {
  groupId: string;
  leaderMemberId?: string;
  requestedAmount: number;
  purpose: string;
  applicationDate: string;
  assignedEmployee: string;
  applicationData: Record<string, unknown>;
  status: "Draft" | "Pending Verification";
  actorId: string;
};

export class GroupLoanError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "GroupLoanError";
  }
}

function money(value: string | number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function validIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function currentBusinessDate(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function daysBetween(start: string, end: string): number {
  return Math.floor(
    (new Date(`${end}T00:00:00.000Z`).getTime()
      - new Date(`${start}T00:00:00.000Z`).getTime())
      / 86_400_000,
  );
}

export function allocateGroupRepayment(
  installments: ReadonlyArray<{
    installment_number: number;
    amount: string | number;
    paid_amount: string | number;
  }>,
  paymentCents: number,
): Array<{ installmentNumber: number; paidAmountCents: number }> {
  const totalDueCents = installments.reduce(
    (sum, installment) => sum
      + Math.round((Number(installment.amount) - Number(installment.paid_amount)) * 100),
    0,
  );
  if (paymentCents > totalDueCents) {
    throw new GroupLoanError("Repayment exceeds the outstanding account balance.", 409);
  }
  let remainingCents = paymentCents;
  const allocations: Array<{ installmentNumber: number; paidAmountCents: number }> = [];
  for (const installment of installments) {
    if (remainingCents === 0) break;
    const amountCents = Math.round(Number(installment.amount) * 100);
    const alreadyPaidCents = Math.round(Number(installment.paid_amount) * 100);
    const allocatedCents = Math.min(remainingCents, amountCents - alreadyPaidCents);
    if (allocatedCents <= 0) continue;
    allocations.push({
      installmentNumber: installment.installment_number,
      paidAmountCents: alreadyPaidCents + allocatedCents,
    });
    remainingCents -= allocatedCents;
  }
  if (remainingCents !== 0) {
    throw new GroupLoanError("Repayment could not be allocated to the saved schedule.", 409);
  }
  return allocations;
}

export function splitGroupRepayment(
  installment: {
    amount: string | number;
    paid_amount: string | number;
    principal_amount: string | number;
    interest_amount: string | number;
    principal_paid: string | number;
    interest_paid: string | number;
  },
  allocatedCents: number,
): { principalPaidCents: number; interestPaidCents: number } {
  const interestRemainingCents = Math.max(
    0,
    Math.round(Number(installment.interest_amount) * 100)
      - Math.round(Number(installment.interest_paid) * 100),
  );
  const principalRemainingCents = Math.max(
    0,
    Math.round(Number(installment.principal_amount) * 100)
      - Math.round(Number(installment.principal_paid) * 100),
  );
  const installmentRemainingCents = Math.round(
    (Number(installment.amount) - Number(installment.paid_amount)) * 100,
  );
  if (allocatedCents <= 0 || allocatedCents > installmentRemainingCents) {
    throw new GroupLoanError("Repayment allocation exceeds the installment balance.", 409);
  }
  if (interestRemainingCents + principalRemainingCents < installmentRemainingCents) {
    return { principalPaidCents: 0, interestPaidCents: 0 };
  }
  if (allocatedCents > interestRemainingCents + principalRemainingCents) {
    throw new GroupLoanError("Repayment allocation exceeds the installment balance.", 409);
  }
  const interestPaidCents = Math.min(allocatedCents, interestRemainingCents);
  return {
    principalPaidCents: Math.min(principalRemainingCents, allocatedCents - interestPaidCents),
    interestPaidCents,
  };
}

function addMonths(dateValue: string, count: number): string {
  const [year = 0, month = 1, day = 1] = dateValue.split("-").map(Number);
  const monthIndex = month - 1 + count;
  const nextYear = year + Math.floor(monthIndex / 12);
  const nextMonth = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  return `${nextYear}-${String(nextMonth + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

function addRepaymentPeriod(
  start: string,
  index: number,
  frequency: string,
  customIntervalDays: number,
): string {
  if (frequency === "Monthly") return addMonths(start, index);
  const interval = frequency === "Daily" ? 1
    : frequency === "Weekly" ? 7
      : frequency === "Fortnightly" ? 14
        : customIntervalDays;
  const [year = 0, month = 1, day = 1] = start.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + interval * index));
  return date.toISOString().slice(0, 10);
}

async function actorName(client: PoolClient, actorId: string): Promise<string> {
  const result = await client.query<{ name: string }>(
    "SELECT name FROM users WHERE id = $1",
    [actorId],
  );
  const name = result.rows[0]?.name;
  if (!name) throw new GroupLoanError("Authenticated staff user not found.", 404);
  return name;
}

interface GroupScheduleRow {
  installmentNumber: number;
  dueDate: string;
  amount: number;
  principalAmount: number;
  interestAmount: number;
}

function readNumber(record: Record<string, unknown>, key: string, minimum = 0): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum) {
    throw new GroupLoanError(`Invalid ${key} in the approved group-loan terms.`, 400);
  }
  return value;
}

function buildSchedule(
  principal: number,
  annualRate: number,
  method: "Flat" | "Reducing Balance",
  tenureMonths: number,
  frequency: string,
  customIntervalDays: number,
  firstRepaymentDate: string,
): GroupScheduleRow[] {
  const paymentsPerYear: Record<string, number> = {
    Daily: 365,
    Weekly: 52,
    Fortnightly: 26,
    Monthly: 12,
  };
  const custom = frequency === "Custom";
  if (!custom && !(frequency in paymentsPerYear)) {
    throw new GroupLoanError("Invalid repayment frequency.", 400);
  }
  if (custom && (!Number.isInteger(customIntervalDays) || customIntervalDays < 1 || customIntervalDays > 365)) {
    throw new GroupLoanError("Custom repayment interval must be between 1 and 365 days.", 400);
  }
  if (!validIsoDate(firstRepaymentDate)) {
    throw new GroupLoanError("Enter a valid first repayment date.", 400);
  }
  const periodsPerYear = custom ? 365 / customIntervalDays : paymentsPerYear[frequency]!;
  const periods = Math.max(1, Math.round(tenureMonths * periodsPerYear / 12));
  if (periods > 1000) throw new GroupLoanError("The approved repayment schedule exceeds 1,000 instalments.", 400);

  const principalCents = Math.round(principal * 100);
  const periodicRate = annualRate / 100 / periodsPerYear;
  const flatInterestCents = Math.round(principal * (annualRate / 100) * (tenureMonths / 12) * 100);
  const standardPaymentCents = method === "Flat"
    ? Math.round((principalCents + flatInterestCents) / periods)
    : periodicRate === 0
      ? Math.round(principalCents / periods)
      : Math.round(
          principalCents * periodicRate / (1 - Math.pow(1 + periodicRate, -periods)),
        );
  const schedule: GroupScheduleRow[] = [];
  let balanceCents = principalCents;
  let interestPaidCents = 0;
  for (let index = 0; index < periods; index += 1) {
    const last = index === periods - 1;
    const interestCents = method === "Flat"
      ? last
        ? flatInterestCents - interestPaidCents
        : Math.round(flatInterestCents / periods)
      : Math.round(balanceCents * periodicRate);
    const paymentCents = last
      ? balanceCents + interestCents
      : Math.min(standardPaymentCents, balanceCents + interestCents);
    const principalPartCents = Math.min(balanceCents, Math.max(0, paymentCents - interestCents));
    balanceCents -= principalPartCents;
    interestPaidCents += interestCents;
    schedule.push({
      installmentNumber: index + 1,
      dueDate: addRepaymentPeriod(firstRepaymentDate, index, frequency, customIntervalDays),
      amount: money(paymentCents / 100),
      principalAmount: money(principalPartCents / 100),
      interestAmount: money(interestCents / 100),
    });
  }
  return schedule;
}

export class GroupLoanRepository {
  static async createApplication(input: {
    groupId: string;
    leaderMemberId?: string;
    requestedAmount: number;
    purpose: string;
    applicationDate: string;
    assignedEmployee: string;
    applicationData: Record<string, unknown>;
    status: "Draft" | "Pending Verification";
    actorId: string;
  }): Promise<Record<string, unknown>> {
    return GroupLoanRepository.saveApplication(input);
  }

  static async updateDraft(
    applicationNumber: string,
    input: Omit<GroupLoanApplicationSaveInput, "actorId">,
    actorId: string,
  ): Promise<Record<string, unknown>> {
    return GroupLoanRepository.saveApplication(
      { ...input, actorId },
      applicationNumber,
    );
  }

  private static async saveApplication(
    input: GroupLoanApplicationSaveInput,
    existingApplicationNumber?: string,
  ): Promise<Record<string, unknown>> {
    const requestedAmountCents = Math.round((input.requestedAmount + Number.EPSILON) * 100);
    if (!Number.isFinite(input.requestedAmount) || requestedAmountCents < 100_000) {
      throw new GroupLoanError("Group loan amount must be at least ₹1,000.", 400);
    }
    if (!validIsoDate(input.applicationDate)) {
      throw new GroupLoanError("Enter a valid application date.", 400);
    }
    const groupData = asRecord(input.applicationData.group);
    const terms = asRecord(input.applicationData.terms);
    const participantRecords = Array.isArray(groupData.members) ? groupData.members : [];
    const memberIds = participantRecords.map((member) => asRecord(member).id)
      .filter((id): id is string => typeof id === "string");
    if (memberIds.length < 2 || memberIds.length !== participantRecords.length) {
      throw new GroupLoanError("Select at least two valid participating group members.", 400);
    }
    if (new Set(memberIds).size !== memberIds.length) {
      throw new GroupLoanError("Duplicate participating members are not allowed.", 400);
    }
    const allocations = Array.isArray(terms.memberAllocations)
      ? terms.memberAllocations.map((item) => asRecord(item))
      : [];
    if (allocations.length !== memberIds.length) {
      throw new GroupLoanError("Every participating member must have one loan allocation.", 400);
    }
    const allocationByMember = new Map<string, number>();
    for (const allocation of allocations) {
      const memberId = allocation.memberId;
      const amount = allocation.amount;
      if (typeof memberId !== "string" || typeof amount !== "number" || !Number.isFinite(amount)) {
        throw new GroupLoanError("Member allocations must include valid member IDs and amounts.", 400);
      }
      const cents = Math.round((amount + Number.EPSILON) * 100);
      if (cents <= 0 || allocationByMember.has(memberId)) {
        throw new GroupLoanError("Each member allocation must be positive and unique.", 400);
      }
      allocationByMember.set(memberId, cents);
    }
    if (memberIds.some((memberId) => !allocationByMember.has(memberId))
      || [...allocationByMember.values()].reduce((sum, amount) => sum + amount, 0) !== requestedAmountCents) {
      throw new GroupLoanError("Member allocations must total the requested group loan amount.", 400);
    }
    const leaderMemberId = input.leaderMemberId ?? groupData.leaderId;
    if (typeof leaderMemberId !== "string" || !memberIds.includes(leaderMemberId)) {
      throw new GroupLoanError("Choose a participating group leader.", 400);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      let previousStatus: string | null = null;
      if (existingApplicationNumber) {
        const existing = await client.query<{
          id: string;
          created_by: string;
          status: string;
        }>(
          `SELECT id, created_by, status
           FROM group_loan_applications
           WHERE application_number = $1
           FOR UPDATE`,
          [existingApplicationNumber],
        );
        const current = existing.rows[0];
        if (
          !current
          || current.created_by !== input.actorId
          || current.status !== "Draft"
        ) {
          throw new GroupLoanError("Group loan application not found.", 404);
        }
        previousStatus = current.status;
      }
      const group = await client.query<{
        id: string;
        group_number: string;
        name: string;
        status: string;
        branch_name: string;
      }>(
        `SELECT group_row.id, group_row.group_number, group_row.name,
                group_row.status, branch.name AS branch_name
         FROM loan_groups group_row
         JOIN branches branch ON branch.id = group_row.branch_id
         WHERE group_row.id = $1 OR group_row.group_number = $1
         FOR UPDATE OF group_row`,
        [input.groupId],
      );
      const groupRow = group.rows[0];
      if (!groupRow) throw new GroupLoanError("Group not found.", 404);
      if (groupRow.status !== "Eligible") {
        throw new GroupLoanError("This group needs eligibility review.", 409);
      }

      const members = await client.query<{
        id: string;
        kyc_status: string | null;
      }>(
        `SELECT member.id, kyc.kyc_status
         FROM loan_group_members group_member
         JOIN users member ON member.id = group_member.member_id
         LEFT JOIN member_kyc kyc ON kyc.user_id = member.id
         WHERE group_member.group_id = $1
           AND member.id = ANY($2::uuid[])
           AND member.role = 'member'
         FOR UPDATE OF member`,
        [groupRow.id, memberIds],
      );
      if (members.rows.length !== memberIds.length) {
        throw new GroupLoanError("One or more participants no longer belong to this group.", 409);
      }
      if (members.rows.some((member) => member.kyc_status?.toLowerCase() !== "verified")) {
        throw new GroupLoanError("All participating members must have verified KYC.", 400);
      }
      if (typeof groupData.id === "string"
        && groupData.id !== groupRow.id
        && groupData.id !== groupRow.group_number) {
        throw new GroupLoanError("The selected group does not match the submitted application.", 400);
      }
      const applicationNumber = existingApplicationNumber
        ?? `GLA-${currentBusinessDate().slice(0, 4)}-${String(
          (await client.query<{ next: string }>(
            "SELECT nextval('group_loan_application_number_seq')::text AS next",
          )).rows[0]?.next ?? "1",
        ).padStart(6, "0")}`;
      const actor = await actorName(client, input.actorId);
      const now = new Date();
      const action = existingApplicationNumber
        ? input.status === "Draft" ? "Draft updated" : "Application submitted"
        : input.status === "Draft" ? "Draft saved" : "Application submitted";
      const savedResult = existingApplicationNumber
        ? await client.query<{
          id: string;
          application_number: string;
          status: string;
          requested_amount: string | number;
          purpose: string;
          application_date: Date | string;
          assigned_employee: string;
          application_data: Record<string, unknown>;
          submitted_at: Date | null;
        }>(
          `UPDATE group_loan_applications
           SET group_id = $1, leader_member_id = $2, status = $3,
               requested_amount = $4, purpose = $5, application_date = $6,
               assigned_employee = $7, application_data = $8::jsonb,
               submitted_at = $9,
               verification_status = CASE WHEN $3 = 'Pending Verification' THEN 'Pending' ELSE verification_status END,
               verification_officer = CASE WHEN $3 = 'Pending Verification' THEN 'Unassigned' ELSE verification_officer END,
               verification_result = CASE WHEN $3 = 'Pending Verification' THEN 'Not reviewed' ELSE verification_result END,
               current_approval_level = CASE WHEN $3 = 'Pending Verification' THEN 'Pending Verification' ELSE current_approval_level END,
               assigned_approver = CASE WHEN $3 = 'Pending Verification' THEN 'Unassigned' ELSE assigned_approver END,
               updated_at = NOW()
           WHERE application_number = $10
             AND created_by = $11
             AND status = 'Draft'
           RETURNING id, application_number, status, requested_amount, purpose,
                     application_date, assigned_employee, application_data, submitted_at`,
          [
            groupRow.id,
            leaderMemberId,
            input.status,
            (requestedAmountCents / 100).toFixed(2),
            input.purpose,
            input.applicationDate,
            input.assignedEmployee,
            JSON.stringify(input.applicationData),
            input.status === "Pending Verification" ? now : null,
            existingApplicationNumber,
            input.actorId,
          ],
        )
        : await client.query<{
        id: string;
        application_number: string;
        status: string;
        requested_amount: string | number;
        purpose: string;
        application_date: Date | string;
        assigned_employee: string;
        application_data: Record<string, unknown>;
        submitted_at: Date | null;
      }>(
        `INSERT INTO group_loan_applications
           (application_number, group_id, leader_member_id, status,
            requested_amount, purpose, application_date, assigned_employee,
            application_data, submitted_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, application_number, status, requested_amount, purpose,
                   application_date, assigned_employee, application_data, submitted_at`,
        [
          applicationNumber,
          groupRow.id,
          leaderMemberId,
          input.status,
          (requestedAmountCents / 100).toFixed(2),
          input.purpose,
          input.applicationDate,
          input.assignedEmployee,
          JSON.stringify(input.applicationData),
          input.status === "Pending Verification" ? now : null,
          input.actorId,
        ],
      );
      const saved = savedResult.rows[0];
      if (!saved) {
        if (existingApplicationNumber) {
          throw new GroupLoanError("Group loan application not found.", 404);
        }
        throw new Error("Group loan application insert did not return a record.");
      }
      await client.query(
        `INSERT INTO group_loan_application_activity
           (application_id, action, actor_id, actor_name, previous_status, new_status)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [saved.id, action, input.actorId, actor, previousStatus, input.status],
      );
      const activity = await client.query<{
        action: string;
        actor: string;
        date: Date | string;
        note: string | null;
      }>(
        `SELECT action, actor_name AS actor, created_at AS date, note
         FROM group_loan_application_activity
         WHERE application_id = $1
         ORDER BY created_at`,
        [saved.id],
      );
      await client.query("COMMIT");
      return {
        ...saved.application_data,
        id: saved.application_number,
        applicationNumber: saved.application_number,
        loanType: "Group",
        applicantName: groupRow.name,
        memberId: groupRow.id,
        mobileNumber: "",
        branch: groupRow.branch_name,
        requestedAmount: money(saved.requested_amount),
        purpose: saved.purpose,
        applicationDate: String(saved.application_date).slice(0, 10),
        assignedEmployee: saved.assigned_employee,
        status: saved.status,
        submittedAt: saved.submitted_at?.toISOString() ?? "",
        verificationStatus: "Pending",
        verificationOfficer: "Unassigned",
        verificationResult: "Not reviewed",
        currentApprovalLevel: input.status === "Draft" ? "Not started" : "Pending Verification",
        assignedApprover: "Unassigned",
        applicationDecision: null,
        applicationDecisionByName: null,
        applicationDecisionAt: null,
        applicationDecisionNote: null,
        internalNotes: [],
        activity: activity.rows.map((item) => ({
          action: item.action,
          actor: item.actor,
          date: item.date instanceof Date ? item.date.toISOString() : item.date,
          ...(item.note ? { note: item.note } : {}),
        })),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  static async listApplications(): Promise<Array<Record<string, unknown>>> {
    const result = await pool.query(
      `SELECT application.application_number, application.status,
              application.requested_amount, application.application_date,
              application.assigned_employee,
              application.submitted_at, application.verification_status,
              application.verification_officer, application.verification_result,
              application.current_approval_level, application.assigned_approver,
              application.application_decision,
              application.application_decision_by_name,
              application.application_decision_at,
              application.application_decision_note,
              application.disbursement_decision,
              application.disbursement_decision_by_name,
              application.disbursement_decision_at,
              application.disbursement_decision_note,
              application.internal_notes,
              application.application_data, group_row.name AS group_name,
              group_row.group_number, group_row.id AS group_id,
              branch.name AS branch_name,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                  'action', activity.action,
                  'actor', activity.actor_name,
                  'date', activity.created_at,
                  'note', activity.note
                ) ORDER BY activity.created_at)
                FROM group_loan_application_activity activity
                WHERE activity.application_id = application.id
              ), '[]'::jsonb) AS activity
       FROM group_loan_applications application
       JOIN loan_groups group_row ON group_row.id = application.group_id
       JOIN branches branch ON branch.id = group_row.branch_id
       ORDER BY application.created_at DESC`,
    );
    return result.rows.map((row: any) => ({
      ...(row.application_data as object),
      id: row.application_number,
      applicationNumber: row.application_number,
      loanType: "Group",
      applicantName: row.group_name,
      memberId: row.group_id,
      branch: row.branch_name,
      requestedAmount: money(row.requested_amount),
      applicationDate: String(row.application_date).slice(0, 10),
      assignedEmployee: row.assigned_employee,
      status: row.status,
      submittedAt: row.submitted_at?.toISOString() ?? "",
      verificationStatus: row.verification_status,
      verificationOfficer: row.verification_officer,
      verificationResult: row.verification_result,
      currentApprovalLevel: row.current_approval_level,
      assignedApprover: row.assigned_approver,
      applicationDecision: row.application_decision ?? null,
      applicationDecisionByName: row.application_decision_by_name ?? null,
      applicationDecisionAt: row.application_decision_at?.toISOString() ?? null,
      applicationDecisionNote: row.application_decision_note ?? null,
      disbursementDecision: row.disbursement_decision ?? null,
      disbursementDecisionByName: row.disbursement_decision_by_name ?? null,
      disbursementDecisionAt: row.disbursement_decision_at?.toISOString() ?? null,
      disbursementDecisionNote: row.disbursement_decision_note ?? null,
      internalNotes: row.internal_notes ?? [],
      activity: row.activity ?? [],
    }));
  }

  static async getApplication(id: string): Promise<Record<string, unknown> | null> {
    const result = await pool.query(
      `SELECT application.application_number, application.status,
              application.requested_amount, application.application_date,
              application.assigned_employee,
              application.submitted_at, application.verification_status,
              application.verification_officer, application.verification_result,
              application.current_approval_level, application.assigned_approver,
              application.application_decision,
              application.application_decision_by_name,
              application.application_decision_at,
              application.application_decision_note,
              application.disbursement_decision,
              application.disbursement_decision_by_name,
              application.disbursement_decision_at,
              application.disbursement_decision_note,
              application.internal_notes,
              application.application_data, group_row.name AS group_name,
              group_row.group_number, group_row.id AS group_id,
              branch.name AS branch_name,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                  'action', activity.action,
                  'actor', activity.actor_name,
                  'date', activity.created_at,
                  'note', activity.note
                ) ORDER BY activity.created_at)
                FROM group_loan_application_activity activity
                WHERE activity.application_id = application.id
              ), '[]'::jsonb) AS activity
       FROM group_loan_applications application
       JOIN loan_groups group_row ON group_row.id = application.group_id
       JOIN branches branch ON branch.id = group_row.branch_id
       WHERE application.application_number = $1`,
      [id],
    );
    const row = result.rows[0] as any;
    if (!row) return null;
    return {
      ...row.application_data,
      id: row.application_number,
      applicationNumber: row.application_number,
      loanType: "Group",
      applicantName: row.group_name,
      memberId: row.group_id,
      branch: row.branch_name,
      requestedAmount: money(row.requested_amount),
      applicationDate: String(row.application_date).slice(0, 10),
      assignedEmployee: row.assigned_employee,
      status: row.status,
      submittedAt: row.submitted_at?.toISOString() ?? "",
      verificationStatus: row.verification_status,
      verificationOfficer: row.verification_officer,
      verificationResult: row.verification_result,
      currentApprovalLevel: row.current_approval_level,
      assignedApprover: row.assigned_approver,
      applicationDecision: row.application_decision ?? null,
      applicationDecisionByName: row.application_decision_by_name ?? null,
      applicationDecisionAt: row.application_decision_at ?? null,
      applicationDecisionNote: row.application_decision_note ?? null,
      disbursementDecision: row.disbursement_decision ?? null,
      disbursementDecisionByName: row.disbursement_decision_by_name ?? null,
      disbursementDecisionAt: row.disbursement_decision_at?.toISOString() ?? null,
      disbursementDecisionNote: row.disbursement_decision_note ?? null,
      internalNotes: row.internal_notes ?? [],
      activity: row.activity ?? [],
    };
  }

  static async transitionApplication(
    applicationNumber: string,
    action: "verify" | "decision",
    input: { decision: "pass" | "return" | "accept" | "reject"; note?: string },
    actorId: string,
  ): Promise<Record<string, unknown>> {
    const isVerification = action === "verify";
    if (
      (isVerification && !["pass", "return"].includes(input.decision))
      || (!isVerification && !["accept", "reject"].includes(input.decision))
    ) {
      throw new GroupLoanError("Decision is not valid for this transition.", 400);
    }
    if ((input.decision === "return" || input.decision === "reject") && !input.note?.trim()) {
      throw new GroupLoanError("A note is required when returning or rejecting an application.", 400);
    }
    if (input.note && input.note.length > 2000) {
      throw new GroupLoanError("Review note must not exceed 2000 characters.", 400);
    }
    const client = await pool.connect();
    let released = false;
    const releaseClient = () => {
      if (released) return;
      client.release();
      released = true;
    };
    try {
      await client.query("BEGIN");
      const selected = await client.query<{
        id: string;
        status: string;
      }>(
        `SELECT id, status FROM group_loan_applications
         WHERE application_number = $1 FOR UPDATE`,
        [applicationNumber],
      );
      const current = selected.rows[0];
      if (!current) throw new GroupLoanError("Group loan application not found.", 404);
      if (isVerification && current.status !== "Pending Verification") {
        throw new GroupLoanError("Only applications pending verification can be verified.", 409);
      }
      if (!isVerification && current.status !== "Pending Approval") {
        throw new GroupLoanError("Only applications that passed verification can be approved or rejected.", 409);
      }
      const actor = await actorName(client, actorId);
      const passed = input.decision === "pass" || input.decision === "accept";
      const nextStatus = isVerification
        ? passed ? "Pending Approval" : "Returned for Correction"
        : passed ? "Pending Disbursement" : "Rejected";
      const description = isVerification
        ? passed ? "Verification passed" : "Returned for correction"
        : passed ? "Application accepted" : "Application rejected";
      const note = input.note?.trim() || null;
      const now = new Date();
      await client.query(
        `UPDATE group_loan_applications
         SET status = $2,
             verification_status = CASE WHEN $3
               THEN CASE WHEN $4 THEN 'Verified' ELSE 'Issues found' END
               ELSE verification_status END,
             verification_officer = CASE WHEN $3 THEN $5 ELSE verification_officer END,
             verification_result = CASE WHEN $3 THEN COALESCE($6, $7)
               ELSE verification_result END,
             verification_by = CASE WHEN $3 THEN $8 ELSE verification_by END,
             verification_by_name = CASE WHEN $3 THEN $5 ELSE verification_by_name END,
             verification_at = CASE WHEN $3 THEN $9 ELSE verification_at END,
             current_approval_level = CASE WHEN $3 THEN $2
               ELSE CASE WHEN $4 THEN 'Pending Disbursement' ELSE 'Rejected' END END,
             assigned_approver = CASE WHEN $3 THEN assigned_approver ELSE $5 END,
             application_decision = CASE WHEN $3 THEN application_decision
               ELSE CASE WHEN $4 THEN 'Accepted' ELSE 'Rejected' END END,
             application_decision_by = CASE WHEN $3 THEN application_decision_by ELSE $8 END,
             application_decision_by_name = CASE WHEN $3 THEN application_decision_by_name ELSE $5 END,
             application_decision_at = CASE WHEN $3 THEN application_decision_at ELSE $9 END,
             application_decision_note = CASE WHEN $3 THEN application_decision_note ELSE $6 END,
             internal_notes = CASE WHEN $6::text IS NULL THEN internal_notes
               ELSE internal_notes || jsonb_build_array($6::text) END,
             updated_at = NOW()
         WHERE id = $1`,
        [
          current.id,
          nextStatus,
          isVerification,
          passed,
          actor,
          note,
          description,
          actorId,
          now,
        ],
      );
      await client.query(
        `INSERT INTO group_loan_application_activity
           (application_id, action, actor_id, actor_name, previous_status, new_status, note)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [current.id, description, actorId, actor, current.status, nextStatus, note],
      );
      await client.query("COMMIT");
      releaseClient();
      const application = await GroupLoanRepository.getApplication(applicationNumber);
      if (!application) throw new Error("Updated group loan application could not be reloaded.");
      return application;
    } catch (error) {
      if (!released) await client.query("ROLLBACK");
      throw error;
    } finally {
      releaseClient();
    }
  }

  static async disburseApplication(
    applicationNumber: string,
    disbursementDate: string | undefined,
    actorId: string,
  ): Promise<Record<string, unknown>> {
    const loanDate = disbursementDate ?? currentBusinessDate();
    if (!validIsoDate(loanDate) || loanDate > currentBusinessDate()) {
      throw new GroupLoanError("Disbursement date must be a valid date that is not in the future.", 400);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<{
        id: string;
        group_id: string;
        group_number: string;
        status: string;
        requested_amount: string | number;
        application_data: Record<string, unknown>;
      }>(
        `SELECT id, group_id, status, requested_amount, application_data
         FROM group_loan_applications
         WHERE application_number = $1 FOR UPDATE`,
        [applicationNumber],
      );
      const application = selected.rows[0];
      if (!application) throw new GroupLoanError("Group loan application not found.", 404);
      if (application.status === "Disbursed") {
        const existing = await client.query<{
          account_number: string;
          principal: string | number;
          interest: string | number;
          payable: string | number;
          loan_date: Date | string;
        }>(
          `SELECT account_number, principal, interest, payable, loan_date
           FROM group_loan_accounts WHERE application_id = $1`,
          [application.id],
        );
        const account = existing.rows[0];
        if (!account) throw new GroupLoanError("Disbursed application is missing its loan account.", 409);
        await client.query("COMMIT");
        return {
          id: account.account_number,
          applicationId: applicationNumber,
          loanDate: String(account.loan_date).slice(0, 10),
          principal: money(account.principal),
          interest: money(account.interest),
          payable: money(account.payable),
          status: "Disbursed",
        };
      }
      if (application.status !== "Pending Disbursement") {
        throw new GroupLoanError("Only approved applications pending disbursement can be disbursed.", 409);
      }
      const data = asRecord(application.application_data);
      const loan = asRecord(data.loan);
      const terms = asRecord(data.terms);
      const group = asRecord(data.group);
      const tenureType = loan.tenureType;
      const tenureValue = typeof loan.tenure === "number" ? loan.tenure : loan.tenureMonths;
      if (typeof tenureValue !== "number" || !Number.isFinite(tenureValue) || tenureValue <= 0) {
        throw new GroupLoanError("Approved loan tenure is missing or invalid.", 400);
      }
      const tenureMonths = tenureType === "Days"
        ? tenureValue * 12 / 365
        : tenureType === "Weeks"
          ? tenureValue * 12 / 52
          : tenureValue;
      if (!Number.isFinite(tenureMonths) || tenureMonths <= 0) {
        throw new GroupLoanError("Approved loan tenure is invalid.", 400);
      }
      const principal = money(application.requested_amount);
      const annualRate = readNumber(terms, "annualRate");
      if (annualRate > 100) throw new GroupLoanError("Annual interest rate cannot exceed 100%.", 400);
      const interestMethod = terms.interestMethod;
      if (interestMethod !== "Flat" && interestMethod !== "Reducing Balance") {
        throw new GroupLoanError("Invalid approved interest method.", 400);
      }
      const frequency = terms.frequency;
      const customIntervalDays = typeof terms.customIntervalDays === "number"
        ? terms.customIntervalDays
        : 0;
      const firstRepaymentDate = terms.firstRepaymentDate;
      if (typeof frequency !== "string" || typeof firstRepaymentDate !== "string") {
        throw new GroupLoanError("Approved repayment schedule details are missing.", 400);
      }
      const processingFee = money(readNumber(terms, "processingFee"));
      const insuranceCharge = money(readNumber(terms, "insuranceCharge"));
      const penaltyAmount = money(readNumber(terms, "penaltyAmount"));
      const gracePeriodDays = readNumber(terms, "gracePeriodDays");
      if (!Number.isInteger(gracePeriodDays) || gracePeriodDays > 365) {
        throw new GroupLoanError("Grace period must be a whole number no greater than 365 days.", 400);
      }
      if (processingFee + insuranceCharge > principal) {
        throw new GroupLoanError("Processing fee and insurance cannot exceed the group loan principal.", 400);
      }
      const schedule = buildSchedule(
        principal,
        annualRate,
        interestMethod,
        tenureMonths,
        frequency,
        customIntervalDays,
        firstRepaymentDate,
      );
      const interest = money(schedule.reduce((total, item) => total + item.interestAmount, 0));
      const payable = money(schedule.reduce((total, item) => total + item.amount, 0));
      const memberRows = Array.isArray(group.members) ? group.members : [];
      const participantIds = memberRows.map((item) => asRecord(item).id)
        .filter((id): id is string => typeof id === "string");
      const rawAllocations = Array.isArray(terms.memberAllocations)
        ? terms.memberAllocations.map((item) => asRecord(item))
        : [];
      if (!participantIds.length || participantIds.length !== rawAllocations.length) {
        throw new GroupLoanError("Approved member allocations are missing.", 400);
      }
      const allocations = new Map<string, number>();
      for (const allocation of rawAllocations) {
        if (typeof allocation.memberId !== "string" || typeof allocation.amount !== "number") {
          throw new GroupLoanError("Approved member allocation is invalid.", 400);
        }
        allocations.set(allocation.memberId, Math.round((allocation.amount + Number.EPSILON) * 100));
      }
      const principalCents = Math.round(principal * 100);
      if (allocations.size !== participantIds.length
        || participantIds.some((id) => !allocations.has(id))
        || [...allocations.values()].reduce((sum, amount) => sum + amount, 0) !== principalCents
        || [...allocations.values()].some((amount) => amount <= 0)) {
        throw new GroupLoanError("Approved member allocations must match the principal exactly.", 400);
      }
      const verifiedMembers = await client.query<{ id: string; kyc_status: string | null }>(
        `SELECT member.id, kyc.kyc_status
         FROM loan_group_members group_member
         JOIN users member ON member.id = group_member.member_id
         LEFT JOIN member_kyc kyc ON kyc.user_id = member.id
         WHERE group_member.group_id = $1 AND member.id = ANY($2::uuid[])
         FOR UPDATE OF member`,
        [application.group_id, participantIds],
      );
      if (verifiedMembers.rows.length !== participantIds.length
        || verifiedMembers.rows.some((member) => member.kyc_status?.toLowerCase() !== "verified")) {
        throw new GroupLoanError("Participants must remain group members with verified KYC before disbursement.", 409);
      }
      const collectorName = await actorName(client, actorId);
      const accountData = {
        product: typeof loan.product === "string" ? loan.product : "Group Development Loan",
        interestMethod,
        annualRate,
        tenureMonths,
        frequency,
        customIntervalDays: frequency === "Custom" ? customIntervalDays : null,
        processingFee,
        insuranceCharge,
        penaltyAmount,
        gracePeriodDays,
        firstRepaymentDate,
        schedule,
      };
      const created = await client.query<{
        id: string;
        account_number: string;
      }>(
        `INSERT INTO group_loan_accounts
           (application_id, loan_date, principal, interest, payable, account_data,
            disbursed_at, disbursed_by, disbursed_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7,$8)
         RETURNING id, account_number`,
        [
          application.id,
          loanDate,
          principal.toFixed(2),
          interest.toFixed(2),
          payable.toFixed(2),
          JSON.stringify(accountData),
          actorId,
          collectorName,
        ],
      );
      const createdAccount = created.rows[0];
      if (!createdAccount) throw new Error("Group loan account insert did not return an account.");
      const installmentValues: Array<string | number> = [];
      const installmentTuples = schedule.map((item, index) => {
        const parameter = index * 6;
        installmentValues.push(
          createdAccount.id,
          item.installmentNumber,
          item.dueDate,
          item.amount.toFixed(2),
          item.principalAmount.toFixed(2),
          item.interestAmount.toFixed(2),
        );
        return `($${parameter + 1},$${parameter + 2},$${parameter + 3},$${parameter + 4},$${parameter + 5},$${parameter + 6})`;
      });
      if (installmentTuples.length) {
        await client.query(
          `INSERT INTO group_loan_installments
             (account_id, installment_number, due_date, amount, principal_amount, interest_amount)
           VALUES ${installmentTuples.join(", ")}`,
          installmentValues,
        );
      }
      const feeCents = Math.round(processingFee * 100);
      const insuranceCents = Math.round(insuranceCharge * 100);
      let allocatedFeeCents = 0;
      let allocatedInsuranceCents = 0;
      for (const [index, memberId] of participantIds.entries()) {
        const memberPrincipalCents = allocations.get(memberId)!;
        const feePart = index === participantIds.length - 1
          ? feeCents - allocatedFeeCents
          : Math.floor(feeCents * memberPrincipalCents / principalCents);
        const insurancePart = index === participantIds.length - 1
          ? insuranceCents - allocatedInsuranceCents
          : Math.floor(insuranceCents * memberPrincipalCents / principalCents);
        allocatedFeeCents += feePart;
        allocatedInsuranceCents += insurancePart;
        await client.query(
          `INSERT INTO group_loan_member_allocations
             (account_id, member_id, principal, processing_fee,
              insurance_charge, net_disbursement)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            createdAccount.id,
            memberId,
            (memberPrincipalCents / 100).toFixed(2),
            (feePart / 100).toFixed(2),
            (insurancePart / 100).toFixed(2),
            ((memberPrincipalCents - feePart - insurancePart) / 100).toFixed(2),
          ],
        );
      }
      await client.query(
        `UPDATE group_loan_applications
         SET status = 'Disbursed',
             current_approval_level = 'Disbursed',
             disbursement_decision = 'Approved',
             disbursement_decision_by = $2,
             disbursement_decision_by_name = $3,
             disbursement_decision_at = NOW(),
             disbursement_decision_note = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [application.id, actorId, collectorName],
      );
      await client.query(
        `INSERT INTO group_loan_application_activity
           (application_id, action, actor_id, actor_name, previous_status, new_status)
         VALUES ($1,'Loan disbursed',$2,$3,'Pending Disbursement','Disbursed')`,
        [application.id, actorId, collectorName],
      );
      await client.query("COMMIT");
      return {
        id: createdAccount.account_number,
        applicationId: applicationNumber,
        loanDate,
        principal,
        interest,
        payable,
        status: "Disbursed",
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  static async listAvailableMembers(): Promise<Array<{
    id: string;
    name: string;
    memberNumber: string;
    mobileNumber: string;
    kycStatus: "Verified" | "Pending";
  }>> {
    const result = await pool.query<{
      id: string;
      name: string;
      member_number: string;
      mobile_number: string;
      kyc_status: string | null;
    }>(
      `SELECT u.id, u.name, u.member_number,
              COALESCE(p.mobile_number, '') AS mobile_number,
              kyc.kyc_status
       FROM users u
       LEFT JOIN member_personal_information p ON p.user_id = u.id
       LEFT JOIN member_kyc kyc ON kyc.user_id = u.id
       WHERE u.role = 'member'
         AND u.member_number IS NOT NULL
         AND COALESCE(u.member_status, u.registration_status, '') <> 'inactive'
       ORDER BY u.name, u.member_number`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      memberNumber: row.member_number,
      mobileNumber: row.mobile_number,
      kycStatus: row.kyc_status === "verified" ? "Verified" : "Pending",
    }));
  }

  static async createGroup(input: {
    name: string;
    branchId: string;
    meetingDay: string;
    formedOn: string;
    memberIds: string[];
    leaderMemberId?: string;
    treasurerMemberId?: string;
    center?: string;
    meetingTime?: string;
    meetingPlace?: string;
    assignedAgentId?: string;
    assignedAgentName?: string;
    actorId: string;
  }): Promise<LoanGroupView> {
    if (input.memberIds.length < 3) {
      throw new GroupLoanError("A group requires at least 3 members.", 400);
    }
    const uniqueIds = [...new Set(input.memberIds)];
    if (uniqueIds.length !== input.memberIds.length) {
      throw new GroupLoanError("Duplicate member IDs are not allowed.", 400);
    }
    if (input.treasurerMemberId && !uniqueIds.includes(input.treasurerMemberId)) {
      throw new GroupLoanError("The treasurer must be selected from the group members.", 400);
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const members = await client.query<{
        id: string;
        name: string;
        created_at: Date;
        kyc_status: string | null;
      }>(
        `SELECT u.id, u.name, u.created_at, kyc.kyc_status
         FROM users u
         LEFT JOIN member_kyc kyc ON kyc.user_id = u.id
         WHERE u.id = ANY($1::uuid[])
           AND u.role = 'member'
           AND COALESCE(u.member_status, u.registration_status, '') <> 'inactive'
         FOR UPDATE OF u`,
        [uniqueIds],
      );
      if (members.rows.length !== uniqueIds.length) {
        throw new GroupLoanError("One or more selected members are not eligible.", 400);
      }
      const status = members.rows.every((member) =>
        member.kyc_status?.toLowerCase() === "verified"
      ) ? "Eligible" : "Review required";
      const leaderId = input.leaderMemberId && uniqueIds.includes(input.leaderMemberId)
        ? input.leaderMemberId
        : uniqueIds[0]!;

      const branch = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM branches WHERE id = $1",
        [input.branchId],
      );
      if (!branch.rows[0]) throw new GroupLoanError("Branch not found.", 404);

      const sequence = await client.query<{ next: number }>(
        "SELECT COALESCE(MAX((regexp_replace(group_number, '[^0-9]', '', 'g'))::int), 2000) + 1 AS next FROM loan_groups",
      );
      const groupNumber = `GRP-${sequence.rows[0]?.next ?? 2001}`;
      const created = await client.query<{
        id: string;
        group_number: string;
        name: string;
        meeting_day: string;
        formed_on: string | Date;
        status: LoanGroupView["status"];
      }>(
        `INSERT INTO loan_groups
           (group_number, name, branch_id, meeting_day, formed_on, status, created_by,
            center, meeting_time, meeting_place, treasurer_member_id,
            assigned_agent_id, assigned_agent_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id, group_number, name, meeting_day, formed_on, status`,
        [
          groupNumber,
          input.name,
          input.branchId,
          input.meetingDay,
          input.formedOn,
          status,
          input.actorId,
          input.center?.trim() || null,
          input.meetingTime?.trim() || null,
          input.meetingPlace?.trim() || null,
          input.treasurerMemberId || null,
          input.assignedAgentId || null,
          input.assignedAgentName?.trim() || null,
        ],
      );
      const group = created.rows[0]!;
      for (const member of members.rows) {
        await client.query(
          `INSERT INTO loan_group_members
             (group_id, member_id, is_leader, is_treasurer)
           VALUES ($1, $2, $3, $4)`,
          [group.id, member.id, member.id === leaderId, member.id === input.treasurerMemberId],
        );
      }
      await client.query("COMMIT");
      return {
        id: group.id,
        number: group.group_number,
        name: group.name,
        branch: branch.rows[0].name,
        meetingDay: group.meeting_day,
        formedOn: String(group.formed_on).slice(0, 10),
        status: group.status,
        members: members.rows.map((member) => ({
          id: member.id,
          name: member.name,
          memberSince: member.created_at.toISOString().slice(0, 10),
          savingsBalance: null,
          kycStatus: member.kyc_status?.toLowerCase() === "verified" ? "Verified" : "Pending",
          isLeader: member.id === leaderId,
          isTreasurer: member.id === input.treasurerMemberId,
        })),
        leaderId,
        treasurerId: input.treasurerMemberId,
        assignedAgentId: input.assignedAgentId,
        assignedAgentName: input.assignedAgentName?.trim() || undefined,
        center: input.center?.trim() || undefined,
        meetingTime: input.meetingTime?.trim() || undefined,
        meetingPlace: input.meetingPlace?.trim() || undefined,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  static async listGroups(): Promise<LoanGroupView[]> {
    const result = await pool.query<{
      id: string;
      group_number: string;
      name: string;
      branch_name: string;
      meeting_day: string;
      formed_on: string | Date;
      status: LoanGroupView["status"];
      center: string | null;
      meeting_time: string | null;
      meeting_place: string | null;
      treasurer_member_id: string | null;
      assigned_agent_id: string | null;
      assigned_agent_name: string | null;
      member_id: string;
      member_name: string;
      member_created_at: Date;
      kyc_status: string | null;
      is_leader: boolean;
      is_treasurer: boolean;
    }>(
      `SELECT group_row.id, group_row.group_number, group_row.name,
              branch.name AS branch_name, group_row.meeting_day,
              group_row.formed_on, group_row.status,
              group_row.center, group_row.meeting_time, group_row.meeting_place,
              group_row.treasurer_member_id, group_row.assigned_agent_id,
              group_row.assigned_agent_name,
              member.id AS member_id, member.name AS member_name,
              member.created_at AS member_created_at,
              kyc.kyc_status, group_member.is_leader, group_member.is_treasurer
       FROM loan_groups group_row
       JOIN branches branch ON branch.id = group_row.branch_id
       LEFT JOIN loan_group_members group_member ON group_member.group_id = group_row.id
       LEFT JOIN users member ON member.id = group_member.member_id
       LEFT JOIN member_kyc kyc ON kyc.user_id = member.id
       WHERE group_row.status <> 'Inactive'
       ORDER BY group_row.created_at DESC, member.name`,
    );
    const groups = new Map<string, LoanGroupView>();
    for (const row of result.rows) {
      let group = groups.get(row.id);
      if (!group) {
        group = {
          id: row.id,
          number: row.group_number,
          name: row.name,
          branch: row.branch_name,
          meetingDay: row.meeting_day,
          formedOn: String(row.formed_on).slice(0, 10),
          status: row.status,
          center: row.center ?? undefined,
          meetingTime: row.meeting_time ?? undefined,
          meetingPlace: row.meeting_place ?? undefined,
          treasurerId: row.treasurer_member_id ?? undefined,
          assignedAgentId: row.assigned_agent_id ?? undefined,
          assignedAgentName: row.assigned_agent_name ?? undefined,
          members: [],
        };
        groups.set(row.id, group);
      }
      if (row.member_id) {
        group.members.push({
          id: row.member_id,
          name: row.member_name,
          memberSince: row.member_created_at.toISOString().slice(0, 10),
          savingsBalance: null,
          kycStatus: row.kyc_status?.toLowerCase() === "verified" ? "Verified" : "Pending",
          isLeader: row.is_leader,
          isTreasurer: row.is_treasurer,
        });
      }
      if (row.is_leader) group.leaderId = row.member_id;
    }
    return [...groups.values()];
  }

  static async getGroup(id: string): Promise<LoanGroupView | null> {
    return (await GroupLoanRepository.listGroups()).find((group) =>
      group.id === id || group.number === id
    ) ?? null;
  }

  static async getAccount(accountNumber: string): Promise<{
    account: Record<string, unknown>;
  } | null> {
    const accountResult = await pool.query<{
      id: string;
      account_number: string;
      principal: string | number;
      payable: string | number;
      loan_date: string | Date;
      group_id: string;
      group_name: string;
      branch_name: string;
      frequency: string;
      account_data: Record<string, unknown>;
    }>(
      `SELECT account.id, account.account_number, account.principal,
              account.payable, account.loan_date, account.account_data,
              group_row.group_number AS group_id, group_row.name AS group_name,
              branch.name AS branch_name,
              COALESCE(account.account_data->>'frequency', 'Monthly') AS frequency
       FROM group_loan_accounts account
       JOIN group_loan_applications application ON application.id = account.application_id
       JOIN loan_groups group_row ON group_row.id = application.group_id
       JOIN branches branch ON branch.id = group_row.branch_id
       WHERE account.account_number = $1`,
      [accountNumber],
    );
    const row = accountResult.rows[0];
    if (!row) return null;

    const [scheduleResult, transactionResult, allocationResult] = await Promise.all([
      pool.query<{
        installment_number: number;
        due_date: string | Date;
        amount: string | number;
        paid_amount: string | number;
        principal_amount: string | number;
        interest_amount: string | number;
        principal_paid: string | number;
        interest_paid: string | number;
        status: "Pending" | "Partial" | "Paid";
      }>(
        `SELECT installment_number, due_date, amount, paid_amount,
                principal_amount, interest_amount, principal_paid, interest_paid, status
         FROM group_loan_installments
         WHERE account_id = $1
         ORDER BY installment_number`,
        [row.id],
      ),
      pool.query<{
        id: string;
        created_at: Date;
        amount: string | number;
        payment_method: string;
        reference: string | null;
        received_by_name: string;
        principal_allocated: string | number | null;
        interest_allocated: string | number | null;
      }>(
        `SELECT repayment.id, repayment.created_at, repayment.amount,
                repayment.payment_method, repayment.reference, repayment.received_by_name,
                CASE WHEN COALESCE(SUM(allocation.amount), 0) > 0
                       AND SUM(allocation.principal_amount + allocation.interest_amount)
                         = SUM(allocation.amount)
                     THEN SUM(allocation.principal_amount) END AS principal_allocated,
                CASE WHEN COALESCE(SUM(allocation.amount), 0) > 0
                       AND SUM(allocation.principal_amount + allocation.interest_amount)
                         = SUM(allocation.amount)
                     THEN SUM(allocation.interest_amount) END AS interest_allocated
         FROM group_loan_repayments repayment
         LEFT JOIN group_loan_repayment_allocations allocation
           ON allocation.repayment_id = repayment.id
         WHERE repayment.account_id = $1
         GROUP BY repayment.id
         ORDER BY repayment.created_at DESC, repayment.id DESC`,
        [row.id],
      ),
      pool.query<{
        member_id: string;
        principal: string | number;
        processing_fee: string | number;
        insurance_charge: string | number;
        net_disbursement: string | number;
        member_name: string;
        member_number: string;
      }>(
        `SELECT allocation.member_id, allocation.principal, allocation.processing_fee,
              allocation.insurance_charge, allocation.net_disbursement,
              member.name AS member_name, member.member_number
         FROM group_loan_member_allocations allocation
         JOIN users member ON member.id = allocation.member_id
         WHERE allocation.account_id = $1
         ORDER BY member.name`,
        [row.id],
      ),
    ]);
    const accountData = asRecord(row.account_data);
    const gracePeriodDays = readNumber(accountData, "gracePeriodDays");
    const today = currentBusinessDate();
    const schedule = scheduleResult.rows.map((item) => ({
      installmentNumber: item.installment_number,
      dueDate: String(item.due_date).slice(0, 10),
      amount: money(item.amount),
      paidAmount: money(item.paid_amount),
      principalAmount: money(item.principal_amount),
      interestAmount: money(item.interest_amount),
      principalPaid: money(item.principal_paid),
      interestPaid: money(item.interest_paid),
      status: item.status,
    }));
    const paid = schedule.reduce((sum, item) => sum + item.paidAmount, 0);
    const outstanding = schedule.reduce(
      (sum, item) => sum + Math.max(0, item.amount - item.paidAmount),
      0,
    );
    const next = schedule.find((item) => item.status !== "Paid");
    const daysPastDue = next?.dueDate ? Math.max(0, daysBetween(next.dueDate, today)) : 0;
    const daysOverdue = daysPastDue > gracePeriodDays ? daysPastDue : 0;
    const status = outstanding <= 0
      ? "Closed"
      : daysOverdue > 0
        ? "Overdue"
        : "Active";
    return {
      account: {
        id: row.account_number,
        groupId: row.group_id,
        groupName: row.group_name,
        branch: row.branch_name,
        principal: money(row.principal),
        outstanding,
        payment: money(paid),
        instalment: next ? next.amount - next.paidAmount : 0,
        frequency: ["Weekly", "Fortnightly", "Monthly"].includes(row.frequency)
          ? row.frequency
          : "Monthly",
        nextDue: next?.dueDate ?? "—",
        daysOverdue,
        status,
        schedule,
        memberAllocations: allocationResult.rows.map((allocation) => ({
          memberId: allocation.member_id,
          memberName: allocation.member_name,
          memberNumber: allocation.member_number,
          principal: money(allocation.principal),
          processingFee: money(allocation.processing_fee),
          insuranceCharge: money(allocation.insurance_charge),
          netDisbursement: money(allocation.net_disbursement),
        })),
        transactions: transactionResult.rows.map((item) => ({
          id: item.id,
          date: item.created_at.toISOString(),
          amount: money(item.amount),
          paymentMethod: item.payment_method,
          reference: item.reference,
          receivedBy: item.received_by_name,
          principalAllocated: item.principal_allocated === null
            ? null
            : money(item.principal_allocated),
          interestAllocated: item.interest_allocated === null
            ? null
            : money(item.interest_allocated),
        })),
      },
    };
  }

  static async recordRepayment(
    accountNumber: string,
    input: {
      amount: number;
      paymentMethod: "Cash" | "Bank transfer" | "UPI" | "Cheque";
      reference?: string;
      notes?: string;
      idempotencyKey: string;
    },
    actorId: string,
  ): Promise<Record<string, unknown>> {
    const cents = Math.round((input.amount + Number.EPSILON) * 100);
    if (!Number.isFinite(input.amount) || cents <= 0
      || Math.abs(input.amount - cents / 100) > 1e-8) {
      throw new GroupLoanError("Enter a valid repayment amount.", 400);
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotencyKey)) {
      throw new GroupLoanError("A valid repayment idempotency key is required.", 400);
    }
    const client = await pool.connect();
    let released = false;
    const releaseClient = () => {
      if (released) return;
      client.release();
      released = true;
    };
    try {
      await client.query("BEGIN");
      const account = await client.query<{ id: string }>(
        "SELECT id FROM group_loan_accounts WHERE account_number = $1 FOR UPDATE",
        [accountNumber],
      );
      const accountId = account.rows[0]?.id;
      if (!accountId) throw new GroupLoanError("Group loan account not found.", 404);
      const previousPayment = await client.query<{
        account_id: string;
        amount: string | number;
        payment_method: string;
        reference: string | null;
        notes: string | null;
      }>(
        `SELECT account_id, amount, payment_method, reference, notes
         FROM group_loan_repayments
         WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      const previous = previousPayment.rows[0];
      const samePayment = (payment: typeof previous) => payment !== undefined
        && payment.account_id === accountId
        && Math.round(Number(payment.amount) * 100) === cents
        && payment.payment_method === input.paymentMethod
        && payment.reference === (input.reference?.trim() || null)
        && payment.notes === (input.notes?.trim() || null);
      if (previous) {
        if (!samePayment(previous)) {
          throw new GroupLoanError("The idempotency key was already used for another repayment.", 409);
        }
        await client.query("COMMIT");
        releaseClient();
        return (await GroupLoanRepository.getAccount(accountNumber))?.account ?? {};
      }
      const installments = await client.query<{
        id: string;
        installment_number: number;
        amount: string | number;
        paid_amount: string | number;
        principal_amount: string | number;
        interest_amount: string | number;
        principal_paid: string | number;
        interest_paid: string | number;
        status: "Pending" | "Partial" | "Paid";
      }>(
        `SELECT id, installment_number, amount, paid_amount,
                principal_amount, interest_amount, principal_paid, interest_paid, status
         FROM group_loan_installments
         WHERE account_id = $1
         ORDER BY installment_number
         FOR UPDATE`,
        [accountId],
      );
      const allocations = allocateGroupRepayment(installments.rows, cents);
      const reviewer = await client.query<{ name: string }>(
        "SELECT name FROM users WHERE id = $1",
        [actorId],
      );
      const reviewerName = reviewer.rows[0]?.name;
      if (!reviewerName) throw new GroupLoanError("Authenticated staff user not found.", 404);
      const repayment = await client.query<{ id: string }>(
        `INSERT INTO group_loan_repayments
           (account_id, amount, payment_method, reference, notes, received_by,
            received_by_name, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [
          accountId,
          (cents / 100).toFixed(2),
          input.paymentMethod,
          input.reference?.trim() || null,
          input.notes?.trim() || null,
          actorId,
          reviewerName,
          input.idempotencyKey,
        ],
      );
      if (!repayment.rows[0]) {
        const concurrentPayment = await client.query<{
          account_id: string;
          amount: string | number;
          payment_method: string;
          reference: string | null;
          notes: string | null;
        }>(
          `SELECT account_id, amount, payment_method, reference, notes
           FROM group_loan_repayments
           WHERE idempotency_key = $1`,
          [input.idempotencyKey],
        );
        if (!samePayment(concurrentPayment.rows[0])) {
          throw new GroupLoanError("The idempotency key was already used for another repayment.", 409);
        }
        await client.query("COMMIT");
        releaseClient();
        return (await GroupLoanRepository.getAccount(accountNumber))?.account ?? {};
      }
      for (const allocation of allocations) {
        const installment = installments.rows.find(
          (item) => item.installment_number === allocation.installmentNumber,
        );
        if (!installment) throw new Error("Repayment allocation references a missing installment.");
        const alreadyPaidCents = Math.round(Number(installment.paid_amount) * 100);
        const allocatedCents = allocation.paidAmountCents - alreadyPaidCents;
        const { principalPaidCents, interestPaidCents } = splitGroupRepayment(
          installment,
          allocatedCents,
        );
        const nextStatus = allocation.paidAmountCents
          === Math.round(Number(installment.amount) * 100)
          ? "Paid"
          : "Partial";
        await client.query(
          `UPDATE group_loan_installments
           SET paid_amount = $3, principal_paid = principal_paid + $4,
               interest_paid = interest_paid + $5, status = $6
           WHERE account_id = $1 AND installment_number = $2`,
          [
            accountId,
            allocation.installmentNumber,
            (allocation.paidAmountCents / 100).toFixed(2),
            (principalPaidCents / 100).toFixed(2),
            (interestPaidCents / 100).toFixed(2),
            nextStatus,
          ],
        );
        await client.query(
          `INSERT INTO group_loan_repayment_allocations
             (repayment_id, installment_id, principal_amount, interest_amount, amount)
           VALUES ($1,$2,$3,$4,$5)`,
          [
            repayment.rows[0].id,
            installment.id,
            (principalPaidCents / 100).toFixed(2),
            (interestPaidCents / 100).toFixed(2),
            (allocatedCents / 100).toFixed(2),
          ],
        );
      }
      await client.query("COMMIT");
      releaseClient();
      return (await GroupLoanRepository.getAccount(accountNumber))?.account ?? {};
    } catch (error) {
      if (!released) await client.query("ROLLBACK");
      throw error;
    } finally {
      releaseClient();
    }
  }

  static async listAccounts(overdueOnly = false): Promise<GroupLoanAccountView[]> {
    const result = await pool.query<{
      id: string;
      account_number: string;
      group_id: string;
      group_name: string;
      branch_name: string;
      principal: string | number;
      payable: string | number;
      outstanding: string | number;
      next_due_date: string | Date | null;
      next_instalment: string | number;
      days_past_due: number;
      frequency: string;
    }>(
      `WITH installment_totals AS (
         SELECT installment.account_id,
                SUM(installment.amount - installment.paid_amount)::numeric AS outstanding,
                MIN(installment.due_date) FILTER (
                  WHERE installment.paid_amount < installment.amount
                ) AS next_due_date,
                MIN(installment.amount - installment.paid_amount) FILTER (
                  WHERE installment.paid_amount < installment.amount
                ) AS next_instalment,
                GREATEST(
                  (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date
                    - MIN(installment.due_date) FILTER (
                      WHERE installment.due_date
                          + COALESCE(NULLIF(account.account_data->>'gracePeriodDays', '')::int, 0)
                          < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date
                        AND installment.paid_amount < installment.amount
                    ),
                  0
                )::int AS days_past_due
         FROM group_loan_installments installment
         JOIN group_loan_accounts account ON account.id = installment.account_id
         GROUP BY installment.account_id, account.account_data
       )
       SELECT account.id, account.account_number, group_row.group_number AS group_id,
              group_row.name AS group_name, branch.name AS branch_name,
              account.principal, account.payable,
              COALESCE(installments.outstanding, 0) AS outstanding,
              installments.next_due_date, installments.next_instalment,
              COALESCE(installments.days_past_due, 0) AS days_past_due,
              COALESCE(account.account_data->>'frequency', 'Monthly') AS frequency
       FROM group_loan_accounts account
       JOIN group_loan_applications application ON application.id = account.application_id
       JOIN loan_groups group_row ON group_row.id = application.group_id
       JOIN branches branch ON branch.id = group_row.branch_id
       LEFT JOIN installment_totals installments ON installments.account_id = account.id
       WHERE NOT $1::boolean OR (
         COALESCE(installments.outstanding, 0) > 0
         AND COALESCE(installments.days_past_due, 0) > 0
       )
       ORDER BY account.created_at DESC`,
      [overdueOnly],
    );
    return result.rows
      .map((row) => {
        const outstanding = money(row.outstanding);
        const status: "Active" | "Overdue" | "Closed" = outstanding <= 0
          ? "Closed"
          : row.days_past_due > 0
            ? "Overdue"
            : "Active";
        const frequency = ["Weekly", "Fortnightly", "Monthly"].includes(row.frequency)
          ? row.frequency as "Weekly" | "Fortnightly" | "Monthly"
          : "Monthly";
        return {
          id: row.account_number,
          groupId: row.group_id,
          groupName: row.group_name,
          branch: row.branch_name,
          principal: money(row.principal),
          outstanding,
          instalment: money(row.next_instalment),
          frequency,
          nextDue: row.next_due_date ? String(row.next_due_date).slice(0, 10) : "—",
          daysOverdue: row.days_past_due,
          status,
        };
      });
  }
}
