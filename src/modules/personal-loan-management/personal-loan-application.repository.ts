import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { pool } from "../../shared/database/pool";
import type {
  PersonalLoanApplication,
  PersonalLoanApplicationActivity,
  PersonalLoanApplicationBody,
  PersonalLoanApplicationDraft,
  PersonalLoanApplicationStatus,
} from "./personal-loan-application.types";

interface EncryptedApplication {
  nonce: Buffer;
  ciphertext: Buffer;
  authTag: Buffer;
}

interface ApplicationRow {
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
    super("The draft application was not found or can no longer be edited");
    this.name = "PersonalLoanApplicationNotFoundError";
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

function decryptApplication(row: ApplicationRow): PersonalLoanApplicationDraft {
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
    verificationStatus: "Pending",
    verificationOfficer: "Unassigned",
    verificationResult: "Not reviewed",
    currentApprovalLevel: "Not started",
    assignedApprover: "Unassigned",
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
  pa.application_number, pa.member_id, pa.member_number, pa.status,
  pa.applicant_name, pa.mobile_number, pa.branch_name,
  pa.requested_amount, pa.application_date,
  pa.application_data_nonce, pa.application_data_ciphertext,
  pa.application_data_auth_tag, pa.created_at, pa.submitted_at,
  creator.name AS created_by_name, pa.activity, pa.internal_notes`;

export class PersonalLoanApplicationRepository {
  static async findAll(): Promise<PersonalLoanApplication[]> {
    const result = await pool.query<ApplicationRow>(
      `SELECT ${rowColumns}
       FROM personal_loan_applications AS pa
       JOIN users AS creator ON creator.id = pa.created_by
       ORDER BY pa.created_at DESC, pa.application_number DESC`,
    );
    return result.rows.map(createApplication);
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
    if (!current || current.created_by !== actorId || current.status !== "Draft") {
      throw new PersonalLoanApplicationNotFoundError();
    }

    const member = await findMemberSnapshot(input.application.memberRecordId);
    const application = snapshotMember(input.application, member);
    const encrypted = encryptApplication(application);
    const actorName = await findActorName(actorId);
    const now = new Date();
    const activity: PersonalLoanApplicationActivity[] = [{
      action: input.status === "Draft" ? "Draft updated" : "Application submitted",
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
           updated_at = NOW(), activity = pa.activity || $14::jsonb
       WHERE pa.application_number = $15
         AND pa.created_by = $16
         AND pa.status = 'Draft'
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
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new PersonalLoanApplicationNotFoundError();
    }
    return createApplication(row);
  }
}
