import type { FastifyInstance, FastifyRequest } from "fastify";
import { AuthUserRepository, type User } from "./auth.repository";
import { createProfilePhotoDownload } from "../member-management/member-file-storage";
import { verifyPassword } from "./password";
import type { LoginBody } from "./auth.types";

const loginResponseSchema = {
    type: "object",
    description: "Sets the HttpOnly sessionId cookie in the Set-Cookie response header after a successful sign-in.",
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
                role: { type: "string", enum: ["admin", "employee", "member"] },
                permissions: { type: "array", items: { type: "string" } },
            },
        },
    },
};

async function createSession(
    request: FastifyRequest,
    user: User,
    agentLogin = false,
): Promise<string[]> {
    const permissions = user.role === "employee"
        ? await AuthUserRepository.findEmployeePermissions(user.id)
        : [];
    request.session.userId = user.id;
    request.session.email = user.email ?? "";
    request.session.name = user.name;
    request.session.role = user.role;
    request.session.agentLogin = agentLogin;
    return permissions;
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
    // Share the attempt budget across employee number, phone and email on both routes.
    const attempts = new Map<string, { count: number; until: number; updatedAt: number }>();
    async function verifyLoginPassword(user: User, password: string): Promise<boolean> {
        if (!user.password_hash) return false;
        if (user.role !== "employee") return verifyPassword(password, user.password_hash);
        const updatedAt = user.updated_at.getTime();
        let window = attempts.get(user.id);
        if (!window || window.until <= Date.now() || window.updatedAt !== updatedAt) {
            window = { count: 0, until: Date.now() + 5 * 60_000, updatedAt };
            attempts.set(user.id, window);
        }
        if (window.count >= 5) return false;
        window.count += 1;
        const valid = await verifyPassword(password, user.password_hash);
        if (valid && attempts.get(user.id) === window) attempts.delete(user.id);
        return valid;
    }
    const resetAttempts = setInterval(() => {
        for (const [id, window] of attempts) if (window.until <= Date.now()) attempts.delete(id);
    }, 5 * 60_000);
    resetAttempts.unref();
    app.addHook("onClose", async () => { clearInterval(resetAttempts); });


    app.post<{ Body: { mobile: string; password: string } }>(
        "/auth/member/login",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Sign in a member with mobile number and password",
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
                    200: loginResponseSchema,
                    401: {
                        type: "object",
                        required: ["error"],
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            const user = await AuthUserRepository.findMemberByMobile(request.body.mobile);
            if (
                !user ||
                user.role !== "member" ||
                user.member_status === "inactive" ||
                !user.password_hash ||
                !(await verifyPassword(request.body.password, user.password_hash))
            ) {
                return reply.status(401).send({ error: "Invalid mobile number or password." });
            }
            const permissions = await createSession(request, user);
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

    app.post<{ Body: { identifier?: string; mobile?: string; password: string } }>(
        "/auth/agent/login",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Sign in an agent with employee ID, work email or mobile number and password",
                body: {
                    type: "object",
                    additionalProperties: false,
                    required: ["password"],
                    oneOf: [{ required: ["identifier"] }, { required: ["mobile"] }],
                    properties: {
                        identifier: { type: "string", minLength: 1, maxLength: 255 },
                        mobile: { type: "string", minLength: 8, maxLength: 20 },
                        password: { type: "string", minLength: 1, maxLength: 128 },
                    },
                },
                response: {
                    200: loginResponseSchema,
                    401: {
                        type: "object",
                        required: ["error"],
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            const user = await AuthUserRepository.findEmployeeByIdentifier(
                request.body.identifier ?? request.body.mobile ?? "",
            );
            if (
                !user ||
                user.role !== "employee" ||
                user.employee_status !== "active" ||
                !user.password_hash ||
                !(await verifyLoginPassword(user, request.body.password))
            ) {
                return reply.status(401).send({ error: "Invalid employee ID, email, mobile number or password." });
            }
            const permissions = await createSession(request, user, true);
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

    app.post<{ Body: LoginBody }>(
        "/auth/login",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Sign in with email or registered mobile number and password",
                description:
                    "Authenticates an employee by ID or email or a member by registered mobile number using a password, then starts a cookie session.",
                body: {
                    type: "object",
                    additionalProperties: false,
                    required: ["password"],
                    properties: {
                        email: { type: "string", format: "email" },
                        identifier: { type: "string", minLength: 1, maxLength: 255 },
                        password: { type: "string", minLength: 1, maxLength: 128 },
                    },
                    anyOf: [{ required: ["email"] }, { required: ["identifier"] }],
                },
                response: {
                    200: loginResponseSchema,
                    401: {
                        type: "object",
                        required: ["error"],
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            const identifier = (request.body.identifier ?? request.body.email ?? "").trim();
            const user = identifier.includes("@")
                ? await AuthUserRepository.findByEmail(identifier)
                : /^EMP-/i.test(identifier)
                    ? await AuthUserRepository.findEmployeeByIdentifier(identifier)
                    : await AuthUserRepository.findMemberByMobile(identifier);
            if (
                !user ||
                (!user.email && user.role !== "member") ||
                !user.password_hash ||
                (user.role === "member" && user.member_status === "inactive") ||
                (user.role === "employee" && user.employee_status !== "active") ||
                !(await verifyLoginPassword(user, request.body.password))
            ) {
                return reply.status(401).send({ error: "Invalid email or password." });
            }
            const permissions = await createSession(request, user);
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

    app.get(
        "/auth/me",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Get the current mobile app session",
                description: "Returns the authenticated user and employee permissions.",
                security: [{ sessionCookie: [] }],
                response: {
                    200: {
                        type: "object",
                        required: ["user"],
                        properties: { user: loginResponseSchema.properties.user },
                    },
                    401: {
                        type: "object",
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (request, reply) => {
            if (!request.session.userId) {
                return reply.status(401).send({ error: "Not authenticated" });
            }
            const user = await AuthUserRepository.findById(request.session.userId);
            if (
                !user ||
                (user.role === "employee" && user.employee_status !== "active") ||
                (user.role === "member" && user.member_status === "inactive")
            ) {
                return reply.status(401).send({ error: "Not authenticated" });
            }
            const permissions = user.role === "employee"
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

    app.get(
        "/auth/profile",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Get the signed-in agent or member's own profile",
                security: [{ sessionCookie: [] }],
            },
        },
        async (request, reply) => {
            const { userId, role } = request.session;
            if (!userId) return reply.status(401).send({ error: "Not authenticated" });
            if (role !== "employee" && role !== "member") {
                return reply.status(403).send({ error: "Member or employee account required." });
            }
            const profile = await AuthUserRepository.findOwnProfile(userId, role);
            if (!profile) return reply.status(401).send({ error: "Not authenticated" });
            return reply.header("Cache-Control", "private, no-store").send({ profile });
        },
    );

    app.get(
        "/auth/profile/photo",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Get a temporary link to the signed-in user's profile photo",
                security: [{ sessionCookie: [] }],
            },
        },
        async (request, reply) => {
            const { userId, role } = request.session;
            if (!userId) return reply.status(401).send({ error: "Not authenticated" });
            if (role !== "employee" && role !== "member") {
                return reply.status(403).send({ error: "Member or employee account required." });
            }
            const photo = await AuthUserRepository.findOwnPhoto(userId, role);
            if (!photo) return reply.status(401).send({ error: "Not authenticated" });
            const download = photo.reference
                ? await createProfilePhotoDownload(role, photo.reference)
                : null;
            return reply.header("Cache-Control", "private, no-store").send(download ?? { url: null });
        },
    );

    app.post(
        "/auth/logout",
        {
            schema: {
                tags: ["Mobile app authentication"],
                summary: "Log out of the mobile app",
                description: "Destroys the current cookie session.",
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
        async (request, reply) => {
            await request.session.destroy();
            return reply.send({ message: "Logged out successfully" });
        },
    );
}
