import { EMPLOYEE_PERMISSIONS } from "./employee.types";

const employeePassword = {
  type: "string",
  minLength: 4,
  maxLength: 6,
  pattern: "\\S",
  description: "Employee password (4 to 6 characters).",
} as const;

const permissions = {
  type: "array",
  uniqueItems: true,
  items: { type: "string", enum: EMPLOYEE_PERMISSIONS },
} as const;

const employeeBankDetailsProperties = {
  bank_name: {
    type: ["string", "null"],
    maxLength: 150,
    description: "Bank name. Encrypted at rest.",
  },
  bank_branch_name: {
    type: ["string", "null"],
    maxLength: 150,
    description: "Bank branch name. Encrypted at rest.",
  },
  bank_account_holder_name: {
    type: ["string", "null"],
    maxLength: 200,
    description: "Account holder name. Encrypted at rest.",
  },
  bank_account_number: {
    type: ["string", "null"],
    maxLength: 100,
    description: "Bank account number. Encrypted at rest.",
  },
  bank_account_type: {
    type: ["string", "null"],
    maxLength: 50,
    description: "Bank account type. Encrypted at rest.",
  },
  bank_ifsc_code: {
    type: ["string", "null"],
    maxLength: 20,
    description: "Bank IFSC code. Encrypted at rest.",
  },
} as const;

export const employeeIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
} as const;

export const createEmployeeBodySchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "first_name",
    "last_name",
    "email",
    "password",
    "mobile_number",
    "branch_id",
    "joining_date",
    "department",
    "designation",
    "employment_type",
    "permissions",
  ],
  properties: {
    first_name: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    last_name: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    email: { type: "string", format: "email", maxLength: 255 },
    password: employeePassword,
    mobile_number: { type: "string", minLength: 1, maxLength: 20, pattern: "\\S" },
    branch_id: { type: "string", format: "uuid" },
    joining_date: { type: "string", format: "date" },
    department: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    designation: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    date_of_birth: { type: ["string", "null"], format: "date" },
    gender: { type: ["string", "null"], maxLength: 50 },
    emergency_contact: { type: ["string", "null"], maxLength: 20 },
    present_address: { type: ["string", "null"], maxLength: 5000 },
    permanent_address: { type: ["string", "null"], maxLength: 5000 },
    state: { type: ["string", "null"], maxLength: 150 },
    district: { type: ["string", "null"], maxLength: 150 },
    pin_code: { type: ["string", "null"], maxLength: 20 },
    reporting_manager: { type: ["string", "null"], maxLength: 255 },
    employment_type: { type: "string", minLength: 1, maxLength: 50, pattern: "\\S" },
    probation_period: { type: ["string", "null"], maxLength: 100 },
    ...employeeBankDetailsProperties,
    permissions,
  },
} as const;

export const updateEmployeeBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    first_name: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    last_name: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    email: { type: "string", format: "email", maxLength: 255 },
    password: employeePassword,
    status: { type: "string", enum: ["active", "inactive"] },
    mobile_number: { type: "string", minLength: 1, maxLength: 20, pattern: "\\S" },
    branch_id: { type: "string", format: "uuid" },
    joining_date: { type: "string", format: "date" },
    department: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    designation: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    date_of_birth: { type: ["string", "null"], format: "date" },
    gender: { type: ["string", "null"], maxLength: 50 },
    emergency_contact: { type: ["string", "null"], maxLength: 20 },
    present_address: { type: ["string", "null"], maxLength: 5000 },
    permanent_address: { type: ["string", "null"], maxLength: 5000 },
    state: { type: ["string", "null"], maxLength: 150 },
    district: { type: ["string", "null"], maxLength: 150 },
    pin_code: { type: ["string", "null"], maxLength: 20 },
    reporting_manager: { type: ["string", "null"], maxLength: 255 },
    employment_type: { type: "string", minLength: 1, maxLength: 50, pattern: "\\S" },
    probation_period: { type: ["string", "null"], maxLength: 100 },
    ...employeeBankDetailsProperties,
    permissions,
  },
} as const;

const employeeSummaryResponseSchema = {
  type: "object",
  required: [
    "id",
    "employee_number",
    "first_name",
    "last_name",
    "email",
    "mobile_number",
    "branch_id",
    "branch_name",
    "joining_date",
    "department",
    "designation",
    "status",
    "created_at",
    "updated_at",
    "offer_letter_available",
    "joining_letter_available",
  ],
  properties: {
    id: { type: "string", format: "uuid" },
    employee_number: { type: "string" },
    first_name: { type: "string" },
    last_name: { type: "string" },
    email: { type: "string", format: "email" },
    mobile_number: { type: ["string", "null"] },
    branch_id: { type: ["string", "null"], format: "uuid" },
    branch_name: { type: ["string", "null"] },
    joining_date: { type: ["string", "null"], format: "date" },
    department: { type: ["string", "null"] },
    designation: { type: ["string", "null"] },
    status: { type: "string", enum: ["active", "inactive"] },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
    offer_letter_available: { type: "boolean" },
    joining_letter_available: { type: "boolean" },
  },
} as const;

export const employeeResponseSchema = {
  type: "object",
  required: [
    ...employeeSummaryResponseSchema.required,
    "name",
    "date_of_birth",
    "gender",
    "emergency_contact",
    "present_address",
    "permanent_address",
    "state",
    "district",
    "pin_code",
    "reporting_manager",
    "employment_type",
    "probation_period",
    "permissions",
    "bank_name",
    "bank_branch_name",
    "bank_account_holder_name",
    "bank_account_number",
    "bank_account_type",
    "bank_ifsc_code",
  ],
  properties: {
    ...employeeSummaryResponseSchema.properties,
    name: { type: "string" },
    date_of_birth: { type: ["string", "null"], format: "date" },
    gender: { type: ["string", "null"] },
    emergency_contact: { type: ["string", "null"] },
    present_address: { type: ["string", "null"] },
    permanent_address: { type: ["string", "null"] },
    state: { type: ["string", "null"] },
    district: { type: ["string", "null"] },
    pin_code: { type: ["string", "null"] },
    reporting_manager: { type: ["string", "null"] },
    employment_type: { type: ["string", "null"] },
    probation_period: { type: ["string", "null"] },
    ...employeeBankDetailsProperties,
    permissions,
  },
} as const;

export const employeeListResponseSchema = {
  type: "object",
  required: ["data"],
  properties: {
    data: { type: "array", items: employeeSummaryResponseSchema },
  },
} as const;

export const employeeItemResponseSchema = {
  type: "object",
  required: ["employee"],
  properties: { employee: employeeResponseSchema },
} as const;
