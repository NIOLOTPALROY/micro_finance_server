export type PersonalLoanDisbursementProofStatus = "Pending Upload" | "Uploaded";

export interface PersonalLoanDisbursementProof {
  id: string;
  fileName: string;
  contentType: string;
  fileSize: number;
  status: PersonalLoanDisbursementProofStatus;
  uploadedByName: string;
  uploadedAt: string | null;
}

export interface PersonalLoanDisbursementProofUploadBody {
  fileName: string;
  contentType: string;
  fileSize: number;
}

export interface PersonalLoanDisbursementProofCompleteBody {
  proofId: string;
}

export interface PersonalLoanAgentApplicationQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
}

export interface PersonalLoanAgentApplicationSummary {
  id: string;
  status: string;
  applicantName: string;
  memberId: string;
  mobileNumber: string;
  branch: string;
  requestedAmount: number;
  applicationDate: string;
  submittedAt: string;
  assignedEmployee: string;
  applicationDecisionByName: string | null;
  applicationDecisionAt: string | null;
  disbursementProofStatus: PersonalLoanDisbursementProofStatus | null;
}

export interface PersonalLoanAgentApplicationList {
  data: PersonalLoanAgentApplicationSummary[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
