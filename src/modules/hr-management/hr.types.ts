export type OfferLetterStatus =
  | "draft"
  | "sent"
  | "accepted"
  | "declined"
  | "withdrawn";
export type JoiningLetterStatus = "issued" | "acknowledged";
export type AttendanceStatus =
  | "present"
  | "absent"
  | "half_day"
  | "holiday"
  | "weekly_off";
export type LeaveStatus = "pending" | "approved" | "rejected";
export type SalaryMethod = "fixed_monthly" | "attendance_based";
export type SalaryPaymentStatus = "draft" | "approved" | "paid";
export type HrDocumentType = "offer" | "joining";

export interface CreateHrTemplateUploadInput {
  type: HrDocumentType;
  file_name: string;
  content_type: "application/pdf";
  content_length: number;
}

export interface SaveHrTemplateInput {
  type: HrDocumentType;
  key: string;
  file_name: string;
  field_layout?: HrTemplatePlacement[];
}

export interface HrTemplatePlacement {
  id: string;
  kind: "employee_field" | "static_text" | "blank";
  field?: string;
  text?: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  font_size: number;
  color: string;
  bold: boolean;
}

export interface SalaryComponent {
  name: string;
  amount: number;
}

export interface CreateOfferLetterInput {
  employee_id?: string | null;
  candidate_name: string;
  candidate_email?: string | null;
  mobile_number?: string | null;
  designation: string;
  department: string;
  branch_id: string;
  issue_date: string;
  joining_date: string;
  offered_salary?: number | null;
}

export interface OfferLetterStatusInput {
  status: Exclude<OfferLetterStatus, "draft">;
}

export interface CreateJoiningLetterInput {
  employee_id: string;
  issue_date: string;
  joining_date: string;
}

export interface JoiningLetterStatusInput {
  status: "acknowledged";
}

export interface UpsertAttendanceInput {
  employee_id: string;
  attendance_date: string;
  status: AttendanceStatus;
  check_in?: string | null;
  check_out?: string | null;
  notes?: string | null;
}

export interface CreateLeaveRequestInput {
  employee_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  days: number;
  reason: string;
}

export interface ReviewLeaveRequestInput {
  status: Exclude<LeaveStatus, "pending">;
  review_note?: string | null;
}

export interface CreateSalaryRecordInput {
  employee_id: string;
  salary_method: SalaryMethod;
  basic_salary: number;
  allowances: SalaryComponent[];
  deductions: SalaryComponent[];
  effective_date: string;
  notes?: string | null;
}

export interface UpdateSalaryRecordInput {
  salary_method?: SalaryMethod;
  basic_salary?: number;
  allowances?: SalaryComponent[];
  deductions?: SalaryComponent[];
  effective_date?: string;
  notes?: string | null;
}

export interface CreateSalarySlipsInput {
  month: string;
}

export interface UpdateSalarySlipInput {
  payment_status: Exclude<SalaryPaymentStatus, "draft">;
  paid_days?: number;
  payment_date?: string | null;
}

export interface OfferLetter {
  id: string;
  offer_number: string;
  employee_id: string | null;
  candidate_name: string;
  candidate_email: string | null;
  mobile_number: string | null;
  designation: string;
  department: string;
  branch_id: string;
  branch_name: string;
  issue_date: string;
  joining_date: string;
  offered_salary: number | null;
  status: OfferLetterStatus;
  created_at: Date;
  updated_at: Date;
}

export interface JoiningLetter {
  id: string;
  letter_number: string;
  employee_id: string;
  employee_number: string;
  employee_name: string;
  email: string;
  mobile_number: string | null;
  designation: string | null;
  department: string | null;
  branch_name: string | null;
  issue_date: string;
  joining_date: string;
  status: JoiningLetterStatus;
  created_at: Date;
  updated_at: Date;
}

export interface AttendanceRecord {
  id: string;
  employee_id: string;
  employee_number: string;
  employee_name: string;
  branch_name: string | null;
  attendance_date: string;
  status: AttendanceStatus;
  check_in: string | null;
  check_out: string | null;
  notes: string | null;
}

export interface LeaveRequest {
  id: string;
  employee_id: string;
  employee_number: string;
  employee_name: string;
  branch_name: string | null;
  leave_type: string;
  start_date: string;
  end_date: string;
  days: number;
  reason: string;
  status: LeaveStatus;
  review_note: string | null;
  reviewed_by_name: string | null;
  reviewed_at: Date | null;
  created_at: Date;
}

export interface SalaryRecord {
  id: string;
  employee_id: string;
  employee_number: string;
  employee_name: string;
  branch_name: string | null;
  salary_method: SalaryMethod;
  basic_salary: number;
  allowances: SalaryComponent[];
  deductions: SalaryComponent[];
  effective_date: string;
  notes: string | null;
  created_at: Date;
}

export interface SalarySlip {
  id: string;
  employee_id: string;
  employee_number: string;
  employee_name: string;
  branch_name: string | null;
  salary_month: string;
  basic_salary: number;
  allowances: SalaryComponent[];
  deductions: SalaryComponent[];
  gross_salary: number;
  net_salary: number;
  paid_days: number;
  payment_status: SalaryPaymentStatus;
  payment_date: string | null;
  created_at: Date;
}

export interface HrReport {
  month: string;
  employee_count: number;
  active_employee_count: number;
  inactive_employee_count: number;
  branch_headcount: Array<{ branch_name: string; count: number }>;
  department_headcount: Array<{ department: string; count: number }>;
  attendance: Array<{ status: AttendanceStatus; count: number }>;
  leave_requests: Array<{ status: LeaveStatus; count: number }>;
  payroll: {
    slip_count: number;
    gross_total: number;
    net_total: number;
    paid_count: number;
  };
}
