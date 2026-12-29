export type PersonalLoanApplicationStatus =
  | "Draft"
  | "Pending Verification"
  | "Pending Approval"
  | "Approved"
  | "Pending Disbursement"
  | "Disbursement Rejected"
  | "Rejected"
  | "Returned for Correction"
  | "Disbursed";

export interface PersonalLoanApplicationDraft {
  loanType: "Personal";
  memberRecordId: string;
  applicantName: string;
  memberId: string;
  mobileNumber: string;
  branch: string;
  requestedAmount: number;
  purpose: string;
  applicationDate: string;
  assignedEmployee: string;
  assignedEmployeeId?: string;
  member: {
    registrationDate: string;
    existingActiveLoans?: number;
    address: string;
  };
  loan: {
    product: string;
    duration: number;
    durationUnit: "Days" | "Weeks" | "Fortnights" | "Months";
    remarks: string;
  };
  interest: {
    method: "Flat" | "Reducing Balance";
    annualRate: number;
    processingFee: number;
    insuranceCharge: number;
    otherCharges: number;
    penaltyAmount: number;
    estimatedInterest: number;
    estimatedTotalRepayment: number;
    estimatedInstalment: number;
  };
  repayment: {
    frequency: "Daily" | "Weekly" | "Fortnightly" | "Monthly" | "Custom";
    customIntervalDays?: number;
    firstRepaymentDate: string;
    numberOfInstalments: number;
    gracePeriod: string;
    nonWorkingDayAdjustment: string;
    roundingMethod: string;
  };
  guarantor: {
    name: string;
    relationship: string;
    mobileNumber: string;
    address: string;
    identityVerificationStatus: string;
  };
  documents: Array<{
    name: string;
    type: string;
    size: number;
    category?: string;
  }>;
}

export interface PersonalLoanApplicationActivity {
  action: string;
  actor: string;
  date: string;
}

export interface PersonalLoanApplication
  extends PersonalLoanApplicationDraft {
  id: string;
  status: PersonalLoanApplicationStatus;
  submittedAt: string;
  verificationStatus: "Pending" | "Verified" | "Issues found";
  verificationOfficer: string;
  verificationResult: string;
  currentApprovalLevel: string;
  assignedApprover: string;
  applicationDecision: "Accepted" | "Rejected" | null;
  applicationDecisionByName: string | null;
  applicationDecisionAt: string | null;
  applicationDecisionNote: string | null;
  disbursementDecision: "Approved" | "Rejected" | null;
  disbursementDecisionByName: string | null;
  disbursementDecisionAt: string | null;
  disbursementDecisionNote: string | null;
  disbursementProofStatus: "Pending Upload" | "Uploaded" | null;
  internalNotes: string[];
  activity: PersonalLoanApplicationActivity[];
}

export type PersonalLoanApplicationSummary = Pick<
  PersonalLoanApplication,
  | "id"
  | "status"
  | "submittedAt"
  | "verificationStatus"
  | "verificationOfficer"
  | "verificationResult"
  | "currentApprovalLevel"
  | "assignedApprover"
  | "applicationDecisionByName"
  | "applicationDecisionAt"
  | "disbursementProofStatus"
  | "loanType"
  | "applicantName"
  | "memberId"
  | "mobileNumber"
  | "branch"
  | "requestedAmount"
  | "purpose"
  | "applicationDate"
  | "assignedEmployee"
>;

export interface PersonalLoanApplicationBody {
  application: PersonalLoanApplicationDraft;
  status: "Draft" | "Pending Verification";
}

export interface PersonalLoanTransitionBody {
  decision: "pass" | "return" | "accept" | "reject";
  note?: string;
}

export interface PersonalLoanDisbursementRejectionBody {
  note: string;
}

export interface PersonalLoanDisbursementBody {
  disbursementDate?: string;
}

