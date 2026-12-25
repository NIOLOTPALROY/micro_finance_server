import type { FastifyInstance } from "fastify";
import { requirePermission } from "../auth/auth.middleware";
import { pool } from "../../shared/database/pool";

export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    "/dashboard-summary",
    {
      preHandler: requirePermission("dashboard.read"),
      schema: {
        summary: "Get persisted dashboard summary",
        tags: ["Dashboard"],
        response: {
          200: {
            type: "object",
            additionalProperties: false,
            required: [
              "totalMembers", "totalDisbursed", "pendingApplications",
              "monthlyCollection", "membersChange", "disbursedChange",
              "pendingChange", "collectionChange", "financialSeries",
              "loanDistribution", "branchPerformance", "recentActivities",
            ],
            properties: {
              totalMembers: { type: "integer" },
              totalDisbursed: { type: "number" },
              pendingApplications: { type: "integer" },
              monthlyCollection: { type: "number" },
              membersChange: { type: "number" },
              disbursedChange: { type: "number" },
              pendingChange: { type: "number" },
              collectionChange: { type: "number" },
              financialSeries: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["month", "disbursement", "collection", "pending"],
                  properties: {
                    month: { type: "string" },
                    disbursement: { type: "number" },
                    collection: { type: "number" },
                    pending: { type: "number" },
                  },
                },
              },
              loanDistribution: {
                type: "object",
                additionalProperties: false,
                required: ["personal", "group", "business"],
                properties: {
                  personal: { type: "integer" },
                  group: { type: "integer" },
                  business: { type: "integer" },
                },
              },
              branchPerformance: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["name", "amount"],
                  properties: {
                    name: { type: "string" },
                    amount: { type: "number" },
                  },
                },
              },
              recentActivities: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["date", "title", "detail", "tag", "tone"],
                  properties: {
                    date: { type: "string" },
                    title: { type: "string" },
                    detail: { type: "string" },
                    tag: { type: "string" },
                    tone: { type: "string", enum: ["green", "blue", "purple"] },
                  },
                },
              },
            },
          },
        },
      },
    },
    async () => {
      const result = await pool.query(
        `WITH
         member_count AS (
           SELECT COUNT(*)::int AS value
           FROM users
           WHERE role = 'member'
             AND member_status IS DISTINCT FROM 'inactive'
         ),
         disbursed AS (
           SELECT (
               (SELECT COALESCE(SUM(amount), 0) FROM personal_loan_accounts)
               + (SELECT COALESCE(SUM(principal), 0) FROM group_loan_accounts)
           )::text AS value
         ),
         pending AS (
           SELECT (
               (SELECT COUNT(*) FROM personal_loan_applications
                WHERE status IN (
                  'Pending Verification', 'Pending Approval', 'Approved',
                  'Pending Disbursement'
                ))
               + (SELECT COUNT(*) FROM group_loan_applications
                  WHERE status IN (
                    'Pending Verification', 'Pending Approval', 'Approved',
                    'Pending Disbursement'
                  ))
           )::int AS value
         ),
         collection AS (
           SELECT (
               (SELECT COALESCE(SUM(amount), 0) FROM personal_loan_repayments
                WHERE created_at >= (
               date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
               AT TIME ZONE 'Asia/Kolkata'
                )
                  AND created_at < (
                 date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
                 + INTERVAL '1 month'
                ) AT TIME ZONE 'Asia/Kolkata')
               + (SELECT COALESCE(SUM(amount), 0) FROM group_loan_repayments
                  WHERE created_at >= (
                    date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
                    AT TIME ZONE 'Asia/Kolkata'
                  )
                    AND created_at < (
                      date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
                      + INTERVAL '1 month'
                    ) AT TIME ZONE 'Asia/Kolkata')
           )::text AS value
         ),
         previous_collection AS (
           SELECT (
               (SELECT COALESCE(SUM(amount), 0) FROM personal_loan_repayments
                WHERE created_at >= (
                  date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
                  - INTERVAL '1 month'
                ) AT TIME ZONE 'Asia/Kolkata'
                  AND created_at < (
                    date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
                  ) AT TIME ZONE 'Asia/Kolkata')
               + (SELECT COALESCE(SUM(amount), 0) FROM group_loan_repayments
                  WHERE created_at >= (
                    date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
                    - INTERVAL '1 month'
                  ) AT TIME ZONE 'Asia/Kolkata'
                    AND created_at < (
                      date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
                    ) AT TIME ZONE 'Asia/Kolkata')
           )::text AS value
         ),
         monthly AS (
           SELECT generate_series(
             date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')) - INTERVAL '11 months',
             date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')),
             INTERVAL '1 month'
           ) AS month
         ),
         disbursement_series AS (
           SELECT monthly.month, (
             (SELECT COALESCE(SUM(account.amount), 0)
              FROM personal_loan_accounts account
              WHERE account.loan_date >= (monthly.month AT TIME ZONE 'Asia/Kolkata')::date
                AND account.loan_date < ((monthly.month + INTERVAL '1 month') AT TIME ZONE 'Asia/Kolkata')::date)
             + (SELECT COALESCE(SUM(account.principal), 0)
                FROM group_loan_accounts account
                WHERE account.loan_date >= (monthly.month AT TIME ZONE 'Asia/Kolkata')::date
                  AND account.loan_date < ((monthly.month + INTERVAL '1 month') AT TIME ZONE 'Asia/Kolkata')::date)
           )::text AS amount
           FROM monthly
         ),
         collection_series AS (
           SELECT monthly.month, (
             (SELECT COALESCE(SUM(repayment.amount), 0)
              FROM personal_loan_repayments repayment
              WHERE repayment.created_at >= (monthly.month AT TIME ZONE 'Asia/Kolkata')
                AND repayment.created_at < ((monthly.month + INTERVAL '1 month') AT TIME ZONE 'Asia/Kolkata'))
             + (SELECT COALESCE(SUM(repayment.amount), 0)
                FROM group_loan_repayments repayment
                WHERE repayment.created_at >= (monthly.month AT TIME ZONE 'Asia/Kolkata')
                  AND repayment.created_at < ((monthly.month + INTERVAL '1 month') AT TIME ZONE 'Asia/Kolkata'))
           )::text AS amount
           FROM monthly
         ),
         pending_series AS (
           SELECT monthly.month, (
             (SELECT COUNT(*)
              FROM personal_loan_applications application
              WHERE application.created_at >= (monthly.month AT TIME ZONE 'Asia/Kolkata')
                AND application.created_at < ((monthly.month + INTERVAL '1 month') AT TIME ZONE 'Asia/Kolkata')
                AND application.status IN (
                  'Pending Verification', 'Pending Approval', 'Approved',
                  'Pending Disbursement'
                ))
             + (SELECT COUNT(*)
                FROM group_loan_applications application
                WHERE application.created_at >= (monthly.month AT TIME ZONE 'Asia/Kolkata')
                  AND application.created_at < ((monthly.month + INTERVAL '1 month') AT TIME ZONE 'Asia/Kolkata')
                  AND application.status IN (
                    'Pending Verification', 'Pending Approval', 'Approved',
                    'Pending Disbursement'
                  ))
           )::int AS amount
           FROM monthly
         ),
         branches AS (
           SELECT performance.name, SUM(performance.amount)::text AS amount
           FROM (
             SELECT COALESCE(branch.name, application.branch_name, 'Unassigned') AS name,
                    account.amount::numeric AS amount
             FROM personal_loan_accounts account
             JOIN personal_loan_applications application
               ON application.id = account.application_id
             LEFT JOIN branches branch ON lower(branch.name) = lower(application.branch_name)
             UNION ALL
             SELECT branch.name, account.principal::numeric AS amount
             FROM group_loan_accounts account
             JOIN group_loan_applications application ON application.id = account.application_id
             JOIN loan_groups group_row ON group_row.id = application.group_id
             JOIN branches branch ON branch.id = group_row.branch_id
           ) performance
           GROUP BY performance.name
           ORDER BY SUM(performance.amount) DESC
           LIMIT 8
         ),
         activities AS (
           SELECT account.created_at AS date,
                  'Loan disbursed — ₹' || account.amount::text AS title,
                  application.applicant_name || ' · ' || account.account_number AS detail,
                  'Disbursed' AS tag, 'green' AS tone
           FROM personal_loan_accounts account
           JOIN personal_loan_applications application ON application.id = account.application_id
           UNION ALL
           SELECT repayment.created_at AS date,
                  'Repayment recorded — ₹' || repayment.amount::text AS title,
                  application.applicant_name || ' · ' || account.account_number AS detail,
                  'Collected' AS tag, 'purple' AS tone
           FROM personal_loan_repayments repayment
           JOIN personal_loan_accounts account ON account.id = repayment.account_id
           JOIN personal_loan_applications application ON application.id = account.application_id
           UNION ALL
           SELECT account.created_at AS date,
                  'Group loan disbursed — ₹' || account.principal::text AS title,
                  group_row.name || ' · ' || account.account_number AS detail,
                  'Disbursed' AS tag, 'green' AS tone
           FROM group_loan_accounts account
           JOIN group_loan_applications application ON application.id = account.application_id
           JOIN loan_groups group_row ON group_row.id = application.group_id
           UNION ALL
           SELECT repayment.created_at AS date,
                  'Group repayment recorded — ₹' || repayment.amount::text AS title,
                  group_row.name || ' · ' || account.account_number AS detail,
                  'Collected' AS tag, 'purple' AS tone
           FROM group_loan_repayments repayment
           JOIN group_loan_accounts account ON account.id = repayment.account_id
           JOIN group_loan_applications application ON application.id = account.application_id
           JOIN loan_groups group_row ON group_row.id = application.group_id
           UNION ALL
           SELECT application.created_at AS date,
                  'Group loan application submitted — ₹' || application.requested_amount::text AS title,
                  group_row.name || ' · ' || application.application_number AS detail,
                  'Application' AS tag, 'blue' AS tone
           FROM group_loan_applications application
           JOIN loan_groups group_row ON group_row.id = application.group_id
           UNION ALL
           SELECT application.created_at AS date,
                  'Loan application submitted — ₹' || application.requested_amount::text AS title,
                  application.applicant_name || ' · ' || application.application_number AS detail,
                  'Application' AS tag, 'blue' AS tone
           FROM personal_loan_applications application
         ),
         personal_account_count AS (
           SELECT COUNT(*)::int AS value
           FROM personal_loan_accounts
         ),
         group_account_count AS (
           SELECT COUNT(*)::int AS value
           FROM group_loan_accounts
         )
         SELECT
           (SELECT value FROM member_count) AS "totalMembers",
           (SELECT value FROM disbursed) AS "totalDisbursed",
           (SELECT value FROM pending) AS "pendingApplications",
           (SELECT value FROM collection) AS "monthlyCollection",
           (SELECT value FROM previous_collection) AS "previousCollection",
           (
             SELECT COALESCE(jsonb_agg(
               jsonb_build_object(
                 'month', to_char(month, 'Mon'),
                 'disbursement', disbursement_series.amount,
                 'collection', collection_series.amount,
                 'pending', pending_series.amount
               ) ORDER BY month
             ), '[]'::jsonb)
             FROM monthly
             JOIN disbursement_series USING (month)
             JOIN collection_series USING (month)
             JOIN pending_series USING (month)
           ) AS "financialSeries",
           (
             SELECT jsonb_build_object(
               'personal', (SELECT value FROM personal_account_count),
               'group', (SELECT value FROM group_account_count),
               'business', 0
             )
           ) AS "loanDistribution",
           (
             SELECT COALESCE(jsonb_agg(
               jsonb_build_object('name', name, 'amount', amount)
               ORDER BY amount::numeric DESC
             ), '[]'::jsonb)
             FROM branches
           ) AS "branchPerformance",
           (
             SELECT COALESCE(jsonb_agg(
               jsonb_build_object(
                 'date', date,
                 'title', title,
                 'detail', detail,
                 'tag', tag,
                 'tone', tone
               ) ORDER BY date DESC
             ), '[]'::jsonb)
             FROM (SELECT * FROM activities ORDER BY date DESC LIMIT 8) recent
           ) AS "recentActivities"`,
      );

      const row = result.rows[0];
      const change = (current: number, previous: number) => {
        if (previous <= 0) return current > 0 ? 100 : 0;
        return Math.round(((current - previous) / previous) * 100);
      };
      const monthlyCollection = Number(row.monthlyCollection ?? 0);
      const previousCollection = Number(row.previousCollection ?? 0);
      const financialSeries = (row.financialSeries as Array<{
        month: string;
        disbursement: string;
        collection: string;
        pending: number;
      }>).map((item) => ({
        month: item.month,
        disbursement: Number(item.disbursement),
        collection: Number(item.collection),
        pending: Number(item.pending),
      }));
      const branchPerformance = (row.branchPerformance as Array<{ name: string; amount: string }>).map((branch) => ({
        name: branch.name,
        amount: Number(branch.amount),
      }));

      return {
        totalMembers: Number(row.totalMembers ?? 0),
        totalDisbursed: Number(row.totalDisbursed ?? 0),
        pendingApplications: Number(row.pendingApplications ?? 0),
        monthlyCollection,
        membersChange: 0,
        disbursedChange: 0,
        pendingChange: 0,
        collectionChange: change(monthlyCollection, previousCollection),
        financialSeries,
        loanDistribution: row.loanDistribution,
        branchPerformance,
        recentActivities: row.recentActivities,
      };
    },
  );
}
