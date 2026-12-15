import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { Employee } from "../modules/employee-management/employee.types";
import {
  fillHrTemplate,
  HrTemplateStorageError,
  validateTemplateFields,
} from "../modules/hr-management/hr-template-storage";
import type { HrTemplatePlacement } from "../modules/hr-management/hr.types";

const employee: Employee = {
  id: "00000000-0000-4000-8000-000000000003",
  employee_number: "EMP-000003",
  name: "Test Employee",
  first_name: "Test",
  last_name: "Employee",
  email: "employee@example.test",
  mobile_number: "9000000000",
  branch_id: "00000000-0000-4000-8000-000000000004",
  branch_name: "Main Branch",
  joining_date: "2026-01-01",
  department: "Operations",
  designation: "Officer",
  status: "active",
  date_of_birth: null,
  gender: null,
  emergency_contact: null,
  present_address: null,
  permanent_address: null,
  state: null,
  district: null,
  pin_code: null,
  reporting_manager: "Manager Name",
  employment_type: "Full-time",
  probation_period: "Three months",
  bank_name: "Example Bank",
  bank_branch_name: "Main",
  bank_account_holder_name: "Test Employee",
  bank_account_number: "123456789012",
  bank_account_type: "Savings",
  bank_ifsc_code: "EXAM0000123",
  permissions: [],
  offer_letter_available: false,
  joining_letter_available: false,
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
};

const templateFields = [
  "employee_name",
  "first_name",
  "last_name",
  "employee_id",
  "email",
  "mobile_number",
  "joining_date",
  "department",
  "designation",
  "branch_name",
  "reporting_manager",
  "employment_type",
  "probation_period",
  "bank_name",
  "bank_branch_name",
  "bank_account_holder_name",
  "bank_account_number",
  "bank_account_type",
  "bank_ifsc_code",
  "basic_salary",
  "monthly_salary",
  "issue_date",
];

async function createTemplate(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const form = pdf.getForm();
  for (const [index, name] of templateFields.entries()) {
    form.createTextField(name).addToPage(page, {
      x: 20,
      y: 700 - index * 20,
      width: 300,
      height: 16,
    });
  }
  return pdf.save();
}

describe("HR PDF template fields", () => {
  it("maps employee, bank and salary fields into the named AcroForm fields", async () => {
    const pdfBytes = await fillHrTemplate("offer", await createTemplate(), {
      ...employee,
      basic_salary: "25000.00",
      monthly_salary: "30000.00",
    });

    const filledPdf = await PDFDocument.load(pdfBytes);
    const form = filledPdf.getForm();

    expect(form.getTextField("employee_name").getText()).toBe("Test Employee");
    expect(form.getTextField("employee_id").getText()).toBe(employee.employee_number);
    expect(form.getTextField("bank_account_number").getText()).toBe("123456789012");
    expect(form.getTextField("basic_salary").getText()).toBe("25000.00");
    expect(form.getTextField("monthly_salary").getText()).toBe("30000.00");
    expect(form.getTextField("issue_date").getText()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("leaves salary placeholders empty when the employee has no salary record", async () => {
    const pdfBytes = await fillHrTemplate("joining", await createTemplate(), employee);
    const filledPdf = await PDFDocument.load(pdfBytes);
    const form = filledPdf.getForm();

    expect(form.getTextField("basic_salary").getText() ?? "").toBe("");
    expect(form.getTextField("monthly_salary").getText() ?? "").toBe("");
  });

  it("places employee data and fixed text on a plain PDF without AcroForm fields", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const layout: HrTemplatePlacement[] = [
      {
        id: "employee-name",
        kind: "employee_field",
        field: "employee_name",
        page: 0,
        x: 0.1,
        y: 0.1,
        width: 0.5,
        height: 0.05,
        font_size: 14,
        color: "#202a38",
        bold: true,
      },
      {
        id: "fixed-label",
        kind: "static_text",
        text: "Welcome aboard",
        page: 0,
        x: 0.1,
        y: 0.2,
        width: 0.5,
        height: 0.05,
        font_size: 12,
        color: "#202a38",
        bold: false,
      },
      {
        id: "signature-box",
        kind: "blank",
        page: 0,
        x: 0.1,
        y: 0.3,
        width: 0.4,
        height: 0.06,
        font_size: 12,
        color: "#202a38",
        bold: false,
      },
    ];

    const output = await fillHrTemplate("offer", await pdf.save(), employee, layout);
    const generated = await PDFDocument.load(output);

    expect(generated.getPageCount()).toBe(1);
    expect(generated.getForm().getFields()).toHaveLength(0);
    expect(output.byteLength).toBeGreaterThan(0);
  });

  it("rejects field placements outside the uploaded PDF pages", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const layout: HrTemplatePlacement[] = [{
      id: "outside-page",
      kind: "static_text",
      text: "Invalid",
      page: 1,
      x: 0.1,
      y: 0.1,
      width: 0.5,
      height: 0.05,
      font_size: 12,
      color: "#202a38",
      bold: false,
    }];

    await expect(fillHrTemplate("offer", await pdf.save(), employee, layout)).rejects.toMatchObject({
      name: "HrTemplateStorageError",
      statusCode: 400,
    });
  });

  it("rejects templates missing required AcroForm fields", () => {
    expect(() => validateTemplateFields("joining", ["employee_name", "joining_date"])).toThrow(
      expect.objectContaining({
        name: "HrTemplateStorageError",
        statusCode: 400,
      } satisfies Partial<HrTemplateStorageError>),
    );
  });
});
