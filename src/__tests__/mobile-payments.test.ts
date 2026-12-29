import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import { buildApp } from "../app";
import { pool } from "../shared/database/pool";

const agent = "00000000-0000-4000-8000-000000000001";
const reviewer = "00000000-0000-4000-8000-000000000002";
const admin = "00000000-0000-4000-8000-000000000003";
const loan = "PLA-2026-000001";
const submitPath = `/api/personal-loan-accounts/${loan}/mobile-payments`;
const payment = { amount: 125.25, paymentMethod: "Cash", requestKey: "test-request-001" };

describe("mobile EMI review", () => {
  let db: PoolClient;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let mobile: string, panel: string, manager: string, employee: string;

  async function session(userId: string, agentLogin = false) {
    const result = await app.inject({ method: "POST", url: "/session", payload: { userId, agentLogin } });
    return String(result.headers["set-cookie"]).split(";")[0]!;
  }

  function post(cookie: string, url: string, payload: Record<string, unknown>) {
    return app.inject({ method: "POST", url, headers: { cookie }, payload });
  }

  beforeAll(async () => {
    db = await pool.connect();
    // Run the real SQL against session-local tables, with no writes to the application database.
    await db.query(`
      SET search_path = pg_temp;
      CREATE TEMP TABLE users(id uuid, role text, employee_status text, name text);
      CREATE TEMP TABLE employee_profiles(employee_id uuid, employee_number text);
      CREATE TEMP TABLE employee_permissions(employee_id uuid, permission text);
      CREATE TEMP TABLE session (LIKE public.session INCLUDING ALL);
      CREATE TEMP TABLE personal_loan_applications(id int, member_id uuid, member_number text, applicant_name text, branch_name text,
        assigned_employee_id uuid, assigned_employee text, mobile_number text, application_number text,
        application_data_nonce bytea, application_data_auth_tag bytea, application_data_ciphertext bytea);
      CREATE TEMP TABLE personal_loan_accounts(id uuid, account_number text, application_id int, collector_id uuid,
        loan_date date DEFAULT CURRENT_DATE, amount numeric DEFAULT 200, interest numeric DEFAULT 0, payable numeric DEFAULT 200);
      CREATE TEMP TABLE personal_loan_installments (LIKE public.personal_loan_installments INCLUDING ALL);
      CREATE TEMP TABLE personal_loan_repayments (LIKE public.personal_loan_repayments INCLUDING ALL);
      CREATE TEMP TABLE mobile_emi_payments (LIKE public.mobile_emi_payments INCLUDING ALL);
      CREATE TEMP TABLE email_notification_outbox (LIKE public.email_notification_outbox INCLUDING ALL);
      INSERT INTO users VALUES ('${agent}', 'employee','active','Agent A'), ('${reviewer}', 'employee','active','Reviewer B'),
                               ('${admin}','admin',NULL,'Admin');
      INSERT INTO employee_profiles VALUES ('${agent}', 'EMP-1'), ('${reviewer}', 'EMP-2');
      INSERT INTO personal_loan_applications VALUES (1, gen_random_uuid(),'MF-01','Demo Member','Main',
        '${agent}', 'Agent A', '9000000000', 'PL-2026-000001');
      INSERT INTO personal_loan_accounts VALUES (gen_random_uuid(), '${loan}',1);
    `);
    const query = db.query.bind(db);
    vi.spyOn(pool, "connect").mockResolvedValue({ query, release: vi.fn() } as never);
    vi.spyOn(pool, "query").mockImplementation(query);
    app = await buildApp();
    app.post<{ Body: {userId: string; agentLogin: boolean} }>("/session", async req => {
      req.session.userId = req.body.userId;
      req.session.role = req.body.userId === admin ? "admin" : "employee";
      req.session.agentLogin = req.body.agentLogin;
      return { ok: true };
    });
    mobile = await session(agent, true);
    employee = await session(agent);
    panel = await session(reviewer);
    manager = await session(admin);
  });

  beforeEach(async () => {
    await db.query(`
      TRUNCATE pg_temp.employee_permissions, pg_temp.personal_loan_installments,
               pg_temp.personal_loan_repayments, pg_temp.mobile_emi_payments, pg_temp.email_notification_outbox;
      UPDATE personal_loan_applications SET assigned_employee_id = '${agent}';
      UPDATE personal_loan_accounts SET collector_id = NULL;
      INSERT INTO employee_permissions VALUES ('${agent}', 'personal_loans.read'), ('${agent}', 'mobile_payments.submit'),
                                               ('${reviewer}', 'mobile_payments.review');
      INSERT INTO personal_loan_installments(account_id,installment_number,due_date,amount)
        SELECT id, n, CURRENT_DATE + n, 100 FROM personal_loan_accounts CROSS JOIN generate_series(1,2) n;
    `);
  });

  afterAll(async () => {
    await app?.close();
    vi.restoreAllMocks();
    db?.release(true);
  });

  it("scopes search, details and submissions to the officer or current collector ID", async () => {
    const list = async (cookie: string) => (await app.inject({
      url: "/api/personal-loan-accounts?search=MF-01&status=Active", headers: { cookie },
    })).json();
    const assign = (cookie: string, collectorId: string | null) => app.inject({
      method: "PUT", url: `/api/personal-loan-accounts/${loan}/collector`, headers: { cookie }, payload: { collectorId },
    });
    expect(await list(mobile)).toMatchObject({ total: 1, data: [{ id: loan }] });
    // A matching display name is insufficient once the assignment ID changes.
    await db.query("UPDATE personal_loan_applications SET assigned_employee_id = $1", [reviewer]);
    expect(await list(mobile)).toMatchObject({ total: 0, data: [] });
    expect(await list(manager)).toMatchObject({ total: 1 });
    expect((await app.inject({ url: `/api/personal-loan-accounts/${loan}`, headers: { cookie: mobile } })).statusCode).toBe(404);
    expect((await post(mobile, submitPath, payment)).statusCode).toBe(403);
    expect((await post(employee, submitPath, payment)).statusCode).toBe(403);
    expect((await assign(employee, agent)).statusCode).toBe(403);
    expect((await assign(manager, reviewer)).statusCode).toBe(409);
    expect((await assign(manager, agent)).statusCode).toBe(200);
    expect(await list(mobile)).toMatchObject({ total: 1 });
    expect((await post(mobile, submitPath, payment)).statusCode).toBe(200);
    expect((await assign(manager, null)).statusCode).toBe(200);
    expect((await post(mobile, submitPath, { ...payment, amount: 5, requestKey: "after-reassignment" })).statusCode).toBe(403);
    expect((await db.query("SELECT * FROM mobile_emi_payments")).rowCount).toBe(1);
  });

  it("isolates submissions and posts exactly once under the collecting agent after approval", async () => {
    const submit = await post(mobile, submitPath, payment);
    expect(submit.statusCode, submit.body).toBe(200);
    const { id } = submit.json();
    expect(submit.json().status).toBe("Pending");
    expect((await post(mobile, submitPath, payment)).json().id).toBe(id);
    expect((await post(mobile, submitPath, { ...payment, amount: 10 })).statusCode).toBe(409);
    expect((await post(mobile, submitPath, { ...payment, requestKey: "test-request-002" })).statusCode).toBe(409);
    expect((await post(mobile, submitPath, { ...payment, paymentMethod: "UPI" })).statusCode).toBe(400);
    const url = `/api/mobile-payments/${id}/review`;
    const accept = { decision: "Accepted" };
    expect((await post(employee, url, accept)).statusCode).toBe(403);
    expect((await app.inject({ url: "/api/mobile-payments", headers: { cookie: mobile } })).statusCode).toBe(403);
    await db.query("INSERT INTO employee_permissions VALUES ($1,'mobile_payments.review'),($1,'collections.record')", [agent]);
    expect((await post(employee, url, accept)).statusCode).toBe(403);
    expect((await post(mobile, submitPath.replace("mobile-payments","repayments"), payment)).statusCode).toBe(403);
    expect((await db.query("SELECT * FROM personal_loan_repayments")).rowCount).toBe(0);
    expect((await db.query("SELECT * FROM email_notification_outbox")).rowCount).toBe(0);
    const list = await app.inject({ url: "/api/mobile-payments?status=Pending", headers: { cookie: panel } });
    expect(list.json().data).toMatchObject([{ id, due: 200, amount: 125.25, agentName: "Agent A" }]);
    const approved = await post(panel, url, accept);
    expect(approved.statusCode, approved.body).toBe(200);
    expect((await post(manager, url, accept)).statusCode).toBe(409);
    const repaymentId = approved.json().repaymentId;
    expect((await db.query("SELECT * FROM personal_loan_repayments")).rows).toMatchObject([
      { id: repaymentId, received_by: agent, amount: "125.25" },
    ]);
    expect((await db.query("SELECT * FROM personal_loan_installments ORDER BY installment_number")).rows)
      .toMatchObject([{ paid_amount: "100.00", status: "Paid" }, { paid_amount: "25.25", status: "Partial" }]);
    expect((await db.query("SELECT * FROM email_notification_outbox")).rows).toMatchObject([{ reference_id: repaymentId }]);
    const mine = await app.inject({ url: "/api/mobile-payments/mine", headers: { cookie: mobile } });
    expect(mine.json().data).toMatchObject([{ status: "Accepted", reviewerName: "Reviewer B", repaymentId }]);
  });

  it("allows existing collectors to submit but requires a panel session to review", async () => {
    await db.query("UPDATE employee_permissions SET permission = 'collections.record' WHERE permission = 'mobile_payments.submit'");
    const submitted = await post(mobile, submitPath, payment);
    expect(submitted.statusCode).toBe(200);
    const url = `/api/mobile-payments/${submitted.json().id}/review`;
    const mobileReviewer = await session(reviewer, true);
    expect((await post(mobileReviewer, url, { decision: "Accepted" })).statusCode).toBe(403);
    expect((await post(manager, url, { decision: "Accepted" })).statusCode).toBe(200);
  });

  it("keeps an over-balance request pending and rejects it without a ledger or email change", async () => {
    const submitted = await post(mobile, submitPath, { ...payment, requestKey: "test-request-003", amount: 50 });
    const url = `/api/mobile-payments/${submitted.json().id}/review`;
    const before = await db.query("SELECT * FROM personal_loan_repayments");
    const outbox = await db.query("SELECT * FROM email_notification_outbox");
    await db.query("UPDATE personal_loan_installments SET paid_amount = amount, status = 'Paid'");
    expect((await post(manager, url, { decision: "Accepted" })).statusCode).toBe(409);
    expect((await post(manager, url, { decision: "Rejected" })).statusCode).toBe(400);
    const denied = await post(manager, url, { decision: "Rejected", reason: "Already paid" });
    expect(denied.json()).toMatchObject({ status: "Rejected", repaymentId: null });
    expect((await db.query("SELECT * FROM personal_loan_repayments")).rows).toEqual(before.rows);
    expect((await db.query("SELECT * FROM email_notification_outbox")).rows).toEqual(outbox.rows);
  });
});
