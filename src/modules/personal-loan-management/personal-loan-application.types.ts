export type PersonalLoanApplicationStatus =
  | "Draft"
  | "Pending Verification"
  | "Pending Approval"
  | "Approved"
  | "Rejected"
  | "Returned for Correction";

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
  member: {
    registrationDate: string;
    kycStatus: string;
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
  internalNotes: string[];
  activity: PersonalLoanApplicationActivity[];
}

export interface PersonalLoanApplicationBody {
  application: PersonalLoanApplicationDraft;
  status: "Draft" | "Pending Verification";
}

