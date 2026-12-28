import type { QueryResultRow } from "pg";
import { pool } from "../../shared/database/pool";
import type { ReportQuery, ReportResponse } from "./reports.types";

interface ReportSpec {
  sql: string;
  dateExpression?: string;
  employeeField?: string;
  filters?: Array<"branchId" | "employeeId" | "loanType">;
  sortFields: string[];
  defaultSort: string;
  summary: Record<string, string>;
}

const loanJoins = `
  FROM personal_loan_accounts pla
  JOIN personal_loan_applications pa ON pa.id = pla.application_id
  LEFT JOIN branches b ON lower(b.name) = lower(pa.branch_name)
  LEFT JOIN employee_profiles ep
    ON lower(concat_ws(' ', ep.first_name, ep.last_name)) = lower(pa.assigned_employee)
  LEFT JOIN users assigned_user ON assigned_user.id = ep.employee_id`;

const accountAmounts = `
  CASE WHEN COUNT(DISTINCT pi.id) > 0
       THEN GREATEST(COALESCE(SUM(pi.amount - pi.paid_amount), 0), 0)
       ELSE GREATEST(pla.payable - COALESCE((
         SELECT SUM(repayment.amount)
         FROM personal_loan_repayments repayment
         WHERE repayment.account_id = pla.id
       ), 0), 0)
  END`;

const specs: Record<string, ReportSpec> = {
  "loan-disbursement": {
    sql: `SELECT * FROM (
            SELECT pla.id::text AS "id", pla.loan_date::text AS "disbursementDate",
                   pla.account_number AS "loanId", pa.applicant_name AS "borrowerName",
                   'Personal'::text AS "loanType", COALESCE(b.id::text, '') AS "branchId",
                   pa.branch_name AS "branchName",
                   COALESCE(assigned_user.id::text, '') AS "employeeId",
                   pa.assigned_employee AS "employeeName", pla.amount::numeric AS "amount"
            ${loanJoins}
            UNION ALL
            SELECT account.id::text AS "id", account.loan_date::text AS "disbursementDate",
                   account.account_number AS "loanId", group_row.name AS "borrowerName",
                   'Group'::text AS "loanType", group_row.branch_id::text AS "branchId",
                   branch.name AS "branchName",
                   COALESCE(group_row.assigned_agent_id::text, '') AS "employeeId",
                   COALESCE(group_row.assigned_agent_name, 'Unassigned') AS "employeeName",
                   account.principal::numeric AS "amount"
            FROM group_loan_accounts account
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
          ) loan_disbursements`,
    dateExpression: `r."disbursementDate"::date`,
    filters: ["branchId", "employeeId", "loanType"],
    sortFields: ["disbursementDate", "loanId", "borrowerName", "amount", "branchName", "employeeName"],
    defaultSort: "disbursementDate",
    summary: {
      totalDisbursed: "COALESCE(SUM(r.amount), 0)::numeric",
      loanCount: "COUNT(*)::int",
      personalCount: "COUNT(*) FILTER (WHERE r.\"loanType\" = 'Personal')::int",
      groupCount: "COUNT(*) FILTER (WHERE r.\"loanType\" = 'Group')::int",
    },
  },
  "active-closed-loans": {
    sql: `SELECT * FROM (
            SELECT pla.id::text AS "id", pla.account_number AS "loanId",
                   pa.applicant_name AS "borrowerName", 'Personal'::text AS "loanType",
                   COALESCE(b.id::text, '') AS "branchId", pa.branch_name AS "branchName",
                   COALESCE(assigned_user.id::text, '') AS "employeeId",
                   pa.assigned_employee AS "employeeName", pla.loan_date::text AS "disbursementDate",
                   pla.amount::numeric AS "principalAmount",
                   ${accountAmounts}::numeric AS "outstandingAmount",
                   CASE WHEN ${accountAmounts} <= 0 THEN 'Closed' ELSE 'Active' END AS "status"
            ${loanJoins}
            LEFT JOIN personal_loan_installments pi ON pi.account_id = pla.id
            GROUP BY pla.id, pa.id, b.id, assigned_user.id
            UNION ALL
            SELECT account.id::text AS "id", account.account_number AS "loanId",
                   group_row.name AS "borrowerName", 'Group'::text AS "loanType",
                   group_row.branch_id::text AS "branchId", branch.name AS "branchName",
                   COALESCE(group_row.assigned_agent_id::text, '') AS "employeeId",
                   COALESCE(group_row.assigned_agent_name, 'Unassigned') AS "employeeName",
                   account.loan_date::text AS "disbursementDate",
                   account.principal::numeric AS "principalAmount",
                   CASE WHEN EXISTS (
                     SELECT 1 FROM group_loan_installments installment
                     WHERE installment.account_id = account.id
                   ) THEN GREATEST(COALESCE((
                     SELECT SUM(installment.amount - installment.paid_amount)
                     FROM group_loan_installments installment
                     WHERE installment.account_id = account.id
                   ), 0), 0)
                   ELSE GREATEST(account.payable - COALESCE((
                     SELECT SUM(repayment.amount)
                     FROM group_loan_repayments repayment
                     WHERE repayment.account_id = account.id
                   ), 0), 0) END::numeric AS "outstandingAmount",
                   CASE WHEN (
                     CASE WHEN EXISTS (
                       SELECT 1 FROM group_loan_installments installment
                       WHERE installment.account_id = account.id
                     ) THEN GREATEST(COALESCE((
                       SELECT SUM(installment.amount - installment.paid_amount)
                       FROM group_loan_installments installment
                       WHERE installment.account_id = account.id
                     ), 0), 0)
                     ELSE GREATEST(account.payable - COALESCE((
                       SELECT SUM(repayment.amount)
                       FROM group_loan_repayments repayment
                       WHERE repayment.account_id = account.id
                     ), 0), 0) END
                   ) <= 0 THEN 'Closed' ELSE 'Active' END AS "status"
            FROM group_loan_accounts account
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
          ) active_closed_loans`,
    dateExpression: `r."disbursementDate"::date`,
    filters: ["branchId", "employeeId", "loanType"],
    sortFields: ["loanId", "borrowerName", "disbursementDate", "principalAmount", "outstandingAmount", "status"],
    defaultSort: "disbursementDate",
    summary: {
      activeLoans: "COUNT(*) FILTER (WHERE r.status = 'Active')::int",
      closedLoans: "COUNT(*) FILTER (WHERE r.status = 'Closed')::int",
      totalOutstanding: "COALESCE(SUM(r.\"outstandingAmount\"), 0)::numeric",
    },
  },
  "loan-application-status": {
    sql: `SELECT * FROM (
            SELECT pa.id::text AS "id", pa.application_number AS "applicationId",
                   pa.applicant_name AS "applicantName", 'Personal'::text AS "loanType",
                   COALESCE(b.id::text, '') AS "branchId", pa.branch_name AS "branchName",
                   COALESCE(assigned_user.id::text, '') AS "assignedEmployeeId",
                   pa.assigned_employee AS "assignedEmployeeName",
                   pa.requested_amount::numeric AS "requestedAmount",
                   pa.application_date::text AS "applicationDate",
                   CASE WHEN pa.status IN ('Approved', 'Disbursed') THEN 'Approved'
                        WHEN pa.status = 'Rejected' THEN 'Rejected'
                        ELSE 'Pending' END AS "status"
            FROM personal_loan_applications pa
            LEFT JOIN branches b ON lower(b.name) = lower(pa.branch_name)
            LEFT JOIN employee_profiles ep
              ON lower(concat_ws(' ', ep.first_name, ep.last_name)) = lower(pa.assigned_employee)
            LEFT JOIN users assigned_user ON assigned_user.id = ep.employee_id
            UNION ALL
            SELECT application.id::text AS "id", application.application_number AS "applicationId",
                   group_row.name AS "applicantName", 'Group'::text AS "loanType",
                   group_row.branch_id::text AS "branchId", branch.name AS "branchName",
                   COALESCE(group_row.assigned_agent_id::text, '') AS "assignedEmployeeId",
                   COALESCE(group_row.assigned_agent_name, 'Unassigned') AS "assignedEmployeeName",
                   application.requested_amount::numeric AS "requestedAmount",
                   application.application_date::text AS "applicationDate",
                   CASE WHEN application.status IN ('Approved', 'Disbursed') THEN 'Approved'
                        WHEN application.status = 'Rejected' THEN 'Rejected'
                        ELSE 'Pending' END AS "status"
            FROM group_loan_applications application
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
          ) application_status`,
    dateExpression: `r."applicationDate"::date`,
    filters: ["branchId", "employeeId", "loanType"],
    employeeField: "assignedEmployeeId",
    sortFields: ["applicationId", "applicantName", "requestedAmount", "applicationDate", "status"],
    defaultSort: "applicationDate",
    summary: {
      totalApplications: "COUNT(*)::int",
      pending: "COUNT(*) FILTER (WHERE r.status = 'Pending')::int",
      approved: "COUNT(*) FILTER (WHERE r.status = 'Approved')::int",
      rejected: "COUNT(*) FILTER (WHERE r.status = 'Rejected')::int",
    },
  },
  "personal-group-summary": {
    sql: `SELECT * FROM (
            SELECT COALESCE(b.id::text, '') || '-personal' AS "id",
                   'Personal'::text AS "loanType", COALESCE(b.id::text, '') AS "branchId",
                   pa.branch_name AS "branchName", MAX(pa.application_date)::text AS "periodDate",
                   COUNT(DISTINCT pa.id)::int AS "applicationCount",
                   COUNT(DISTINCT pa.id) FILTER (
                     WHERE pa.status IN ('Approved', 'Disbursed')
                   )::int AS "approvedCount",
                   COALESCE(SUM(pla.amount), 0)::numeric AS "disbursedAmount",
                   COALESCE(SUM(CASE
                     WHEN pla.id IS NOT NULL THEN GREATEST(
                       pla.payable - COALESCE((
                         SELECT SUM(pr.amount) FROM personal_loan_repayments pr
                         WHERE pr.account_id = pla.id
                       ), 0), 0)
                     ELSE 0 END), 0)::numeric AS "outstandingAmount"
            FROM personal_loan_applications pa
            LEFT JOIN branches b ON lower(b.name) = lower(pa.branch_name)
            LEFT JOIN personal_loan_accounts pla ON pla.application_id = pa.id
            GROUP BY b.id, pa.branch_name
            UNION ALL
            SELECT group_row.branch_id::text || '-group' AS "id",
                   'Group'::text AS "loanType", group_row.branch_id::text AS "branchId",
                   branch.name AS "branchName", MAX(application.application_date)::text AS "periodDate",
                   COUNT(DISTINCT application.id)::int AS "applicationCount",
                   COUNT(DISTINCT application.id) FILTER (
                     WHERE application.status IN ('Approved', 'Disbursed')
                   )::int AS "approvedCount",
                   COALESCE(SUM(account.principal), 0)::numeric AS "disbursedAmount",
                   COALESCE(SUM(CASE
                     WHEN account.id IS NOT NULL THEN GREATEST(
                       account.payable - COALESCE((
                         SELECT SUM(repayment.amount) FROM group_loan_repayments repayment
                         WHERE repayment.account_id = account.id
                       ), 0), 0)
                     ELSE 0 END), 0)::numeric AS "outstandingAmount"
            FROM group_loan_applications application
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
            LEFT JOIN group_loan_accounts account ON account.application_id = application.id
            GROUP BY group_row.branch_id, branch.name
          ) personal_group_summary`,
    dateExpression: `r."periodDate"::date`,
    filters: ["branchId", "loanType"],
    sortFields: ["branchName", "loanType", "applicationCount", "approvedCount", "disbursedAmount", "outstandingAmount"],
    defaultSort: "branchName",
    summary: {
      totalApplications: "COALESCE(SUM(r.\"applicationCount\"), 0)::int",
      totalDisbursed: "COALESCE(SUM(r.\"disbursedAmount\"), 0)::numeric",
      totalOutstanding: "COALESCE(SUM(r.\"outstandingAmount\"), 0)::numeric",
    },
  },
  "outstanding-principal-interest": {
    sql: `SELECT * FROM (
            SELECT pla.id::text AS "id", pla.account_number AS "loanId",
                   pa.applicant_name AS "borrowerName", 'Personal'::text AS "loanType",
                   COALESCE(b.id::text, '') AS "branchId", pa.branch_name AS "branchName",
                   COALESCE(assigned_user.id::text, '') AS "employeeId",
                   pa.assigned_employee AS "employeeName", CURRENT_DATE::text AS "asOfDate",
                   'Not recorded'::text AS "principalOutstanding",
                   'Not recorded'::text AS "interestOutstanding",
                   ${accountAmounts}::numeric AS "totalOutstanding"
            ${loanJoins}
            LEFT JOIN personal_loan_installments pi ON pi.account_id = pla.id
            GROUP BY pla.id, pa.id, b.id, assigned_user.id
            UNION ALL
            SELECT account.id::text AS "id", account.account_number AS "loanId",
                   group_row.name AS "borrowerName", 'Group'::text AS "loanType",
                   group_row.branch_id::text AS "branchId", branch.name AS "branchName",
                   COALESCE(group_row.assigned_agent_id::text, '') AS "employeeId",
                   COALESCE(group_row.assigned_agent_name, 'Unassigned') AS "employeeName",
                   CURRENT_DATE::text AS "asOfDate",
                   GREATEST(COALESCE((
                     SELECT SUM(installment.principal_amount - installment.principal_paid)
                     FROM group_loan_installments installment
                     WHERE installment.account_id = account.id
                   ), 0), 0)::numeric AS "principalOutstanding",
                   GREATEST(COALESCE((
                     SELECT SUM(installment.interest_amount - installment.interest_paid)
                     FROM group_loan_installments installment
                     WHERE installment.account_id = account.id
                   ), 0), 0)::numeric AS "interestOutstanding",
                   GREATEST(COALESCE((
                     SELECT SUM(installment.amount - installment.paid_amount)
                     FROM group_loan_installments installment
                     WHERE installment.account_id = account.id
                   ), account.payable - COALESCE((
                     SELECT SUM(repayment.amount)
                     FROM group_loan_repayments repayment
                     WHERE repayment.account_id = account.id
                   ), 0)), 0)::numeric AS "totalOutstanding"
            FROM group_loan_accounts account
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
          ) outstanding_rows`,
    dateExpression: `r."asOfDate"::date`,
    filters: ["branchId", "employeeId", "loanType"],
    sortFields: ["loanId", "borrowerName", "totalOutstanding", "asOfDate"],
    defaultSort: "totalOutstanding",
    summary: {
      principalOutstanding: "'Not recorded'::text",
      interestOutstanding: "'Not recorded'::text",
      totalOutstanding: "COALESCE(SUM(r.\"totalOutstanding\"), 0)::numeric",
    },
  },
  "daily-collection": {
    sql: `SELECT * FROM (
            SELECT pr.id::text AS "id", (pr.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS "collectionDate",
                   COALESCE(NULLIF(pr.reference, ''), pr.id::text) AS "receiptId",
                   pr.received_by::text AS "collectorId", pr.received_by_name AS "collectorName",
                   COALESCE(b.id::text, '') AS "branchId", pa.branch_name AS "branchName",
                   pa.application_number AS "loanId", 'Personal'::text AS "loanType",
                   pr.amount::numeric AS "amountCollected"
            FROM personal_loan_repayments pr
            JOIN personal_loan_accounts pla ON pla.id = pr.account_id
            JOIN personal_loan_applications pa ON pa.id = pla.application_id
            LEFT JOIN (
              SELECT DISTINCT ON (lower(name)) id, name FROM branches ORDER BY lower(name), id
            ) b ON lower(b.name) = lower(pa.branch_name)
            UNION ALL
            SELECT repayment.id::text AS "id", (repayment.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS "collectionDate",
                   COALESCE(NULLIF(repayment.reference, ''), repayment.id::text) AS "receiptId",
                   repayment.received_by::text AS "collectorId", repayment.received_by_name AS "collectorName",
                   group_row.branch_id::text AS "branchId", branch.name AS "branchName",
                   account.account_number AS "loanId", 'Group'::text AS "loanType",
                   repayment.amount::numeric AS "amountCollected"
            FROM group_loan_repayments repayment
            JOIN group_loan_accounts account ON account.id = repayment.account_id
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
          ) daily_collections`,
    dateExpression: `r."collectionDate"::date`,
    filters: ["branchId", "employeeId", "loanType"],
    employeeField: "collectorId",
    sortFields: ["collectionDate", "receiptId", "collectorName", "loanId", "amountCollected"],
    defaultSort: "collectionDate",
    summary: {
      totalCollected: "COALESCE(SUM(r.\"amountCollected\"), 0)::numeric",
      collectionCount: "COUNT(*)::int",
      collectorCount: "COUNT(DISTINCT r.\"collectorId\")::int",
    },
  },
  "due-upcoming-emi": {
    sql: `SELECT * FROM (
            SELECT pi.id::text AS "id", pi.due_date::text AS "dueDate",
                   pla.account_number AS "loanId", pa.applicant_name AS "borrowerName",
                   'Personal'::text AS "loanType", COALESCE(b.id::text, '') AS "branchId",
                   pa.branch_name AS "branchName", COALESCE(assigned_user.id::text, '') AS "employeeId",
                   pa.assigned_employee AS "employeeName",
                   (pi.amount - pi.paid_amount)::numeric AS "emiAmount",
                   CASE WHEN pi.due_date <= CURRENT_DATE THEN 'Due' ELSE 'Upcoming' END AS "status"
            ${loanJoins}
            JOIN personal_loan_installments pi ON pi.account_id = pla.id
            WHERE pi.paid_amount < pi.amount
            UNION ALL
            SELECT installment.id::text AS "id", installment.due_date::text AS "dueDate",
                   account.account_number AS "loanId", group_row.name AS "borrowerName",
                   'Group'::text AS "loanType", group_row.branch_id::text AS "branchId",
                   branch.name AS "branchName",
                   COALESCE(group_row.assigned_agent_id::text, '') AS "employeeId",
                   COALESCE(group_row.assigned_agent_name, 'Unassigned') AS "employeeName",
                   (installment.amount - installment.paid_amount)::numeric AS "emiAmount",
                   CASE WHEN installment.due_date <= CURRENT_DATE THEN 'Due' ELSE 'Upcoming' END AS "status"
            FROM group_loan_installments installment
            JOIN group_loan_accounts account ON account.id = installment.account_id
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
            WHERE installment.paid_amount < installment.amount
          ) due_upcoming`,
    dateExpression: `r."dueDate"::date`,
    filters: ["branchId", "employeeId", "loanType"],
    sortFields: ["dueDate", "loanId", "borrowerName", "emiAmount", "status"],
    defaultSort: "dueDate",
    summary: {
      dueCount: "COUNT(*) FILTER (WHERE r.status = 'Due')::int",
      dueAmount: "COALESCE(SUM(r.\"emiAmount\") FILTER (WHERE r.status = 'Due'), 0)::numeric",
      upcomingCount: "COUNT(*) FILTER (WHERE r.status = 'Upcoming')::int",
      upcomingAmount: "COALESCE(SUM(r.\"emiAmount\") FILTER (WHERE r.status = 'Upcoming'), 0)::numeric",
    },
  },
  "overdue-defaulters": {
    sql: `SELECT * FROM (
            SELECT pla.id::text AS "id", pla.account_number AS "loanId",
                   pa.applicant_name AS "borrowerName", pa.mobile_number AS "mobileNumber",
                   'Personal'::text AS "loanType", COALESCE(b.id::text, '') AS "branchId",
                   pa.branch_name AS "branchName", COALESCE(assigned_user.id::text, '') AS "employeeId",
                   pa.assigned_employee AS "employeeName", CURRENT_DATE::text AS "asOfDate",
                   (CURRENT_DATE - MIN(pi.due_date))::int AS "daysOverdue",
                   COUNT(pi.id)::int AS "overdueInstallments",
                   COALESCE(SUM(pi.amount - pi.paid_amount), 0)::numeric AS "overdueAmount"
            ${loanJoins}
            JOIN personal_loan_installments pi ON pi.account_id = pla.id
            WHERE pi.due_date < CURRENT_DATE AND pi.paid_amount < pi.amount
            GROUP BY pla.id, pa.id, b.id, assigned_user.id
            UNION ALL
            SELECT account.id::text AS "id", account.account_number AS "loanId",
                   group_row.name AS "borrowerName", 'Not recorded'::text AS "mobileNumber",
                   'Group'::text AS "loanType", group_row.branch_id::text AS "branchId",
                   branch.name AS "branchName",
                   COALESCE(group_row.assigned_agent_id::text, '') AS "employeeId",
                   COALESCE(group_row.assigned_agent_name, 'Unassigned') AS "employeeName",
                   CURRENT_DATE::text AS "asOfDate",
                   (CURRENT_DATE - MIN(installment.due_date))::int AS "daysOverdue",
                   COUNT(installment.id)::int AS "overdueInstallments",
                   COALESCE(SUM(installment.amount - installment.paid_amount), 0)::numeric AS "overdueAmount"
            FROM group_loan_accounts account
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
            JOIN group_loan_installments installment ON installment.account_id = account.id
            WHERE installment.due_date < CURRENT_DATE AND installment.paid_amount < installment.amount
            GROUP BY account.id, account.account_number, group_row.name, group_row.branch_id,
                     branch.name, group_row.assigned_agent_id, group_row.assigned_agent_name
          ) overdue_rows`,
    filters: ["branchId", "employeeId", "loanType"],
    sortFields: ["loanId", "borrowerName", "daysOverdue", "overdueInstallments", "overdueAmount"],
    defaultSort: "daysOverdue",
    summary: {
      overdueAccounts: "COUNT(*)::int",
      overdueInstallments: "COALESCE(SUM(r.\"overdueInstallments\"), 0)::int",
      overdueAmount: "COALESCE(SUM(r.\"overdueAmount\"), 0)::numeric",
    },
  },
  "collection-efficiency": {
    sql: `WITH due AS (
            SELECT pla.id, b.id::text AS branch_id, pa.branch_name,
                   assigned_user.id::text AS employee_id, pa.assigned_employee,
                   SUM(pi.amount)::numeric AS amount_due
            FROM personal_loan_accounts pla
            JOIN personal_loan_applications pa ON pa.id = pla.application_id
            LEFT JOIN branches b ON lower(b.name) = lower(pa.branch_name)
            LEFT JOIN employee_profiles ep
              ON lower(concat_ws(' ', ep.first_name, ep.last_name)) = lower(pa.assigned_employee)
            LEFT JOIN users assigned_user ON assigned_user.id = ep.employee_id
            JOIN personal_loan_installments pi ON pi.account_id = pla.id
            WHERE pi.due_date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                  AND COALESCE($$to$$::date, 'infinity'::date)
            GROUP BY pla.id, b.id, pa.branch_name, assigned_user.id, pa.assigned_employee
            UNION ALL
            SELECT account.id, group_row.branch_id::text AS branch_id, branch.name AS branch_name,
                   COALESCE(group_row.assigned_agent_id::text, '') AS employee_id,
                   COALESCE(group_row.assigned_agent_name, 'Unassigned') AS assigned_employee,
                   SUM(installment.amount)::numeric AS amount_due
            FROM group_loan_accounts account
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
            JOIN group_loan_installments installment ON installment.account_id = account.id
            WHERE installment.due_date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                            AND COALESCE($$to$$::date, 'infinity'::date)
            GROUP BY account.id, group_row.branch_id, branch.name,
                     group_row.assigned_agent_id, group_row.assigned_agent_name
          ), collected AS (
            SELECT pla.id, SUM(pr.amount)::numeric AS amount_collected
            FROM personal_loan_accounts pla
            JOIN personal_loan_repayments pr ON pr.account_id = pla.id
            WHERE pr.created_at::date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                          AND COALESCE($$to$$::date, 'infinity'::date)
            GROUP BY pla.id
            UNION ALL
            SELECT account.id, SUM(repayment.amount)::numeric AS amount_collected
            FROM group_loan_accounts account
            JOIN group_loan_repayments repayment ON repayment.account_id = account.id
            WHERE repayment.created_at::date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                                AND COALESCE($$to$$::date, 'infinity'::date)
            GROUP BY account.id
          )
          SELECT COALESCE(due.branch_id, '') AS "branchId", due.branch_name AS "branchName",
                 COALESCE(due.employee_id, '') AS "employeeId",
                 due.assigned_employee AS "employeeName", CURRENT_DATE::text AS "periodDate",
                 SUM(due.amount_due)::numeric AS "amountDue",
                 SUM(COALESCE(collected.amount_collected, 0))::numeric AS "amountCollected",
                 CASE WHEN SUM(due.amount_due) > 0
                      THEN ROUND(SUM(COALESCE(collected.amount_collected, 0)) * 100 / SUM(due.amount_due))
                      ELSE 0 END::numeric AS "efficiencyPercent",
                 COALESCE(due.branch_id, '') || '-' || COALESCE(due.employee_id, '') AS "id"
          FROM due
          LEFT JOIN collected ON collected.id = due.id
          GROUP BY due.branch_id, due.branch_name, due.employee_id, due.assigned_employee`,
    filters: ["branchId", "employeeId"],
    sortFields: ["branchName", "employeeName", "amountDue", "amountCollected", "efficiencyPercent"],
    defaultSort: "efficiencyPercent",
    summary: {
      amountDue: "COALESCE(SUM(r.\"amountDue\"), 0)::numeric",
      amountCollected: "COALESCE(SUM(r.\"amountCollected\"), 0)::numeric",
      efficiencyPercent: "CASE WHEN SUM(r.\"amountDue\") > 0 THEN ROUND(SUM(r.\"amountCollected\") * 100 / SUM(r.\"amountDue\")) ELSE 0 END::numeric",
    },
  },
  "branch-performance": {
    sql: `WITH branch_disbursements AS (
            SELECT activity.branch_id, SUM(activity.amount)::numeric AS amount,
                   COUNT(*)::int AS loan_count
            FROM (
              SELECT branch.id AS branch_id, account.amount
              FROM personal_loan_accounts account
              JOIN personal_loan_applications application ON application.id = account.application_id
              JOIN branches branch ON lower(branch.name) = lower(application.branch_name)
              WHERE account.loan_date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                          AND COALESCE($$to$$::date, 'infinity'::date)
              UNION ALL
              SELECT group_row.branch_id, account.principal AS amount
              FROM group_loan_accounts account
              JOIN group_loan_applications application ON application.id = account.application_id
              JOIN loan_groups group_row ON group_row.id = application.group_id
              WHERE account.loan_date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                          AND COALESCE($$to$$::date, 'infinity'::date)
            ) activity
            GROUP BY activity.branch_id
          ), branch_collections AS (
            SELECT activity.branch_id, SUM(activity.amount)::numeric AS amount
            FROM (
              SELECT branch.id AS branch_id, repayment.amount
              FROM personal_loan_repayments repayment
              JOIN personal_loan_accounts account ON account.id = repayment.account_id
              JOIN personal_loan_applications application ON application.id = account.application_id
              JOIN branches branch ON lower(branch.name) = lower(application.branch_name)
              WHERE repayment.created_at::date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                                    AND COALESCE($$to$$::date, 'infinity'::date)
              UNION ALL
              SELECT group_row.branch_id, repayment.amount
              FROM group_loan_repayments repayment
              JOIN group_loan_accounts account ON account.id = repayment.account_id
              JOIN group_loan_applications application ON application.id = account.application_id
              JOIN loan_groups group_row ON group_row.id = application.group_id
              WHERE repayment.created_at::date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                                    AND COALESCE($$to$$::date, 'infinity'::date)
            ) activity
            GROUP BY activity.branch_id
          ), branch_due AS (
            SELECT activity.branch_id, SUM(activity.amount)::numeric AS amount
            FROM (
              SELECT branch.id AS branch_id, installment.amount
              FROM personal_loan_installments installment
              JOIN personal_loan_accounts account ON account.id = installment.account_id
              JOIN personal_loan_applications application ON application.id = account.application_id
              JOIN branches branch ON lower(branch.name) = lower(application.branch_name)
              WHERE installment.due_date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                             AND COALESCE($$to$$::date, 'infinity'::date)
              UNION ALL
              SELECT group_row.branch_id, installment.amount
              FROM group_loan_installments installment
              JOIN group_loan_accounts account ON account.id = installment.account_id
              JOIN group_loan_applications application ON application.id = account.application_id
              JOIN loan_groups group_row ON group_row.id = application.group_id
              WHERE installment.due_date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                             AND COALESCE($$to$$::date, 'infinity'::date)
            ) activity
            GROUP BY activity.branch_id
          ), account_outstanding AS (
            SELECT branch.id AS branch_id,
                   CASE WHEN EXISTS (
                     SELECT 1 FROM personal_loan_installments installment
                     WHERE installment.account_id = account.id
                   ) THEN GREATEST(COALESCE((
                     SELECT SUM(installment.amount - installment.paid_amount)
                     FROM personal_loan_installments installment
                     WHERE installment.account_id = account.id
                   ), 0), 0)
                   ELSE GREATEST(account.payable - COALESCE((
                     SELECT SUM(repayment.amount)
                     FROM personal_loan_repayments repayment
                     WHERE repayment.account_id = account.id
                   ), 0), 0) END AS amount
            FROM personal_loan_accounts account
            JOIN personal_loan_applications application ON application.id = account.application_id
            JOIN branches branch ON lower(branch.name) = lower(application.branch_name)
            UNION ALL
            SELECT group_row.branch_id,
                   CASE WHEN EXISTS (
                     SELECT 1 FROM group_loan_installments installment
                     WHERE installment.account_id = account.id
                   ) THEN GREATEST(COALESCE((
                     SELECT SUM(installment.amount - installment.paid_amount)
                     FROM group_loan_installments installment
                     WHERE installment.account_id = account.id
                   ), 0), 0)
                   ELSE GREATEST(account.payable - COALESCE((
                     SELECT SUM(repayment.amount)
                     FROM group_loan_repayments repayment
                     WHERE repayment.account_id = account.id
                   ), 0), 0) END AS amount
            FROM group_loan_accounts account
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
          ), branch_outstanding AS (
            SELECT branch_id, SUM(amount)::numeric AS amount,
                   COUNT(*) FILTER (WHERE amount > 0)::int AS active_accounts,
                   COUNT(*) FILTER (WHERE amount <= 0)::int AS closed_accounts
            FROM account_outstanding
            GROUP BY branch_id
          )
          SELECT b.id::text AS "id", b.id::text AS "branchId", b.name AS "branchName",
                 CURRENT_DATE::text AS "asOfDate",
                 COALESCE(disbursements.amount, 0)::numeric AS "disbursedAmount",
                 COALESCE(disbursements.loan_count, 0)::int AS "loansDisbursed",
                 COALESCE(collections.amount, 0)::numeric AS "collectedAmount",
                 COALESCE(due.amount, 0)::numeric AS "amountDue",
                 COALESCE(outstanding.amount, 0)::numeric AS "outstandingAmount",
                 COALESCE(outstanding.active_accounts, 0)::int AS "activeAccounts",
                 COALESCE(outstanding.closed_accounts, 0)::int AS "closedAccounts",
                 CASE WHEN COALESCE(due.amount, 0) > 0
                      THEN ROUND(COALESCE(collections.amount, 0) * 100 / due.amount)
                      ELSE 0 END::numeric AS "collectionEfficiency"
          FROM branches b
          LEFT JOIN branch_disbursements disbursements ON disbursements.branch_id = b.id
          LEFT JOIN branch_collections collections ON collections.branch_id = b.id
          LEFT JOIN branch_due due ON due.branch_id = b.id
          LEFT JOIN branch_outstanding outstanding ON outstanding.branch_id = b.id`,
    filters: ["branchId"],
    sortFields: ["branchName", "disbursedAmount", "loansDisbursed", "collectedAmount", "amountDue", "outstandingAmount", "activeAccounts", "closedAccounts", "collectionEfficiency"],
    defaultSort: "branchName",
    summary: {
      totalDisbursed: "COALESCE(SUM(r.\"disbursedAmount\"), 0)::numeric",
      loansDisbursed: "COALESCE(SUM(r.\"loansDisbursed\"), 0)::int",
      totalCollected: "COALESCE(SUM(r.\"collectedAmount\"), 0)::numeric",
      totalDue: "COALESCE(SUM(r.\"amountDue\"), 0)::numeric",
      totalOutstanding: "COALESCE(SUM(r.\"outstandingAmount\"), 0)::numeric",
      activeAccounts: "COALESCE(SUM(r.\"activeAccounts\"), 0)::int",
      closedAccounts: "COALESCE(SUM(r.\"closedAccounts\"), 0)::int",
      collectionEfficiency: "CASE WHEN SUM(r.\"amountDue\") > 0 THEN ROUND(SUM(r.\"collectedAmount\") * 100 / SUM(r.\"amountDue\")) ELSE 0 END::numeric",
      branchCount: "COUNT(*)::int",
    },
  },
  "employee-performance": {
    sql: `WITH repayment_activity AS (
            SELECT pr.received_by AS employee_id, pr.account_id, pr.amount
            FROM personal_loan_repayments pr
            WHERE pr.created_at::date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                            AND COALESCE($$to$$::date, 'infinity'::date)
            UNION ALL
            SELECT repayment.received_by AS employee_id, repayment.account_id, repayment.amount
            FROM group_loan_repayments repayment
            WHERE repayment.created_at::date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                                AND COALESCE($$to$$::date, 'infinity'::date)
          )
          SELECT emp.id::text AS "id", emp.id::text AS "employeeId",
                 concat_ws(' ', ep.first_name, ep.last_name) AS "employeeName",
                 COALESCE(b.id::text, '') AS "branchId", COALESCE(b.name, 'Unassigned') AS "branchName",
                 CURRENT_DATE::text AS "periodDate", 'Not recorded'::text AS "targetAmount",
                 COALESCE(SUM(activity.amount), 0)::numeric AS "achievedAmount",
                 'Not recorded'::text AS "achievementPercent",
                 COUNT(DISTINCT activity.account_id)::int AS "loansServiced"
          FROM users emp
          JOIN employee_profiles ep ON ep.employee_id = emp.id
          LEFT JOIN branches b ON b.id = emp.branch_id
          LEFT JOIN repayment_activity activity ON activity.employee_id = emp.id
          WHERE emp.role = 'employee'
          GROUP BY emp.id, ep.first_name, ep.last_name, b.id, b.name`,
    filters: ["branchId", "employeeId"],
    sortFields: ["employeeName", "branchName", "achievedAmount", "loansServiced"],
    defaultSort: "achievedAmount",
    summary: {
      totalTarget: "'Not recorded'::text",
      totalAchieved: "COALESCE(SUM(r.\"achievedAmount\"), 0)::numeric",
      achievementPercent: "'Not recorded'::text",
    },
  },
  "income-report": {
    sql: `WITH collections AS (
            SELECT pr.created_at::date AS collection_date,
                   COALESCE(b.id::text, '') AS branch_id,
                   pa.branch_name AS branch_name,
                   SUM(pr.amount)::numeric AS recorded_collections
            FROM personal_loan_repayments pr
            JOIN personal_loan_accounts pla ON pla.id = pr.account_id
            JOIN personal_loan_applications pa ON pa.id = pla.application_id
            LEFT JOIN branches b ON lower(b.name) = lower(pa.branch_name)
            GROUP BY pr.created_at::date, b.id, pa.branch_name
            UNION ALL
            SELECT repayment.created_at::date AS collection_date,
                   group_row.branch_id::text AS branch_id,
                   branch.name AS branch_name,
                   SUM(repayment.amount)::numeric AS recorded_collections
            FROM group_loan_repayments repayment
            JOIN group_loan_accounts account ON account.id = repayment.account_id
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
            GROUP BY repayment.created_at::date, group_row.branch_id, branch.name
          )
          SELECT collection_date::text AS "incomeDate",
                 branch_id AS "branchId", branch_name AS "branchName",
                 'Not recorded'::text AS "interestIncome",
                 'Not recorded'::text AS "processingFees",
                 'Not recorded'::text AS "penalties",
                 'Not recorded'::text AS "totalIncome",
                 SUM(recorded_collections)::numeric AS "recordedCollections",
                 collection_date::text || '-' || branch_id AS "id"
          FROM collections
          GROUP BY collection_date, branch_id, branch_name`,
    dateExpression: `r."incomeDate"::date`,
    filters: ["branchId"],
    sortFields: ["incomeDate", "branchName", "recordedCollections"],
    defaultSort: "incomeDate",
    summary: {
      interestIncome: "'Not recorded'::text",
      processingFees: "'Not recorded'::text",
      penalties: "'Not recorded'::text",
      totalIncome: "'Not recorded'::text",
      recordedCollections: "COALESCE(SUM(r.\"recordedCollections\"), 0)::numeric",
    },
  },
  "cash-book": {
    sql: `WITH movements AS (
            SELECT pr.created_at::date AS movement_date, COALESCE(b.id::text, '') AS branch_id,
                   pa.branch_name AS branch_name, SUM(pr.amount)::numeric AS cash_in, 0::numeric AS cash_out
            FROM personal_loan_repayments pr
            JOIN personal_loan_accounts pla ON pla.id = pr.account_id
            JOIN personal_loan_applications pa ON pa.id = pla.application_id
            LEFT JOIN branches b ON lower(b.name) = lower(pa.branch_name)
            GROUP BY pr.created_at::date, b.id, pa.branch_name
            UNION ALL
            SELECT repayment.created_at::date AS movement_date,
                   group_row.branch_id::text AS branch_id,
                   branch.name AS branch_name,
                   SUM(repayment.amount)::numeric AS cash_in, 0::numeric AS cash_out
            FROM group_loan_repayments repayment
            JOIN group_loan_accounts account ON account.id = repayment.account_id
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
            GROUP BY repayment.created_at::date, group_row.branch_id, branch.name
            UNION ALL
            SELECT e.expense_date, COALESCE(e.branch_id::text, ''),
                   COALESCE(b.name, 'Head Office'), 0::numeric,
                   SUM(e.paid_amount)::numeric
            FROM expenses e
            LEFT JOIN branches b ON b.id = e.branch_id
            WHERE e.approval_status = 'Approved'
            GROUP BY e.expense_date, e.branch_id, b.name
          )
          SELECT movement_date::text AS "date", branch_id AS "branchId", branch_name AS "branchName",
                 'Not recorded'::text AS "openingBalance",
                 SUM(cash_in)::numeric AS "cashIn", SUM(cash_out)::numeric AS "cashOut",
                 'Not recorded'::text AS "closingBalance",
                 movement_date::text || '-' || branch_id AS "id"
          FROM movements
          WHERE movement_date BETWEEN COALESCE($$from$$::date, '-infinity'::date)
                                  AND COALESCE($$to$$::date, 'infinity'::date)
          GROUP BY movement_date, branch_id, branch_name`,
    dateExpression: `r."date"::date`,
    filters: ["branchId"],
    sortFields: ["date", "branchName", "cashIn", "cashOut"],
    defaultSort: "date",
    summary: {
      cashIn: "COALESCE(SUM(r.\"cashIn\"), 0)::numeric",
      cashOut: "COALESCE(SUM(r.\"cashOut\"), 0)::numeric",
      closingBalance: "'Not recorded'::text",
    },
  },
  "profit-loss": {
    sql: `WITH movements AS (
            SELECT date_trunc('month', pla.loan_date)::date AS period_date,
                   COALESCE(b.id::text, '') AS branch_id,
                   COALESCE(b.name, pa.branch_name, 'Unassigned') AS branch_name,
                   SUM(pla.amount)::numeric AS loan_amount,
                   0::numeric AS operating_expenses
            FROM personal_loan_accounts pla
            JOIN personal_loan_applications pa ON pa.id = pla.application_id
            LEFT JOIN branches b ON lower(b.name) = lower(pa.branch_name)
            GROUP BY date_trunc('month', pla.loan_date), b.id, b.name, pa.branch_name
            UNION ALL
            SELECT date_trunc('month', account.loan_date)::date AS period_date,
                   group_row.branch_id::text AS branch_id,
                   COALESCE(branch.name, 'Unassigned') AS branch_name,
                   SUM(account.principal)::numeric AS loan_amount,
                   0::numeric AS operating_expenses
            FROM group_loan_accounts account
            JOIN group_loan_applications application ON application.id = account.application_id
            JOIN loan_groups group_row ON group_row.id = application.group_id
            LEFT JOIN branches branch ON branch.id = group_row.branch_id
            GROUP BY date_trunc('month', account.loan_date), group_row.branch_id, branch.name
            UNION ALL
            SELECT date_trunc('month', e.expense_date)::date AS period_date,
                   COALESCE(e.branch_id::text, '') AS branch_id,
                   COALESCE(b.name, 'Head Office') AS branch_name,
                   0::numeric AS loan_amount,
                   SUM(e.amount + e.gst_amount)::numeric AS operating_expenses
            FROM expenses e
            LEFT JOIN branches b ON b.id = e.branch_id
            WHERE e.approval_status = 'Approved'
            GROUP BY date_trunc('month', e.expense_date), e.branch_id, b.name
          )
          SELECT period_date::text AS "periodDate",
                 to_char(period_date, 'Month YYYY') AS "period",
                 branch_id AS "branchId", branch_name AS "branchName",
                 'Not recorded'::text AS "interestIncome",
                 'Not recorded'::text AS "feeIncome",
                 'Not recorded'::text AS "penaltyIncome",
                 SUM(loan_amount)::numeric AS "totalLoanAmountGiven",
                 SUM(operating_expenses)::numeric AS "operatingExpenses",
                 'Not recorded'::text AS "netProfit",
                 period_date::text || '-' || branch_id AS "id"
          FROM movements
          GROUP BY period_date, branch_id, branch_name`,
    dateExpression: `r."periodDate"::date`,
    filters: ["branchId"],
    sortFields: ["periodDate", "period", "branchName", "operatingExpenses"],
    defaultSort: "periodDate",
    summary: {
      totalInvestment: "'Not recorded'::text",
      totalLoanAmountGiven: "COALESCE(SUM(r.\"totalLoanAmountGiven\"), 0)::numeric",
      interestIncome: "'Not recorded'::text",
      feeIncome: "'Not recorded'::text",
      penaltyIncome: "'Not recorded'::text",
      operatingExpenses: "COALESCE(SUM(r.\"operatingExpenses\"), 0)::numeric",
      netProfit: "'Not recorded'::text",
    },
  },
};

function isReportValue(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

function toReportValue(value: unknown): string | number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return String(value ?? "");
  const numeric = Number(value);
  return value.trim() !== "" && Number.isFinite(numeric) ? numeric : value;
}

function buildFilters(spec: ReportSpec, query: ReportQuery, baseParameterCount: number): {
  sql: string;
  values: unknown[];
} {
  const clauses: string[] = [];
  const values: unknown[] = [];
  let parameterIndex = baseParameterCount;
  const add = (clause: (param: string) => string, value: unknown) => {
    values.push(value);
    parameterIndex += 1;
    clauses.push(clause(`$${parameterIndex}`));
  };
  if (query.from && spec.dateExpression) {
    add((param) => `${spec.dateExpression} >= ${param}::date`, query.from);
  }
  if (query.to && spec.dateExpression) {
    add((param) => `${spec.dateExpression} <= ${param}::date`, query.to);
  }
  if (query.branchId && spec.filters?.includes("branchId")) {
    add((param) => `r."branchId" = ${param}`, query.branchId);
  }
  if (query.employeeId && spec.filters?.includes("employeeId")) {
    add((param) => `r."${spec.employeeField ?? "employeeId"}" = ${param}`, query.employeeId);
  }
  if (query.loanType && spec.filters?.includes("loanType")) {
    add((param) => `r."loanType" = ${param}`, query.loanType);
  }
  if (query.search?.trim()) {
    add((param) => `to_jsonb(r)::text ILIKE ${param}`, `%${query.search.trim()}%`);
  }
  return {
    sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    values,
  };
}

function validateDateRange(query: ReportQuery): void {
  if (query.from && query.to && query.from > query.to) {
    throw new ReportQueryError("The from date must be on or before the to date.", 400);
  }
}

export class ReportQueryError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "ReportQueryError";
  }
}

export class ReportsRepository {
  static async filterOptions(): Promise<{
    branches: Array<{ id: string; name: string }>;
    employees: Array<{ id: string; name: string }>;
  }> {
    const [branches, employees] = await Promise.all([
      pool.query<{ id: string; name: string }>(
        "SELECT id::text, name FROM branches ORDER BY name",
      ),
      pool.query<{ id: string; name: string }>(
        `SELECT u.id::text, concat_ws(' ', ep.first_name, ep.last_name) AS name
         FROM users u
         JOIN employee_profiles ep ON ep.employee_id = u.id
         WHERE u.role = 'employee' AND u.employee_status = 'active'
         ORDER BY name`,
      ),
    ]);
    return { branches: branches.rows, employees: employees.rows };
  }

  static async getReport(reportId: string, query: ReportQuery): Promise<ReportResponse> {
    let spec = specs[reportId];
    if (!spec) throw new ReportQueryError("The requested report is not supported.", 404);
    const byCollector = reportId === "collection-efficiency" && query.groupBy === "collector";
    if (byCollector) {
      if (!query.from || query.from !== query.to) {
        throw new ReportQueryError("Select a single collection date for the collector breakdown.", 400);
      }
      // Receipts identify who collected the money, even on loans with no instalment due that day.
      spec = {
        ...specs["daily-collection"]!,
        sortFields: ["collectorName", "branchName", "paymentCount", "amountCollected"],
        defaultSort: "amountCollected",
        summary: {
          amountCollected: 'COALESCE(SUM(r."amountCollected"), 0)::numeric',
          paymentCount: 'COALESCE(SUM(r."paymentCount"), 0)::int',
          collectorCount: "COUNT(*)::int",
        },
      };
    }
    if (reportId === "loan-disbursement" && query.groupBy === "monthly") {
      spec = {
        ...spec,
        sql: `SELECT * FROM (
                SELECT to_char(date_trunc('month', pla.loan_date), 'YYYY-MM') AS "month",
                       COALESCE(b.id::text, '') AS "branchId", pa.branch_name AS "branchName",
                       COALESCE(assigned_user.id::text, '') AS "employeeId",
                       pa.assigned_employee AS "employeeName", 'Personal'::text AS "loanType",
                       COUNT(*)::int AS "loanCount", SUM(pla.amount)::numeric AS "amount",
                       to_char(date_trunc('month', pla.loan_date), 'YYYY-MM') || '-personal-' ||
                         COALESCE(b.id::text, '') || '-' ||
                         COALESCE(assigned_user.id::text, '') AS "id"
                ${loanJoins}
                GROUP BY date_trunc('month', pla.loan_date), b.id, pa.branch_name,
                         assigned_user.id, pa.assigned_employee
                UNION ALL
                SELECT to_char(date_trunc('month', account.loan_date), 'YYYY-MM') AS "month",
                       group_row.branch_id::text AS "branchId", branch.name AS "branchName",
                       COALESCE(group_row.assigned_agent_id::text, '') AS "employeeId",
                       COALESCE(group_row.assigned_agent_name, 'Unassigned') AS "employeeName",
                       'Group'::text AS "loanType",
                       COUNT(*)::int AS "loanCount", SUM(account.principal)::numeric AS "amount",
                       to_char(date_trunc('month', account.loan_date), 'YYYY-MM') || '-group-' ||
                         group_row.branch_id::text || '-' ||
                         COALESCE(group_row.assigned_agent_id::text, '') AS "id"
                FROM group_loan_accounts account
                JOIN group_loan_applications application ON application.id = account.application_id
                JOIN loan_groups group_row ON group_row.id = application.group_id
                LEFT JOIN branches branch ON branch.id = group_row.branch_id
                GROUP BY date_trunc('month', account.loan_date), group_row.branch_id, branch.name,
                         group_row.assigned_agent_id, group_row.assigned_agent_name
              ) monthly_disbursements`,
        dateExpression: `to_date(r."month" || '-01', 'YYYY-MM-DD')`,
        sortFields: ["month", "branchName", "employeeName", "loanCount", "amount"],
        defaultSort: "month",
        summary: {
          totalDisbursed: "COALESCE(SUM(r.amount), 0)::numeric",
          loanCount: "COALESCE(SUM(r.\"loanCount\"), 0)::int",
          personalCount: "COALESCE(SUM(r.\"loanCount\") FILTER (WHERE r.\"loanType\" = 'Personal'), 0)::int",
          groupCount: "COALESCE(SUM(r.\"loanCount\") FILTER (WHERE r.\"loanType\" = 'Group'), 0)::int",
        },
      };
    }
    validateDateRange(query);
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const sortBy = query.sortBy && spec.sortFields.includes(query.sortBy)
      ? query.sortBy
      : spec.defaultSort;
    const sortOrder = query.sortOrder === "asc" ? "ASC" : "DESC";
    const hasDateParameters = spec.sql.includes("$$from$$") || spec.sql.includes("$$to$$");
    const baseValues = hasDateParameters
      ? [query.from ?? null, query.to ?? null]
      : [];
    const filtered = buildFilters(spec, query, baseValues.length);
    const reportSql = spec.sql
      .replaceAll("$$from$$", "$1")
      .replaceAll("$$to$$", "$2");
    const filteredRows = byCollector
      ? `SELECT r."collectorId" AS id, MAX(r."collectorName") AS "collectorName",
                STRING_AGG(DISTINCT r."branchName", ', ' ORDER BY r."branchName") AS "branchName",
                COUNT(*)::int AS "paymentCount", SUM(r."amountCollected") AS "amountCollected"
         FROM report_rows r ${filtered.sql}
         GROUP BY r."collectorId"`
      : `SELECT r.* FROM report_rows r ${filtered.sql}`;
    const summarySelection = Object.entries(spec.summary)
      .map(([key, expression]) => `${expression} AS "${key}"`)
      .join(", ");
    const values = [...baseValues, ...filtered.values, limit, (page - 1) * limit];
    const limitParam = `$${baseValues.length + filtered.values.length + 1}`;
    const offsetParam = `$${baseValues.length + filtered.values.length + 2}`;
    const result = await pool.query<{
      total: string;
      summary: QueryResultRow;
      data: Array<Record<string, unknown>>;
    }>(
      `WITH report_rows AS (${reportSql}),
       filtered_rows AS (${filteredRows}),
       report_summary AS (
         SELECT COUNT(*)::text AS total, ${summarySelection}
         FROM filtered_rows r
       ),
       report_page AS (
         SELECT r.*
         FROM filtered_rows r
         ORDER BY r."${sortBy}" ${sortOrder} NULLS LAST, r."id" ASC
         LIMIT ${limitParam} OFFSET ${offsetParam}
       )
       SELECT report_summary.total,
              to_jsonb(report_summary) - 'total' AS summary,
              COALESCE(
                (SELECT jsonb_agg(to_jsonb(r) ORDER BY r."${sortBy}" ${sortOrder} NULLS LAST, r."id" ASC)
                 FROM report_page r),
                '[]'::jsonb
              ) AS data
       FROM report_summary`,
      values,
    );
    const row = result.rows[0];
    const rawSummary = row?.summary ?? {};
    const summary = Object.fromEntries(
      Object.entries(rawSummary)
        .filter(([, value]) => isReportValue(value))
        .map(([key, value]) => [key, toReportValue(value)]),
    );
    const data = (row?.data ?? []).map((dataRow) =>
      Object.fromEntries(
        Object.entries(dataRow).filter(([, value]) => isReportValue(value)),
      ) as Record<string, string | number>,
    );
    return { summary, data, pagination: { page, limit, total: Number(row?.total ?? 0) } };
  }
}

export function getReportIds(): string[] {
  return Object.keys(specs);
}
