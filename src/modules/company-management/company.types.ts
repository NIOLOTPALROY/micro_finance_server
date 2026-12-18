export type CompanyDirectorDesignation = "Managing Director" | "Director";
export type ContributionStatus = "Pending" | "Verified" | "Rejected";
export type ContributionType =
  | "Share capital"
  | "Other legally approved category";
export type ContributionPaymentMethod =
  | "Bank transfer"
  | "Cheque"
  | "Other approved method";

export interface CompanyDirectorInput {
  name: string;
  designation: CompanyDirectorDesignation;
}

export interface CompanyDirectorUpdate extends Partial<CompanyDirectorInput> {
  isActive?: boolean;
}

export interface CapitalContributionInput {
  directorId: string;
  amount: string;
  contributionDate: string;
  contributionType: ContributionType;
  bankTransactionReference: string;
  paymentMethod: ContributionPaymentMethod;
  supportingDocumentReference?: string;
  remarks?: string;
}

export interface ContributionVerificationInput {
  status: Exclude<ContributionStatus, "Pending">;
  remarks: string;
}

export interface CompanyDirector {
  id: string;
  name: string;
  designation: CompanyDirectorDesignation;
  investment: string;
  isActive: boolean;
}

export interface CapitalContribution {
  id: string;
  directorId: string;
  directorName: string;
  amount: string;
  contributionDate: string;
  contributionType: ContributionType;
  bankTransactionReference: string;
  paymentMethod: ContributionPaymentMethod;
  supportingDocumentReference?: string;
  verificationStatus: ContributionStatus;
  remarks?: string;
  createdAt: string;
  verifiedAt?: string;
  verifiedBy?: string;
}
