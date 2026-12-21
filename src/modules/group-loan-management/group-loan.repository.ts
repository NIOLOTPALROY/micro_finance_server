import { pool } from "../../shared/database/pool";
import { allocateInstallmentPayment } from "../personal-loan-management/personal-loan-account.repository";

export interface LoanGroupMemberView {
  id: string;
  name: string;
  memberSince: string;
  savingsBalance: number;
  kycStatus: "Verified" | "Pending";
  isLeader: boolean;
}

export interface LoanGroupView {
  id: string;
  number: string;
  name: string;
  branch: string;
  meetingDay: string;
  formedOn: string;
  status: "Eligible" | "Review required" | "Inactive";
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

export class GroupLoanError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "GroupLoanError";
  }
}

function money(value: string | number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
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
    if (input.requestedAmount < 1000) {
      throw new GroupLoanError("Group loan amount must be at least ₹1,000.", 400);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const group = await client.query<{
        id: string;
        name: string;
        status: string;
      }>(
        "SELECT id, name, status FROM loan_groups WHERE id = $1 OR group_number = $1",
        [input.groupId],
      );
      if (!group.rows[0]) throw new GroupLoanError("Group not found.", 404);
      if (group.rows[0].status !== "Eligible") {
        throw new GroupLoanError("This group needs eligibility review.", 409);
      }

      const leader = input.leaderMemberId
        ? await client.query<{ member_id: string }>(
            "SELECT member_id FROM loan_group_members WHERE group_id = $1 AND member_id = $2",
            [group.rows[0].id, input.leaderMemberId],
          )
        : await client.query<{ member_id: string }>(
            "SELECT member_id FROM loan_group_members WHERE group_id = $1 AND is_leader = TRUE LIMIT 1",
            [group.rows[0].id],
          );
      if (!leader.rows[0]) throw new GroupLoanError("Choose a valid group leader.", 400);

      const count = await client.query<{ count: string }>(
        "SELECT COUNT(*)::text AS count FROM group_loan_applications",
      );
      const applicationNumber = `GLA-${new Date().getFullYear()}-${String(
        Number(count.rows[0]?.count ?? 0) + 1,
      ).padStart(6, "0")}`;
      const created = await client.query(
        `INSERT INTO group_loan_applications
           (application_number, group_id, leader_member_id, status,
            requested_amount, purpose, application_date, assigned_employee,
            application_data, submitted_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, application_number, group_id, status,
                   requested_amount, purpose, application_date,
                   assigned_employee, application_data, submitted_at,
                   verification_status, verification_officer,
                   verification_result, current_approval_level,
                   assigned_approver, application_decision,
                   application_decision_by_name, application_decision_at,
                   application_decision_note, created_at`,
        [
          applicationNumber,
          group.rows[0].id,
          leader.rows[0].member_id,
          input.status,
          input.requestedAmount,
          input.purpose,
          input.applicationDate,
          input.assignedEmployee,
          JSON.stringify(input.applicationData),
          input.status === "Pending Verification" ? new Date() : null,
          input.actorId,
        ],
      );
      await client.query("COMMIT");
      const row = created.rows[0] as Record<string, unknown>;
      return {
        id: row.application_number,
        applicationNumber: row.application_number,
        loanType: "Group",
        applicantName: group.rows[0].name,
        memberId: input.groupId,
        mobileNumber: "",
        branch: "",
        requestedAmount: money(row.requested_amount as string),
        purpose: row.purpose,
        applicationDate: String(row.application_date).slice(0, 10),
        assignedEmployee: row.assigned_employee,
        status: row.status,
        submittedAt: row.submitted_at,
        verificationStatus: row.verification_status,
        verificationOfficer: row.verification_officer,
        verificationResult: row.verification_result,
        currentApprovalLevel: row.current_approval_level,
        assignedApprover: row.assigned_approver,
        applicationDecision: row.application_decision ?? null,
        applicationDecisionByName: row.application_decision_by_name ?? null,
        applicationDecisionAt: row.application_decision_at ?? null,
        applicationDecisionNote: row.application_decision_note ?? null,
        internalNotes: [],
        activity: [],
        ...(row.application_data as object),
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
              application.submitted_at, application.verification_status,
              application.verification_officer, application.verification_result,
              application.current_approval_level, application.assigned_approver,
              application.application_decision,
              application.application_decision_by_name,
              application.application_decision_at,
              application.application_decision_note,
              application.application_data, group_row.name AS group_name,
              group_row.group_number
       FROM group_loan_applications application
       JOIN loan_groups group_row ON group_row.id = application.group_id
       ORDER BY application.created_at DESC`,
    );
    return result.rows.map((row: any) => ({
      id: row.application_number,
      loanType: "Group",
      applicantName: row.group_name,
      memberId: row.group_number,
      requestedAmount: money(row.requested_amount),
      applicationDate: String(row.application_date).slice(0, 10),
      status: row.status,
      submittedAt: row.submitted_at,
      verificationStatus: row.verification_status,
      verificationOfficer: row.verification_officer,
      verificationResult: row.verification_result,
      currentApprovalLevel: row.current_approval_level,
      assignedApprover: row.assigned_approver,
      applicationDecision: row.application_decision ?? null,
      applicationDecisionByName: row.application_decision_by_name ?? null,
      applicationDecisionAt: row.application_decision_at ?? null,
      applicationDecisionNote: row.application_decision_note ?? null,
      internalNotes: [],
      activity: [],
      ...(row.application_data as object),
    }));
  }

  static async getApplication(id: string): Promise<Record<string, unknown> | null> {
    const result = await pool.query(
      `SELECT application.application_number, application.status,
              application.requested_amount, application.application_date,
              application.submitted_at, application.verification_status,
              application.verification_officer, application.verification_result,
              application.current_approval_level, application.assigned_approver,
              application.application_decision,
              application.application_decision_by_name,
              application.application_decision_at,
              application.application_decision_note,
              application.application_data, group_row.name AS group_name,
              group_row.group_number
       FROM group_loan_applications application
       JOIN loan_groups group_row ON group_row.id = application.group_id
       WHERE application.application_number = $1`,
      [id],
    );
    const row = result.rows[0] as any;
    if (!row) return null;
    return {
      id: row.application_number,
      loanType: "Group",
      applicantName: row.group_name,
      memberId: row.group_number,
      requestedAmount: money(row.requested_amount),
      applicationDate: String(row.application_date).slice(0, 10),
      status: row.status,
      submittedAt: row.submitted_at,
      verificationStatus: row.verification_status,
      verificationOfficer: row.verification_officer,
      verificationResult: row.verification_result,
      currentApprovalLevel: row.current_approval_level,
      assignedApprover: row.assigned_approver,
      applicationDecision: row.application_decision ?? null,
      applicationDecisionByName: row.application_decision_by_name ?? null,
      applicationDecisionAt: row.application_decision_at ?? null,
      applicationDecisionNote: row.application_decision_note ?? null,
      internalNotes: [],
      activity: [],
      ...(row.application_data as object),
    };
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
          savingsBalance: 0,
          kycStatus: member.kyc_status?.toLowerCase() === "verified" ? "Verified" : "Pending",
          isLeader: member.id === leaderId,
        })),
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
      member_id: string;
      member_name: string;
      member_created_at: Date;
      kyc_status: string | null;
      is_leader: boolean;
    }>(
      `SELECT group_row.id, group_row.group_number, group_row.name,
              branch.name AS branch_name, group_row.meeting_day,
              group_row.formed_on, group_row.status,
              member.id AS member_id, member.name AS member_name,
              member.created_at AS member_created_at,
              kyc.kyc_status, group_member.is_leader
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
          members: [],
        };
        groups.set(row.id, group);
      }
      if (row.member_id) {
        group.members.push({
          id: row.member_id,
          name: row.member_name,
          memberSince: row.member_created_at.toISOString().slice(0, 10),
          savingsBalance: 0,
          kycStatus: row.kyc_status?.toLowerCase() === "verified" ? "Verified" : "Pending",
          isLeader: row.is_leader,
        });
      }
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
    }>(
      `SELECT account.id, account.account_number, account.principal,
              account.payable, account.loan_date,
              group_row.id AS group_id, group_row.name AS group_name,
              branch.name AS branch_name,
              COALESCE(application.application_data->>'frequency', 'Monthly') AS frequency
       FROM group_loan_accounts account
       JOIN group_loan_applications application ON application.id = account.application_id
       JOIN loan_groups group_row ON group_row.id = application.group_id
       JOIN branches branch ON branch.id = group_row.branch_id
       WHERE account.account_number = $1`,
      [accountNumber],
    );
    const row = accountResult.rows[0];
    if (!row) return null;

    const [scheduleResult, transactionResult] = await Promise.all([
      pool.query<{
        installment_number: number;
        due_date: string | Date;
        amount: string | number;
        paid_amount: string | number;
        status: "Pending" | "Partial" | "Paid";
      }>(
        `SELECT installment_number, due_date, amount, paid_amount, status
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
      }>(
        `SELECT id, created_at, amount, payment_method, reference, received_by_name
         FROM group_loan_repayments
         WHERE account_id = $1
         ORDER BY created_at DESC, id DESC`,
        [row.id],
      ),
    ]);
    const schedule = scheduleResult.rows.map((item) => ({
      installmentNumber: item.installment_number,
      dueDate: String(item.due_date).slice(0, 10),
      amount: money(item.amount),
      paidAmount: money(item.paid_amount),
      status: item.status,
    }));
    const paid = schedule.reduce((sum, item) => sum + item.paidAmount, 0);
    const outstanding = schedule.reduce(
      (sum, item) => sum + Math.max(0, item.amount - item.paidAmount),
      0,
    );
    const next = schedule.find((item) => item.status !== "Paid");
    const status = outstanding <= 0
      ? "Closed"
      : next?.dueDate && next.dueDate < new Date().toISOString().slice(0, 10)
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
        daysOverdue: next?.dueDate
          ? Math.max(
              0,
              Math.floor(
                (Date.now() - new Date(`${next.dueDate}T00:00:00`).getTime())
                  / 86_400_000,
              ),
            )
          : 0,
        status,
        schedule,
        transactions: transactionResult.rows.map((item) => ({
          id: item.id,
          date: item.created_at.toISOString(),
          amount: money(item.amount),
          paymentMethod: item.payment_method,
          reference: item.reference,
          receivedBy: item.received_by_name,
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
    },
    actorId: string,
  ): Promise<Record<string, unknown>> {
    const cents = Math.round((input.amount + Number.EPSILON) * 100);
    if (!Number.isFinite(input.amount) || cents <= 0) {
      throw new GroupLoanError("Enter a valid repayment amount.", 400);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const account = await client.query<{ id: string }>(
        "SELECT id FROM group_loan_accounts WHERE account_number = $1 FOR UPDATE",
        [accountNumber],
      );
      if (!account.rows[0]) throw new GroupLoanError("Group loan account not found.", 404);
      const installments = await client.query<{
        installment_number: number;
        amount: string | number;
        paid_amount: string | number;
        status: "Pending" | "Partial" | "Paid";
      }>(
        `SELECT installment_number, amount, paid_amount, status
         FROM group_loan_installments
         WHERE account_id = $1
         ORDER BY installment_number
         FOR UPDATE`,
        [account.rows[0].id],
      );
      const allocations = allocateInstallmentPayment(
        installments.rows,
        cents,
      );
      const reviewer = await client.query<{ name: string }>(
        "SELECT name FROM users WHERE id = $1",
        [actorId],
      );
      const reviewerName = reviewer.rows[0]?.name;
      if (!reviewerName) throw new GroupLoanError("Authenticated staff user not found.", 404);
      await client.query(
        `INSERT INTO group_loan_repayments
           (account_id, amount, payment_method, reference, notes, received_by, received_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          account.rows[0].id,
          (cents / 100).toFixed(2),
          input.paymentMethod,
          input.reference?.trim() || null,
          input.notes?.trim() || null,
          actorId,
          reviewerName,
        ],
      );
      for (const allocation of allocations) {
        await client.query(
          `UPDATE group_loan_installments
           SET paid_amount = $3, status = $4
           WHERE account_id = $1 AND installment_number = $2`,
          [
            account.rows[0].id,
            allocation.installmentNumber,
            (allocation.paidAmountCents / 100).toFixed(2),
            allocation.status,
          ],
        );
      }
      await client.query("COMMIT");
      return (await GroupLoanRepository.getAccount(accountNumber))?.account ?? {};
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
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
      paid: string | number;
      outstanding: string | number;
      next_due_date: string | Date | null;
      next_instalment: string | number;
      days_past_due: number;
      frequency: string;
    }>(
      `SELECT account.id, account.account_number, group_row.id AS group_id,
              group_row.name AS group_name, branch.name AS branch_name,
              account.principal, account.payable,
              COALESCE((SELECT SUM(repayment.amount)
                        FROM group_loan_repayments repayment
                        WHERE repayment.account_id = account.id), 0) AS paid,
              COALESCE((SELECT SUM(installment.amount - installment.paid_amount)
                        FROM group_loan_installments installment
                        WHERE installment.account_id = account.id), 0) AS outstanding,
              (SELECT MIN(installment.due_date)
               FROM group_loan_installments installment
               WHERE installment.account_id = account.id
                 AND installment.paid_amount < installment.amount) AS next_due_date,
              (SELECT MIN(installment.amount - installment.paid_amount)
               FROM group_loan_installments installment
               WHERE installment.account_id = account.id
                 AND installment.paid_amount < installment.amount) AS next_instalment,
              COALESCE((SELECT GREATEST(
                 (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date
                 - MIN(installment.due_date), 0)
               FROM group_loan_installments installment
               WHERE installment.account_id = account.id
                 AND installment.due_date <
                   (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date
                 AND installment.paid_amount < installment.amount), 0) AS days_past_due,
              COALESCE(application.application_data->>'frequency', 'Monthly') AS frequency
       FROM group_loan_accounts account
       JOIN group_loan_applications application ON application.id = account.application_id
       JOIN loan_groups group_row ON group_row.id = application.group_id
       JOIN branches branch ON branch.id = group_row.branch_id
       ORDER BY account.created_at DESC`,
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
      })
      .filter((loan) => !overdueOnly || loan.status === "Overdue");
  }
}
