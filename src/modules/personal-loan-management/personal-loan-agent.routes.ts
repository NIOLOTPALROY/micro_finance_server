import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { authenticate, requirePermission, requireRole } from "../auth/auth.middleware";
import { PersonalLoanDisbursementProofRepository } from "./personal-loan-disbursement-proof.repository";
import {
  closePersonalLoanProofStorage,
  createPersonalLoanProofDownload,
  createPersonalLoanProofUpload,
  preparePersonalLoanProofUpload,
  storePersonalLoanProofUpload,
  PersonalLoanProofStorageError,
} from "./personal-loan-disbursement-proof.storage";
import type {
  PersonalLoanAgentApplicationQuery,
  PersonalLoanDisbursementProofCompleteBody,
  PersonalLoanDisbursementProofUploadBody,
} from "./personal-loan-disbursement-proof.types";

const applicationStatuses = [
  "Draft",
  "Pending Verification",
  "Pending Approval",
  "Approved",
  "Pending Disbursement",
  "Disbursement Rejected",
  "Rejected",
  "Returned for Correction",
  "Disbursed",
] as const;

const paramsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", pattern: "^PL-[0-9]{4}-[0-9]{6,}$" } },
} as const;

const listQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    search: { type: "string", maxLength: 100 },
    status: { type: "string", enum: applicationStatuses },
  },
} as const;

const proofUploadBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["fileName", "contentType", "fileSize"],
  properties: {
    fileName: { type: "string", minLength: 1, maxLength: 255 },
    contentType: { type: "string", enum: ["image/jpeg", "image/png", "image/webp"] },
    fileSize: { type: "integer", minimum: 1, maximum: 20971520 },
  },
} as const;

const proofCompleteBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["proofId"],
  properties: { proofId: { type: "string", format: "uuid" } },
} as const;

const proofSchema = {
  type: "object",
  required: [
    "id",
    "fileName",
    "contentType",
    "fileSize",
    "status",
    "uploadedByName",
    "uploadedAt",
  ],
  properties: {
    id: { type: "string", format: "uuid" },
    fileName: { type: "string" },
    contentType: { type: "string", enum: ["image/jpeg", "image/png", "image/webp"] },
    fileSize: { type: "integer" },
    status: { type: "string", enum: ["Pending Upload", "Uploaded"] },
    uploadedByName: { type: "string" },
    uploadedAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

const errorResponseSchema = {
  type: "object",
  properties: {
    statusCode: { type: "integer" },
    code: { type: "string" },
    error: { type: "string" },
    message: { type: "string" },
  },
} as const;

const agentApplicationSummarySchema = {
  type: "object",
  required: [
    "id",
    "status",
    "applicantName",
    "memberId",
    "mobileNumber",
    "branch",
    "requestedAmount",
    "applicationDate",
    "submittedAt",
    "assignedEmployee",
    "applicationDecisionByName",
    "applicationDecisionAt",
    "disbursementProofStatus",
  ],
  properties: {
    id: { type: "string" },
    status: { type: "string", enum: applicationStatuses },
    applicantName: { type: "string" },
    memberId: { type: "string" },
    mobileNumber: { type: "string" },
    branch: { type: "string" },
    requestedAmount: { type: "number" },
    applicationDate: { type: "string" },
    submittedAt: { type: "string", format: "date-time" },
    assignedEmployee: { type: "string" },
    applicationDecisionByName: { type: ["string", "null"] },
    applicationDecisionAt: { type: ["string", "null"], format: "date-time" },
    disbursementProofStatus: {
      type: ["string", "null"],
      enum: ["Pending Upload", "Uploaded", null],
    },
  },
} as const;

const agentApplicationListResponseSchema = {
  type: "object",
  required: ["data", "pagination"],
  properties: {
    data: { type: "array", items: agentApplicationSummarySchema },
    pagination: {
      type: "object",
      required: ["page", "limit", "total", "totalPages"],
      properties: {
        page: { type: "integer" },
        limit: { type: "integer" },
        total: { type: "integer" },
        totalPages: { type: "integer" },
      },
    },
  },
} as const;

export async function personalLoanAgentRoutes(app: FastifyInstance): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  app.addHook("onClose", async () => {
    closePersonalLoanProofStorage();
  });

  typedApp.get<{ Querystring: PersonalLoanAgentApplicationQuery }>(
    "/mobile/loan-applications",
    {
      preHandler: [
        authenticate,
        requireRole("employee"),
        requirePermission("personal_loans.read"),
      ],
      schema: {
        tags: ["Mobile loan agent"],
        summary: "List loan applications for an authenticated employee mobile client",
        description:
          "Returns paginated application summaries across all statuses, including the current disbursement-proof upload status. Authenticate with POST /auth/login and retain the sessionId cookie. Requires an active employee with personal_loans.read. Use GET /personal-loan-applications/{id} for full details.",
        security: [{ sessionCookie: [] }],
        querystring: listQuerySchema,
        response: {
          200: agentApplicationListResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request) => {
      const { page = 1, limit = 20, search, status } = request.query;
      return PersonalLoanDisbursementProofRepository.findAgentApplications({
        page,
        limit,
        search,
        status,
      });
    },
  );

  typedApp.post<{
    Params: { id: string };
    Body: PersonalLoanDisbursementProofUploadBody;
  }>(
    "/mobile/loan-applications/:id/disbursement-proof/upload",
    {
      preHandler: [
        authenticate,
        requireRole("employee"),
        requirePermission("personal_loans.disbursement_proof.upload"),
      ],
      schema: {
        tags: ["Mobile loan agent"],
        summary: "Create a private S3 upload for loan disbursement proof",
        description:
          "Returns a short-lived S3 POST form. Upload the image directly to S3 using the returned URL and fields, then call the complete endpoint with proofId. Only active employees with personal_loans.disbursement_proof.upload can upload JPEG, PNG, or WebP images up to 20 MiB for applications in Pending Disbursement. Send the sessionId cookie from POST /auth/login.",
        security: [{ sessionCookie: [] }],
        params: paramsSchema,
        body: proofUploadBodySchema,
        response: {
          200: {
            type: "object",
            required: ["proof", "upload"],
            properties: {
              proof: proofSchema,
              upload: {
                type: "object",
                required: ["method", "fileField", "url", "fields", "expiresIn"],
                properties: {
                  method: { type: "string", const: "POST" },
                  fileField: { type: "string", const: "file" },
                  url: { type: "string", format: "uri" },
                  fields: { type: "object", additionalProperties: { type: "string" } },
                  expiresIn: { type: "integer" },
                },
              },
            },
          },
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request) => {
      const upload = await createPersonalLoanProofUpload({
        applicationNumber: request.params.id,
        fileName: request.body.fileName,
        contentType: request.body.contentType,
        fileSize: request.body.fileSize,
      });
      const proof = await PersonalLoanDisbursementProofRepository.createUpload({
        applicationNumber: request.params.id,
        proofId: upload.proofId,
        fileName: request.body.fileName,
        key: upload.key,
        contentType: request.body.contentType,
        fileSize: request.body.fileSize,
        actorId: request.session.userId!,
      });
      return { proof, upload: upload.upload };
    },
  );

  typedApp.post<{
    Params: { id: string };
    Body: PersonalLoanDisbursementProofCompleteBody;
  }>(
    "/mobile/loan-applications/:id/disbursement-proof/complete",
    {
      preHandler: [
        authenticate,
        requireRole("employee"),
        requirePermission("personal_loans.disbursement_proof.upload"),
      ],
      schema: {
        tags: ["Mobile loan agent"],
        summary: "Verify and complete the S3 proof image upload",
        description:
          "Call this after uploading the file to the S3 URL returned by the upload endpoint. Checks the exact object for file size, server-side encryption, and image signature; the final proof object is copied to an immutable private key and tracked against the application. Requires an active employee with personal_loans.disbursement_proof.upload and the sessionId cookie.",
        security: [{ sessionCookie: [] }],
        params: paramsSchema,
        body: proofCompleteBodySchema,
        response: {
          200: { type: "object", required: ["proof"], properties: { proof: proofSchema } },
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request) => ({
      proof: await PersonalLoanDisbursementProofRepository.completeUpload({
        applicationNumber: request.params.id,
        proofId: request.body.proofId,
        actorId: request.session.userId!,
      }),
    }),
  );

  typedApp.post<{ Params: { id: string } }>(
    "/mobile/loan-applications/:id/disbursement-proof/upload-image",
    {
      bodyLimit: 11 * 1024 * 1024,
      preHandler: [
        authenticate,
        requireRole("employee"),
        requirePermission("personal_loans.disbursement_proof.upload"),
      ],
      schema: {
        tags: ["Mobile loan agent"],
        summary: "Upload loan disbursement proof through the API",
        description:
          "Send one multipart/form-data file field named file. The API validates the image and stores it in the private S3 bucket, then verifies and records the completed proof. This avoids direct device-to-S3 networking. Only JPEG, PNG, or WebP images up to 20 MiB are accepted. Requires an active employee with personal_loans.disbursement_proof.upload and the sessionId cookie.",
        security: [{ sessionCookie: [] }],
        params: paramsSchema,
        response: {
          200: {
            type: "object",
            required: ["proof"],
            properties: { proof: proofSchema },
          },
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
          413: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request) => {
      const file = await request.file();
      if (!file || file.fieldname !== "file") {
        throw new PersonalLoanProofStorageError(
          "Attach one JPEG, PNG, or WebP image using the 'file' field",
          400,
        );
      }
      const bytes = await file.toBuffer();
      const upload = preparePersonalLoanProofUpload({
        applicationNumber: request.params.id,
        fileName: file.filename,
        contentType: file.mimetype,
        fileSize: bytes.byteLength,
      });
      await PersonalLoanDisbursementProofRepository.createUpload({
        applicationNumber: request.params.id,
        proofId: upload.proofId,
        fileName: file.filename,
        key: upload.key,
        contentType: file.mimetype,
        fileSize: bytes.byteLength,
        actorId: request.session.userId!,
      });
      await storePersonalLoanProofUpload({
        applicationNumber: request.params.id,
        key: upload.key,
        contentType: file.mimetype,
        bytes,
      });
      const proof = await PersonalLoanDisbursementProofRepository.completeUpload({
        applicationNumber: request.params.id,
        proofId: upload.proofId,
        actorId: request.session.userId!,
      });
      return { proof };
    },
  );

  typedApp.get<{ Params: { id: string } }>(
    "/personal-loan-applications/:id/disbursement-proof",
    {
      preHandler: [authenticate, requirePermission("personal_loans.disbursement_proof.read")],
      schema: {
        tags: ["Personal loan applications"],
        summary: "Get the current disbursement proof image",
        description:
          "Returns the current proof metadata and a short-lived private S3 download URL for loan review. No URL is returned when no image has been uploaded.",
        params: paramsSchema,
        response: {
          200: {
            type: "object",
            required: ["proof"],
            properties: {
              proof: {
                anyOf: [
                  {
                    ...proofSchema,
                    required: [...proofSchema.required, "downloadUrl", "expiresIn"],
                    properties: {
                      ...proofSchema.properties,
                      downloadUrl: { type: "string", format: "uri" },
                      expiresIn: { type: "integer" },
                    },
                  },
                  { type: "null" },
                ],
              },
            },
          },
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request) => {
      const proof = await PersonalLoanDisbursementProofRepository.getCurrentProof(
        request.params.id,
      );
      if (!proof) return { proof: null };
      const download = await createPersonalLoanProofDownload({
        applicationNumber: request.params.id,
        key: proof.s3Key,
        contentType: proof.contentType,
      });
      const { s3Key: _s3Key, ...publicProof } = proof;
      return {
        proof: {
          ...publicProof,
          downloadUrl: download.url,
          expiresIn: download.expiresIn,
        },
      };
    },
  );
}
