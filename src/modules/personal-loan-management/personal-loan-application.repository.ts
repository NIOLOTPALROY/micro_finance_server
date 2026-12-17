import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import type { QueryResultRow } from "pg";
import { pool } from "../../shared/database/pool";
import type {
  PersonalLoanApplication,
  PersonalLoanApplicationActivity,
  PersonalLoanApplicationBody,
  PersonalLoanApplicationDraft,
  PersonalLoanApplicationSummary,
  PersonalLoanApplicationStatus,
  PersonalLoanTransitionBody,
} from "./personal-loan-application.types";
import { enqueueLoanApplicationAccepted } from "../whatsapp/whatsapp-notifications";

interface EncryptedApplication {
  nonce: Buffer;
  ciphertext: Buffer;
  authTag: Buffer;
}

export interface ApplicationRow {
  id: string;
  application_number: string;
  member_id: string;
  member_number: string;
  status: PersonalLoanApplicationStatus;
  applicant_name: string;
  mobile_number: string;
  branch_name: string;
  requested_amount: string | number;
  application_date: string;
  application_data_nonce: Buffer;
  application_data_ciphertext: Buffer;
  application_data_auth_tag: Buffer;
  created_at: Date;
  submitted_at: Date | null;
  created_by_name: string;
  activity: PersonalLoanApplicationActivity[];
  internal_notes: string[];
  verification_status: PersonalLoanApplication["verificationStatus"];
  verification_officer: string;
  verification_result: string;
  current_approval_level: string;
  assigned_approver: string;
  application_decision: "Accepted" | "Rejected" | null;
  application_decision_by: string | null;
  application_decision_by_name: string | null;
  application_decision_at: Date | null;
  application_decision_note: string | null;
  disbursement_decision: "Approved" | "Rejected" | null;
  disbursement_decision_by: string | null;
  disbursement_decision_by_name: string | null;
  disbursement_decision_at: Date | null;
  disbursement_decision_note: string | null;
  disbursement_proof_status: "Pending Upload" | "Uploaded" | null;
}

interface ApplicationSummaryRow extends QueryResultRow {
  application_number: string;
  member_number: string;
  status: PersonalLoanApplicationStatus;
  applicant_name: string;
  mobile_number: string;
  branch_name: string;
  requested_amount: string | number;
  application_date: string;
  assigned_employee: string;
  application_data_nonce: Buffer;
  application_data_ciphertext: Buffer;
  application_data_auth_tag: Buffer;
  created_at: Date;
  submitted_at: Date | null;
  verification_status: PersonalLoanApplication["verificationStatus"];
  verification_officer: string;
  verification_result: string;
  current_approval_level: string;
  assigned_approver: string;
  application_decision_by_name: string | null;
  application_decision_at: Date | null;
  disbursement_proof_status: PersonalLoanApplication["disbursementProofStatus"];
}

interface MemberApplicationSnapshot {
  id: string;
  member_number: string;
  first_name: string;
  last_name: string;
  mobile_number: string;
  registration_date: string | null;
  branch_name: string;
  kyc_status: string | null;
  present_address: string | null;
  village_town: string | null;
  district: string | null;
  state: string | null;
  pin_code: string | null;
}

export class PersonalLoanEncryptionConfigurationError extends Error {
  readonly statusCode = 503;

  constructor() {
    super("Personal loan application storage is unavailable because encryption is not configured");
    this.name = "PersonalLoanEncryptionConfigurationError";
  }
}

export class PersonalLoanMemberNotFoundError extends Error {
  readonly statusCode = 404;

  constructor() {
    super("The selected member was not found");
    this.name = "PersonalLoanMemberNotFoundError";
  }
}

export class PersonalLoanApplicationNotFoundError extends Error {
  readonly statusCode = 404;

  constructor() {
    super("The personal loan application was not found or can no longer be updated");
    this.name = "PersonalLoanApplicationNotFoundError";
  }
}

export class PersonalLoanApplicationStateError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = "PersonalLoanApplicationStateError";
  }
}

function getEncryptionKey(): Buffer {
  const configuredKey = process.env.MEMBER_DATA_ENCRYPTION_KEY;
  if (!configuredKey || !/^[0-9a-fA-F]{64}$/.test(configuredKey)) {
    throw new PersonalLoanEncryptionConfigurationError();
  }
  return Buffer.from(configuredKey, "hex");
}

function encryptApplication(application: PersonalLoanApplicationDraft): EncryptedApplication {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(), nonce);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(application), "utf8"),
    cipher.final(),
  ]);
  return { nonce, ciphertext, authTag: cipher.getAuthTag() };
}

export function decryptApplication(
  row: Pick<ApplicationRow, "application_data_nonce" | "application_data_ciphertext" | "application_data_auth_tag">,
): PersonalLoanApplicationDraft {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    row.application_data_nonce,
  );
  decipher.setAuthTag(row.application_data_auth_tag);
  const plaintext = Buffer.concat([
    decipher.update(row.application_data_ciphertext),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(plaintext) as PersonalLoanApplicationDraft;
}

function createApplication(
  row: ApplicationRow,
): PersonalLoanApplication {
  const application = decryptApplication(row);
  return {
    ...application,
    id: row.application_number,
    memberRecordId: row.member_id,
    memberId: row.member_number,
    applicantName: row.applicant_name,
    mobileNumber: row.mobile_number,
    branch: row.branch_name,
    requestedAmount: Number(row.requested_amount),
    applicationDate: row.application_date,
    status: row.status,
    submittedAt: (row.submitted_at ?? row.created_at).toISOString(),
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
    disbursementProofStatus: row.disbursement_proof_status ?? null,
    internalNotes: row.internal_notes,
    activity: row.activity,
  };
}

function snapshotMember(
  application: PersonalLoanApplicationDraft,
  member: MemberApplicationSnapshot | undefined,
): PersonalLoanApplicationDraft {
  if (!member || member.member_number !== application.memberId) {
    throw new PersonalLoanMemberNotFoundError();
  }
  const address = [
    member.present_address,
    member.village_town,
    member.district,
    member.state,
    member.pin_code,
  ].filter(Boolean).join(", ");

  return {
    ...application,
    applicantName: `${member.first_name} ${member.last_name}`.trim(),
    memberId: member.member_number,
    mobileNumber: member.mobile_number,
    branch: member.branch_name,
    member: {
      ...application.member,
      registrationDate: member.registration_date ?? application.member.registrationDate,
      kycStatus: member.kyc_status ?? application.member.kycStatus,
      address,
    },
  };
}

async function findMemberSnapshot(
  memberId: string,
): Promise<MemberApplicationSnapshot | undefined> {
  const result = await pool.query<MemberApplicationSnapshot>(
    `SELECT m.id, m.member_number, p.first_name, p.last_name,
            p.mobile_number, m.registration_date, b.name AS branch_name,
            k.kyc_status, a.present_address, a.village_town, a.district,
            a.state, a.pin_code
     FROM users AS m
     JOIN branches AS b ON b.id = m.branch_id
     JOIN member_personal_information AS p ON p.user_id = m.id
     LEFT JOIN member_kyc AS k ON k.user_id = m.id
     LEFT JOIN member_addresses AS a ON a.user_id = m.id
     WHERE m.id = $1 AND m.role = 'member' AND m.member_number IS NOT NULL`,
    [memberId],
  );
  return result.rows[0];
}

async function findActorName(actorId: string): Promise<string> {
  const result = await pool.query<{ name: string }>(
    "SELECT name FROM users WHERE id = $1",
    [actorId],
  );
  const name = result.rows[0]?.name;
  if (!name) {
    throw new Error("The authenticated user could not be loaded");
  }
  return name;
}

const rowColumns = `
  pa.id, pa.application_number, pa.member_id, pa.member_number, pa.status,
  pa.applicant_name, pa.mobile_number, pa.branch_name,
  pa.requested_amount, pa.application_date,
  pa.application_data_nonce, pa.application_data_ciphertext,
  pa.application_data_auth_tag, pa.created_at, pa.submitted_at,
  creator.name AS created_by_name, pa.activity, pa.internal_notes,
  pa.verification_status, pa.verification_officer, pa.verification_result,
  pa.current_approval_level, pa.assigned_approver,
  pa.application_decision, pa.application_decision_by,
  pa.application_decision_by_name, pa.application_decision_at,
  pa.application_decision_note, pa.disbursement_decision,
  pa.disbursement_decision_by, pa.disbursement_decision_by_name,
  pa.disbursement_decision_at, pa.disbursement_decision_note,
  (SELECT proof.status
   FROM personal_loan_disbursement_proofs AS proof
   WHERE proof.application_id = pa.id AND proof.is_current
   LIMIT 1) AS disbursement_proof_status`;

export class PersonalLoanApplicationRepository {
  static async findAllSummaries(): Promise<PersonalLoanApplicationSummary[]> {
    const result = await pool.query<ApplicationSummaryRow>(
      `SELECT pa.application_number, pa.member_number, pa.status,
              pa.applicant_name, pa.mobile_number, pa.branch_name,
              pa.requested_amount, pa.application_date, pa.assigned_employee,
              pa.application_data_nonce, pa.application_data_ciphertext,
              pa.application_data_auth_tag, pa.created_at, pa.submitted_at,
              pa.verification_status, pa.verification_officer,
              pa.verification_result, pa.current_approval_level,
              pa.assigned_approver, pa.application_decision_by_name,
              pa.application_decision_at,
              (SELECT proof.status
               FROM personal_loan_disbursement_proofs AS proof
               WHERE proof.application_id = pa.id AND proof.is_current
               LIMIT 1) AS disbursement_proof_status
       FROM personal_loan_applications AS pa
       ORDER BY pa.created_at DESC, pa.application_number DESC`,
    );
    return result.rows.map((row) => ({
      id: row.application_number,
      status: row.status,
      submittedAt: (row.submitted_at ?? row.created_at).toISOString(),
      verificationStatus: row.verification_status,
      verificationOfficer: row.verification_officer,
      verificationResult: row.verification_result,
      currentApprovalLevel: row.current_approval_level,
      assignedApprover: row.assigned_approver,
      applicationDecisionByName: row.application_decision_by_name,
      applicationDecisionAt: row.application_decision_at?.toISOString() ?? null,
      disbursementProofStatus: row.disbursement_proof_status,
      loanType: "Personal",
      memberId: row.member_number,
      applicantName: row.applicant_name,
      mobileNumber: row.mobile_number,
      branch: row.branch_name,
      requestedAmount: Number(row.requested_amount),
      purpose: decryptApplication(row).purpose,
      applicationDate: row.application_date,
      assignedEmployee: row.assigned_employee,
    }));
  }

  static async findById(applicationNumber: string): Promise<PersonalLoanApplication | null> {
    const result = await pool.query<ApplicationRow>(
      `SELECT ${rowColumns}
       FROM personal_loan_applications AS pa
       JOIN users AS creator ON creator.id = pa.created_by
       WHERE pa.application_number = $1`,
      [applicationNumber],
    );
    const row = result.rows[0];
    return row ? createApplication(row) : null;
  }

  static async create(
    input: PersonalLoanApplicationBody,
    actorId: string,
  ): Promise<PersonalLoanApplication> {
    const member = await findMemberSnapshot(input.application.memberRecordId);
    const application = snapshotMember(input.application, member);
    const encrypted = encryptApplication(application);
    const actorName = await findActorName(actorId);
    const now = new Date();
    const action = input.status === "Draft" ? "Draft saved" : "Application submitted";
    const activity: PersonalLoanApplicationActivity[] = [{
      action,
      actor: actorName,
      date: now.toISOString(),
    }];
    const result = await pool.query<ApplicationRow>(
      `INSERT INTO personal_loan_applications AS pa (
         member_id, member_number, status, applicant_name, mobile_number,
         branch_name, requested_amount, application_date,
         assigned_employee, application_data_nonce,
         application_data_ciphertext, application_data_auth_tag,
         submitted_at, created_by, activity
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
         $13, $14, $15::jsonb
       )
       RETURNING ${rowColumns.replace("creator.name AS created_by_name", "$16::text AS created_by_name")}`,
      [
        application.memberRecordId,
        application.memberId,
        input.status,
        application.applicantName,
        application.mobileNumber,
        application.branch,
        application.requestedAmount,
        application.applicationDate,
        application.assignedEmployee,
        encrypted.nonce,
        encrypted.ciphertext,
        encrypted.authTag,
        input.status === "Pending Verification" ? now : null,
        actorId,
        JSON.stringify(activity),
        actorName,
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error("Personal loan application insert did not return a record");
    }
    return createApplication(row);
  }

  static async updateDraft(
    applicationNumber: string,
    input: PersonalLoanApplicationBody,
    actorId: string,
  ): Promise<PersonalLoanApplication> {
    const existing = await pool.query<{ created_by: string; status: PersonalLoanApplicationStatus }>(
      `SELECT created_by, status
       FROM personal_loan_applications
       WHERE application_number = $1`,
      [applicationNumber],
    );
    const current = existing.rows[0];
    if (
      !current ||
      current.created_by !== actorId ||
      !["Draft", "Returned for Correction"].includes(current.status)
    ) {
      throw new PersonalLoanApplicationNotFoundError();
    }

    const member = await findMemberSnapshot(input.application.memberRecordId);
    const application = snapshotMember(input.application, member);
    const encrypted = encryptApplication(application);
    const actorName = await findActorName(actorId);
    const now = new Date();
    const activity: PersonalLoanApplicationActivity[] = [{
      action: current.status === "Returned for Correction"
        ? input.status === "Draft" ? "Correction draft updated" : "Application resubmitted"
        : input.status === "Draft" ? "Draft updated" : "Application submitted",
      actor: actorName,
      date: now.toISOString(),
    }];
    const result = await pool.query<ApplicationRow>(
      `UPDATE personal_loan_applications AS pa
       SET member_id = $1, member_number = $2, status = $3,
           applicant_name = $4, mobile_number = $5, branch_name = $6,
           requested_amount = $7, application_date = $8,
           assigned_employee = $9, application_data_nonce = $10,
           application_data_ciphertext = $11, application_data_auth_tag = $12,
           submitted_at = $13,
           verification_status = CASE WHEN $18 = 'Pending Verification' THEN 'Pending' ELSE verification_status END,
           verification_officer = CASE WHEN $18 = 'Pending Verification' THEN 'Unassigned' ELSE verification_officer END,
           verification_result = CASE WHEN $18 = 'Pending Verification' THEN 'Not reviewed' ELSE verification_result END,
           current_approval_level = CASE WHEN $18 = 'Pending Verification' THEN 'Not started' ELSE current_approval_level END,
           assigned_approver = CASE WHEN $18 = 'Pending Verification' THEN 'Unassigned' ELSE assigned_approver END,
           updated_at = NOW(), activity = pa.activity || $14::jsonb
       WHERE pa.application_number = $15
         AND pa.created_by = $16
         AND pa.status = $18
       RETURNING ${rowColumns.replace("creator.name AS created_by_name", "$17::text AS created_by_name")}`,
      [
        application.memberRecordId,
        application.memberId,
        input.status,
        application.applicantName,
        application.mobileNumber,
        application.branch,
        application.requestedAmount,
        application.applicationDate,
        application.assignedEmployee,
        encrypted.nonce,
        encrypted.ciphertext,
        encrypted.authTag,
        input.status === "Pending Verification" ? now : null,
        JSON.stringify(activity),
        applicationNumber,
        actorId,
        actorName,
        current.status,
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new PersonalLoanApplicationNotFoundError();
    }
    return createApplication(row);
  }

  static async transition(
    applicationNumber: string,
    action: "verify" | "decision",
    input: PersonalLoanTransitionBody,
    actorId: string,
  ): Promise<PersonalLoanApplication> {
    if (action === "decision" && input.decision === "reject" && !input.note?.trim()) {
      throw new PersonalLoanApplicationStateError("A nonblank rejection note is required");
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<ApplicationRow>(
        `SELECT ${rowColumns}
         FROM personal_loan_applications AS pa
         JOIN users AS creator ON creator.id = pa.created_by
         WHERE pa.application_number = $1
         FOR UPDATE OF pa`,
        [applicationNumber],
      );
      const current = selected.rows[0];
      if (!current) {
        await client.query("ROLLBACK");
        throw new PersonalLoanApplicationNotFoundError();
      }

      const isVerification = action === "verify";
      const expectedStatuses = isVerification
        ? ["Pending Verification"]
        : ["Pending Verification", "Pending Approval"];
      if (!expectedStatuses.includes(current.status)) {
        await client.query("ROLLBACK");
        throw new PersonalLoanApplicationStateError(
          isVerification
            ? "Only applications pending verification can be verified"
            : "Only applications pending verification or pending approval can be decided",
        );
      }
      if (
        (isVerification && !["pass", "return"].includes(input.decision)) ||
        (!isVerification && !["accept", "reject"].includes(input.decision))
      ) {
        await client.query("ROLLBACK");
        throw new PersonalLoanApplicationStateError("Decision is not valid for this transition");
      }

      const actorName = await findActorName(actorId);
      const passed = input.decision === "pass" || input.decision === "accept";
      const isInitialReview =
        !isVerification && current.status === "Pending Verification";
      const status: PersonalLoanApplicationStatus = isVerification
        ? passed ? "Pending Approval" : "Returned for Correction"
        : passed ? "Pending Disbursement" : "Rejected";
      const now = new Date();
      const description = isVerification
        ? passed ? "Verification passed" : "Returned for correction"
        : passed ? "Application accepted" : "Application rejected";
      const activity = {
        action: description,
        actor: actorName,
        date: now.toISOString(),
      };
      const note = input.note?.trim() || null;
      await client.query(
        `UPDATE personal_loan_applications
         SET status = $2,
             verification_status = CASE WHEN $3 OR $11
               THEN CASE WHEN $4 THEN 'Verified' ELSE 'Issues found' END
               ELSE verification_status END,
             verification_officer = CASE WHEN $3 OR $11 THEN $5 ELSE verification_officer END,
             verification_result = CASE WHEN $3 THEN $6
               WHEN $11 THEN CASE WHEN $4 THEN 'Accepted' ELSE 'Rejected' END
               ELSE verification_result END,
             current_approval_level = CASE WHEN $3
               THEN CASE WHEN $4 THEN 'Pending Approval' ELSE 'Returned for Correction' END
               ELSE CASE WHEN $4 THEN 'Pending Disbursement' ELSE 'Rejected' END END,
             assigned_approver = CASE WHEN $3 THEN assigned_approver ELSE $5 END,
             application_decision = CASE WHEN $3 THEN application_decision
               ELSE CASE WHEN $4 THEN 'Accepted' ELSE 'Rejected' END END,
             application_decision_by = CASE WHEN $3 THEN application_decision_by ELSE $9 END,
             application_decision_by_name = CASE WHEN $3 THEN application_decision_by_name ELSE $5 END,
             application_decision_at = CASE WHEN $3 THEN application_decision_at ELSE $10 END,
             application_decision_note = CASE WHEN $3 THEN application_decision_note ELSE $7 END,
             internal_notes = CASE WHEN $7::text IS NULL THEN internal_notes
               ELSE internal_notes || jsonb_build_array($7::text) END,
             activity = activity || jsonb_build_array($8::jsonb),
             updated_at = NOW()
         WHERE application_number = $1`,
        [
          applicationNumber,
          status,
          isVerification,
          passed,
          actorName,
          note ?? description,
          note,
          JSON.stringify(activity),
          actorId,
          now,
          isInitialReview,
        ],
      );
      const updated = await client.query<ApplicationRow>(
        `SELECT ${rowColumns}
         FROM personal_loan_applications AS pa
         JOIN users AS creator ON creator.id = pa.created_by
         WHERE pa.application_number = $1`,
        [applicationNumber],
      );
      if (action === "decision" && input.decision === "accept") {
        await enqueueLoanApplicationAccepted(
          client,
          current.member_id,
          current.id,
          current.application_number,
        );
      }
      await client.query("COMMIT");
      const row = updated.rows[0];
      if (!row) {
        throw new Error("Personal loan application transition did not return a record");
      }
      return createApplication(row);
    } catch (error) {
      if (!(error instanceof PersonalLoanApplicationNotFoundError) &&
          !(error instanceof PersonalLoanApplicationStateError)) {
        await client.query("ROLLBACK");
      }
      throw error;
    } finally {
      client.release();
    }
  }

  static async rejectDisbursement(
    applicationNumber: string,
    note: string,
    actorId: string,
  ): Promise<PersonalLoanApplication> {
    const trimmedNote = note.trim();
    if (!trimmedNote) {
      throw new PersonalLoanApplicationStateError("A nonblank rejection note is required");
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<ApplicationRow>(
        `SELECT ${rowColumns}
         FROM personal_loan_applications AS pa
         JOIN users AS creator ON creator.id = pa.created_by
         WHERE pa.application_number = $1
         FOR UPDATE OF pa`,
        [applicationNumber],
      );
      const current = selected.rows[0];
      if (!current) {
        await client.query("ROLLBACK");
        throw new PersonalLoanApplicationNotFoundError();
      }
      if (current.status !== "Pending Disbursement") {
        await client.query("ROLLBACK");
        throw new PersonalLoanApplicationStateError(
          "Only applications pending disbursement can be rejected",
        );
      }

      const actorName = await findActorName(actorId);
      const now = new Date();
      const activity = {
        action: "Disbursement rejected",
        actor: actorName,
        date: now.toISOString(),
      };
      await client.query(
        `UPDATE personal_loan_applications
         SET status = 'Disbursement Rejected',
             current_approval_level = 'Disbursement Rejected',
             disbursement_decision = 'Rejected',
             disbursement_decision_by = $2,
             disbursement_decision_by_name = $3,
             disbursement_decision_at = $4,
             disbursement_decision_note = $5,
             internal_notes = internal_notes || jsonb_build_array($5::text),
             activity = activity || jsonb_build_array($6::jsonb),
             updated_at = NOW()
         WHERE application_number = $1`,
        [applicationNumber, actorId, actorName, now, trimmedNote, JSON.stringify(activity)],
      );
      const updated = await client.query<ApplicationRow>(
        `SELECT ${rowColumns}
         FROM personal_loan_applications AS pa
         JOIN users AS creator ON creator.id = pa.created_by
         WHERE pa.application_number = $1`,
        [applicationNumber],
      );
      await client.query("COMMIT");
      const row = updated.rows[0];
      if (!row) {
        throw new Error("Personal loan application transition did not return a record");
      }
      return createApplication(row);
    } catch (error) {
      if (!(error instanceof PersonalLoanApplicationNotFoundError) &&
          !(error instanceof PersonalLoanApplicationStateError)) {
        await client.query("ROLLBACK");
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
