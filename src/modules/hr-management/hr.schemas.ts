const errorResponse = {
  type: "object",
  required: ["error"],
  properties: { error: { type: "string" } },
} as const;

const employeeId = { type: "string", format: "uuid" } as const;
const date = { type: "string", format: "date" } as const;
const nullableText = (maxLength: number) => ({
  type: ["string", "null"],
  maxLength,
});
const salaryComponents = {
  type: "array",
  maxItems: 30,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["name", "amount"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
      amount: { type: "number", minimum: 0 },
    },
  },
} as const;

export const hrIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: employeeId },
} as const;

export const hrMonthQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["month"],
  properties: {
    month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" },
  },
} as const;

export const createHrTemplateUploadBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["type", "file_name", "content_type", "content_length"],
  properties: {
    type: { type: "string", enum: ["offer", "joining"] },
    file_name: { type: "string", minLength: 5, maxLength: 255, pattern: "\\.[pP][dD][fF]$" },
    content_type: { type: "string", const: "application/pdf" },
    content_length: { type: "integer", minimum: 1, maximum: 10485760 },
  },
} as const;

export const saveHrTemplateBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["type", "key", "file_name"],
  properties: {
    type: { type: "string", enum: ["offer", "joining"] },
    key: { type: "string", minLength: 1, maxLength: 1024 },
    file_name: { type: "string", minLength: 5, maxLength: 255, pattern: "\\.[pP][dD][fF]$" },
    field_layout: {
      type: "array",
      maxItems: 200,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id", "kind", "page", "x", "y", "width", "height",
          "font_size", "color", "bold",
        ],
        properties: {
          id: { type: "string", minLength: 1, maxLength: 100 },
          kind: { type: "string", enum: ["employee_field", "static_text", "blank"] },
          field: { type: "string", maxLength: 100 },
          text: { type: "string", maxLength: 500 },
          page: { type: "integer", minimum: 0, maximum: 100 },
          x: { type: "number", minimum: 0, maximum: 1 },
          y: { type: "number", minimum: 0, maximum: 1 },
          width: { type: "number", exclusiveMinimum: 0, maximum: 1 },
          height: { type: "number", exclusiveMinimum: 0, maximum: 1 },
          font_size: { type: "number", minimum: 6, maximum: 72 },
          color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
          bold: { type: "boolean" },
        },
      },
    },
  },
} as const;

export const hrTemplateListResponseSchema = {
  type: "object",
  required: ["data"],
  properties: {
    data: {
      type: "array",
      items: {
        type: "object",
        required: ["type", "file_name", "updated_at", "configured"],
        properties: {
          type: { type: "string", enum: ["offer", "joining"] },
          file_name: { type: ["string", "null"] },
          updated_at: { type: ["string", "null"], format: "date-time" },
          configured: { type: "boolean" },
        },
      },
    },
  },
} as const;

export const createOfferLetterBodySchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "candidate_name",
    "designation",
    "department",
    "branch_id",
    "issue_date",
    "joining_date",
  ],
  properties: {
    employee_id: { anyOf: [employeeId, { type: "null" }] },
    candidate_name: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
    candidate_email: { anyOf: [{ type: "string", format: "email", maxLength: 255 }, { type: "null" }] },
    mobile_number: nullableText(30),
    designation: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    department: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    branch_id: employeeId,
    issue_date: date,
    joining_date: date,
    offered_salary: { anyOf: [{ type: "number", minimum: 0 }, { type: "null" }] },
  },
} as const;

export const updateOfferLetterStatusBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: {
    status: { type: "string", enum: ["sent", "accepted", "declined", "withdrawn"] },
  },
} as const;

export const createJoiningLetterBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["employee_id", "issue_date", "joining_date"],
  properties: {
    employee_id: employeeId,
    issue_date: date,
    joining_date: date,
  },
} as const;

export const acknowledgeJoiningLetterBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: { status: { type: "string", enum: ["acknowledged"] } },
} as const;

export const upsertAttendanceBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["employee_id", "attendance_date", "status"],
  properties: {
    employee_id: employeeId,
    attendance_date: date,
    status: {
      type: "string",
      enum: ["present", "absent", "half_day", "holiday", "weekly_off"],
    },
    check_in: { anyOf: [{ type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" }, { type: "null" }] },
    check_out: { anyOf: [{ type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" }, { type: "null" }] },
    notes: nullableText(1000),
  },
} as const;

export const createLeaveRequestBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["employee_id", "leave_type", "start_date", "end_date", "days", "reason"],
  properties: {
    employee_id: employeeId,
    leave_type: { type: "string", minLength: 1, maxLength: 80, pattern: "\\S" },
    start_date: date,
    end_date: date,
    days: { type: "number", exclusiveMinimum: 0, maximum: 366 },
    reason: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" },
  },
} as const;

export const reviewLeaveRequestBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: {
    status: { type: "string", enum: ["approved", "rejected"] },
    review_note: nullableText(2000),
  },
} as const;

export const createSalaryRecordBodySchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "employee_id",
    "salary_method",
    "basic_salary",
    "allowances",
    "deductions",
    "effective_date",
  ],
  properties: {
    employee_id: employeeId,
    salary_method: { type: "string", enum: ["fixed_monthly", "attendance_based"] },
    basic_salary: { type: "number", minimum: 0, maximum: 100000000 },
    allowances: salaryComponents,
    deductions: salaryComponents,
    effective_date: date,
    notes: nullableText(2000),
  },
} as const;

export const updateSalaryRecordBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    salary_method: { type: "string", enum: ["fixed_monthly", "attendance_based"] },
    basic_salary: { type: "number", minimum: 0, maximum: 100000000 },
    allowances: salaryComponents,
    deductions: salaryComponents,
    effective_date: date,
    notes: nullableText(2000),
  },
} as const;

export const createSalarySlipsBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["month"],
  properties: {
    month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" },
  },
} as const;

export const updateSalarySlipBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["payment_status"],
  properties: {
    payment_status: { type: "string", enum: ["approved", "paid"] },
    paid_days: { type: "number", minimum: 0, maximum: 31 },
    payment_date: { anyOf: [date, { type: "null" }] },
  },
} as const;

const employeeNameProperties = {
  employee_id: employeeId,
  employee_number: { type: "string" },
  employee_name: { type: "string" },
  branch_name: { type: ["string", "null"] },
} as const;

export const offerLetterResponseSchema = {
  type: "object",
  required: [
    "id", "offer_number", "employee_id", "candidate_name", "candidate_email",
    "mobile_number", "designation", "department", "branch_id", "branch_name",
    "issue_date", "joining_date", "offered_salary", "status", "created_at", "updated_at",
  ],
  properties: {
    id: employeeId,
    offer_number: { type: "string" },
    employee_id: { anyOf: [employeeId, { type: "null" }] },
    candidate_name: { type: "string" },
    candidate_email: { type: ["string", "null"] },
    mobile_number: { type: ["string", "null"] },
    designation: { type: "string" },
    department: { type: "string" },
    branch_id: employeeId,
    branch_name: { type: "string" },
    issue_date: date,
    joining_date: date,
    offered_salary: { type: ["number", "null"] },
    status: { type: "string", enum: ["draft", "sent", "accepted", "declined", "withdrawn"] },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
  },
} as const;

export const joiningLetterResponseSchema = {
  type: "object",
  required: [
    "id", "letter_number", "employee_id", "employee_number", "employee_name",
    "email", "mobile_number", "designation", "department", "branch_name",
    "issue_date", "joining_date", "status", "created_at", "updated_at",
  ],
  properties: {
    id: employeeId,
    letter_number: { type: "string" },
    ...employeeNameProperties,
    email: { type: "string", format: "email" },
    mobile_number: { type: ["string", "null"] },
    designation: { type: ["string", "null"] },
    department: { type: ["string", "null"] },
    issue_date: date,
    joining_date: date,
    status: { type: "string", enum: ["issued", "acknowledged"] },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
  },
} as const;

export const attendanceResponseSchema = {
  type: "object",
  required: [
    "id", "employee_id", "employee_number", "employee_name", "branch_name",
    "attendance_date", "status", "check_in", "check_out", "notes",
  ],
  properties: {
    id: employeeId,
    ...employeeNameProperties,
    attendance_date: date,
    status: { type: "string", enum: ["present", "absent", "half_day", "holiday", "weekly_off"] },
    check_in: { type: ["string", "null"] },
    check_out: { type: ["string", "null"] },
    notes: { type: ["string", "null"] },
  },
} as const;

export const leaveRequestResponseSchema = {
  type: "object",
  required: [
    "id", "employee_id", "employee_number", "employee_name", "branch_name",
    "leave_type", "start_date", "end_date", "days", "reason", "status",
    "review_note", "reviewed_by_name", "reviewed_at", "created_at",
  ],
  properties: {
    id: employeeId,
    ...employeeNameProperties,
    leave_type: { type: "string" },
    start_date: date,
    end_date: date,
    days: { type: "number" },
    reason: { type: "string" },
    status: { type: "string", enum: ["pending", "approved", "rejected"] },
    review_note: { type: ["string", "null"] },
    reviewed_by_name: { type: ["string", "null"] },
    reviewed_at: { type: ["string", "null"], format: "date-time" },
    created_at: { type: "string", format: "date-time" },
  },
} as const;

export const salaryRecordResponseSchema = {
  type: "object",
  required: [
    "id", "employee_id", "employee_number", "employee_name", "branch_name",
    "salary_method", "basic_salary", "allowances", "deductions",
    "effective_date", "notes", "created_at",
  ],
  properties: {
    id: employeeId,
    ...employeeNameProperties,
    salary_method: { type: "string", enum: ["fixed_monthly", "attendance_based"] },
    basic_salary: { type: "number" },
    allowances: salaryComponents,
    deductions: salaryComponents,
    effective_date: date,
    notes: { type: ["string", "null"] },
    created_at: { type: "string", format: "date-time" },
  },
} as const;

export const salarySlipResponseSchema = {
  type: "object",
  required: [
    "id", "employee_id", "employee_number", "employee_name", "branch_name",
    "salary_month", "basic_salary", "allowances", "deductions", "gross_salary",
    "net_salary", "paid_days", "payment_status", "payment_date", "created_at",
  ],
  properties: {
    id: employeeId,
    ...employeeNameProperties,
    salary_month: date,
    basic_salary: { type: "number" },
    allowances: salaryComponents,
    deductions: salaryComponents,
    gross_salary: { type: "number" },
    net_salary: { type: "number" },
    paid_days: { type: "number" },
    payment_status: { type: "string", enum: ["draft", "approved", "paid"] },
    payment_date: { anyOf: [date, { type: "null" }] },
    created_at: { type: "string", format: "date-time" },
  },
} as const;

export const dataListResponseSchema = (items: object) => ({
  type: "object",
  required: ["data"],
  properties: { data: { type: "array", items } },
});

export const itemResponseSchema = (name: string, item: object) => ({
  type: "object",
  required: [name],
  properties: { [name]: item },
});

export const hrErrorResponseSchema = errorResponse;
