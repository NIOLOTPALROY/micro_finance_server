import type {
  CreatePersonalLoanApplicationInput,
  PersonalLoanCalculation,
} from "./personal-loan.types";

const periodsPerYear = {
  daily: 365,
  weekly: 52,
  fortnightly: 26,
  monthly: 12,
  custom: 12,
} as const;

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculatePersonalLoan(
  input: Pick<
    CreatePersonalLoanApplicationInput,
    "requested_amount" | "loan_terms" | "interest_terms" | "repayment_terms"
  >,
): PersonalLoanCalculation {
  const principal = input.requested_amount;
  const numberOfInstalments = input.repayment_terms.number_of_instalments;
  const annualRate = input.interest_terms.annual_rate;
  const periods = periodsPerYear[input.repayment_terms.frequency];
  const periodicRate = annualRate / 100 / periods;
  const tenureMonths =
    input.loan_terms.tenure_unit === "days"
      ? input.loan_terms.tenure_value / 30
      : input.loan_terms.tenure_value;

  let totalInterest: number;
  if (input.interest_terms.method === "flat") {
    totalInterest = principal * (annualRate / 100) * (tenureMonths / 12);
  } else if (periodicRate === 0) {
    totalInterest = 0;
  } else {
    const instalment =
      (principal *
        periodicRate *
        Math.pow(1 + periodicRate, numberOfInstalments)) /
      (Math.pow(1 + periodicRate, numberOfInstalments) - 1);
    totalInterest = instalment * numberOfInstalments - principal;
  }

  const totalRepayment = principal + totalInterest;
  const totalCharges =
    input.interest_terms.processing_fee +
    input.interest_terms.insurance_charge +
    input.interest_terms.other_charges;

  return {
    number_of_instalments: numberOfInstalments,
    total_interest: roundMoney(totalInterest),
    total_repayment: roundMoney(totalRepayment),
    instalment: roundMoney(totalRepayment / numberOfInstalments),
    net_disbursement: roundMoney(Math.max(0, principal - totalCharges)),
  };
}
