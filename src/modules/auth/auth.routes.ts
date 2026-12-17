import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AuthUserRepository } from "./auth.repository";
import { verifyPassword } from "./password";
import type { LoginBody } from "./auth.types";

export async function authRoutes(app: FastifyInstance): Promise<void> {
    const typedApp = app.withTypeProvider<ZodTypeProvider>();

    typedApp.post<{ Body: LoginBody }>(
        "/auth/login",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Log in to the mobile app",
                description:
                    "Authenticates an active employee account (or another supported account) and starts a cookie session. Retain the HttpOnly sessionId cookie from Set-Cookie and send it with subsequent requests; employee permissions are returned for client-side feature visibility.",
                body: {
                    type: "object",
                    required: ["email", "password"],
                    properties: {
                        email: { type: "string", format: "email" },
                        password: { type: "string", minLength: 1 },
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
            const { email, password } = req.body;
            const user = await AuthUserRepository.findByEmail(email);

            if (
                !user ||
                !user.email ||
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
            req.session.email = user.email;
            req.session.name = user.name;
            req.session.role = user.role;

            return reply.send({
                message: "Logged in successfully",
                user: {
                    id: user.id,
                    email: user.email,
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
                (user.role === "employee" && user.employee_status !== "active")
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
                    email: user.email,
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
