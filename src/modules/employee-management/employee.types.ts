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
] as const;

export type EmployeePermission = (typeof EMPLOYEE_PERMISSIONS)[number];
export type EmployeeStatus = "active" | "inactive";

export interface CreateEmployeeInput {
  name: string;
  email: string;
  password: string;
  permissions: EmployeePermission[];
}

export interface UpdateEmployeeInput {
  name?: string;
  password?: string;
  status?: EmployeeStatus;
  permissions?: EmployeePermission[];
}

export interface Employee {
  id: string;
  name: string;
  email: string;
  status: EmployeeStatus;
  permissions: EmployeePermission[];
  created_at: Date;
  updated_at: Date;
}
