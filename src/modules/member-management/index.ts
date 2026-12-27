import type { FastifyInstance } from "fastify";
import { memberRoutes } from "./member.routes";

export async function registerMemberManagementModule(
    app: FastifyInstance,
): Promise<void> {
    await app.register(memberRoutes);
}

export { memberRoutes } from "./member.routes";
export { MemberRepository } from "./member.repository";
export type {
    CreateMemberInput,
    MaritalStatus,
    Member,
    MemberAddressInformation,
    MemberGender,
    MemberDocuments,
    MemberPersonalInformation,
    MemberRegistrationDetails,
    RegistrationStatus,
    UpdateMemberInput,
} from "./member.types";
