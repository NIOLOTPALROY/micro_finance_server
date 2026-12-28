export interface ReportQuery {
  from?: string;
  to?: string;
  branchId?: string;
  employeeId?: string;
  loanType?: "Personal" | "Group";
  groupBy?: "daily" | "monthly" | "collector";
  page?: number;
  limit?: 10 | 25 | 50;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  search?: string;
}

export interface ReportResponse {
  summary: Record<string, string | number>;
  data: Array<Record<string, string | number>>;
  pagination: { page: number; limit: number; total: number };
}
