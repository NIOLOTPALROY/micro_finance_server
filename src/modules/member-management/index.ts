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
    KycApprovalStatus,
    KycStatus,
    MaritalStatus,
    Member,
    MemberAddressInformation,
    MemberGender,
    MemberKycInformation,
    MemberPersonalInformation,
    MemberRegistrationDetails,
    RegistrationStatus,
    UpdateMemberInput,
} from "./member.types";
