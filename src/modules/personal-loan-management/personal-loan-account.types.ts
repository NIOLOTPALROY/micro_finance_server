export type PersonalLoanPaymentMethod =
  | "Cash"
  | "Bank transfer"
  | "UPI"
  | "Cheque";

export interface PersonalLoanGuarantorSummary {
  name: string;
  relationship: string;
  mobileNumber: string;
  address: string;
  identityVerificationStatus: string;
}

export interface PersonalLoanAccountSummary {
  id: string;
  applicationId: string;
  memberRecordId: string;
  memberId: string;
  customerName: string;
  mobileNumber: string;
  branch: string;
  loanDate: string;
  amount: number;
  interest: number;
  payable: number;
  payment: number;
  due: number;
  status: "Active" | "Closed";
  product?: string;
  purpose?: string;
  guarantor?: PersonalLoanGuarantorSummary;
}

export interface PersonalLoanAccountDetail extends PersonalLoanAccountSummary {
  collectorId: string | null;
  officerName: string | null;
  product: string;
  purpose: string;
  guarantor: PersonalLoanGuarantorSummary;
  schedule: Array<{
    installmentNumber: number;
    dueDate: string;
    amount: number;
    paidAmount: number;
    status: "Pending" | "Partial" | "Paid";
  }>;
  transactions: Array<{
    id: string;
    date: string;
    amount: number;
    paymentMethod: PersonalLoanPaymentMethod;
    reference: string | null;
    receivedBy: string;
  }>;
}

export interface PersonalLoanOverdueAccount extends PersonalLoanAccountSummary {
  overdueAmount: number;
  daysPastDue: number;
  nextDueDate: string;
}

export interface PersonalLoanRepaymentBody {
  amount: number;
  paymentMethod: PersonalLoanPaymentMethod;
  reference?: string;
  notes?: string;
}
