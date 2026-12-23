import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import {
    MemberDeletionConflictError,
    MemberRepository,
} from "../modules/member-management/member.repository";
import { MemberPortalRepository } from "../modules/member-management/member-portal.repository";

describe("Member management personal information", () => {
    let app: FastifyInstance;

    beforeAll(async () => {
        app = await buildApp();
        app.post("/__tests__/admin-session", async (req, reply) => {
            req.session.userId = "00000000-0000-4000-8000-000000000001";
            req.session.role = "admin";
            return reply.send({ message: "Test session created" });
        });
        app.post("/__tests__/member-session", async (req, reply) => {
            req.session.userId = "00000000-0000-4000-8000-000000000002";
            req.session.role = "member";
            return reply.send({ message: "Test session created" });
        });
        await app.ready();
    });

    afterAll(async () => {
        await app.close();
    });

    it("allows CORS preflight for cross-origin member deletion", async () => {
        const response = await request(app.server)
            .options("/api/members/00000000-0000-4000-8000-000000000003")
            .set("Origin", "http://localhost:5173")
            .set("Access-Control-Request-Method", "DELETE")
            .set("Access-Control-Request-Headers", "content-type");

        expect(response.status).toBe(204);
        expect(response.headers["access-control-allow-origin"]).toBe(
            "http://localhost:5173",
        );
        expect(response.headers["access-control-allow-credentials"]).toBe("true");
        expect(response.headers["access-control-allow-methods"]).toContain(
            "DELETE",
        );
        expect(response.headers["access-control-allow-headers"]).toContain(
            "content-type",
        );
    });

    it("documents member sections and the flat registration payload in Swagger", async () => {
        const operation = app.swagger().paths?.["/api/members"]?.post;
        const listOperation = app.swagger().paths?.["/api/members"]?.get;
        const deleteOperation = app.swagger().paths?.["/api/members/{id}"]?.delete;
        const searchOperation = app.swagger().paths?.["/api/members/search"]?.post;

        expect(operation?.summary).toBe("Register a member");
        expect(deleteOperation?.summary).toBe("Permanently delete a member");
        expect(deleteOperation?.description).toContain("Permanently deletes");
        const documentedDeleteOperation = JSON.stringify(deleteOperation ?? {});
        expect(documentedDeleteOperation).toContain("204");
        expect(documentedDeleteOperation).toContain(
            "Member and associated records were permanently deleted.",
        );
        expect(documentedDeleteOperation).toContain("404");
        const documentedOperation = JSON.stringify(operation ?? {});
        expect(documentedOperation).toContain(
            "Flat registration payload grouped by member section",
        );
        expect(documentedOperation).toContain("member_personal_information");
        expect(documentedOperation).toContain("member_addresses");
        expect(documentedOperation).toContain("member_financials");
        expect(documentedOperation).toContain("member_kyc");
        expect(documentedOperation).toContain("member_nominees");
        expect(documentedOperation).toContain("member_bank_accounts");
        expect(documentedOperation).toContain("registered_by_employee_id");
        expect(
            app.swagger().paths?.["/api/members/registration-agents"]?.get?.summary,
        ).toBe("List employee registration agents");
        expect(searchOperation?.summary).toBe("Search members");
        expect(JSON.stringify(searchOperation ?? {})).toContain(
            "lightweight member summary",
        );
        expect(JSON.stringify(searchOperation ?? {})).toContain("total_pages");
        expect(listOperation?.description).toContain("member summary only");
        expect(JSON.stringify(listOperation ?? {})).toContain("total_pages");
    });

    it("returns only the authenticated member's portal dashboard", async () => {
        const dashboard = {
            profile: {
                memberNumber: "MF-00000001",
                name: "Member One",
                mobileNumber: "9000000000",
                email: null,
                registrationStatus: "approved",
                registrationDate: "2026-01-01",
                branch: "Main",
            },
            applications: [],
            loans: [],
            installments: [],
            payments: [],
            upiPayments: [],
        };
        const getDashboard = vi
            .spyOn(MemberPortalRepository, "getDashboard")
            .mockResolvedValue(dashboard);
        try {
            const sessionResponse = await request(app.server)
                .post("/__tests__/member-session")
                .send();
            const cookie = sessionResponse.headers["set-cookie"];
            const response = await request(app.server)
                .get("/api/member-portal/dashboard")
                .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""));

            expect(response.status).toBe(200);
            expect(response.body).toEqual(dashboard);
            expect(getDashboard).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000002");
        } finally {
            getDashboard.mockRestore();
        }
    });

    it("blocks employees from member portal data", async () => {
        const sessionResponse = await request(app.server)
            .post("/__tests__/admin-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];
        const response = await request(app.server)
            .get("/api/member-portal/dashboard")
            .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""));

        expect(response.status).toBe(403);
    });

    it("lists active employee agents for member registration", async () => {
        const listAgents = vi
            .spyOn(MemberRepository, "listRegistrationAgents")
            .mockResolvedValue([{
                id: "00000000-0000-4000-8000-000000000006",
                employee_number: "EMP-000006",
                first_name: "Ravi",
                last_name: "Kumar",
            }]);

        try {
            const sessionResponse = await request(app.server)
                .post("/__tests__/admin-session")
                .send();
            const cookie = sessionResponse.headers["set-cookie"];
            const response = await request(app.server)
                .get("/api/members/registration-agents")
                .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""));

            expect(response.status).toBe(200);
            expect(response.body.data).toEqual([{
                id: "00000000-0000-4000-8000-000000000006",
                employee_number: "EMP-000006",
                first_name: "Ravi",
                last_name: "Kumar",
            }]);
            expect(listAgents).toHaveBeenCalledOnce();
        } finally {
            listAgents.mockRestore();
        }
    });

    it("returns only a lightweight summary from the default member list", async () => {
        const findPage = vi
            .spyOn(MemberRepository, "findPage")
            .mockResolvedValue({
                members: [{
                    id: "00000000-0000-4000-8000-000000000003",
                    member_number: "M-003",
                    first_name: "Asha",
                    last_name: "Kumari",
                    mobile_number: "9876543210",
                    registration_date: "2026-01-15",
                    status: "approved",
                    branch_name: "Central",
                    registered_by_employee_name: null,
                    registered_by_employee_number: null,
                }],
                total: 1,
            });

        try {
            const sessionResponse = await request(app.server)
                .post("/__tests__/admin-session")
                .send();
            const cookie = sessionResponse.headers["set-cookie"];
            const response = await request(app.server)
                .get("/api/members?page=1&limit=20")
                .set(
                    "Cookie",
                    Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
                );

            expect(response.status).toBe(200);
            expect(response.body.data[0]).toEqual({
                id: "00000000-0000-4000-8000-000000000003",
                member_number: "M-003",
                first_name: "Asha",
                last_name: "Kumari",
                mobile_number: "9876543210",
                registration_date: "2026-01-15",
                status: "approved",
                branch_name: "Central",
                registered_by_employee_name: null,
                registered_by_employee_number: null,
            });
            expect(response.body.data[0]).not.toHaveProperty("present_address");
            expect(response.body.data[0]).not.toHaveProperty("date_of_birth");
            expect(findPage).toHaveBeenCalledWith(1, 20);
        } finally {
            findPage.mockRestore();
        }
    });

    it("returns paginated lightweight member search results", async () => {
        const searchPage = vi
            .spyOn(MemberRepository, "searchPage")
            .mockResolvedValue({
                members: [{
                    id: "00000000-0000-4000-8000-000000000003",
                    member_number: "M-003",
                    first_name: "Asha",
                    last_name: "Kumari",
                    mobile_number: "9876543210",
                    registration_date: "2026-01-15",
                    status: "approved",
                    branch_name: "Central",
                    registered_by_employee_name: null,
                    registered_by_employee_number: null,
                }],
                total: 25,
            });

        try {
            const sessionResponse = await request(app.server)
                .post("/__tests__/admin-session")
                .send();
            const cookie = sessionResponse.headers["set-cookie"];
            const response = await request(app.server)
                .post("/api/members/search")
                .send({ q: "Asha", page: 2, limit: 12 })
                .set(
                    "Cookie",
                    Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
                );

            expect(response.status).toBe(200);
            expect(response.body).toMatchObject({
                page: 2,
                limit: 12,
                total: 25,
                total_pages: 3,
                data: [{ member_number: "M-003", first_name: "Asha" }],
            });
            expect(searchPage).toHaveBeenCalledWith(2, 12, "Asha");
        } finally {
            searchPage.mockRestore();
        }
    });

    it("restricts permanent member deletion to admins", async () => {
        const unauthenticated = await request(app.server).delete(
            "/api/members/00000000-0000-4000-8000-000000000003",
        );
        expect(unauthenticated.status).toBe(401);

        const sessionResponse = await request(app.server)
            .post("/__tests__/member-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];
        const memberResponse = await request(app.server)
            .delete("/api/members/00000000-0000-4000-8000-000000000003")
            .set(
                "Cookie",
                Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
            );

        expect(memberResponse.status).toBe(403);
    });

    it("returns 204 when a member is deleted and 404 when it does not exist", async () => {
        const deletePermanently = vi
            .spyOn(MemberRepository, "deletePermanently")
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false)
            .mockRejectedValueOnce(new MemberDeletionConflictError());
        try {
            const sessionResponse = await request(app.server)
                .post("/__tests__/admin-session")
                .send();
            const cookie = sessionResponse.headers["set-cookie"];
            const headers = {
                Cookie: Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
            };

            const response = await request(app.server)
                .delete("/api/members/00000000-0000-4000-8000-000000000003")
                .set(headers);
            expect(response.status).toBe(204);
            expect(response.text).toBe("");

            const missingResponse = await request(app.server)
                .delete("/api/members/00000000-0000-4000-8000-000000000004")
                .set(headers);
            expect(missingResponse.status).toBe(404);
            expect(missingResponse.body).toHaveProperty("error", "Member not found");
            const conflictResponse = await request(app.server)
                .delete("/api/members/00000000-0000-4000-8000-000000000005")
                .set(headers);
            expect(conflictResponse.status).toBe(409);
            expect(conflictResponse.body.error).toContain("linked records");
            expect(deletePermanently).toHaveBeenNthCalledWith(
                1,
                "00000000-0000-4000-8000-000000000003",
            );
        } finally {
            deletePermanently.mockRestore();
        }
    });

    it("requires an admin session to access member profiles", async () => {
        const response = await request(app.server).get("/api/members");

        expect(response.status).toBe(401);
        expect(response.body).toHaveProperty("error", "Not authenticated");
    });

    it("denies member access to non-admin users", async () => {
        const sessionResponse = await request(app.server)
            .post("/__tests__/member-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];

        const response = await request(app.server)
            .get("/api/members")
            .set(
                "Cookie",
                Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
            );

        expect(response.status).toBe(403);
    });

    it("requires an admin session to request an S3 upload", async () => {
        const response = await request(app.server)
            .post("/api/members/files/upload")
            .send({
                category: "image",
                content_type: "image/jpeg",
                content_length: 1024,
            });

        expect(response.status).toBe(401);
    });

    it("rejects a file type that does not match its S3 category", async () => {
        const sessionResponse = await request(app.server)
            .post("/__tests__/admin-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];

        const response = await request(app.server)
            .post("/api/members/files/upload")
            .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""))
            .send({
                category: "image",
                content_type: "application/pdf",
                content_length: 1024,
            });

        expect(response.status).toBe(400);
    });

    it("requires the personal information fields marked mandatory in the form", async () => {
        const sessionResponse = await request(app.server)
            .post("/__tests__/admin-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];

        const response = await request(app.server)
            .post("/api/members")
            .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""))
            .send({ first_name: "Asha" });

        expect(response.status).toBe(400);
    });

    it("rejects future member or nominee birth dates before database access", async () => {
        const sessionResponse = await request(app.server)
            .post("/__tests__/admin-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];

        const response = await request(app.server)
            .post("/api/members")
            .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""))
            .send({
                first_name: "Asha",
                last_name: "Rao",
                father_or_husband_name: "Mohan Rao",
                date_of_birth: "2999-01-01",
                gender: "female",
                mobile_number: "+919876543210",
                email: "asha@example.com",
                initial_password: "pass",
            });

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty(
            "error",
            "Birth dates cannot be in the future",
        );
    });

    it("rejects a future nominee date of birth before writing to the database", async () => {
        const sessionResponse = await request(app.server)
            .post("/__tests__/admin-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];

        const response = await request(app.server)
            .post("/api/members")
            .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""))
            .send({
                first_name: "Asha",
                last_name: "Rao",
                father_or_husband_name: "Mohan Rao",
                date_of_birth: "1990-01-01",
                gender: "female",
                mobile_number: "+919876543210",
                email: "asha@example.com",
                initial_password: "pass1234",
                nominee_date_of_birth: "2999-01-01",
            });

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty(
            "error",
            "Birth dates cannot be in the future",
        );
    });

    it("accepts fields from every registration form section", async () => {
        const sessionResponse = await request(app.server)
            .post("/__tests__/admin-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];

        const response = await request(app.server)
            .post("/api/members")
            .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""))
            .send({
                first_name: "Asha",
                last_name: "Rao",
                father_or_husband_name: "Mohan Rao",
                date_of_birth: "2999-01-01",
                gender: "female",
                marital_status: "married",
                mobile_number: "+919876543210",
                alternate_mobile_number: "+919876543211",
                email: "asha@example.com",
                initial_password: "mem1234",
                photograph_reference: "members/asha.jpg",
                registration_date: "2026-01-01",
                registration_status: "submitted",
                member_category: "individual",
                member_status: "submitted",
                village_town: "Pune",
                post_office: "Central",
                police_station: "Pune",
                gram_panchayat_municipality: "Pune Municipal Corporation",
                district: "Pune",
                state: "Maharashtra",
                pin_code: "411001",
                residence_type: "own",
                years_at_current_address: 5,
                present_address: "Present address",
                permanent_address: "Permanent address",
                address_verification_status: "pending",
                family_members_count: 4,
                earning_members_count: 2,
                dependents_count: 2,
                occupation: "Tailor",
                member_monthly_income: 12000,
                spouse_occupation: "Driver",
                spouse_monthly_income: 10000,
                other_household_income: 500,
                monthly_household_expenses: 8000,
                household_annual_income: 270000,
                existing_loan_details: "No existing loan",
                existing_monthly_loan_repayment: 0,
                identity_proof_type: "government_id",
                identity_proof_number: "ID-12345678",
                nrlm_id: "NRLM-123456",
                address_proof_type: "utility_bill",
                address_proof_reference: "BILL-1234",
                pan: "ABCDE1234F",
                voter_id: "VOTER123456",
                kyc_document_references: ["documents/kyc/front.jpg"],
                kyc_status: "pending",
                nominee_full_name: "Mohan Rao",
                nominee_relationship: "spouse",
                nominee_date_of_birth: "1988-01-01",
                nominee_mobile_number: "+919876543212",
                nominee_address: "Nominee address",
                nominee_identity_proof: "NOMINEE-1234",
                account_holder_name: "Asha Rao",
                bank_name: "Example Bank",
                bank_branch_name: "Pune",
                bank_account_number: "123456789012",
                ifsc_code: "EXAM0001234",
                bank_account_type: "savings",
                bank_document_reference: "documents/bank/passbook.jpg",
                bank_verification_status: "pending",
                center_name: "Central Center",
                group_name: "Group A",
                field_officer_name: "Officer One",
                joining_date: "2026-02-01",
                field_verification_status: "pending",
                residence_verification_status: "pending",
                income_verification_status: "pending",
                credit_bureau_check_status: "consented",
                credit_bureau_consent_reference: "CONSENT-123",
                credit_bureau_consent_date: "2026-01-01T10:00:00Z",
                privacy_notice_accepted: true,
                communication_sms_consent: true,
                communication_call_consent: true,
                communication_consent_date: "2026-01-01T10:00:00Z",
                member_declaration_signed: true,
                kyc_approval_status: "pending",
                internal_remarks: "Application received",
                rejection_or_hold_reason: null,
            });

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty(
            "error",
            "Birth dates cannot be in the future",
        );
    });

    it("validates registration email addresses", async () => {
        const sessionResponse = await request(app.server)
            .post("/__tests__/admin-session")
            .send();
        const cookie = sessionResponse.headers["set-cookie"];

        const response = await request(app.server)
            .post("/api/members")
            .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""))
            .send({
                first_name: "Asha",
                last_name: "Rao",
                father_or_husband_name: "Mohan Rao",
                date_of_birth: "1990-01-01",
                gender: "female",
                mobile_number: "+919876543210",
                email: "not-an-email",
                initial_password: "mem1234",
            });

        expect(response.status).toBe(400);
    });

    it.each(["abc", "123456789"])(
        "rejects member passwords outside the 4-8 character range",
        async (initial_password) => {
            const sessionResponse = await request(app.server)
                .post("/__tests__/admin-session")
                .send();
            const cookie = sessionResponse.headers["set-cookie"];
            const createMember = vi.spyOn(MemberRepository, "create");

            try {
                const response = await request(app.server)
                    .post("/api/members")
                    .set("Cookie", Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""))
                    .send({
                        first_name: "Asha",
                        last_name: "Rao",
                        father_or_husband_name: "Mohan Rao",
                        date_of_birth: "1990-01-01",
                        gender: "female",
                        mobile_number: "+919876543210",
                        email: "asha@example.com",
                        initial_password,
                    });

                expect(response.status).toBe(400);
                expect(createMember).not.toHaveBeenCalled();
            } finally {
                createMember.mockRestore();
            }
        },
    );
});
