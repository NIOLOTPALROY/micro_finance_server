export const EMPLOYEE_PERMISSIONS = [
  "members.read",
  "members.create",
  "members.update",
  "members.deactivate",
  "member_files.upload",
  "member_files.download",
  "member_assessment.credit_check",
  "personal_loans.read",
  "personal_loans.create",
  "personal_loans.update",
  "personal_loans.verify",
  "personal_loans.approve",
  "expenses.read",
  "expenses.create",
  "expenses.update",
  "expenses.approve",
] as const;

export type EmployeePermission = (typeof EMPLOYEE_PERMISSIONS)[number];
export type EmployeeStatus = "active" | "inactive";

export interface EmployeeProfileInput {
  first_name: string;
  last_name: string;
  mobile_number: string;
  branch_id: string;
  joining_date: string;
  department: string;
  designation: string;
  date_of_birth?: string | null;
  gender?: string | null;
  emergency_contact?: string | null;
  present_address?: string | null;
  permanent_address?: string | null;
  state?: string | null;
  district?: string | null;
  pin_code?: string | null;
  reporting_manager?: string | null;
  employment_type: string;
  probation_period?: string | null;
  bank_name?: string | null;
  bank_branch_name?: string | null;
  bank_account_holder_name?: string | null;
  bank_account_number?: string | null;
  bank_account_type?: string | null;
  bank_ifsc_code?: string | null;
}

export interface CreateEmployeeInput extends EmployeeProfileInput {
  email: string;
  password: string;
  permissions: EmployeePermission[];
}

export interface UpdateEmployeeInput extends Partial<EmployeeProfileInput> {
  email?: string;
  password?: string;
  status?: EmployeeStatus;
  permissions?: EmployeePermission[];
}

export interface EmployeeSummary {
  id: string;
  employee_number: string;
  first_name: string;
  last_name: string;
  email: string;
  mobile_number: string | null;
  branch_id: string | null;
  branch_name: string | null;
  joining_date: string | null;
  department: string | null;
  designation: string | null;
  status: EmployeeStatus;
  offer_letter_available: boolean;
  joining_letter_available: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface Employee extends EmployeeSummary {
  name: string;
  date_of_birth: string | null;
  gender: string | null;
  emergency_contact: string | null;
  present_address: string | null;
  permanent_address: string | null;
  state: string | null;
  district: string | null;
  pin_code: string | null;
  reporting_manager: string | null;
  employment_type: string | null;
  probation_period: string | null;
  bank_name: string | null;
  bank_branch_name: string | null;
  bank_account_holder_name: string | null;
  bank_account_number: string | null;
  bank_account_type: string | null;
  bank_ifsc_code: string | null;
  permissions: EmployeePermission[];
}
