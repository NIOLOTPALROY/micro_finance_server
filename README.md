# Microfinance Management Backend

A TypeScript backend for microfinance operations, built with Fastify and
PostgreSQL. The application is organized by feature module so that member
onboarding and future lending workflows can grow independently.

## Current scope

The backend currently provides:

- **Authentication** for staff and member users using PostgreSQL-backed cookie sessions.
- **Employee management** for admin-created employee accounts with individual
  permissions for member and member-file operations, encrypted bank details,
  and generated HR letters.
- **HR workflows** for offer/joining letters, attendance, leave, salary records,
  payroll slips, and reports.
- **Branch management** for maintaining active branches and the default
  registration branch.
- **Expense management** for persisted office/branch expenses, receipt uploads,
  searchable/filterable expense registers, approvals, and decision audit history.
- **Member assessment** groundwork for consent-gated credit bureau checks.
  The check API currently records an unavailable attempt; it does not retrieve
  or invent a score until a bureau provider/API is configured.
- **Member registration** covering personal details, address, optional documents,
  branch assignment and internal review.
- **Private member file storage** for photographs and supporting documents in
  separate S3 prefixes, using short-lived signed upload and download URLs.
- **Health checks** that report API and PostgreSQL connectivity.
- **OpenAPI documentation** through Swagger UI.

## Report API

The backend report endpoints under `/reports` support persisted personal-loan
and group-loan records. Use `loanType=Personal` or `loanType=Group` to filter
reports that expose loan type. Branch and employee filters remain available
where a persisted assignment exists. Every response is filtered and paginated,
with summary values calculated from the returned data scope.

Where the schema has no persisted source for a metric (for example, a personal
loan principal/interest split or a group borrower mobile number), the API
returns the explicit string `Not recorded`. It does not infer or fabricate
unsupported values. Group-loan principal, repayment, installment, collection,
branch, assigned-agent, and outstanding values are reported only from their
persisted group-loan tables.

The `users` table stores account identity for every role, including members.
Related tables hold member details, addresses and optional documents.
Existing clients can still use `kyc_document_references` for private files.
There is no member verification step for registration, RD accounts or loans.
Loan application review, approval and disbursement permissions still apply.
Staff provide an initial password directly to the member at registration.
The system never includes the password in email.
Member records are assigned to the active default branch named
**Microfinance**, or to another active branch selected during registration.

## Member assessment

The `member-assessment` module currently provides:

- `POST /members/:memberId/credit-checks` to record a consent-gated attempt.
- `GET /members/:memberId/credit-checks` to review attempts and completed
  scores.

The bureau/provider API has not been selected or configured yet. Until its
integration is added, a request records `provider_not_configured` and responds
with HTTP 503; no provider is contacted and no score is produced. Check scores
will be encrypted at rest using `MEMBER_DATA_ENCRYPTION_KEY`. Employees need
the `member_assessment.credit_check` permission; administrators bypass employee
permissions. Apply migration 010 before using the endpoints.

## Technology

- Node.js and TypeScript
- Fastify 5
- PostgreSQL with the `pg` driver
- `node-pg-migrate` for database migrations
- Fastify cookie/session plugins for authentication
- Fastify JSON Schema validation
- Vitest and Supertest for tests
- Swagger/OpenAPI documentation

## Prerequisites

- Node.js and npm
- PostgreSQL
- Docker with Docker Compose (for the containerized setup)

## Getting started

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create the database:

   ```bash
   createdb micro_finance
   ```

   Alternatively, create it using your PostgreSQL administration tool.

3. Configure the environment:

   ```bash
   cp .env.example .env
   ```

   Update `.env` with your PostgreSQL `DATABASE_URL`, a strong,
   unpredictable `SESSION_SECRET`, a random 32-byte
   `MEMBER_DATA_ENCRYPTION_KEY`, and the S3 bucket and region. Generate the
   encryption key with:

   ```bash
   openssl rand -hex 32
   ```

   Keep both secrets out of source control and preserve the encryption key
   securely; existing sensitive member data cannot be decrypted without it.
   The AWS SDK uses its default credential provider chain. Use an IAM role in
   production; for local development, provide AWS credentials through your
   local environment or AWS profile.

4. Apply migrations. The migration tool loads `DATABASE_URL` from `.env`:

   ```bash
   npm run db:migrate
   ```

5. Start the development server:

   ```bash
   npm run dev
   ```

The development service runs at `http://localhost:3001`. Browse the API
reference and interactive documentation at `http://localhost:3001/docs`.

## Run with Docker Compose

1. Copy `.env.example` to `.env` and set the session secret, member data
   encryption key, and S3 settings as described above.
2. Build and start the API:

   ```bash
   docker compose up --build
   ```

   Compose applies pending migrations to the database referenced by
   `DATABASE_URL`, then starts the API. The API is available at
   `http://localhost:${APP_PORT:-3000}` and Swagger UI at `/docs`.

   Set `APP_PORT` in `.env` to change the host port. The database URL must be
   reachable from inside the container. For a database running on your
   computer, use `host.docker.internal` instead of `localhost` in the URL.

3. Stop the API container:

   ```bash
   docker compose down
   ```

   Compose does not create or delete the external database.

Do not commit `.env` or include credentials in a container image. For
production, use managed PostgreSQL, provide AWS credentials through an IAM
role, and configure HTTPS and a strong `SESSION_SECRET`. Keep the same
`SESSION_SECRET` on every API instance and across deployments; changing it
invalidates existing session cookies. Sessions are stored in PostgreSQL and
expire after 24 hours of inactivity.

For pushes to `main`, CI verifies the code, publishes a commit-tagged Docker
image to GHCR, then deploys that exact image to EC2 over SSH. Configure the
`EC2_HOST`, `EC2_USER`, `EC2_SSH_PRIVATE_KEY`, and `EC2_KNOWN_HOSTS` GitHub
Actions secrets. The deployment script applies migrations and checks container
health, restoring the previous image if the new one fails its health check.
After deployment, check `GET /api/health` and compare its `revision` value with
the GitHub Actions run's commit SHA.

Pushes to `development` use a separate CI/CD workflow and deploy only the
backend container to a persistent InstaBox Linux machine. Configure the
`INSTABOX_API_KEY` Actions secret and `INSTABOX_MACHINE` repository variable,
and create a development-only environment file at
`~/.config/micro-finance-api-development/.env` on the machine. See
[CI/CD Guidelines](./docs/cicd-guidelines.md) for setup details.

## Configuration

| Variable | Description | Default |
| --- | --- | --- |
| `DATABASE_URL` | Full PostgreSQL connection string, including host, port, database, and credentials | Required |
| `SESSION_SECRET` | Stable secret used to sign session cookies (at least 32 characters) | Development fallback; required in production |
| `MEMBER_DATA_ENCRYPTION_KEY` | 32-byte hex key for sensitive member and employee bank data | Required for sensitive data |
| `AWS_REGION` | AWS region containing the S3 bucket | Required for S3 file storage |
| `AWS_S3_BUCKET` | Private S3 bucket name | Required for S3 file storage |
| `AWS_S3_IMAGES_PREFIX` | S3 key prefix for member photographs | `members/images` |
| `AWS_S3_DOCUMENTS_PREFIX` | S3 key prefix for member documents | `members/documents` |
| `AWS_S3_UPLOAD_URL_TTL_SECONDS` | Lifetime of signed upload forms | `300` |
| `AWS_S3_DOWNLOAD_URL_TTL_SECONDS` | Lifetime of signed download URLs | `300` |
| `AWS_S3_MAX_IMAGE_BYTES` | Maximum image size | `20971520` |
| `AWS_S3_MAX_DOCUMENT_BYTES` | Maximum document size | `20971520` |
| `AWS_S3_HR_TEMPLATES_PREFIX` | Private HR PDF template prefix | `hr/templates` |
| `AWS_S3_HR_DOCUMENTS_PREFIX` | Private generated employee document prefix | `hr/employee-documents` |
| `AWS_S3_MAX_HR_PDF_BYTES` | Maximum template or generated PDF size | `20971520` |
| `AWS_S3_MAX_PERSONAL_LOAN_PROOF_BYTES` | Maximum personal loan proof image size | `20971520` |
| `AWS_S3_MAX_EXPENSE_RECEIPT_BYTES` | Maximum expense receipt size | `20971520` |
| `PORT` | HTTP port | `3001` |
| `HOST` | Address to bind the server to | `0.0.0.0` |
| `NODE_ENV` | Runtime environment | `development` |
| `RESEND_API_KEY` | Server-side API key from the Resend dashboard | Required for email |
| `RESEND_FROM` | Verified sender address on your Resend sending domain | Required for email |

The application and migration tool load `DATABASE_URL` from `.env`. In CI and
deployment, provide it as an environment variable or secret.

### Mobile profile photos

The Android app requests `GET /api/auth/profile/photo` using the signed-in session. Members use their registration photograph. For agents, store a private JPEG, PNG or WebP object at `employees/photos/<users.id>` in the configured S3 bucket. Use the employee's UUID without a file extension and set the matching image content type. The server needs read access to that prefix. No database migration is required. The app shows the first letter of the user's name when a photo is unavailable.

## AWS S3 setup

Create a bucket in the region configured by `AWS_REGION`. Keep **Block all
public access** enabled, use bucket-owner-enforced object ownership, and enable
default server-side encryption. Uploads are signed to require SSE-S3 encryption.
The application stores S3 object keys, not public URLs; it checks that referenced
objects exist, belong to the correct prefix, and meet the configured size and
content-type rules.

Grant the application IAM role `s3:PutObject` and `s3:GetObject` for objects
under the configured member and HR prefixes. HR template objects and generated
employee PDFs use separate prefixes from member files. The service does not
need public bucket access.
If you grant `s3:ListBucket` so missing-object checks return a not-found response,
scope it to this bucket and the configured prefixes. Do not use long-lived AWS
credentials in production.

For browser-based direct uploads and downloads, configure bucket CORS for the
specific frontend origin. Allow `POST`, `GET`, and `HEAD`, and the headers sent
by the browser (often `*` is used for allowed headers). Do not use a wildcard
origin for a production frontend.

The upload form accepts JPEG, PNG, and WebP images, plus PDF, JPEG, and PNG
documents. Keep the environment prefixes distinct. AWS credentials are not
required in `.env` when the application runs with an IAM role.

## Employee bank details and HR PDF templates

Employee bank fields (`bank_name`, `bank_branch_name`,
`bank_account_holder_name`, `bank_account_number`, `bank_account_type`, and
`bank_ifsc_code`) are accepted and returned by the admin employee profile
create, update, and get APIs. They are encrypted together with AES-256-GCM in
`employee_profiles`; the employee list does not include them. Set
`MEMBER_DATA_ENCRYPTION_KEY` to a 32-byte hex key before writing bank details.
Migration `017_employee_bank_and_hr_documents.sql` adds the encrypted fields
and HR template/document records.

Admins configure private PDF letter templates using:

- `GET /hr/templates`
- `POST /hr/templates/upload` with `{type, file_name, content_type:
  "application/pdf", content_length}`; upload the file as multipart field
  `file` to the returned presigned POST.
- `POST /hr/templates` with `{type, key, file_name, field_layout}` to verify
  and save an editor-configured template. `field_layout` positions employee
  data, fixed text, and blank boxes on PDF pages; the source PDF does not need
  pre-existing AcroForm fields. Omitting `field_layout` retains support for
  legacy templates with AcroForm fields.
- `GET /employees/:id/documents/:type/download` (`type` is `offer` or
  `joining`) to get a short-lived signed URL.

Both templates must be configured before employee PDFs are generated. Saving
or replacing either template regenerates both letters for existing employees;
employee create/update regenerates both within the employee transaction. The
supported employee data fields are `employee_name`, `first_name`, `last_name`,
`employee_id`, `email`, `mobile_number`, `joining_date`, `department`,
`designation`, `branch_name`, `reporting_manager`, `employment_type`,
`probation_period`, `bank_name`, `bank_branch_name`,
`bank_account_holder_name`, `bank_account_number`, `bank_account_type`,
`bank_ifsc_code`, `issue_date`, `basic_salary`, and `monthly_salary`.
The `employee_id` placeholder is populated with the human-readable employee
number (for example, `EMP-000001`).
The editor can place any supported employee data field; it does not require
every field to be present in a template. Salary fields use the latest salary
record, where
`monthly_salary` is basic salary plus allowances, and are blank when no salary
is configured. Employee list records expose only the
`offer_letter_available` and `joining_letter_available` booleans.

## API documentation

API endpoints, schemas, and examples are maintained in Swagger rather than
duplicated in this README. Start the service and open
`http://localhost:3001/docs` to view the current documentation.

## Expense management

Apply migration `025_expense_management.sql` to create the expense register,
starter categories matching the existing expense module category choices,
private receipt upload records, workflow audit events, and employee permission
values. Configure employees with the `expenses.read`,
`expenses.create`, `expenses.update`, and/or `expenses.approve` permissions;
administrators have access automatically.

The backend provides `GET /expense-categories`, `POST /expenses`,
`GET /expenses` with search/category/branch/payment/date/status filters,
`GET /expenses/summary`, `GET /expenses/{id}` with workflow history,
`GET /expense-approvals`, and `POST /expense-approvals/{id}/decision`.
Only Pending expenses may be decided; remarks are required, and a submitter
cannot approve their own expense. Returned expenses can be corrected by their
submitter and are resubmitted as Pending. Decisions and resubmissions are
recorded as append-only workflow events.

Receipt files use private S3 storage. `POST /expenses/receipts/upload` returns
a short-lived presigned POST; the client uploads the file and then supplies its
key and original file name with the expense request. Supported formats are
PDF, JPG/JPEG, and PNG. Receipts require `AWS_REGION` and `AWS_S3_BUCKET`;
`AWS_S3_EXPENSE_RECEIPTS_PREFIX` and `AWS_S3_MAX_EXPENSE_RECEIPT_BYTES` are
optional and default to `expenses/receipts` and the configured document limit.
Expense totals include GST. New submissions always start Pending with zero
approved and paid amounts; this API does not execute payments.

## Member passwords and email notifications

Members sign in with their registered mobile number and password using
`POST /api/auth/login`. Staff set a required initial password during
registration and hand it to the member securely. Member passwords must be
4-8 characters. No registration email is sent. Staff with `members.update` can
set a new password for an existing member.

Accepted loan applications, disbursements, repayment receipts, and installment reminders are
delivered by the Resend email outbox. Configure `RESEND_API_KEY` and
`RESEND_FROM`. Create an API key in the Resend dashboard and verify your
sending domain; use an address on that verified domain for `RESEND_FROM`.
Keep the API key only in the backend environment.
Without Resend configuration, queued notifications remain pending. Members
need a registered email address to receive notifications. Reminder emails are
queued after 09:00 Asia/Kolkata time for unpaid installments due three days
later.

Apply migration `042_repayment_receipt_emails.sql` before deploying the updated
API and email worker together. Each new personal-loan payment queues one
receipt in the payment transaction. This includes partial payments and
verified manual UPI payments. Submitting or rejecting a UPI claim sends no
receipt. The worker checks the queue every minute and sends to the member's
registered contact email. A missing email marks the notification as failed.
Temporary delivery failures retry without changing the repayment. Existing
payments are not backfilled.

Migration `040_email_notifications_and_member_passwords.sql` creates the email
outbox and removes WhatsApp delivery/log tables, OTP tables, and WhatsApp
consent data. Applying it permanently deletes those existing records; back up
the database first if they need to be retained.

Personal-loan applications use two approval stages. `POST
/api/personal-loan-applications/{id}/decision` accepts either
`{ "decision": "accept" }` or `{ "decision": "reject", "note": "Reason" }`;
rejection requires a nonblank note. Acceptance moves the application to
`Pending Disbursement`.
`POST /api/personal-loan-applications/{id}/disburse` creates the account and
schedule and records the second-stage approval, while
`POST /api/personal-loan-applications/{id}/disbursement-rejection` records a
second-stage rejection and requires a nonblank note. Application list records
expose nullable `applicationDecision`, `applicationDecisionByName`,
`applicationDecisionAt`, `applicationDecisionNote`, `disbursementDecision`,
`disbursementDecisionByName`, `disbursementDecisionAt`, and
`disbursementDecisionNote` audit fields. A completed photo proof is required
before the second-stage approval can create an account.

The mobile app has separate member and agent sign-in flows:

1. Members sign in with their registered mobile number and password at
   `POST /api/auth/login`.
2. Agents sign in with their registered employee mobile number and password
   using `POST /api/auth/agent/login`.
3. Retain the HttpOnly session cookie using a React Native cookie manager.
   Agents can use `GET /api/mobile/loan-applications?page=1&limit=20` to browse applications.
   The endpoint supports `search` and `status` filters and returns pagination
   metadata. Use `GET /api/personal-loan-applications/{id}` for full details.
4. `POST /api/mobile/loan-applications/{id}/disbursement-proof/upload-image`
   using `multipart/form-data` with one image part named `file`. The API
   validates, stores, verifies, and registers the image in private S3 storage.
5. Loan reviewers use
   `GET /api/personal-loan-applications/{id}/disbursement-proof` to view the
   current proof through a short-lived private S3 URL before approving.

Proof images are limited to JPEG, PNG, or WebP up to 20 MiB. They are uploaded
through the authenticated API to the private S3 bucket, checked for size,
encryption, and image signature, then copied to a separate verified key. The
mobile client does not need S3 CORS access. Configure an S3 lifecycle rule to
expire uncompleted objects under the `pending/` proof prefix.

## Database

Migrations are in `src/db/migrations/`:

1. `001_create_users_table.sql` — staff/user accounts.
2. `002_create_session_table.sql` — PostgreSQL-backed session storage.
3. `003_create_members_table.sql` — member personal information and
   created/updated-by references (legacy schema).
4. `004_expand_member_registration.sql` — default branch, complete registration
   fields, member numbers, and encrypted sensitive-data storage (legacy schema).
5. `005_normalize_member_sections.sql` — splits member registration details
   into related one-to-one tables.
6. `006_use_users_for_members.sql` — moves member identities into `users`,
   changes the `borrower` role to `member`, and re-keys member sections to users.
7. `007_separate_member_personal_information.sql` — moves member personal
   information out of `users` into its own related table.
8. `008_add_employee_management.sql` — adds employee accounts, active status,
   and per-employee permission assignments.
9. `009_add_branch_management.sql` — adds branch active status and update
   timestamps for branch administration.
10. `010_add_member_credit_bureau_checks.sql` — adds credit-check history and
    the employee credit-check permission.
11. `011_restore_default_branch.sql` — restores the required default branch.
12. `012_typed_member_file_references.sql` — adds typed references for member
    files.
13. `013_personal_loan_applications.sql` — adds personal loan application
    storage.
14. `014_employee_profiles.sql` — adds employee profile details.
15. `015_hr_workflows.sql` — adds attendance, leave, salary, and HR workflow
    storage.
16. `016_fix_microfinance_root_branch.sql` — repairs the Microfinance root
    branch defaults.
17. `017_employee_bank_and_hr_documents.sql` — stores encrypted employee bank
    details and generated HR document metadata.
18. `018_member_registration_agent.sql` — records the employee selected as a
    member's registration agent.
19. `019_personal_loan_accounts.sql` — persists personal-loan review decisions,
    disbursements, installment schedules, and repayment transactions.
20. `020_personal_loan_two_stage_approval.sql` — records application acceptance
    or rejection, moves accepted applications into the disbursement queue, and
    persists the separate disbursement approval or rejection audit.
21. `021_personal_loan_disbursement_proofs.sql` — tracks private agent-uploaded
    loan delivery proof images and their upload status.
22. `022_hr_template_field_layout.sql` — stores custom field placements for HR
    PDF templates.
23. `023_whatsapp_notification_outbox.sql` — stores queued WhatsApp loan
    notifications and retry state.
24. `024_personal_loan_repayment_history_index.sql` — speeds up global
    repayment-history date queries.
25. `025_expense_management.sql` — stores expense records, categories, receipt
    upload metadata, approval audit events, and employee expense permissions.
26. `026_company_management.sql` — stores company settings and branch-level
     company configuration.
27. `027_expense_workflows.sql` — stores expense approval and payment workflow
     state.
28. `028_recurring_expense_payment_method.sql` — stores payment method details
     for recurring expenses.
29. `029_member_activation_otps.sql` — stores hashed, expiring member account
     activation codes and attempt limits.
30. `030_manual_upi_payment_claims.sql` — stores member UPI payment claims and
their review state.
31. `031_group_loans.sql` — adds group-loan application, account, and repayment
storage.
32. `032_group_loan_group_fields.sql` — adds group and center fields to group
loan records.
33. `033_recurring_deposits.sql` — stores recurring member deposit schedules and
collection records.
34. `034_group_loan_workflows.sql` — adds group-loan verification and approval
workflow state.
35. `035_increase_disbursement_proof_file_size.sql` — increases the allowed
group-loan disbursement proof size.
36. `036_member_login_otps.sql` — stores hashed, expiring member sign-in codes.
37. `037_expand_employee_permissions.sql` — adds permissions for reports and
other employee features.
38. `038_whatsapp_delivery_logs.sql` — stores WhatsApp message status,
template values, provider IDs, attempts, and failure details.
39. `039_upi_claim_installment_selection.sql` — stores the installment selected
for a member UPI claim so verified payments allocate from that installment
forward.
40. `040_email_notifications_and_member_passwords.sql` — adds the member email
outbox and removes legacy WhatsApp notification and member OTP storage.
41. `041_simplify_member_registration.sql` — removes member registration fields
and tables no longer used by the current form.
42. `042_repayment_receipt_emails.sql` — enables repayment receipt emails.
43. `043_retire_member_kyc.sql` — stops assigning verification states to new
document records. Existing files and historical decisions are preserved.
Pending member registrations move to general review. Groups in review with
at least one missing or unverified member record become eligible to apply.
Rollback restores the old column defaults and leaves member and group
status changes in place.
44. `044_direct_member_activation.sql` — apply before deploying the API.
New registrations start active, including requests from older clients that
send draft. Existing numbered members with personal details and both statuses
set to draft become active. Rollback maps active statuses back to draft.

Migration 041 permanently drops the removed relational member data. Its down
migration recreates empty tables and columns; it cannot restore deleted values.
Legacy keys in encrypted `member_sensitive_data` blobs are not rewritten by the
SQL migration, but are removed when a member's sensitive data is next saved.
Review and back up the database before applying migrations.

Run migrations with:

```bash
npm run db:migrate
```

The optional seed command is for development only:

```bash
npm run db:seed
```

**Warning:** the current seed script deletes all rows from `users` before
inserting its development admin users. Do not run it against a database
containing real users or production data.

## Project structure

```text
src/
├── modules/
│   ├── auth/                  # Authentication and authorization
│   ├── branch-management/     # Branch records and default branch
│   ├── employee-management/   # Staff accounts and employee permissions
│   ├── health/                # Service health checks
│   ├── member-assessment/     # Credit bureau checks and future assessments
│   └── member-management/     # Member onboarding
├── shared/
│   ├── database/              # Shared PostgreSQL pool
│   └── plugins/               # Shared Fastify plugins (Swagger)
├── db/
│   ├── migrations/            # SQL schema migrations
│   └── seed.ts                # Development admin seed
├── __tests__/                 # Automated tests
├── utils/test/                # Test setup and database helpers
├── app.ts                     # Fastify app and module registration
└── server.ts                  # HTTP server entry point
```

Feature-specific routes, data access, types, and validation live together in
their module. Shared infrastructure belongs under `src/shared/`.

Employee permission grants are stored in `employee_permissions`. Supported
permissions are `members.read`, `members.create`, `members.update`,
`members.deactivate`, `member_files.upload`, and `member_files.download`.
The member-assessment module adds `member_assessment.credit_check`.
Administrators bypass these grants; employee access is checked against the
current database grants on each request.

## Development commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the server with TypeScript watch mode |
| `npm run build` | Compile and type-check the project |
| `npm test` | Run the test suite |
| `npm run test:watch` | Run tests in watch mode |
| `npm run test:coverage` | Run tests with coverage |
| `npm run test:ui` | Open the Vitest UI |
| `npm run db:migrate` | Apply database migrations |
| `npm run db:seed` | Insert development admin users (destructive to existing users) |

## Security and production notes

This project is under active development and is not production-ready. Before
using it with real member data:

- Replace the development session-secret fallback with a required,
  high-entropy secret; never use the fallback in production.
- Restrict CORS to trusted frontend origins.
- Replace SHA-256 password hashing with a password-specific hashing algorithm
  such as Argon2id or bcrypt.
- Review staff authorization and session invalidation behavior.
- Establish access controls, retention, consent, encryption, and audit
  requirements for member personal data.
- Configure and securely back up `MEMBER_DATA_ENCRYPTION_KEY`; establish a key
  rotation and recovery procedure before storing real member records.
- Do not log passwords, identity documents, or other sensitive member data.
- Do not use the development seed script with real data.

Member photographs and supporting documents are stored privately in S3, while
the database stores only their object keys. Sensitive identity, NRLM, nominee
identity, and bank account numbers are encrypted with AES-256-GCM at rest and
returned in masked form. Aadhaar biometrics and OTPs are not collected.

## License

ISC
