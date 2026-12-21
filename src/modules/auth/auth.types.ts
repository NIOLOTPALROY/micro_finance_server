export interface LoginBody {
  email?: string;
  identifier?: string;
  password: string;
}

export type UserRole = "admin" | "employee" | "member" | "lender";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}
