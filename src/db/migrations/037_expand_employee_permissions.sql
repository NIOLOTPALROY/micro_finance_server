-- Up Migration
ALTER TABLE employee_permissions
  DROP CONSTRAINT employee_permissions_permission_check;

ALTER TABLE employee_permissions
  ADD CONSTRAINT employee_permissions_permission_check
  CHECK (permission IN (
    'dashboard.read',
    'members.read',
    'members.create',
    'members.update',
    'members.deactivate',
    'member_files.upload',
    'member_files.download',
    'member_assessment.credit_check',
    'personal_loans.read',
    'personal_loans.create',
    'personal_loans.update',
    'personal_loans.verify',
    'personal_loans.approve',
    'personal_loans.disburse',
    'personal_loans.disbursement_proof.read',
    'personal_loans.disbursement_proof.upload',
    'personal_loans.upi_claims.review',
    'collections.read',
    'collections.record',
    'group_loans.read',
    'group_loans.create',
    'group_loans.update',
    'group_loans.verify',
    'group_loans.approve',
    'group_loans.disburse',
    'group_loans.collect',
    'term_deposits.read',
    'term_deposits.create',
    'term_deposits.collect',
    'term_deposits.close',
    'expenses.read',
    'expenses.create',
    'expenses.update',
    'expenses.approve',
    'expenses.pay',
    'expenses.categories.read',
    'expenses.categories.create',
    'expenses.categories.update',
    'expenses.categories.deactivate',
    'expenses.recurring.read',
    'expenses.recurring.create',
    'expenses.recurring.update',
    'branches.read',
    'branches.create',
    'branches.update',
    'branches.deactivate',
    'employees.read',
    'employees.create',
    'employees.update',
    'employees.deactivate',
    'employees.status.manage',
    'employees.permissions.manage',
    'hr.templates.read',
    'hr.templates.manage',
    'hr.offer_letters.read',
    'hr.offer_letters.create',
    'hr.offer_letters.update',
    'hr.joining_letters.read',
    'hr.joining_letters.create',
    'hr.joining_letters.update',
    'hr.attendance.read',
    'hr.attendance.manage',
    'hr.leave_requests.read',
    'hr.leave_requests.create',
    'hr.leave_requests.review',
    'hr.salary_records.read',
    'hr.salary_records.create',
    'hr.salary_records.update',
    'hr.salary_slips.read',
    'hr.salary_slips.generate',
    'hr.salary_slips.update',
    'hr.reports.read',
    'company.dashboard.read',
    'company.directors.read',
    'company.directors.create',
    'company.directors.update',
    'company.contributions.read',
    'company.contributions.create',
    'company.contributions.verify',
    'reports.read'
  ));

-- Down Migration
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM employee_permissions
    WHERE permission NOT IN (
      'members.read',
      'members.create',
      'members.update',
      'members.deactivate',
      'member_files.upload',
      'member_files.download',
      'member_assessment.credit_check',
      'personal_loans.read',
      'personal_loans.create',
      'personal_loans.update',
      'personal_loans.verify',
      'personal_loans.approve',
      'expenses.read',
      'expenses.create',
      'expenses.update',
      'expenses.approve'
    )
  ) THEN
    RAISE EXCEPTION 'Cannot roll back while expanded employee permissions are assigned';
  END IF;
END;
$$;

ALTER TABLE employee_permissions
  DROP CONSTRAINT employee_permissions_permission_check;

ALTER TABLE employee_permissions
  ADD CONSTRAINT employee_permissions_permission_check
  CHECK (permission IN (
    'members.read',
    'members.create',
    'members.update',
    'members.deactivate',
    'member_files.upload',
    'member_files.download',
    'member_assessment.credit_check',
    'personal_loans.read',
    'personal_loans.create',
    'personal_loans.update',
    'personal_loans.verify',
    'personal_loans.approve',
    'expenses.read',
    'expenses.create',
    'expenses.update',
    'expenses.approve'
  ));
