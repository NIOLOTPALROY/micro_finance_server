export type PersonalLoanCalculationInput = {
  requested_amount: number;
  loan_terms: {
    tenure_unit: "days" | "months";
    tenure_value: number;
  };
  interest_terms: {
    annual_rate: number;
    method: string;
    processing_fee: number;
    insurance_charge: number;
    other_charges: number;
  };
  repayment_terms: {
    number_of_instalments: number;
    frequency: "daily" | "weekly" | "fortnightly" | "monthly" | "custom";
  };
};

export type PersonalLoanCalculation = {
  number_of_instalments: number;
  total_interest: number;
  total_repayment: number;
  instalment: number;
  net_disbursement: number;
};
