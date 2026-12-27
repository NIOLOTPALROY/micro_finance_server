import type { PoolClient, QueryResultRow } from "pg";
import { pool } from "../../shared/database/pool";
import type {
  CapitalContribution,
  CapitalContributionInput,
  CompanyDirector,
  CompanyDirectorInput,
  CompanyDirectorUpdate,
  ContributionVerificationInput,
} from "./company.types";

export class CompanyManagementError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "CompanyManagementError";
  }
}

interface DirectorRow extends QueryResultRow {
  id: string;
  name: string;
  designation: CompanyDirector["designation"];
  investment: string;
  is_active: boolean;
}

interface ContributionRow extends QueryResultRow {
  id: string;
  director_id: string;
  director_name: string;
  amount: string;
  contribution_date: string;
  contribution_type: CapitalContribution["contributionType"];
  bank_transaction_reference: string;
  payment_method: CapitalContribution["paymentMethod"];
  supporting_document_reference: string | null;
  verification_status: CapitalContribution["verificationStatus"];
  remarks: string | null;
  created_at: Date | string;
  verified_at: Date | string | null;
  verified_by_name: string | null;
}

const contributionSelect = `
  SELECT c.id, c.director_id, d.name AS director_name, c.amount::text,
         c.contribution_date::text, c.contribution_type,
         c.bank_transaction_reference, c.payment_method,
         c.supporting_document_reference, c.verification_status,
         c.remarks, c.created_at, c.verified_at, reviewer.name AS verified_by_name
  FROM company_capital_contributions c
  JOIN company_directors d ON d.id = c.director_id
  LEFT JOIN users reviewer ON reviewer.id = c.verified_by`;

function mapDirector(row: DirectorRow): CompanyDirector {
  return {
    id: row.id,
    name: row.name,
    designation: row.designation,
    investment: row.investment,
    isActive: row.is_active,
  };
}

function mapContribution(row: ContributionRow): CapitalContribution {
  return {
    id: row.id,
    directorId: row.director_id,
    directorName: row.director_name,
    amount: row.amount,
    contributionDate: row.contribution_date,
    contributionType: row.contribution_type,
    bankTransactionReference: row.bank_transaction_reference,
    paymentMethod: row.payment_method,
    ...(row.supporting_document_reference
      ? { supportingDocumentReference: row.supporting_document_reference }
      : {}),
    verificationStatus: row.verification_status,
    ...(row.remarks ? { remarks: row.remarks } : {}),
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(row.created_at).toISOString(),
    ...(row.verified_at
      ? {
          verifiedAt: row.verified_at instanceof Date
            ? row.verified_at.toISOString()
            : new Date(row.verified_at).toISOString(),
        }
      : {}),
    ...(row.verified_by_name ? { verifiedBy: row.verified_by_name } : {}),
  };
}

async function rollbackAndRethrow(client: PoolClient, error: unknown): Promise<never> {
  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    throw new AggregateError(
      [error, rollbackError],
      "Company management transaction failed and rollback also failed",
    );
  }
  throw error;
}

export class CompanyRepository {
  static async dashboard(): Promise<{
    name: string;
    directors: CompanyDirector[];
    metrics: {
      verifiedCapital: string;
      activeDirectors: number;
      loansDisbursed: number;
      activeClients: number;
    };
    monthlyDisbursements: Array<{ month: string; growth: number }>;
  }> {
    const [directorsResult, metricsResult, growthResult] = await Promise.all([
      pool.query<DirectorRow>(
        `SELECT d.id, d.name, d.designation, d.is_active,
                COALESCE(SUM(c.amount) FILTER (
                  WHERE c.verification_status = 'Verified'
                ), 0)::text AS investment
         FROM company_directors d
         LEFT JOIN company_capital_contributions c ON c.director_id = d.id
         WHERE d.is_active = TRUE
         GROUP BY d.id
         ORDER BY d.name`,
      ),
      pool.query<{
        verified_capital: string;
        active_directors: number;
        loans_disbursed: string;
        active_clients: string;
      }>(
        `SELECT
           COALESCE((SELECT SUM(amount) FROM company_capital_contributions
                     WHERE verification_status = 'Verified'), 0)::text AS verified_capital,
           (SELECT COUNT(*) FROM company_directors WHERE is_active = TRUE)::int AS active_directors,
           (SELECT COUNT(*) FROM personal_loan_accounts)::text AS loans_disbursed,
           (SELECT COUNT(*) FROM users
            WHERE role = 'member' AND member_status IN ('active', 'approved'))::text AS active_clients`,
      ),
      pool.query<{ month: string; total: string }>(
        `SELECT TO_CHAR(date_trunc('month', loan_date), 'Mon') AS month,
                COALESCE(SUM(amount), 0)::text AS total
         FROM personal_loan_accounts
         WHERE loan_date >= date_trunc('month', CURRENT_DATE) - INTERVAL '11 months'
         GROUP BY date_trunc('month', loan_date)
         ORDER BY date_trunc('month', loan_date)`,
      ),
    ]);
    const metrics = metricsResult.rows[0];
    if (!metrics) throw new Error("Company dashboard metrics were not returned.");
    return {
      name: "Company overview",
      directors: directorsResult.rows.map(mapDirector),
      metrics: {
        verifiedCapital: metrics.verified_capital,
        activeDirectors: metrics.active_directors,
        loansDisbursed: Number(metrics.loans_disbursed),
        activeClients: Number(metrics.active_clients),
      },
      monthlyDisbursements: growthResult.rows.map((row) => ({
        month: row.month,
        growth: Number(row.total),
      })),
    };
  }

  static async listDirectors(): Promise<CompanyDirector[]> {
    const result = await pool.query<DirectorRow>(
      `SELECT d.id, d.name, d.designation, d.is_active,
              COALESCE(SUM(c.amount) FILTER (
                WHERE c.verification_status = 'Verified'
              ), 0)::text AS investment
       FROM company_directors d
       LEFT JOIN company_capital_contributions c ON c.director_id = d.id
       WHERE d.is_active = TRUE
       GROUP BY d.id
       ORDER BY d.name`,
    );
    return result.rows.map(mapDirector);
  }

  static async createDirector(
    actorId: string,
    input: CompanyDirectorInput,
  ): Promise<CompanyDirector> {
    const result = await pool.query<DirectorRow>(
      `INSERT INTO company_directors (name, designation, created_by)
       VALUES ($1, $2, $3)
       RETURNING id, name, designation, is_active, '0'::text AS investment`,
      [input.name.trim(), input.designation, actorId],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Created company director was not returned.");
    return mapDirector(row);
  }

  static async updateDirector(
    id: string,
    input: CompanyDirectorUpdate,
  ): Promise<CompanyDirector | undefined> {
    const result = await pool.query<DirectorRow>(
      `UPDATE company_directors d
       SET name = COALESCE($2, d.name),
           designation = COALESCE($3, d.designation),
           is_active = COALESCE($4, d.is_active),
           updated_at = NOW()
       WHERE d.id = $1
       RETURNING d.id, d.name, d.designation, d.is_active,
         COALESCE((SELECT SUM(c.amount) FROM company_capital_contributions c
                   WHERE c.director_id = d.id
                     AND c.verification_status = 'Verified'), 0)::text AS investment`,
      [
        id,
        input.name?.trim() || null,
        input.designation ?? null,
        input.isActive ?? null,
      ],
    );
    const row = result.rows[0];
    return row ? mapDirector(row) : undefined;
  }

  static async listContributions(filters: {
    status?: string;
    search?: string;
  }): Promise<CapitalContribution[]> {
    const values: unknown[] = [];
    const predicates: string[] = [];
    if (filters.status) {
      values.push(filters.status);
      predicates.push(`c.verification_status = $${values.length}`);
    }
    if (filters.search?.trim()) {
      values.push(`%${filters.search.trim()}%`);
      predicates.push(
        `(d.name ILIKE $${values.length} OR c.bank_transaction_reference ILIKE $${values.length})`,
      );
    }
    const result = await pool.query<ContributionRow>(
      `${contributionSelect}
       ${predicates.length ? `WHERE ${predicates.join(" AND ")}` : ""}
       ORDER BY c.contribution_date DESC, c.created_at DESC`,
      values,
    );
    return result.rows.map(mapContribution);
  }

  static async createContribution(
    actorId: string,
    input: CapitalContributionInput,
  ): Promise<CapitalContribution> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const director = await client.query(
        "SELECT 1 FROM company_directors WHERE id = $1 AND is_active = TRUE FOR SHARE",
        [input.directorId],
      );
      if (director.rowCount !== 1) {
        throw new CompanyManagementError("The selected director is unavailable.", 400);
      }
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO company_capital_contributions (
           director_id, amount, contribution_date, contribution_type,
           bank_transaction_reference, payment_method,
           supporting_document_reference, remarks, created_by
         )
         VALUES ($1, $2::numeric, $3::date, $4, $5, $6, NULLIF($7, ''), NULLIF($8, ''), $9)
         RETURNING id`,
        [
          input.directorId,
          input.amount,
          input.contributionDate,
          input.contributionType,
          input.bankTransactionReference.trim(),
          input.paymentMethod,
          input.supportingDocumentReference?.trim() ?? "",
          input.remarks?.trim() ?? "",
          actorId,
        ],
      );
      const id = inserted.rows[0]?.id;
      if (!id) throw new Error("Created contribution was not returned.");
      await client.query(
        `INSERT INTO company_contribution_events
           (contribution_id, actor_id, previous_status, new_status, remarks)
         VALUES ($1, $2, NULL, 'Pending', NULLIF($3, ''))`,
        [id, actorId, input.remarks?.trim() ?? ""],
      );
      await client.query("COMMIT");
      const result = await pool.query<ContributionRow>(
        `${contributionSelect} WHERE c.id = $1`,
        [id],
      );
      const row = result.rows[0];
      if (!row) throw new Error("Created contribution could not be reloaded.");
      return mapContribution(row);
    } catch (error) {
      return await rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }

  static async verifyContribution(
    actorId: string,
    id: string,
    input: ContributionVerificationInput,
  ): Promise<CapitalContribution | undefined> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query<{ verification_status: string }>(
        `SELECT verification_status
         FROM company_capital_contributions
         WHERE id = $1
         FOR UPDATE`,
        [id],
      );
      const previousStatus = current.rows[0]?.verification_status;
      if (!previousStatus) {
        await client.query("ROLLBACK");
        return undefined;
      }
      if (previousStatus !== "Pending") {
        throw new CompanyManagementError(
          "Only pending contributions can be verified or rejected.",
          409,
        );
      }
      await client.query(
        `UPDATE company_capital_contributions
         SET verification_status = $2, verified_by = $3, verified_at = NOW(),
             remarks = NULLIF($4, ''), updated_at = NOW()
         WHERE id = $1`,
        [id, input.status, actorId, input.remarks.trim()],
      );
      await client.query(
        `INSERT INTO company_contribution_events
           (contribution_id, actor_id, previous_status, new_status, remarks)
         VALUES ($1, $2, $3, $4, NULLIF($5, ''))`,
        [id, actorId, previousStatus, input.status, input.remarks.trim()],
      );
      await client.query("COMMIT");
      const result = await pool.query<ContributionRow>(
        `${contributionSelect} WHERE c.id = $1`,
        [id],
      );
      const row = result.rows[0];
      if (!row) throw new Error("Verified contribution could not be reloaded.");
      return mapContribution(row);
    } catch (error) {
      return await rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }
}
