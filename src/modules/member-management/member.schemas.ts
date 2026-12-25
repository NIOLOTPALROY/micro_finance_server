import {
  KYC_STATUSES,
  MARITAL_STATUSES,
  MEMBER_GENDERS,
  REGISTRATION_STATUSES,
} from "./member.types";

const nullableString = (maxLength = 500) => ({
  anyOf: [{ type: "string", maxLength }, { type: "null" }],
});

const optionalEnum = (values: readonly string[]) => ({
  anyOf: [{ type: "string", enum: values }, { type: "null" }],
});

const phonePattern = "^(?=(?:\\D*\\d){7,})\\+?[0-9][0-9 ()-]*$";
const optionalPhone = {
  anyOf: [
    {
      type: "string",
      minLength: 7,
      maxLength: 20,
      pattern: phonePattern,
    },
    { type: "null" },
  ],
};

export const memberProperties = {
  first_name: {
    type: "string",
    minLength: 1,
    maxLength: 100,
    pattern: "\\S",
    description:
      "Personal information section. Stored in member_personal_information.",
  },
  last_name: {
    type: "string",
    minLength: 1,
    maxLength: 100,
    pattern: "\\S",
  },
  father_or_husband_name: {
    type: "string",
    minLength: 1,
    maxLength: 150,
    pattern: "\\S",
  },
  date_of_birth: { type: "string", format: "date" },
  gender: { type: "string", enum: MEMBER_GENDERS },
  marital_status: optionalEnum(MARITAL_STATUSES),
  mobile_number: {
    type: "string",
    minLength: 7,
    maxLength: 20,
    pattern: phonePattern,
  },
  alternate_mobile_number: optionalPhone,
  email: {
    anyOf: [
      { type: "string", format: "email", maxLength: 255 },
      { type: "null" },
    ],
  },
  photograph_reference: nullableString(512),
  registration_date: {
    type: "string",
    format: "date",
    description: "Member registration details.",
  },
  registration_status: { type: "string", enum: REGISTRATION_STATUSES },
  branch_id: { type: "string", format: "uuid" },
  registered_by_employee_id: {
    anyOf: [{ type: "string", format: "uuid" }, { type: "null" }],
    description: "Active employee selected as the member registration agent.",
  },
  member_status: { type: "string", enum: REGISTRATION_STATUSES },
  present_address: {
    ...nullableString(2000),
    description: "Member's address entered in the registration form.",
  },
  identity_proof_type: nullableString(100),
  identity_proof_number: nullableString(512),
  pan: nullableString(100),
  id_proof_reference: nullableString(512),
  kyc_document_references: {
    type: "array",
    maxItems: 50,
    items: { type: "string", maxLength: 512 },
  },
  kyc_status: { type: "string", enum: KYC_STATUSES },
} as const;

export const createMemberBodySchema = {
  type: "object",
  description:
    "Member registration details matching the registration form. Personal information, address, and KYC documents are stored separately.",
  additionalProperties: false,
  required: [
    "first_name",
    "last_name",
    "father_or_husband_name",
    "date_of_birth",
    "gender",
    "mobile_number",
    "email",
    "initial_password",
  ],
  properties: {
    ...memberProperties,
    email: { type: "string", format: "email", maxLength: 255 },
    initial_password: { type: "string", minLength: 4, maxLength: 8 },
  },
} as const;

export const updateMemberBodySchema = {
  type: "object",
  description:
    "Flat partial update payload containing only fields available on the member registration form.",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    ...memberProperties,
    new_password: { type: "string", minLength: 4, maxLength: 8 },
  },
} as const;

export const memberIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: { type: "string", format: "uuid" },
  },
} as const;

export const memberListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

export const memberSearchBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    limit: { type: "integer", minimum: 1, maximum: 50, default: 12 },
    q: {
      type: "string",
      maxLength: 100,
      description: "Search member number, ID, name, or phone number.",
    },
  },
} as const;

export const memberSearchResponseSchema = {
  type: "object",
  required: ["data", "page", "limit", "total", "total_pages"],
  properties: {
    data: {
      type: "array",
      items: {
        type: "object",
        required: [
          "id",
          "member_number",
          "first_name",
          "last_name",
          "mobile_number",
          "status",
          "branch_name",
          "registered_by_employee_name",
          "registered_by_employee_number",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          member_number: { type: "string" },
          first_name: { type: "string" },
          last_name: { type: "string" },
          mobile_number: { type: "string" },
          registration_date: { anyOf: [{ type: "string" }, { type: "null" }] },
          status: { type: "string" },
          branch_name: { type: "string" },
          registered_by_employee_name: { anyOf: [{ type: "string" }, { type: "null" }] },
          registered_by_employee_number: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
      },
    },
    page: { type: "integer" },
    limit: { type: "integer" },
    total: { type: "integer" },
    total_pages: { type: "integer" },
  },
} as const;

export const memberListResponseSchema = memberSearchResponseSchema;

export const memberRegistrationAgentsResponseSchema = {
  type: "object",
  required: ["data"],
  properties: {
    data: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "employee_number", "first_name", "last_name"],
        properties: {
          id: { type: "string", format: "uuid" },
          employee_number: { type: "string" },
          first_name: { type: "string" },
          last_name: { type: "string" },
        },
      },
    },
  },
} as const;

export const memberFileUploadBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["category", "content_type", "content_length"],
  properties: {
    category: {
      type: "string",
      enum: ["image", "document"],
      description: "Whether the file belongs in the image or document prefix.",
    },
    content_type: {
      type: "string",
      enum: ["image/jpeg", "image/png", "image/webp", "application/pdf"],
      description: "The file MIME type; it must be supported for the category.",
    },
    content_length: {
      type: "integer",
      minimum: 1,
      description: "The original file size in bytes.",
    },
  },
} as const;

export const memberFileUploadResponseSchema = {
  type: "object",
  required: ["method", "file_field", "key", "url", "fields", "expires_in"],
  properties: {
    method: { type: "string", const: "POST" },
    file_field: { type: "string", const: "file" },
    key: { type: "string" },
    url: { type: "string", format: "uri" },
    fields: {
      type: "object",
      additionalProperties: { type: "string" },
    },
    expires_in: { type: "integer" },
  },
} as const;

export const memberFileDownloadQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["key"],
  properties: {
    key: {
      type: "string",
      minLength: 1,
      maxLength: 512,
      description: "S3 object key already associated with this member.",
    },
    inline: {
      type: "boolean",
      description: "Return an inline preview URL for supported image and PDF files.",
    },
  },
} as const;

export const memberFileDownloadResponseSchema = {
  type: "object",
  required: ["url", "expires_in"],
  properties: {
    url: { type: "string", format: "uri" },
    expires_in: { type: "integer" },
  },
} as const;
