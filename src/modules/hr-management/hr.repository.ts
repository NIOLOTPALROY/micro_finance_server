import type { PoolClient } from "pg";
import { pool } from "../../shared/database/pool";
import type {
    AttendanceRecord,
    AttendanceStatus,
    CreateLeaveRequestInput,
    CreateOfferLetterInput,
    CreateSalaryRecordInput,
    HrReport,
    JoiningLetter,
    LeaveRequest,
    LeaveStatus,
    OfferLetter,
    SalaryComponent,
    SalaryMethod,
    SalaryRecord,
    SalarySlip,
    UpdateSalaryRecordInput,
    UpdateSalarySlipInput,
    UpsertAttendanceInput,
} from "./hr.types";

type ActorId = string;

const offerColumns = `o.id, o.offer_number, o.employee_id, o.candidate_name,
  o.candidate_email, o.mobile_number, o.designation, o.department, o.branch_id,
  b.name AS branch_name, o.issue_date, o.joining_date,
  o.offered_salary::float8 AS offered_salary, o.status, o.created_at, o.updated_at`;
const joiningColumns = `j.id, j.letter_number, j.employee_id, p.employee_number,
  u.name AS employee_name, u.email, p.mobile_number, p.designation, p.department,
  b.name AS branch_name, j.issue_date, j.joining_date, j.status,
  j.created_at, j.updated_at`;
const attendanceColumns = `a.id, a.employee_id, p.employee_number, u.name AS employee_name,
  b.name AS branch_name, a.attendance_date, a.status, a.check_in, a.check_out, a.notes`;
const leaveColumns = `l.id, l.employee_id, p.employee_number, u.name AS employee_name,
  b.name AS branch_name, l.leave_type, l.start_date, l.end_date, l.days::float8 AS days,
  l.reason, l.status, l.review_note, reviewer.name AS reviewed_by_name,
  l.reviewed_at, l.created_at`;
const salaryRecordColumns = `s.id, s.employee_id, p.employee_number, u.name AS employee_name,
  b.name AS branch_name, s.salary_method, s.basic_salary::float8 AS basic_salary,
  s.allowances, s.deductions, s.effective_date, s.notes, s.created_at`;
const salarySlipColumns = `ss.id, ss.employee_id, p.employee_number, u.name AS employee_name,
  b.name AS branch_name, ss.salary_month, ss.basic_salary::float8 AS basic_salary,
  ss.allowances, ss.deductions, ss.gross_salary::float8 AS gross_salary,
  ss.net_salary::float8 AS net_salary, ss.paid_days::float8 AS paid_days,
  ss.payment_status, ss.payment_date, ss.created_at`;

const salaryRecordJoins = `FROM hr_salary_records s
  JOIN employee_profiles p ON p.employee_id = s.employee_id
  JOIN users u ON u.id = s.employee_id
  LEFT JOIN branches b ON b.id = u.branch_id`;
const salarySlipJoins = `FROM hr_salary_slips ss
  JOIN employee_profiles p ON p.employee_id = ss.employee_id
  JOIN users u ON u.id = ss.employee_id
  LEFT JOIN branches b ON b.id = u.branch_id`;

function monthStart(month: string): string {
    return `${month}-01`;
}

async function rollbackAndRethrow(client: PoolClient, error: unknown): Promise<never> {
    try {
        await client.query("ROLLBACK");
    } catch (rollbackError) {
        throw new AggregateError(
            [error, rollbackError],
            "HR workflow transaction failed and rollback also failed",
        );
    }
    throw error;
}

export class HrRepository {
    static async listOfferLetters(): Promise<OfferLetter[]> {
        const result = await pool.query<OfferLetter>(
            `SELECT ${offerColumns}
       FROM hr_offer_letters o
       JOIN branches b ON b.id = o.branch_id
       ORDER BY o.created_at DESC, o.id DESC`,
        );
        return result.rows;
    }

    static async createOfferLetter(
        input: CreateOfferLetterInput,
        actorId: ActorId,
    ): Promise<OfferLetter> {
        const result = await pool.query<OfferLetter>(
            `WITH inserted AS (
         INSERT INTO hr_offer_letters (
           employee_id, candidate_name, candidate_email, mobile_number,
           designation, department, branch_id, issue_date, joining_date,
           offered_salary, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *
       )
       SELECT ${offerColumns.replaceAll("o.", "inserted.")}
       FROM inserted JOIN branches b ON b.id = inserted.branch_id`,
            [
                input.employee_id ?? null,
                input.candidate_name.trim(),
                input.candidate_email?.trim().toLowerCase() ?? null,
                input.mobile_number?.trim() || null,
                input.designation.trim(),
                input.department.trim(),
                input.branch_id,
                input.issue_date,
                input.joining_date,
                input.offered_salary ?? null,
                actorId,
            ],
        );
        const letter = result.rows[0];
        if (!letter) throw new Error("Created offer letter could not be loaded");
        return letter;
    }

    static async updateOfferLetterStatus(
        id: string,
        status: Exclude<OfferLetter["status"], "draft">,
    ): Promise<OfferLetter | undefined> {
        const result = await pool.query<OfferLetter>(
            `UPDATE hr_offer_letters
       SET status = $2, updated_at = NOW()
       WHERE id = $1
         AND (
           (status = 'draft' AND $2 = 'sent')
           OR (status = 'sent' AND $2 IN ('accepted', 'declined', 'withdrawn'))
         )
       RETURNING id`,
            [id, status],
        );
        if (!result.rows[0]) return undefined;
        return this.findOfferLetter(id);
    }

    private static async findOfferLetter(id: string): Promise<OfferLetter | undefined> {
        const result = await pool.query<OfferLetter>(
            `SELECT ${offerColumns}
       FROM hr_offer_letters o
       JOIN branches b ON b.id = o.branch_id
       WHERE o.id = $1`,
            [id],
        );
        return result.rows[0];
    }

    static async listJoiningLetters(): Promise<JoiningLetter[]> {
        const result = await pool.query<JoiningLetter>(
            `SELECT ${joiningColumns}
       FROM hr_joining_letters j
       JOIN employee_profiles p ON p.employee_id = j.employee_id
       JOIN users u ON u.id = j.employee_id
       LEFT JOIN branches b ON b.id = u.branch_id
       ORDER BY j.created_at DESC, j.id DESC`,
        );
        return result.rows;
    }

    static async createJoiningLetter(
        employeeId: string,
        issueDate: string,
        joiningDate: string,
        actorId: ActorId,
    ): Promise<JoiningLetter> {
        const result = await pool.query<JoiningLetter>(
            `WITH inserted AS (
         INSERT INTO hr_joining_letters (employee_id, issue_date, joining_date, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING *
       )
       SELECT ${joiningColumns.replaceAll("j.", "inserted.")}
       FROM inserted
       JOIN employee_profiles p ON p.employee_id = inserted.employee_id
       JOIN users u ON u.id = inserted.employee_id
       LEFT JOIN branches b ON b.id = u.branch_id`,
            [employeeId, issueDate, joiningDate, actorId],
        );
        const letter = result.rows[0];
        if (!letter) throw new Error("Created joining letter could not be loaded");
        return letter;
    }

    static async acknowledgeJoiningLetter(id: string): Promise<JoiningLetter | undefined> {
        const updated = await pool.query<{ id: string }>(
            `UPDATE hr_joining_letters
       SET status = 'acknowledged', updated_at = NOW()
       WHERE id = $1 AND status = 'issued'
       RETURNING id`,
            [id],
        );
        if (!updated.rows[0]) return undefined;
        const result = await pool.query<JoiningLetter>(
            `SELECT ${joiningColumns}
       FROM hr_joining_letters j
       JOIN employee_profiles p ON p.employee_id = j.employee_id
       JOIN users u ON u.id = j.employee_id
       LEFT JOIN branches b ON b.id = u.branch_id
       WHERE j.id = $1`,
            [id],
        );
        return result.rows[0];
    }

    static async listAttendance(month: string): Promise<AttendanceRecord[]> {
        const result = await pool.query<AttendanceRecord>(
            `SELECT ${attendanceColumns}
       FROM hr_attendance a
       JOIN employee_profiles p ON p.employee_id = a.employee_id
       JOIN users u ON u.id = a.employee_id
       LEFT JOIN branches b ON b.id = u.branch_id
       WHERE a.attendance_date >= $1::date
         AND a.attendance_date < ($1::date + INTERVAL '1 month')
       ORDER BY a.attendance_date DESC, u.name, a.id`,
            [monthStart(month)],
        );
        return result.rows;
    }

    static async upsertAttendance(
        input: UpsertAttendanceInput,
        actorId: ActorId,
    ): Promise<AttendanceRecord> {
        const result = await pool.query<AttendanceRecord>(
            `WITH saved AS (
         INSERT INTO hr_attendance (
           employee_id, attendance_date, status, check_in, check_out, notes, marked_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (employee_id, attendance_date) DO UPDATE SET
           status = EXCLUDED.status,
           check_in = EXCLUDED.check_in,
           check_out = EXCLUDED.check_out,
           notes = EXCLUDED.notes,
           marked_by = EXCLUDED.marked_by,
           updated_at = NOW()
         RETURNING *
       )
       SELECT ${attendanceColumns.replaceAll("a.", "saved.")}
       FROM saved
       JOIN employee_profiles p ON p.employee_id = saved.employee_id
       JOIN users u ON u.id = saved.employee_id
       LEFT JOIN branches b ON b.id = u.branch_id`,
            [
                input.employee_id,
                input.attendance_date,
                input.status,
                input.check_in ?? null,
                input.check_out ?? null,
                input.notes?.trim() || null,
                actorId,
            ],
        );
        const attendance = result.rows[0];
        if (!attendance) throw new Error("Saved attendance record could not be loaded");
        return attendance;
    }

    static async listLeaveRequests(): Promise<LeaveRequest[]> {
        const result = await pool.query<LeaveRequest>(
            `SELECT ${leaveColumns}
       FROM hr_leave_requests l
       JOIN employee_profiles p ON p.employee_id = l.employee_id
       JOIN users u ON u.id = l.employee_id
       LEFT JOIN branches b ON b.id = u.branch_id
       LEFT JOIN users reviewer ON reviewer.id = l.reviewed_by
       ORDER BY (l.status = 'pending') DESC, l.created_at DESC, l.id DESC`,
        );
        return result.rows;
    }

    static async createLeaveRequest(
        input: CreateLeaveRequestInput,
        actorId: ActorId,
    ): Promise<LeaveRequest> {
        const result = await pool.query<LeaveRequest>(
            `WITH inserted AS (
         INSERT INTO hr_leave_requests (
           employee_id, leave_type, start_date, end_date, days, reason, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *
       )
       SELECT ${leaveColumns.replaceAll("l.", "inserted.")}
       FROM inserted
       JOIN employee_profiles p ON p.employee_id = inserted.employee_id
       JOIN users u ON u.id = inserted.employee_id
       LEFT JOIN branches b ON b.id = u.branch_id
       LEFT JOIN users reviewer ON reviewer.id = inserted.reviewed_by`,
            [
                input.employee_id,
                input.leave_type.trim(),
                input.start_date,
                input.end_date,
                input.days,
                input.reason.trim(),
                actorId,
            ],
        );
        const leave = result.rows[0];
        if (!leave) throw new Error("Created leave request could not be loaded");
        return leave;
    }

    static async reviewLeaveRequest(
        id: string,
        status: Exclude<LeaveStatus, "pending">,
        reviewNote: string | null | undefined,
        actorId: ActorId,
    ): Promise<LeaveRequest | undefined> {
        const result = await pool.query<{ id: string }>(
            `UPDATE hr_leave_requests
       SET status = $2, review_note = $3, reviewed_by = $4,
           reviewed_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND status = 'pending'
       RETURNING id`,
            [id, status, reviewNote?.trim() || null, actorId],
        );
        if (!result.rows[0]) return undefined;
        const leave = await pool.query<LeaveRequest>(
            `SELECT ${leaveColumns}
       FROM hr_leave_requests l
       JOIN employee_profiles p ON p.employee_id = l.employee_id
       JOIN users u ON u.id = l.employee_id
       LEFT JOIN branches b ON b.id = u.branch_id
       LEFT JOIN users reviewer ON reviewer.id = l.reviewed_by
       WHERE l.id = $1`,
            [id],
        );
        return leave.rows[0];
    }

    static async listSalaryRecords(): Promise<SalaryRecord[]> {
        const result = await pool.query<SalaryRecord>(
            `SELECT ${salaryRecordColumns}
       ${salaryRecordJoins}
       ORDER BY s.effective_date DESC, u.name, s.id DESC`,
        );
        return result.rows;
    }

    static async createSalaryRecord(
        input: CreateSalaryRecordInput,
        actorId: ActorId,
    ): Promise<SalaryRecord> {
        const result = await pool.query<{ id: string }>(
            `INSERT INTO hr_salary_records (
         employee_id, salary_method, basic_salary, allowances, deductions,
         effective_date, notes, created_by
       )
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)
       RETURNING id`,
            [
                input.employee_id,
                input.salary_method,
                input.basic_salary,
                JSON.stringify(input.allowances),
                JSON.stringify(input.deductions),
                input.effective_date,
                input.notes?.trim() || null,
                actorId,
            ],
        );
        const id = result.rows[0]?.id;
        if (!id) throw new Error("Salary record insert did not return an ID");
        return this.findSalaryRecord(id);
    }

    static async updateSalaryRecord(
        id: string,
        input: UpdateSalaryRecordInput,
    ): Promise<SalaryRecord | undefined> {
        const fields: string[] = [];
        const values: unknown[] = [id];
        const add = (column: string, value: unknown, cast = "") => {
            values.push(value);
            fields.push(`${column} = $${values.length}${cast}`);
        };
        if (input.salary_method !== undefined) add("salary_method", input.salary_method);
        if (input.basic_salary !== undefined) add("basic_salary", input.basic_salary);
        if (input.allowances !== undefined) {
            add("allowances", JSON.stringify(input.allowances), "::jsonb");
        }
        if (input.deductions !== undefined) {
            add("deductions", JSON.stringify(input.deductions), "::jsonb");
        }
        if (input.effective_date !== undefined) add("effective_date", input.effective_date);
        if (input.notes !== undefined) add("notes", input.notes?.trim() || null);
        if (!fields.length) return undefined;

        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const current = await client.query<{ id: string }>(
                `SELECT id FROM hr_salary_records WHERE id = $1 FOR UPDATE`,
                [id],
            );
            if (!current.rows[0]) {
                await client.query("ROLLBACK");
                return undefined;
            }
            const slip = await client.query(
                "SELECT 1 FROM hr_salary_slips WHERE salary_record_id = $1 LIMIT 1",
                [id],
            );
            if (slip.rowCount) {
                const conflict = new Error("Salary record cannot change after payroll was generated.");
                Object.assign(conflict, { code: "HR_PAYROLL_SNAPSHOT" });
                throw conflict;
            }
            await client.query(
                `UPDATE hr_salary_records SET ${fields.join(", ")}, updated_at = NOW()
         WHERE id = $1`,
                values,
            );
            await client.query("COMMIT");
        } catch (error) {
            return rollbackAndRethrow(client, error);
        } finally {
            client.release();
        }
        return this.findSalaryRecord(id);
    }

    private static async findSalaryRecord(id: string): Promise<SalaryRecord> {
        const result = await pool.query<SalaryRecord>(
            `SELECT ${salaryRecordColumns}
       ${salaryRecordJoins}
       WHERE s.id = $1`,
            [id],
        );
        const record = result.rows[0];
        if (!record) throw new Error("Saved salary record could not be loaded");
        return record;
    }

    static async listSalarySlips(month: string): Promise<SalarySlip[]> {
        const result = await pool.query<SalarySlip>(
            `SELECT ${salarySlipColumns}
       ${salarySlipJoins}
       WHERE ss.salary_month = $1::date
       ORDER BY u.name, ss.id`,
            [monthStart(month)],
        );
        return result.rows;
    }

    static async generateSalarySlips(
        month: string,
        actorId: ActorId,
    ): Promise<{ data: SalarySlip[]; generated_count: number }> {
        const startDate = monthStart(month);
        let generatedCount = 0;
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const payrollEmployees = await client.query<{
                employee_id: string;
                salary_record_id: string;
                salary_method: SalaryMethod;
                basic_salary: number;
                allowances: SalaryComponent[];
                deductions: SalaryComponent[];
                paid_days: number;
            }>(
                `SELECT DISTINCT ON (s.employee_id)
           s.employee_id, s.id AS salary_record_id, s.salary_method,
           s.basic_salary::float8 AS basic_salary, s.allowances, s.deductions,
           COALESCE(att.paid_days, 0)::float8 AS paid_days
         FROM hr_salary_records s
         JOIN users u ON u.id = s.employee_id AND u.role = 'employee'
           AND COALESCE(u.employee_status, 'inactive') = 'active'
         LEFT JOIN LATERAL (
           SELECT SUM(CASE
             WHEN a.status IN ('present', 'holiday', 'weekly_off') THEN 1
             WHEN a.status = 'half_day' THEN 0.5
             ELSE 0
           END) AS paid_days
           FROM hr_attendance a
           WHERE a.employee_id = s.employee_id
             AND a.attendance_date >= $1::date
             AND a.attendance_date < ($1::date + INTERVAL '1 month')
         ) att ON TRUE
         WHERE s.effective_date < ($1::date + INTERVAL '1 month')
           AND NOT EXISTS (
             SELECT 1 FROM hr_salary_slips existing
             WHERE existing.employee_id = s.employee_id
               AND existing.salary_month = $1::date
           )
         ORDER BY s.employee_id, s.effective_date DESC, s.created_at DESC`,
                [startDate],
            );
            const daysInMonth = new Date(
                Number(month.slice(0, 4)),
                Number(month.slice(5, 7)),
                0,
            ).getDate();
            for (const employee of payrollEmployees.rows) {
                const allowanceTotal = employee.allowances.reduce((sum, item) => sum + Number(item.amount), 0);
                const deductionTotal = employee.deductions.reduce((sum, item) => sum + Number(item.amount), 0);
                const paidDays = Math.min(daysInMonth, Number(employee.paid_days));
                const basic = employee.salary_method === "attendance_based"
                    ? employee.basic_salary * paidDays / daysInMonth
                    : employee.basic_salary;
                const gross = Number((basic + allowanceTotal).toFixed(2));
                const net = Number((gross - deductionTotal).toFixed(2));
                if (net < 0) {
                    throw Object.assign(
                        new Error(`Deductions exceed gross salary for employee ${employee.employee_id}.`),
                        { code: "HR_INVALID_PAYROLL" },
                    );
                }
                const inserted = await client.query(
                    `INSERT INTO hr_salary_slips (
             employee_id, salary_record_id, salary_month, basic_salary, allowances,
             deductions, gross_salary, net_salary, paid_days, created_by
           )
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10)
           ON CONFLICT (employee_id, salary_month) DO NOTHING`,
                    [
                        employee.employee_id,
                        employee.salary_record_id,
                        startDate,
                        Number(basic.toFixed(2)),
                        JSON.stringify(employee.allowances),
                        JSON.stringify(employee.deductions),
                        gross,
                        net,
                        paidDays,
                        actorId,
                    ],
                );
                generatedCount += inserted.rowCount ?? 0;
            }
            await client.query("COMMIT");
        } catch (error) {
            return rollbackAndRethrow(client, error);
        } finally {
            client.release();
        }
        return { data: await this.listSalarySlips(month), generated_count: generatedCount };
    }

    static async updateSalarySlip(
        id: string,
        input: UpdateSalarySlipInput,
    ): Promise<SalarySlip | undefined> {
        const result = await pool.query<{ id: string }>(
            `UPDATE hr_salary_slips
       SET payment_status = $2,
           paid_days = COALESCE($3, paid_days),
           payment_date = CASE
             WHEN $2 = 'paid' THEN COALESCE($4::date, CURRENT_DATE)
             ELSE NULL
           END,
           updated_at = NOW()
       WHERE id = $1
         AND (
           ($2 = 'approved' AND payment_status = 'draft')
           OR ($2 = 'paid' AND payment_status = 'approved')
         )
       RETURNING id`,
            [id, input.payment_status, input.paid_days ?? null, input.payment_date ?? null],
        );
        if (!result.rows[0]) return undefined;
        const slip = await pool.query<SalarySlip>(
            `SELECT ${salarySlipColumns}
       ${salarySlipJoins}
       WHERE ss.id = $1`,
            [id],
        );
        return slip.rows[0];
    }

    static async getReport(month: string): Promise<HrReport> {
        const startDate = monthStart(month);
        const employeeTotals = await pool.query<{
            employee_count: number;
            active_employee_count: number;
            inactive_employee_count: number;
        }>(
            `SELECT COUNT(*)::int AS employee_count,
         COUNT(*) FILTER (
           WHERE COALESCE(u.employee_status, 'inactive') = 'active'
         )::int AS active_employee_count,
         COUNT(*) FILTER (
           WHERE COALESCE(u.employee_status, 'inactive') <> 'active'
         )::int AS inactive_employee_count
       FROM users u WHERE u.role = 'employee'`,
        );
        const branches = await pool.query<{ branch_name: string; count: number }>(
            `SELECT COALESCE(b.name, 'Unassigned') AS branch_name, COUNT(*)::int AS count
       FROM users u JOIN employee_profiles p ON p.employee_id = u.id
       LEFT JOIN branches b ON b.id = u.branch_id
       WHERE u.role = 'employee'
       GROUP BY COALESCE(b.name, 'Unassigned')
       ORDER BY branch_name`,
        );
        const departments = await pool.query<{ department: string; count: number }>(
            `SELECT COALESCE(NULLIF(p.department, ''), 'Unassigned') AS department,
         COUNT(*)::int AS count
       FROM users u JOIN employee_profiles p ON p.employee_id = u.id
       WHERE u.role = 'employee'
       GROUP BY COALESCE(NULLIF(p.department, ''), 'Unassigned')
       ORDER BY department`,
        );
        const attendance = await pool.query<{ status: AttendanceStatus; count: number }>(
            `SELECT status, COUNT(*)::int AS count FROM hr_attendance
       WHERE attendance_date >= $1::date
         AND attendance_date < ($1::date + INTERVAL '1 month')
       GROUP BY status ORDER BY status`,
            [startDate],
        );
        const leaveRequests = await pool.query<{ status: LeaveStatus; count: number }>(
            `SELECT status, COUNT(*)::int AS count FROM hr_leave_requests
       WHERE created_at >= $1::date
         AND created_at < ($1::date + INTERVAL '1 month')
       GROUP BY status ORDER BY status`,
            [startDate],
        );
        const payroll = await pool.query<{
            slip_count: number;
            gross_total: number;
            net_total: number;
            paid_count: number;
        }>(
            `SELECT COUNT(*)::int AS slip_count,
         COALESCE(SUM(gross_salary), 0)::float8 AS gross_total,
         COALESCE(SUM(net_salary), 0)::float8 AS net_total,
         COUNT(*) FILTER (WHERE payment_status = 'paid')::int AS paid_count
       FROM hr_salary_slips WHERE salary_month = $1::date`,
            [startDate],
        );

        return {
            month,
            ...(employeeTotals.rows[0] ?? {
                employee_count: 0,
                active_employee_count: 0,
                inactive_employee_count: 0,
            }),
            branch_headcount: branches.rows,
            department_headcount: departments.rows,
            attendance: attendance.rows,
            leave_requests: leaveRequests.rows,
            payroll: payroll.rows[0] ?? {
                slip_count: 0,
                gross_total: 0,
                net_total: 0,
                paid_count: 0,
            },
        };
    }
}
