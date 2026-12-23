import { randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import type { PoolClient } from "pg";
import { pool } from "../../shared/database/pool";
import {
  decryptEmployeeBankDetails,
  emptyEmployeeBankDetails,
  type EncryptedEmployeeBankDetails,
} from "../employee-management/employee-bank-data";
import type { Employee } from "../employee-management/employee.types";
import type { HrTemplatePlacement } from "./hr.types";

export type HrDocumentType = "offer" | "joining";

export interface HrTemplate {
  type: HrDocumentType;
  file_name: string;
  s3_key: string;
  updated_at: Date;
}

export interface HrTemplateSummary {
  type: HrDocumentType;
  file_name: string | null;
  updated_at: Date | null;
  configured: boolean;
}

export class HrTemplateStorageError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "HrTemplateStorageError";
  }
}

interface StorageConfig {
  bucket: string;
  templatePrefix: string;
  documentPrefix: string;
  maxBytes: number;
  uploadExpiresIn: number;
  downloadExpiresIn: number;
  client: S3Client;
}

interface TemplateUploadInput {
  type: HrDocumentType;
  file_name: string;
  content_type: string;
  content_length: number;
}

interface TemplateFormData {
  employee_name: string;
  first_name: string;
  last_name: string;
  employee_id: string;
  email: string;
  mobile_number: string;
  joining_date: string;
  department: string;
  designation: string;
  branch_name: string;
  reporting_manager: string;
  employment_type: string;
  probation_period: string;
  bank_name: string;
  bank_branch_name: string;
  bank_account_holder_name: string;
  bank_account_number: string;
  bank_account_type: string;
  bank_ifsc_code: string;
  basic_salary: string;
  monthly_salary: string;
  issue_date: string;
}

const requiredTemplateFields: Record<HrDocumentType, readonly string[]> = {
  offer: [
    "employee_name",
    "first_name",
    "last_name",
    "employee_id",
    "email",
    "mobile_number",
    "joining_date",
    "department",
    "designation",
    "branch_name",
    "issue_date",
  ],
  joining: [
    "employee_name",
    "first_name",
    "last_name",
    "employee_id",
    "email",
    "mobile_number",
    "joining_date",
    "department",
    "designation",
    "branch_name",
    "issue_date",
  ],
};

const supportedFormFields = [
  ...requiredTemplateFields.offer,
  "reporting_manager",
  "employment_type",
  "probation_period",
  "bank_name",
  "bank_branch_name",
  "bank_account_holder_name",
  "bank_account_number",
  "bank_account_type",
  "bank_ifsc_code",
  "basic_salary",
  "monthly_salary",
];

const requiredFieldNames = [
  "AWS_REGION",
  "AWS_S3_BUCKET",
] as const;
const templateGenerationLock = 1_735_552_305;

let cachedClient: { region: string; client: S3Client } | undefined;

export function closeHrTemplateStorage(): void {
  cachedClient?.client.destroy();
  cachedClient = undefined;
}

function setting(name: string, fallback?: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!value) {
    throw new HrTemplateStorageError(`S3 storage is not configured: ${name} is required`, 503);
  }
  return value;
}

function prefixSetting(name: string, fallback: string): string {
  const value = setting(name, fallback).replace(/^\/+|\/+$/g, "");
  const segments = value.split("/");
  if (
    !value ||
    segments.some((segment) =>
      !segment || segment === "." || segment === ".." ||
      !/^[a-zA-Z0-9._-]+$/.test(segment)
    )
  ) {
    throw new HrTemplateStorageError(`${name} is not a valid S3 prefix`, 503);
  }
  return value;
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new HrTemplateStorageError(`${name} must be a positive integer`, 503);
  }
  return value;
}

function expiry(name: string): number {
  const value = positiveInteger(name, 300);
  if (value > 900) {
    throw new HrTemplateStorageError(`${name} must not exceed 900 seconds`, 503);
  }
  return value;
}

function getStorageConfig(): StorageConfig {
  const region = setting(requiredFieldNames[0]);
  const bucket = setting(requiredFieldNames[1]);
  const templatePrefix = prefixSetting("AWS_S3_HR_TEMPLATES_PREFIX", "hr/templates");
  const documentPrefix = prefixSetting("AWS_S3_HR_DOCUMENTS_PREFIX", "hr/employee-documents");
  const memberPrefixes = [
    process.env.AWS_S3_IMAGES_PREFIX?.trim() || "members/images",
    process.env.AWS_S3_DOCUMENTS_PREFIX?.trim() || "members/documents",
  ].map((prefix) => prefix.replace(/^\/+|\/+$/g, ""));
  if (
    templatePrefix === documentPrefix ||
    templatePrefix.startsWith(`${documentPrefix}/`) ||
    documentPrefix.startsWith(`${templatePrefix}/`) ||
    [templatePrefix, documentPrefix].some((hrPrefix) =>
      memberPrefixes.some((memberPrefix) =>
        hrPrefix === memberPrefix ||
        hrPrefix.startsWith(`${memberPrefix}/`) ||
        memberPrefix.startsWith(`${hrPrefix}/`)
      )
    )
  ) {
    throw new HrTemplateStorageError("HR S3 prefixes must be separate from each other and member files", 503);
  }
  if (cachedClient?.region !== region) {
    cachedClient?.client.destroy();
    cachedClient = { region, client: new S3Client({ region }) };
  }
  return {
    bucket,
    templatePrefix,
    documentPrefix,
    maxBytes: positiveInteger("AWS_S3_MAX_HR_PDF_BYTES", 20 * 1024 * 1024),
    uploadExpiresIn: expiry("AWS_S3_UPLOAD_URL_TTL_SECONDS"),
    downloadExpiresIn: expiry("AWS_S3_DOWNLOAD_URL_TTL_SECONDS"),
    client: cachedClient.client,
  };
}

function validateFileName(fileName: string): void {
  if (
    !fileName ||
    fileName.length > 255 ||
    /[\/\\\u0000-\u001f\u007f]/.test(fileName) ||
    fileName.trim() !== fileName ||
    !fileName.toLowerCase().endsWith(".pdf")
  ) {
    throw new HrTemplateStorageError("file_name must be a PDF filename without a path", 400);
  }
}

function templateKeyIsValid(key: string, config: StorageConfig): boolean {
  const escapedPrefix = config.templatePrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${escapedPrefix}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.pdf$`,
  ).test(key);
}

function generatedKeyIsValid(key: string, type: HrDocumentType, config: StorageConfig): boolean {
  const escapedPrefix = config.documentPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${escapedPrefix}/${type}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.pdf$`,
  ).test(key);
}

export async function createHrTemplateUpload(input: TemplateUploadInput): Promise<{
  method: "POST";
  file_field: "file";
  key: string;
  url: string;
  fields: Record<string, string>;
  expires_in: number;
}> {
  if (input.content_type !== "application/pdf") {
    throw new HrTemplateStorageError("Only application/pdf templates are supported", 400);
  }
  validateFileName(input.file_name);
  const config = getStorageConfig();
  if (
    !Number.isSafeInteger(input.content_length) ||
    input.content_length <= 0 ||
    input.content_length > config.maxBytes
  ) {
    throw new HrTemplateStorageError(
      `PDF size must be between 1 and ${config.maxBytes} bytes`,
      400,
    );
  }
  const key = `${config.templatePrefix}/${randomUUID()}.pdf`;
  const post = await createPresignedPost(config.client, {
    Bucket: config.bucket,
    Key: key,
    Expires: config.uploadExpiresIn,
    Fields: {
      "Content-Type": "application/pdf",
      "x-amz-server-side-encryption": "AES256",
    },
    Conditions: [
      ["content-length-range", 1, config.maxBytes],
      ["eq", "$Content-Type", "application/pdf"],
      ["eq", "$x-amz-server-side-encryption", "AES256"],
    ],
  });
  return {
    method: "POST",
    file_field: "file",
    key,
    url: post.url,
    fields: post.fields,
    expires_in: config.uploadExpiresIn,
  };
}

function missingS3Object(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return value.name === "NoSuchKey" || value.name === "NotFound" ||
    value.$metadata?.httpStatusCode === 404;
}

async function loadTemplate(
  type: HrDocumentType,
  key: string,
): Promise<{ pdf: PDFDocument; bytes: Uint8Array }> {
  const config = getStorageConfig();
  if (!templateKeyIsValid(key, config)) {
    throw new HrTemplateStorageError("Invalid HR template key", 400);
  }
  let head;
  try {
    head = await config.client.send(
      new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
    );
  } catch (error) {
    if (missingS3Object(error)) {
      throw new HrTemplateStorageError("The uploaded HR template was not found in S3", 400);
    }
    throw new HrTemplateStorageError("The uploaded HR template could not be verified in S3", 503);
  }
  if (
    head.ContentType !== "application/pdf" ||
    head.ServerSideEncryption !== "AES256" ||
    !head.ContentLength ||
    head.ContentLength > config.maxBytes
  ) {
    throw new HrTemplateStorageError(
      "The uploaded HR template must be an AES256-encrypted PDF within the configured size limit",
      400,
    );
  }
  let bytes: Uint8Array;
  try {
    const object = await config.client.send(
      new GetObjectCommand({ Bucket: config.bucket, Key: key }),
    );
    if (!object.Body) {
      throw new HrTemplateStorageError("The uploaded HR template is empty", 400);
    }
    bytes = await object.Body.transformToByteArray();
  } catch (error) {
    if (error instanceof HrTemplateStorageError) throw error;
    if (missingS3Object(error)) {
      throw new HrTemplateStorageError("The uploaded HR template was not found in S3", 400);
    }
    throw new HrTemplateStorageError("The uploaded HR template could not be read from S3", 503);
  }
  try {
    const pdf = await PDFDocument.load(bytes);
    return { pdf, bytes };
  } catch (error) {
    if (error instanceof HrTemplateStorageError) throw error;
    throw new HrTemplateStorageError(
      `The uploaded ${type} template is not a readable PDF AcroForm: ${error instanceof Error ? error.message : "invalid PDF"}`,
      400,
    );
  }
}

export function validateTemplateFields(type: HrDocumentType, fieldNames: readonly string[]): void {
  const present = new Set(fieldNames);
  const missing = requiredTemplateFields[type].filter((field) => !present.has(field));
  if (missing.length) {
    throw new HrTemplateStorageError(
      `The ${type} template is missing required AcroForm fields: ${missing.join(", ")}`,
      400,
    );
  }
}

function validateTemplateLayout(
  type: HrDocumentType,
  pageCount: number,
  placements: readonly HrTemplatePlacement[],
): void {
  if (!placements.length || placements.length > 200) {
    throw new HrTemplateStorageError(
      "Add at least one field to the PDF before saving the template",
      400,
    );
  }
  for (const placement of placements) {
    if (
      !Number.isInteger(placement.page) ||
      placement.page < 0 ||
      placement.page >= pageCount ||
      !Number.isFinite(placement.x) ||
      !Number.isFinite(placement.y) ||
      !Number.isFinite(placement.width) ||
      !Number.isFinite(placement.height) ||
      placement.x < 0 ||
      placement.y < 0 ||
      placement.width <= 0 ||
      placement.height <= 0 ||
      placement.x + placement.width > 1 ||
      placement.y + placement.height > 1 ||
      placement.font_size < 6 ||
      placement.font_size > 72 ||
      !/^#[0-9A-Fa-f]{6}$/.test(placement.color)
    ) {
      throw new HrTemplateStorageError(
        `The ${type} template contains a field with invalid placement or formatting`,
        400,
      );
    }
    if (
      placement.kind === "employee_field" &&
      (!placement.field || !supportedFormFields.includes(placement.field))
    ) {
      throw new HrTemplateStorageError(
        `The ${type} template contains an unsupported employee field`,
        400,
      );
    }
    if (
      placement.kind === "static_text" &&
      (!placement.text?.trim() || placement.text.length > 500)
    ) {
      throw new HrTemplateStorageError(
        `The ${type} template contains invalid fixed text`,
        400,
      );
    }
  }
}

function formData(
  employee: Employee & {
    basic_salary?: string | number | null;
    monthly_salary?: string | number | null;
  },
): TemplateFormData {
  return {
    employee_name: employee.name,
    first_name: employee.first_name,
    last_name: employee.last_name,
    employee_id: employee.employee_number,
    email: employee.email,
    mobile_number: employee.mobile_number ?? "",
    joining_date: employee.joining_date ?? "",
    department: employee.department ?? "",
    designation: employee.designation ?? "",
    branch_name: employee.branch_name ?? "",
    reporting_manager: employee.reporting_manager ?? "",
    employment_type: employee.employment_type ?? "",
    probation_period: employee.probation_period ?? "",
    bank_name: employee.bank_name ?? "",
    bank_branch_name: employee.bank_branch_name ?? "",
    bank_account_holder_name: employee.bank_account_holder_name ?? "",
    bank_account_number: employee.bank_account_number ?? "",
    bank_account_type: employee.bank_account_type ?? "",
    bank_ifsc_code: employee.bank_ifsc_code ?? "",
    basic_salary: employee.basic_salary?.toString() ?? "",
    monthly_salary: employee.monthly_salary?.toString() ?? "",
    issue_date: new Date().toISOString().slice(0, 10),
  };
}

export async function fillHrTemplate(
  type: HrDocumentType,
  templateBytes: Uint8Array,
  employee: Employee & {
    basic_salary?: string | number | null;
    monthly_salary?: string | number | null;
  },
  layout: readonly HrTemplatePlacement[] = [],
): Promise<Uint8Array> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(templateBytes);
  } catch (error) {
    throw new HrTemplateStorageError(
      `The ${type} template is not a readable PDF AcroForm: ${error instanceof Error ? error.message : "invalid PDF"}`,
      400,
    );
  }
  if (layout.length) {
    validateTemplateLayout(type, pdf.getPageCount(), layout);
    const regularFont = await pdf.embedFont(StandardFonts.Helvetica);
    const boldFont = await pdf.embedFont(StandardFonts.HelveticaBold);
    const values = formData(employee);
    for (const placement of layout) {
      const page = pdf.getPage(placement.page);
      const pageWidth = page.getWidth();
      const pageHeight = page.getHeight();
      const x = placement.x * pageWidth;
      const top = pageHeight * placement.y;
      const color = rgb(
        Number.parseInt(placement.color.slice(1, 3), 16) / 255,
        Number.parseInt(placement.color.slice(3, 5), 16) / 255,
        Number.parseInt(placement.color.slice(5, 7), 16) / 255,
      );
      if (placement.kind === "blank") {
        page.drawRectangle({
          x,
          y: pageHeight * (1 - placement.y - placement.height),
          width: placement.width * pageWidth,
          height: placement.height * pageHeight,
          borderColor: color,
          borderWidth: 0.8,
        });
        continue;
      }

      const text = placement.kind === "employee_field"
        ? values[placement.field as keyof TemplateFormData]
        : placement.text ?? "";
      if (!text) continue;
      page.drawText(text, {
        x,
        y: pageHeight - top - placement.font_size,
        maxWidth: placement.width * pageWidth,
        lineHeight: placement.font_size * 1.15,
        size: placement.font_size,
        font: placement.bold ? boldFont : regularFont,
        color,
      });
    }
    return pdf.save();
  }

  const form = pdf.getForm();
  const fieldNames = form.getFields().map((field) => field.getName());
  validateTemplateFields(type, fieldNames);
  const values = formData(employee);
  for (const field of form.getFields()) {
    const name = field.getName();
    if (!supportedFormFields.includes(name)) continue;
    try {
      form.getTextField(name).setText(values[name as keyof TemplateFormData]);
    } catch {
      throw new HrTemplateStorageError(
        `The ${type} template field '${name}' must be a text field`,
        400,
      );
    }
  }
  form.updateFieldAppearances(await pdf.embedFont(StandardFonts.Helvetica));
  return pdf.save();
}

async function putGeneratedPdf(type: HrDocumentType, bytes: Uint8Array): Promise<string> {
  const config = getStorageConfig();
  if (!bytes.length || bytes.length > config.maxBytes) {
    throw new HrTemplateStorageError(
      `Generated ${type} PDF exceeds the configured storage size limit`,
      503,
    );
  }
  const key = `${config.documentPrefix}/${type}/${randomUUID()}.pdf`;
  await config.client.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      Body: Buffer.from(bytes),
      ContentType: "application/pdf",
      ServerSideEncryption: "AES256",
    }),
  );
  return key;
}

async function deleteGeneratedObjects(keys: readonly string[]): Promise<void> {
  if (!keys.length) return;
  const config = getStorageConfig();
  await Promise.all(keys.map((Key) =>
    config.client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key })),
  ));
}

async function saveGeneratedRecords(
  client: PoolClient,
  employeeId: string,
  generated: ReadonlyArray<{ type: HrDocumentType; key: string }>,
): Promise<void> {
  for (const document of generated) {
    await client.query(
      `INSERT INTO employee_hr_documents (employee_id, type, s3_key, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (employee_id, type)
       DO UPDATE SET s3_key = EXCLUDED.s3_key, updated_at = NOW()`,
      [employeeId, document.type, document.key],
    );
  }
}

interface TemplateRow {
  type: HrDocumentType;
  file_name: string;
  s3_key: string;
  updated_at: Date;
  field_layout: HrTemplatePlacement[];
}

async function loadConfiguredTemplates(
  client: PoolClient,
  overrides?: ReadonlyMap<HrDocumentType, TemplateRow>,
): Promise<Map<HrDocumentType, TemplateRow>> {
  const result = await client.query<TemplateRow>(
    "SELECT type, file_name, s3_key, updated_at, field_layout FROM hr_document_templates",
  );
  const templates = new Map(result.rows.map((row) => [row.type, row]));
  for (const [type, template] of overrides ?? []) templates.set(type, template);
  return templates;
}

async function generateForEmployee(
  client: PoolClient,
  employee: Employee,
  templates: ReadonlyMap<HrDocumentType, TemplateRow>,
): Promise<string[]> {
  const offer = templates.get("offer");
  const joining = templates.get("joining");
  if (!offer || !joining) return [];
  const salary = await client.query<{ basic_salary: string; monthly_salary: string }>(
    `SELECT salary.basic_salary::text,
            (salary.basic_salary + COALESCE(allowances.total, 0))::text AS monthly_salary
     FROM hr_salary_records salary
     LEFT JOIN LATERAL (
       SELECT SUM((component->>'amount')::numeric) AS total
       FROM jsonb_array_elements(salary.allowances) AS component
     ) allowances ON TRUE
     WHERE salary.employee_id = $1
     ORDER BY salary.effective_date DESC, salary.created_at DESC
     LIMIT 1`,
    [employee.id],
  );
  const employeeWithSalary = {
    ...employee,
    basic_salary: salary.rows[0]?.basic_salary ?? null,
    monthly_salary: salary.rows[0]?.monthly_salary ?? null,
  };
  const { pdf: offerPdf } = await loadTemplate("offer", offer.s3_key);
  const { pdf: joiningPdf } = await loadTemplate("joining", joining.s3_key);
  const offerBytes = await fillHrTemplate(
    "offer",
    await offerPdf.save(),
    employeeWithSalary,
    offer.field_layout,
  );
  const joiningBytes = await fillHrTemplate(
    "joining",
    await joiningPdf.save(),
    employeeWithSalary,
    joining.field_layout,
  );
  const createdKeys: string[] = [];
  try {
    createdKeys.push(await putGeneratedPdf("offer", offerBytes));
    createdKeys.push(await putGeneratedPdf("joining", joiningBytes));
    await saveGeneratedRecords(client, employee.id, [
      { type: "offer", key: createdKeys[0]! },
      { type: "joining", key: createdKeys[1]! },
    ]);
  } catch (error) {
    await deleteGeneratedObjects(createdKeys).catch(() => undefined);
    throw error;
  }
  return createdKeys;
}

export async function generateEmployeeHrDocuments(
  client: PoolClient,
  employee: Employee,
): Promise<void> {
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [templateGenerationLock]);
    const templates = await loadConfiguredTemplates(client);
    await generateForEmployee(client, employee, templates);
  } catch (error) {
    if (error instanceof HrTemplateStorageError) {
      throw new HrTemplateStorageError(
        `Employee changes were rolled back because HR documents could not be generated: ${error.message}`,
        error.statusCode,
      );
    }
    throw new HrTemplateStorageError(
      "Employee changes were rolled back because HR documents could not be generated.",
      503,
    );
  }
}

interface EmployeeForTemplate extends Omit<Employee, "permissions" | "offer_letter_available" | "joining_letter_available"> {
  bank_details_nonce: Buffer | null;
  bank_details_ciphertext: Buffer | null;
  bank_details_auth_tag: Buffer | null;
  basic_salary: string | null;
  monthly_salary: string | null;
}

function fullEmployeeFromRow(row: EmployeeForTemplate): Employee {
  const {
    bank_details_nonce: nonce,
    bank_details_ciphertext: ciphertext,
    bank_details_auth_tag: auth_tag,
    ...employee
  } = row;
  const bank = nonce && ciphertext && auth_tag
    ? decryptEmployeeBankDetails({ nonce, ciphertext, auth_tag } satisfies EncryptedEmployeeBankDetails)
    : emptyEmployeeBankDetails();
  return {
    ...employee,
    ...bank,
    offer_letter_available: false,
    joining_letter_available: false,
    permissions: [],
  };
}

export async function configureHrTemplate(
  type: HrDocumentType,
  key: string,
  fileName: string,
  fieldLayout: readonly HrTemplatePlacement[] = [],
): Promise<{ type: HrDocumentType; file_name: string; updated_at: Date }> {
  validateFileName(fileName);
  const { pdf: templatePdf, bytes: templateBytes } = await loadTemplate(type, key);
  const fields = templatePdf.getForm().getFields().map((field) => field.getName());
  if (fieldLayout.length) {
    validateTemplateLayout(type, templatePdf.getPageCount(), fieldLayout);
  } else {
    validateTemplateFields(type, fields);
  }

  const client = await pool.connect();
  const generatedKeys: string[] = [];
  let commitAttempted = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [templateGenerationLock]);
    const now = new Date();
    const replacement: TemplateRow = {
      type,
      file_name: fileName,
      s3_key: key,
      updated_at: now,
      field_layout: [...fieldLayout],
    };
    const templates = await loadConfiguredTemplates(
      client,
      new Map([[type, replacement]]),
    );
    if (templates.has("offer") && templates.has("joining")) {
      const employees = await client.query<EmployeeForTemplate>(
        `SELECT u.id, p.employee_number, u.name, p.first_name, p.last_name,
                u.email, p.mobile_number, u.branch_id, b.name AS branch_name,
                p.joining_date, p.department, p.designation,
                COALESCE(u.employee_status, 'inactive') AS status,
                p.date_of_birth, p.gender, p.emergency_contact, p.present_address,
                p.permanent_address, p.state, p.district, p.pin_code,
                p.reporting_manager, p.employment_type, p.probation_period,
                p.bank_details_nonce, p.bank_details_ciphertext, p.bank_details_auth_tag,
                salary.basic_salary::text,
                (salary.basic_salary + COALESCE(allowances.total, 0))::text AS monthly_salary,
                u.created_at, u.updated_at
         FROM users u
         JOIN employee_profiles p ON p.employee_id = u.id
         LEFT JOIN branches b ON b.id = u.branch_id
         LEFT JOIN LATERAL (
           SELECT basic_salary, allowances
           FROM hr_salary_records
           WHERE employee_id = u.id
           ORDER BY effective_date DESC, created_at DESC
           LIMIT 1
         ) salary ON TRUE
         LEFT JOIN LATERAL (
           SELECT SUM((component->>'amount')::numeric) AS total
           FROM jsonb_array_elements(COALESCE(salary.allowances, '[]'::jsonb)) AS component
         ) allowances ON TRUE
         WHERE u.role = 'employee'
         ORDER BY u.id`,
      );
      const pdfs = new Map<HrDocumentType, Uint8Array>();
      pdfs.set(type, templateBytes);
      for (const templateType of ["offer", "joining"] as const) {
        if (pdfs.has(templateType)) continue;
        const { pdf } = await loadTemplate(templateType, templates.get(templateType)!.s3_key);
        pdfs.set(templateType, await pdf.save());
      }
      for (const row of employees.rows) {
        const employee = fullEmployeeFromRow(row);
        const documents: Array<{ type: HrDocumentType; key: string }> = [];
        for (const templateType of ["offer", "joining"] as const) {
          const template = templates.get(templateType);
          const templateBytes = pdfs.get(templateType);
          if (!template || !templateBytes) {
            throw new Error(`The ${templateType} template could not be loaded`);
          }
          const bytes = await fillHrTemplate(
            templateType,
            templateBytes,
            employee,
            template.field_layout,
          );
          const generatedKey = await putGeneratedPdf(templateType, bytes);
          generatedKeys.push(generatedKey);
          documents.push({ type: templateType, key: generatedKey });
        }
        await saveGeneratedRecords(client, employee.id, documents);
      }
    }
    const result = await client.query<{ type: HrDocumentType; file_name: string; updated_at: Date }>(
      `INSERT INTO hr_document_templates (type, file_name, s3_key, field_layout, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (type)
       DO UPDATE SET file_name = EXCLUDED.file_name, s3_key = EXCLUDED.s3_key,
                     field_layout = EXCLUDED.field_layout, updated_at = NOW()
       RETURNING type, file_name, updated_at`,
      [type, fileName, key, JSON.stringify(fieldLayout)],
    );
    const saved = result.rows[0];
    if (!saved) throw new Error("Saved HR template could not be loaded");
    commitAttempted = true;
    await client.query("COMMIT");
    return saved;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original storage or database failure.
    }
    if (!commitAttempted) {
      await deleteGeneratedObjects(generatedKeys).catch(() => undefined);
    }
    if (error instanceof HrTemplateStorageError) throw error;
    throw new HrTemplateStorageError(
      "HR templates could not be saved and generated documents were not updated.",
      503,
    );
  } finally {
    client.release();
  }
}

export async function listHrTemplates(): Promise<HrTemplateSummary[]> {
  const result = await pool.query<TemplateRow>(
    "SELECT type, file_name, s3_key, updated_at, field_layout FROM hr_document_templates",
  );
  const configured = new Map(result.rows.map((row) => [row.type, row]));
  return (["offer", "joining"] as const).map((type) => {
    const template = configured.get(type);
    return {
      type,
      file_name: template?.file_name ?? null,
      updated_at: template?.updated_at ?? null,
      configured: Boolean(template),
    };
  });
}

export async function employeeDocumentKey(
  employeeId: string,
  type: HrDocumentType,
): Promise<string | undefined> {
  const result = await pool.query<{ s3_key: string }>(
    "SELECT s3_key FROM employee_hr_documents WHERE employee_id = $1 AND type = $2",
    [employeeId, type],
  );
  return result.rows[0]?.s3_key;
}

export async function createHrDocumentDownload(
  type: HrDocumentType,
  key: string,
): Promise<{ url: string; expires_in: number }> {
  const config = getStorageConfig();
  if (!generatedKeyIsValid(key, type, config)) {
    throw new HrTemplateStorageError("Invalid generated HR document key", 400);
  }
  let head;
  try {
    head = await config.client.send(
      new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
    );
  } catch (error) {
    if (missingS3Object(error)) {
      throw new HrTemplateStorageError("The generated employee document was not found", 404);
    }
    throw new HrTemplateStorageError("The generated employee document could not be verified", 503);
  }
  if (
    head.ContentType !== "application/pdf" ||
    head.ServerSideEncryption !== "AES256" ||
    !head.ContentLength ||
    head.ContentLength > config.maxBytes
  ) {
    throw new HrTemplateStorageError("The generated employee document failed storage validation", 503);
  }
  const url = await getSignedUrl(
    config.client,
    new GetObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ResponseContentType: "application/pdf",
      ResponseContentDisposition: "attachment",
    }),
    { expiresIn: config.downloadExpiresIn },
  );
  return { url, expires_in: config.downloadExpiresIn };
}

export async function removeHrTemplateUpload(key: string): Promise<void> {
  const config = getStorageConfig();
  if (!templateKeyIsValid(key, config)) {
    throw new HrTemplateStorageError("Invalid HR template key", 400);
  }
  await config.client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
}
