export const MEMBER_GENDERS = [
  "male",
  "female",
  "other",
  "prefer_not_to_say",
] as const;

export const MARITAL_STATUSES = [
  "single",
  "married",
  "widowed",
  "divorced",
  "separated",
] as const;

export const REGISTRATION_STATUSES = [
  "draft",
  "submitted",
  "under_review",
  "kyc_pending",
  "approved",
  "rejected",
  "inactive",
] as const;

export const KYC_STATUSES = [
  "pending",
  "verified",
  "rejected",
  "expired",
] as const;

export const KYC_APPROVAL_STATUSES = [
  "pending",
  "approved",
  "rejected",
] as const;

export type MemberGender = (typeof MEMBER_GENDERS)[number];
export type MaritalStatus = (typeof MARITAL_STATUSES)[number];
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];
export type KycStatus = (typeof KYC_STATUSES)[number];
export type KycApprovalStatus = (typeof KYC_APPROVAL_STATUSES)[number];

export interface MemberPersonalInformation {
  first_name: string;
  last_name: string;
  father_or_husband_name: string;
  date_of_birth: string;
  gender: MemberGender;
  marital_status?: MaritalStatus | null;
  mobile_number: string;
  alternate_mobile_number?: string | null;
  email?: string | null;
  photograph_reference?: string | null;
}

export interface MemberRegistrationDetails {
  registration_date?: string;
  registration_status?: RegistrationStatus;
  branch_id?: string;
  registered_by_employee_id?: string | null;
  member_status?: RegistrationStatus;
}

export interface MemberAddressInformation {
  present_address?: string | null;
}

export interface MemberKycInformation {
  identity_proof_type?: string | null;
  identity_proof_number?: string | null;
  pan?: string | null;
  id_proof_reference?: string | null;
  kyc_document_references?: string[];
  kyc_status?: KycStatus;
}

export type CreateMemberInput = MemberPersonalInformation &
  MemberRegistrationDetails &
  MemberAddressInformation &
  MemberKycInformation & {
    email: string;
    initial_password: string;
  };

export type UpdateMemberInput = Partial<Omit<CreateMemberInput, "initial_password">> & {
  new_password?: string;
};

export interface Member extends Omit<
  CreateMemberInput,
  | "initial_password"
  | "identity_proof_number"
  | "pan"
  | "email"
> {
  id: string;
  member_number: string;
  branch_name: string;
  email: string | null;
  status: string;
  identity_proof_number_masked: string | null;
  pan_masked: string | null;
  created_by: string;
  updated_by: string;
  registered_by_employee_name: string | null;
  registered_by_employee_number: string | null;
  created_at: Date;
  updated_at: Date;
  kyc_verified_by: string | null;
  kyc_verified_at: Date | null;
  kyc_approval_status: KycApprovalStatus;
  reviewed_by: string | null;
  approved_by: string | null;
  reviewed_at: Date | null;
  approved_at: Date | null;
}

export interface MemberListQuery {
  page?: number;
  limit?: number;
}

export interface MemberSearchQuery extends MemberListQuery {
  q?: string;
}

export interface MemberSearchResult {
  id: string;
  member_number: string;
  first_name: string;
  last_name: string;
  mobile_number: string;
  registration_date: string | null;
  status: string;
  branch_name: string;
  registered_by_employee_name: string | null;
  registered_by_employee_number: string | null;
}

export interface MemberRegistrationAgent {
  id: string;
  employee_number: string;
  first_name: string;
  last_name: string;
}
