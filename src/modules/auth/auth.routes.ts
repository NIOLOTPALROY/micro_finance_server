import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AuthUserRepository } from "./auth.repository";
import { verifyPassword } from "./password";
import type { LoginBody } from "./auth.types";
import {
    activateMemberPassword,
    MemberActivationError,
    requestMemberActivationOtp,
} from "./member-activation.service";
import {
    MemberLoginOtpError,
    requestMemberLoginOtp,
    verifyMemberLoginOtp,
} from "./member-login-otp.service";

export async function authRoutes(app: FastifyInstance): Promise<void> {
    const typedApp = app.withTypeProvider<ZodTypeProvider>();

    typedApp.post<{ Body: { mobile: string } }>(
        "/auth/member-activation/request",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Request a member account activation code",
                description:
                    "Sends an activation code to the registered WhatsApp number when the member has WhatsApp consent. The response does not reveal whether the member exists.",
                body: {
                    type: "object",
                    additionalProperties: false,
                    required: ["mobile"],
                    properties: { mobile: { type: "string", minLength: 8, maxLength: 20 } },
                },
                response: {
                    200: {
                        type: "object",
                        required: ["message"],
                        properties: { message: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            try {
                await requestMemberActivationOtp(request.body.mobile);
                return reply.send({
                    message: "If the member is eligible, an activation code has been sent to the registered WhatsApp number.",
                });
            } catch (error) {
                if (error instanceof MemberActivationError) {
                    return reply.status(error.statusCode).send({ error: error.message });
                }
                throw error;
            }
        },
    );

    typedApp.post<{ Body: { mobile: string; code: string; password: string } }>(
        "/auth/member-activation/verify",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Activate a member password",
                description:
                    "Verifies a short-lived activation code and sets the member's initial password. The member can then log in with the registered mobile number.",
                body: {
                    type: "object",
                    additionalProperties: false,
                    required: ["mobile", "code", "password"],
                    properties: {
                        mobile: { type: "string", minLength: 8, maxLength: 20 },
                        code: { type: "string", pattern: "^[0-9]{6}$" },
                        password: { type: "string", minLength: 12, maxLength: 128 },
                    },
                },
                response: {
                    200: {
                        type: "object",
                        required: ["message"],
                        properties: { message: { type: "string" } },
                    },
                    400: {
                        type: "object",
                        required: ["error"],
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            try {
                const activated = await activateMemberPassword(
                    request.body.mobile,
                    request.body.code,
                    request.body.password,
                );
                if (!activated) {
                    return reply.status(400).send({ error: "The activation code is invalid or expired." });
                }
                return reply.send({ message: "Member access activated. Sign in with your mobile number and new password." });
            } catch (error) {
                if (error instanceof MemberActivationError) {
                    return reply.status(error.statusCode).send({ error: error.message });
                }
                throw error;
            }
        },
    );

    typedApp.post<{ Body: { mobile: string } }>(
        "/auth/member-login/request",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Request a member sign-in code",
                description:
                    "Sends a short-lived sign-in code to the registered WhatsApp number when the member is eligible and has WhatsApp consent. The response does not reveal whether the member exists.",
                body: {
                    type: "object",
                    additionalProperties: false,
                    required: ["mobile"],
                    properties: { mobile: { type: "string", minLength: 8, maxLength: 20 } },
                },
                response: {
                    200: {
                        type: "object",
                        required: ["message"],
                        properties: { message: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            try {
                await requestMemberLoginOtp(request.body.mobile);
                return reply.send({
                    message:
                        "If the member is eligible, a sign-in code has been sent to the registered WhatsApp number. It expires in 10 minutes.",
                });
            } catch (error) {
                if (error instanceof MemberLoginOtpError) {
                    return reply.status(error.statusCode).send({ error: error.message });
                }
                throw error;
            }
        },
    );

    typedApp.post<{ Body: { mobile: string; code: string } }>(
        "/auth/member-login/verify",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Sign in a member with WhatsApp OTP",
                description:
                    "Consumes a valid, short-lived WhatsApp sign-in code and starts a cookie session. Members do not use a password in the mobile app.",
                body: {
                    type: "object",
                    additionalProperties: false,
                    required: ["mobile", "code"],
                    properties: {
                        mobile: { type: "string", minLength: 8, maxLength: 20 },
                        code: { type: "string", pattern: "^[0-9]{6}$" },
                    },
                },
                response: {
                    200: {
                        type: "object",
                        required: ["message", "user"],
                        properties: {
                            message: { type: "string" },
                            user: {
                                type: "object",
                                required: ["id", "email", "name", "role", "permissions"],
                                properties: {
                                    id: { type: "string" },
                                    email: { type: "string" },
                                    name: { type: "string" },
                                    role: { type: "string", enum: ["member"] },
                                    permissions: { type: "array", items: { type: "string" } },
                                },
                            },
                        },
                        headers: {
                            "Set-Cookie": {
                                description: "HttpOnly sessionId cookie for subsequent member requests.",
                                schema: { type: "string" },
                            },
                        },
                    },
                    401: {
                        type: "object",
                        required: ["error"],
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            try {
                const memberId = await verifyMemberLoginOtp(
                    request.body.mobile,
                    request.body.code,
                );
                if (!memberId) {
                    return reply.status(401).send({ error: "Invalid or expired sign-in code." });
                }

                const user = await AuthUserRepository.findById(memberId);
                if (
                    !user ||
                    user.role !== "member" ||
                    user.member_status === "inactive"
                ) {
                    return reply.status(401).send({ error: "Invalid or expired sign-in code." });
                }

                request.session.userId = user.id;
                request.session.email = user.email ?? "";
                request.session.name = user.name;
                request.session.role = user.role;

                return reply.send({
                    message: "Signed in successfully.",
                    user: {
                        id: user.id,
                        email: user.email ?? "",
                        name: user.name,
                        role: user.role,
                        permissions: [],
                    },
                });
            } catch (error) {
                if (error instanceof MemberLoginOtpError) {
                    return reply.status(error.statusCode).send({ error: error.message });
                }
                throw error;
            }
        },
    );

    typedApp.post<{ Body: { mobile: string; password: string } }>(
        "/auth/agent/login",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Sign in an agent with mobile number and password",
                description:
                    "Authenticates an active employee by the mobile number registered on their employee profile and starts a cookie session.",
                body: {
                    type: "object",
                    additionalProperties: false,
                    required: ["mobile", "password"],
                    properties: {
                        mobile: { type: "string", minLength: 8, maxLength: 20 },
                        password: { type: "string", minLength: 1, maxLength: 128 },
                    },
                },
                response: {
                    200: {
                        type: "object",
                        required: ["message", "user"],
                        properties: {
                            message: { type: "string" },
                            user: {
                                type: "object",
                                required: ["id", "email", "name", "role", "permissions"],
                                properties: {
                                    id: { type: "string" },
                                    email: { type: "string" },
                                    name: { type: "string" },
                                    role: { type: "string", enum: ["employee"] },
                                    permissions: { type: "array", items: { type: "string" } },
                                },
                            },
                        },
                        headers: {
                            "Set-Cookie": {
                                description: "HttpOnly sessionId cookie for subsequent agent requests.",
                                schema: { type: "string" },
                            },
                        },
                    },
                    401: {
                        type: "object",
                        required: ["error"],
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            const user = await AuthUserRepository.findEmployeeByMobile(request.body.mobile);
            if (
                !user ||
                user.role !== "employee" ||
                user.employee_status !== "active" ||
                !user.password_hash ||
                !(await verifyPassword(request.body.password, user.password_hash))
            ) {
                return reply.status(401).send({ error: "Invalid mobile number or password." });
            }

            const permissions = await AuthUserRepository.findEmployeePermissions(user.id);
            request.session.userId = user.id;
            request.session.email = user.email ?? "";
            request.session.name = user.name;
            request.session.role = user.role;

            return reply.send({
                message: "Signed in successfully.",
                user: {
                    id: user.id,
                    email: user.email ?? "",
                    name: user.name,
                    role: user.role,
                    permissions,
                },
            });
        },
    );

    typedApp.post<{ Body: LoginBody }>(
        "/auth/login",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Log in to the mobile app",
                description:
                    "Authenticates an active employee by email or an activated member by registered mobile number and starts a cookie session. Retain the HttpOnly sessionId cookie from Set-Cookie and send it with subsequent requests; employee permissions are returned for client-side feature visibility.",
                body: {
                    type: "object",
                    required: ["password"],
                    properties: {
                        email: { type: "string", format: "email" },
                        identifier: { type: "string", minLength: 1, maxLength: 255 },
                        password: { type: "string", minLength: 1 },
                    },
                    anyOf: [{ required: ["email"] }, { required: ["identifier"] }],
                },
                response: {
                    200: {
                        type: "object",
                        required: ["message", "user"],
                        properties: {
                            message: { type: "string" },
                            user: {
                                type: "object",
                                properties: {
                                    id: { type: "string" },
                                    email: { type: "string" },
                                    name: { type: "string" },
                                    role: { type: "string", enum: ["admin", "employee", "member"] },
                                    permissions: {
                                        type: "array",
                                        items: { type: "string" },
                                    },
                                },
                                headers: {
                                    "Set-Cookie": {
                                        description:
                                            "HttpOnly sessionId cookie. Mobile clients must retain and send it on later API requests.",
                                        schema: { type: "string" },
                                    },
                                },
                            },
                        },
                    },
                    401: {
                        type: "object",
                        properties: {
                            error: { type: "string" },
                        },
                    },
                },
            },
        },
        async (req, reply) => {
            const identifier = (req.body.identifier ?? req.body.email ?? "").trim();
            const password = req.body.password;
            const user = identifier.includes("@")
                ? await AuthUserRepository.findByEmail(identifier)
                : await AuthUserRepository.findMemberByMobile(identifier);

            if (
                !user ||
                (!user.email && user.role !== "member") ||
                !user.password_hash ||
                (user.role === "member" && user.member_status === "inactive") ||
                (user.role === "employee" && user.employee_status !== "active")
            ) {
                return reply.status(401).send({ error: "Invalid email or password" });
            }

            if (!(await verifyPassword(password, user.password_hash))) {
                return reply.status(401).send({ error: "Invalid email or password" });
            }

            const permissions =
                user.role === "employee"
                    ? await AuthUserRepository.findEmployeePermissions(user.id)
                    : [];

            req.session.userId = user.id;
            req.session.email = user.email ?? "";
            req.session.name = user.name;
            req.session.role = user.role;

            return reply.send({
                message: "Logged in successfully",
                user: {
                    id: user.id,
                    email: user.email ?? "",
                    name: user.name,
                    role: user.role,
                    permissions,
                },
            });
        },
    );

    app.get(
        "/auth/me",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Get the current mobile app session",
                description:
                    "Returns the authenticated user and current employee permissions. Send the sessionId cookie received from login.",
                security: [{ sessionCookie: [] }],
                response: {
                    200: {
                        type: "object",
                        required: ["user"],
                        properties: {
                            user: {
                                type: "object",
                                required: ["id", "email", "name", "role", "permissions"],
                                properties: {
                                    id: { type: "string" },
                                    email: { type: "string" },
                                    name: { type: "string" },
                                    role: { type: "string", enum: ["admin", "employee", "member"] },
                                    permissions: { type: "array", items: { type: "string" } },
                                },
                            },
                        },
                    },
                    401: {
                        type: "object",
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (req, reply) => {
            if (!req.session.userId) {
                return reply.status(401).send({ error: "Not authenticated" });
            }

            const user = await AuthUserRepository.findById(req.session.userId);
            if (
                !user ||
                (user.role === "employee" && user.employee_status !== "active") ||
                (user.role === "member" && user.member_status === "inactive")
            ) {
                return reply.status(401).send({ error: "Not authenticated" });
            }

            const permissions =
                user.role === "employee"
                    ? await AuthUserRepository.findEmployeePermissions(user.id)
                    : [];
            return reply.send({
                user: {
                    id: user.id,
                    email: user.email ?? "",
                    name: user.name,
                    role: user.role,
                    permissions,
                },
            });
        },
    );

    app.post(
        "/auth/logout",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Log out of the mobile app",
                description:
                    "Destroys the current cookie session. Send the sessionId cookie to invalidate the authenticated session.",
                security: [{ sessionCookie: [] }],
                response: {
                    200: {
                        type: "object",
                        required: ["message"],
                        properties: { message: { type: "string" } },
                    },
                },
            },
        },
        async (req, reply) => {
            await req.session.destroy();

            return reply.send({ message: "Logged out successfully" });
        },
    );
}
