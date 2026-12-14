import { pool } from "../../shared/database/pool";
import {
  finalizePersonalLoanProofUpload,
} from "./personal-loan-disbursement-proof.storage";
import type {
  PersonalLoanAgentApplicationList,
  PersonalLoanAgentApplicationQuery,
  PersonalLoanAgentApplicationSummary,
  PersonalLoanDisbursementProof,
  PersonalLoanDisbursementProofStatus,
} from "./personal-loan-disbursement-proof.types";

interface AgentApplicationRow {
  application_number: string;
  status: string;
  applicant_name: string;
  member_number: string;
  mobile_number: string;
  branch_name: string;
  requested_amount: string | number;
  application_date: string;
  submitted_at: Date | null;
  created_at: Date;
  assigned_employee: string;
  application_decision_by_name: string | null;
  application_decision_at: Date | null;
  proof_status: PersonalLoanDisbursementProofStatus | null;
}

interface ProofRow {
  id: string;
  application_id: string;
  application_number: string;
  application_status: string;
  uploaded_by: string;
  uploaded_by_name: string;
  file_name: string;
  s3_key: string;
  content_type: string;
  file_size: number;
  status: PersonalLoanDisbursementProofStatus;
  uploaded_at: Date | null;
}

export class PersonalLoanProofNotFoundError extends Error {
  readonly statusCode = 404;

  constructor() {
    super("Personal loan disbursement proof not found");
    this.name = "PersonalLoanProofNotFoundError";
  }
}

export class PersonalLoanProofStateError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = "PersonalLoanProofStateError";
  }
}

function mapProof(row: ProofRow): PersonalLoanDisbursementProof {
  return {
    id: row.id,
    fileName: row.file_name,
    contentType: row.content_type,
    fileSize: row.file_size,
    status: row.status,
    uploadedByName: row.uploaded_by_name,
    uploadedAt: row.uploaded_at?.toISOString() ?? null,
  };
}

export class PersonalLoanDisbursementProofRepository {
  static async findAgentApplications(
    query: Required<Pick<PersonalLoanAgentApplicationQuery, "page" | "limit">> &
      Omit<PersonalLoanAgentApplicationQuery, "page" | "limit">,
  ): Promise<PersonalLoanAgentApplicationList> {
    const filterValues = [
      query.status ?? null,
      query.search?.trim() || null,
    ];
    const [result, countResult] = await Promise.all([
      pool.query<AgentApplicationRow>(
      `SELECT pa.application_number,
              pa.status,
              pa.applicant_name,
              pa.member_number,
              pa.mobile_number,
              pa.branch_name,
              pa.requested_amount,
              pa.application_date,
              pa.submitted_at,
              pa.created_at,
              pa.assigned_employee,
              pa.application_decision_by_name,
              pa.application_decision_at,
              proof.status AS proof_status
       FROM personal_loan_applications AS pa
       LEFT JOIN personal_loan_disbursement_proofs AS proof
         ON proof.application_id = pa.id AND proof.is_current
       WHERE ($1::text IS NULL OR pa.status = $1)
         AND ($2::text IS NULL OR
           pa.application_number ILIKE '%' || $2 || '%' OR
           pa.applicant_name ILIKE '%' || $2 || '%' OR
           pa.member_number ILIKE '%' || $2 || '%' OR
           pa.branch_name ILIKE '%' || $2 || '%')
       ORDER BY COALESCE(pa.submitted_at, pa.created_at) DESC, pa.application_number
       LIMIT $3 OFFSET $4`,
      [
        ...filterValues,
        query.limit,
        (query.page - 1) * query.limit,
      ],
    ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*) AS total
         FROM personal_loan_applications AS pa
         WHERE ($1::text IS NULL OR pa.status = $1)
           AND ($2::text IS NULL OR
             pa.application_number ILIKE '%' || $2 || '%' OR
             pa.applicant_name ILIKE '%' || $2 || '%' OR
             pa.member_number ILIKE '%' || $2 || '%' OR
             pa.branch_name ILIKE '%' || $2 || '%')`,
        filterValues,
      ),
    ]);
    const total = Number(countResult.rows[0]?.total ?? 0);
    return {
      data: result.rows.map((row): PersonalLoanAgentApplicationSummary => ({
        id: row.application_number,
        status: row.status,
        applicantName: row.applicant_name,
        memberId: row.member_number,
        mobileNumber: row.mobile_number,
        branch: row.branch_name,
        requestedAmount: Number(row.requested_amount),
        applicationDate: row.application_date,
        submittedAt: (row.submitted_at ?? row.created_at).toISOString(),
        assignedEmployee: row.assigned_employee,
        applicationDecisionByName: row.application_decision_by_name,
        applicationDecisionAt: row.application_decision_at?.toISOString() ?? null,
        disbursementProofStatus: row.proof_status,
      })),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  static async createUpload(input: {
    applicationNumber: string;
    proofId: string;
    fileName: string;
    key: string;
    contentType: string;
    fileSize: number;
    actorId: string;
  }): Promise<PersonalLoanDisbursementProof> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const application = await client.query<{
        id: string;
        status: string;
      }>(
        `SELECT id, status
         FROM personal_loan_applications
         WHERE application_number = $1
         FOR UPDATE`,
        [input.applicationNumber],
      );
      const current = application.rows[0];
      if (!current) {
        await client.query("ROLLBACK");
        throw new PersonalLoanProofNotFoundError();
      }
      if (current.status !== "Pending Disbursement") {
        await client.query("ROLLBACK");
        throw new PersonalLoanProofStateError(
          "Proof can only be uploaded while the application is Pending Disbursement",
        );
      }
      const actor = await client.query<{ name: string }>(
        "SELECT name FROM users WHERE id = $1 AND role = 'employee' AND employee_status = 'active'",
        [input.actorId],
      );
      const actorName = actor.rows[0]?.name;
      if (!actorName) {
        await client.query("ROLLBACK");
        throw new PersonalLoanProofStateError("An active employee account is required to upload proof");
      }

      await client.query(
        `UPDATE personal_loan_disbursement_proofs
         SET is_current = FALSE
         WHERE application_id = $1 AND is_current`,
        [current.id],
      );
      const result = await client.query<ProofRow>(
        `INSERT INTO personal_loan_disbursement_proofs
           (id, application_id, uploaded_by, uploaded_by_name, file_name,
            s3_key, content_type, file_size, status, is_current)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Pending Upload', TRUE)
         RETURNING id, application_id, uploaded_by, uploaded_by_name, file_name,
                   s3_key, content_type, file_size, status, uploaded_at`,
        [
          input.proofId,
          current.id,
          input.actorId,
          actorName,
          input.fileName,
          input.key,
          input.contentType,
          input.fileSize,
        ],
      );
      await client.query("COMMIT");
      const row = result.rows[0];
      if (!row) throw new Error("Personal loan proof upload was not recorded");
      return mapProof({
        ...row,
        application_number: input.applicationNumber,
        application_status: current.status,
      });
    } catch (error) {
      if (
        !(error instanceof PersonalLoanProofNotFoundError) &&
        !(error instanceof PersonalLoanProofStateError)
      ) {
        await client.query("ROLLBACK");
      }
      throw error;
    } finally {
      client.release();
    }
  }

  static async completeUpload(input: {
    applicationNumber: string;
    proofId: string;
    actorId: string;
  }): Promise<PersonalLoanDisbursementProof> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<ProofRow>(
        `SELECT proof.id, proof.application_id, pa.application_number,
                pa.status AS application_status, proof.uploaded_by,
                proof.uploaded_by_name, proof.file_name, proof.s3_key,
                proof.content_type, proof.file_size, proof.status,
                proof.uploaded_at
         FROM personal_loan_applications AS pa
         JOIN personal_loan_disbursement_proofs AS proof
           ON proof.application_id = pa.id
         WHERE pa.application_number = $1
           AND proof.id = $2
           AND proof.is_current
         FOR UPDATE OF pa, proof`,
        [input.applicationNumber, input.proofId],
      );
      const proof = selected.rows[0];
      if (!proof) {
        await client.query("ROLLBACK");
        throw new PersonalLoanProofNotFoundError();
      }
      if (
        proof.application_status !== "Pending Disbursement" ||
        proof.status !== "Pending Upload" ||
        proof.uploaded_by !== input.actorId
      ) {
        await client.query("ROLLBACK");
        throw new PersonalLoanProofStateError(
          "This upload is no longer pending for the current employee",
        );
      }

      const verifiedKey = await finalizePersonalLoanProofUpload({
        applicationNumber: proof.application_number,
        key: proof.s3_key,
        contentType: proof.content_type,
        fileSize: proof.file_size,
      });
      const uploadedAt = new Date();
      const updated = await client.query<ProofRow>(
        `UPDATE personal_loan_disbursement_proofs
         SET s3_key = $3, status = 'Uploaded', uploaded_at = $4
         WHERE id = $1 AND uploaded_by = $2
           AND is_current AND status = 'Pending Upload'
         RETURNING id, application_id, uploaded_by, uploaded_by_name,
                   file_name, s3_key, content_type, file_size, status, uploaded_at`,
        [proof.id, input.actorId, verifiedKey, uploadedAt],
      );
      const row = updated.rows[0];
      if (!row) throw new Error("Personal loan proof could not be marked uploaded");
      const activity = {
        action: "Disbursement proof uploaded",
        actor: proof.uploaded_by_name,
        date: uploadedAt.toISOString(),
        note: proof.file_name,
      };
      await client.query(
        `UPDATE personal_loan_applications
         SET activity = activity || jsonb_build_array($2::jsonb),
             updated_at = NOW()
         WHERE id = $1`,
        [proof.application_id, JSON.stringify(activity)],
      );
      await client.query("COMMIT");
      return mapProof({ ...row, application_number: proof.application_number, application_status: proof.application_status });
    } catch (error) {
      if (
        !(error instanceof PersonalLoanProofNotFoundError) &&
        !(error instanceof PersonalLoanProofStateError)
      ) {
        await client.query("ROLLBACK");
      }
      throw error;
    } finally {
      client.release();
    }
  }

  static async getCurrentProof(
    applicationNumber: string,
  ): Promise<(PersonalLoanDisbursementProof & { s3Key: string }) | null> {
    const result = await pool.query<ProofRow>(
      `SELECT proof.id, proof.application_id, pa.application_number,
              pa.status AS application_status, proof.uploaded_by,
              proof.uploaded_by_name, proof.file_name, proof.s3_key,
              proof.content_type, proof.file_size, proof.status,
              proof.uploaded_at
       FROM personal_loan_applications AS pa
       LEFT JOIN personal_loan_disbursement_proofs AS proof
         ON proof.application_id = pa.id
        AND proof.is_current
        AND proof.status = 'Uploaded'
       WHERE pa.application_number = $1`,
      [applicationNumber],
    );
    const row = result.rows[0];
    if (!row || !row.id) return null;
    return { ...mapProof(row), s3Key: row.s3_key };
  }
}
