import type { FastifyInstance } from "fastify";
import { requirePermission } from "../auth/auth.middleware";
import { HrRepository } from "./hr.repository";
import {
  configureHrTemplate,
  createHrTemplateUpload,
  HrTemplateStorageError,
  listHrTemplates,
} from "./hr-template-storage";
import {
  acknowledgeJoiningLetterBodySchema,
  attendanceResponseSchema,
  createJoiningLetterBodySchema,
  createLeaveRequestBodySchema,
  createOfferLetterBodySchema,
  createSalaryRecordBodySchema,
  createSalarySlipsBodySchema,
  createHrTemplateUploadBodySchema,
  dataListResponseSchema,
  hrErrorResponseSchema,
  hrIdParamsSchema,
  hrMonthQuerySchema,
  hrTemplateListResponseSchema,
  itemResponseSchema,
  joiningLetterResponseSchema,
  leaveRequestResponseSchema,
  offerLetterResponseSchema,
  reviewLeaveRequestBodySchema,
  salaryRecordResponseSchema,
  salarySlipResponseSchema,
  updateOfferLetterStatusBodySchema,
  updateSalaryRecordBodySchema,
  updateSalarySlipBodySchema,
  upsertAttendanceBodySchema,
  saveHrTemplateBodySchema,
} from "./hr.schemas";
import type {
  CreateHrTemplateUploadInput,
  CreateLeaveRequestInput,
  CreateOfferLetterInput,
  CreateSalaryRecordInput,
  CreateSalarySlipsInput,
  JoiningLetterStatusInput,
  OfferLetterStatusInput,
  ReviewLeaveRequestInput,
  UpdateSalaryRecordInput,
  UpdateSalarySlipInput,
  UpsertAttendanceInput,
  SaveHrTemplateInput,
} from "./hr.types";

interface IdParams {
  id: string;
}

interface MonthQuery {
  month: string;
}

function postgresErrorCode(error: unknown): string | undefined {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return undefined;
}

function sendWriteError(
  error: unknown,
  reply: {
    status: (code: number) => {
      send: (body: { error: string }) => unknown;
    };
  },
): unknown {
  const code = postgresErrorCode(error);
  if (code === "23505") {
    return reply.status(409).send({ error: "A conflicting HR record already exists." });
  }
  if (code === "23503") {
    return reply.status(400).send({ error: "The selected employee or branch is unavailable." });
  }
  if (code === "23514" || code === "22007" || code === "22008") {
    return reply.status(400).send({ error: "The HR record contains invalid dates or values." });
  }
  if (code === "HR_PAYROLL_SNAPSHOT") {
    return reply.status(409).send({
      error: error instanceof Error ? error.message : "Payroll has already been generated.",
    });
  }
  if (code === "HR_INVALID_PAYROLL") {
    return reply.status(400).send({
      error: error instanceof Error ? error.message : "Payroll values are invalid.",
    });
  }
  throw error;
}

function actorIdOrReply(
  userId: string | undefined,
  reply: { status: (code: number) => { send: (body: { error: string }) => unknown } },
): string | unknown {
  return userId ?? reply.status(401).send({ error: "Not authenticated" });
}

export async function hrWorkflowRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    "/hr/templates",
    {
      preHandler: requirePermission("hr.templates.read"),
      schema: {
        summary: "List HR document templates",
        description: "Returns configuration status for private offer and joining PDF templates.",
        tags: ["HR templates"],
        response: { 200: hrTemplateListResponseSchema },
      },
    },
    async () => ({ data: await listHrTemplates() }),
  );

  app.post<{ Body: CreateHrTemplateUploadInput }>(
    "/hr/templates/upload",
    {
      preHandler: requirePermission("hr.templates.manage"),
      schema: {
        summary: "Create a private HR template upload",
        description: "Creates a size-limited presigned POST to the private HR template prefix.",
        tags: ["HR templates"],
        body: createHrTemplateUploadBodySchema,
        response: {
          200: {
            type: "object",
            required: ["method", "file_field", "key", "url", "fields", "expires_in"],
            properties: {
              method: { type: "string", const: "POST" },
              file_field: { type: "string", const: "file" },
              key: { type: "string" },
              url: { type: "string", format: "uri" },
              fields: { type: "object", additionalProperties: { type: "string" } },
              expires_in: { type: "integer" },
            },
          },
          400: hrErrorResponseSchema,
          503: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        return await createHrTemplateUpload(req.body);
      } catch (error) {
        if (error instanceof HrTemplateStorageError) {
          return reply.status(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.post<{ Body: SaveHrTemplateInput }>(
    "/hr/templates",
    {
      preHandler: requirePermission("hr.templates.manage"),
      schema: {
        summary: "Configure an uploaded HR template",
        description: "Verifies the uploaded private PDF, saves configured field placements, and regenerates employee offer and joining documents when both templates are configured. Uploaded PDFs do not need pre-existing AcroForm fields. Supported employee data fields include employee_name, first_name, last_name, employee_id, email, mobile_number, joining_date, department, designation, branch_name, reporting_manager, employment_type, probation_period, bank_name, bank_branch_name, bank_account_holder_name, bank_account_number, bank_account_type, bank_ifsc_code, issue_date, basic_salary, and monthly_salary.",
        tags: ["HR templates"],
        body: saveHrTemplateBodySchema,
        response: {
          200: {
            type: "object",
            required: ["template"],
            properties: {
              template: {
                type: "object",
                required: ["type", "file_name", "updated_at"],
                properties: {
                  type: { type: "string", enum: ["offer", "joining"] },
                  file_name: { type: "string" },
                  updated_at: { type: "string", format: "date-time" },
                },
              },
            },
          },
          400: hrErrorResponseSchema,
          503: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        const template = await configureHrTemplate(
          req.body.type,
          req.body.key,
          req.body.file_name,
          req.body.field_layout,
        );
        return reply.send({ template });
      } catch (error) {
        if (error instanceof HrTemplateStorageError) {
          return reply.status(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.get(
    "/hr/offer-letters",
    {
      preHandler: requirePermission("hr.offer_letters.read"),
      schema: {
        summary: "List offer letters",
        description: "Lists offer letters with their branch, status, and candidate details.",
        tags: ["HR workflows"],
        response: { 200: dataListResponseSchema(offerLetterResponseSchema) },
      },
    },
    async () => ({ data: await HrRepository.listOfferLetters() }),
  );

  app.post<{ Body: CreateOfferLetterInput }>(
    "/hr/offer-letters",
    {
      preHandler: [
        requirePermission("hr.offer_letters.create"),
        requirePermission("branches.read"),
      ],
      schema: {
        summary: "Create an offer letter",
        tags: ["HR workflows"],
        body: createOfferLetterBodySchema,
        response: {
          201: itemResponseSchema("offer_letter", offerLetterResponseSchema),
          400: hrErrorResponseSchema,
          409: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const actorId = actorIdOrReply(req.session.userId, reply);
      if (typeof actorId !== "string") return actorId;
      try {
        const offerLetter = await HrRepository.createOfferLetter(req.body, actorId);
        return reply.status(201).send({ offer_letter: offerLetter });
      } catch (error) {
        return sendWriteError(error, reply);
      }
    },
  );

  app.patch<{ Params: IdParams; Body: OfferLetterStatusInput }>(
    "/hr/offer-letters/:id/status",
    {
      preHandler: requirePermission("hr.offer_letters.update"),
      schema: {
        summary: "Update offer letter status",
        tags: ["HR workflows"],
        params: hrIdParamsSchema,
        body: updateOfferLetterStatusBodySchema,
        response: {
          200: itemResponseSchema("offer_letter", offerLetterResponseSchema),
          404: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const offerLetter = await HrRepository.updateOfferLetterStatus(
        req.params.id,
        req.body.status,
      );
      if (!offerLetter) {
        return reply.status(404).send({
          error: "Offer letter was not found or is no longer a draft.",
        });
      }
      return { offer_letter: offerLetter };
    },
  );

  app.get(
    "/hr/joining-letters",
    {
      preHandler: requirePermission("hr.joining_letters.read"),
      schema: {
        summary: "List joining letters",
        tags: ["HR workflows"],
        response: { 200: dataListResponseSchema(joiningLetterResponseSchema) },
      },
    },
    async () => ({ data: await HrRepository.listJoiningLetters() }),
  );

  app.post<{ Body: { employee_id: string; issue_date: string; joining_date: string } }>(
    "/hr/joining-letters",
    {
      preHandler: requirePermission("hr.joining_letters.create"),
      schema: {
        summary: "Issue a joining letter",
        tags: ["HR workflows"],
        body: createJoiningLetterBodySchema,
        response: {
          201: itemResponseSchema("joining_letter", joiningLetterResponseSchema),
          400: hrErrorResponseSchema,
          409: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const actorId = actorIdOrReply(req.session.userId, reply);
      if (typeof actorId !== "string") return actorId;
      try {
        const joiningLetter = await HrRepository.createJoiningLetter(
          req.body.employee_id,
          req.body.issue_date,
          req.body.joining_date,
          actorId,
        );
        return reply.status(201).send({ joining_letter: joiningLetter });
      } catch (error) {
        return sendWriteError(error, reply);
      }
    },
  );

  app.patch<{ Params: IdParams; Body: JoiningLetterStatusInput }>(
    "/hr/joining-letters/:id/status",
    {
      preHandler: requirePermission("hr.joining_letters.update"),
      schema: {
        summary: "Acknowledge a joining letter",
        tags: ["HR workflows"],
        params: hrIdParamsSchema,
        body: acknowledgeJoiningLetterBodySchema,
        response: {
          200: itemResponseSchema("joining_letter", joiningLetterResponseSchema),
          404: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const joiningLetter = await HrRepository.acknowledgeJoiningLetter(req.params.id);
      if (!joiningLetter) {
        return reply.status(404).send({
          error: "Joining letter was not found or already acknowledged.",
        });
      }
      return { joining_letter: joiningLetter };
    },
  );

  app.get<{ Querystring: MonthQuery }>(
    "/hr/attendance",
    {
      preHandler: requirePermission("hr.attendance.read"),
      schema: {
        summary: "List monthly attendance",
        tags: ["HR workflows"],
        querystring: hrMonthQuerySchema,
        response: { 200: dataListResponseSchema(attendanceResponseSchema) },
      },
    },
    async (req) => ({ data: await HrRepository.listAttendance(req.query.month) }),
  );

  app.put<{ Body: UpsertAttendanceInput }>(
    "/hr/attendance",
    {
      preHandler: requirePermission("hr.attendance.manage"),
      schema: {
        summary: "Mark or update employee attendance",
        description: "Creates or replaces the attendance entry for one employee and date.",
        tags: ["HR workflows"],
        body: upsertAttendanceBodySchema,
        response: {
          200: itemResponseSchema("attendance", attendanceResponseSchema),
          400: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const actorId = actorIdOrReply(req.session.userId, reply);
      if (typeof actorId !== "string") return actorId;
      try {
        const attendance = await HrRepository.upsertAttendance(req.body, actorId);
        return { attendance };
      } catch (error) {
        return sendWriteError(error, reply);
      }
    },
  );

  app.get(
    "/hr/leave-requests",
    {
      preHandler: requirePermission("hr.leave_requests.read"),
      schema: {
        summary: "List leave requests",
        tags: ["HR workflows"],
        response: { 200: dataListResponseSchema(leaveRequestResponseSchema) },
      },
    },
    async () => ({ data: await HrRepository.listLeaveRequests() }),
  );

  app.post<{ Body: CreateLeaveRequestInput }>(
    "/hr/leave-requests",
    {
      preHandler: requirePermission("hr.leave_requests.create"),
      schema: {
        summary: "Record an employee leave request",
        tags: ["HR workflows"],
        body: createLeaveRequestBodySchema,
        response: {
          201: itemResponseSchema("leave_request", leaveRequestResponseSchema),
          400: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const actorId = actorIdOrReply(req.session.userId, reply);
      if (typeof actorId !== "string") return actorId;
      try {
        const leaveRequest = await HrRepository.createLeaveRequest(req.body, actorId);
        return reply.status(201).send({ leave_request: leaveRequest });
      } catch (error) {
        return sendWriteError(error, reply);
      }
    },
  );

  app.patch<{ Params: IdParams; Body: ReviewLeaveRequestInput }>(
    "/hr/leave-requests/:id/review",
    {
      preHandler: requirePermission("hr.leave_requests.review"),
      schema: {
        summary: "Approve or reject a leave request",
        tags: ["HR workflows"],
        params: hrIdParamsSchema,
        body: reviewLeaveRequestBodySchema,
        response: {
          200: itemResponseSchema("leave_request", leaveRequestResponseSchema),
          404: hrErrorResponseSchema,
          401: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const actorId = actorIdOrReply(req.session.userId, reply);
      if (typeof actorId !== "string") return actorId;
      const leaveRequest = await HrRepository.reviewLeaveRequest(
        req.params.id,
        req.body.status,
        req.body.review_note,
        actorId,
      );
      if (!leaveRequest) {
        return reply.status(404).send({
          error: "Leave request was not found or has already been reviewed.",
        });
      }
      return { leave_request: leaveRequest };
    },
  );

  app.get(
    "/hr/salary-records",
    {
      preHandler: requirePermission("hr.salary_records.read"),
      schema: {
        summary: "List salary records",
        tags: ["HR workflows"],
        response: { 200: dataListResponseSchema(salaryRecordResponseSchema) },
      },
    },
    async () => ({ data: await HrRepository.listSalaryRecords() }),
  );

  app.post<{ Body: CreateSalaryRecordInput }>(
    "/hr/salary-records",
    {
      preHandler: requirePermission("hr.salary_records.create"),
      schema: {
        summary: "Create a salary record",
        tags: ["HR workflows"],
        body: createSalaryRecordBodySchema,
        response: {
          201: itemResponseSchema("salary_record", salaryRecordResponseSchema),
          400: hrErrorResponseSchema,
          409: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const actorId = actorIdOrReply(req.session.userId, reply);
      if (typeof actorId !== "string") return actorId;
      try {
        const salaryRecord = await HrRepository.createSalaryRecord(req.body, actorId);
        return reply.status(201).send({ salary_record: salaryRecord });
      } catch (error) {
        return sendWriteError(error, reply);
      }
    },
  );

  app.patch<{ Params: IdParams; Body: UpdateSalaryRecordInput }>(
    "/hr/salary-records/:id",
    {
      preHandler: requirePermission("hr.salary_records.update"),
      schema: {
        summary: "Update a salary record",
        description: "Salary records referenced by generated payroll slips are immutable.",
        tags: ["HR workflows"],
        params: hrIdParamsSchema,
        body: updateSalaryRecordBodySchema,
        response: {
          200: itemResponseSchema("salary_record", salaryRecordResponseSchema),
          400: hrErrorResponseSchema,
          404: hrErrorResponseSchema,
          409: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        const salaryRecord = await HrRepository.updateSalaryRecord(req.params.id, req.body);
        if (!salaryRecord) {
          return reply.status(404).send({ error: "Salary record not found." });
        }
        return { salary_record: salaryRecord };
      } catch (error) {
        return sendWriteError(error, reply);
      }
    },
  );

  app.get<{ Querystring: MonthQuery }>(
    "/hr/salary-slips",
    {
      preHandler: requirePermission("hr.salary_slips.read"),
      schema: {
        summary: "List salary slips",
        tags: ["HR workflows"],
        querystring: hrMonthQuerySchema,
        response: { 200: dataListResponseSchema(salarySlipResponseSchema) },
      },
    },
    async (req) => ({ data: await HrRepository.listSalarySlips(req.query.month) }),
  );

  app.post<{ Body: CreateSalarySlipsInput }>(
    "/hr/salary-slips/generate",
    {
      preHandler: requirePermission("hr.salary_slips.generate"),
      schema: {
        summary: "Generate monthly salary slips",
        description:
          "Creates missing drafts for active employees using the latest salary effective by month end. Returns the full monthly register and the number of new slips. Existing slips are unchanged.",
        tags: ["HR workflows"],
        body: createSalarySlipsBodySchema,
        response: {
          200: {
            type: "object",
            required: ["data", "generated_count"],
            properties: {
              data: { type: "array", items: salarySlipResponseSchema },
              generated_count: { type: "integer", minimum: 0 },
            },
          },
          400: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const actorId = actorIdOrReply(req.session.userId, reply);
      if (typeof actorId !== "string") return actorId;
      try {
        return await HrRepository.generateSalarySlips(req.body.month, actorId);
      } catch (error) {
        return sendWriteError(error, reply);
      }
    },
  );

  app.patch<{ Params: IdParams; Body: UpdateSalarySlipInput }>(
    "/hr/salary-slips/:id",
    {
      preHandler: requirePermission("hr.salary_slips.update"),
      schema: {
        summary: "Approve or mark a salary slip paid",
        description: "Payment state transitions are draft → approved → paid.",
        tags: ["HR workflows"],
        params: hrIdParamsSchema,
        body: updateSalarySlipBodySchema,
        response: {
          200: itemResponseSchema("salary_slip", salarySlipResponseSchema),
          404: hrErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const salarySlip = await HrRepository.updateSalarySlip(req.params.id, req.body);
      if (!salarySlip) {
        return reply.status(404).send({
          error: "Salary slip was not found or cannot make that payment transition.",
        });
      }
      return { salary_slip: salarySlip };
    },
  );

  app.get<{ Querystring: MonthQuery }>(
    "/hr/reports",
    {
      preHandler: requirePermission("hr.reports.read"),
      schema: {
        summary: "Get monthly HR report",
        tags: ["HR workflows"],
        querystring: hrMonthQuerySchema,
        response: {
          200: {
            type: "object",
            required: [
              "month", "employee_count", "active_employee_count",
              "inactive_employee_count", "branch_headcount",
              "department_headcount", "attendance", "leave_requests", "payroll",
            ],
            properties: {
              month: { type: "string" },
              employee_count: { type: "integer" },
              active_employee_count: { type: "integer" },
              inactive_employee_count: { type: "integer" },
              branch_headcount: {
                type: "array",
                items: {
                  type: "object",
                  required: ["branch_name", "count"],
                  properties: {
                    branch_name: { type: "string" },
                    count: { type: "integer" },
                  },
                },
              },
              department_headcount: {
                type: "array",
                items: {
                  type: "object",
                  required: ["department", "count"],
                  properties: {
                    department: { type: "string" },
                    count: { type: "integer" },
                  },
                },
              },
              attendance: {
                type: "array",
                items: {
                  type: "object",
                  required: ["status", "count"],
                  properties: {
                    status: { type: "string" },
                    count: { type: "integer" },
                  },
                },
              },
              leave_requests: {
                type: "array",
                items: {
                  type: "object",
                  required: ["status", "count"],
                  properties: {
                    status: { type: "string" },
                    count: { type: "integer" },
                  },
                },
              },
              payroll: {
                type: "object",
                required: ["slip_count", "gross_total", "net_total", "paid_count"],
                properties: {
                  slip_count: { type: "integer" },
                  gross_total: { type: "number" },
                  net_total: { type: "number" },
                  paid_count: { type: "integer" },
                },
              },
            },
          },
        },
      },
    },
    async (req) => HrRepository.getReport(req.query.month),
  );
}
