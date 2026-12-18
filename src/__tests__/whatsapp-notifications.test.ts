import { describe, expect, it } from "vitest";
import {
  buildLeminAiWhatsAppEndpoint,
  buildWhatsAppTemplatePayload,
  normalizeWhatsAppRecipient,
} from "../modules/whatsapp/whatsapp-notifications";

describe("LeminAi WhatsApp notifications", () => {
  it("uses the LeminAi template-message API endpoint", () => {
    expect(buildLeminAiWhatsAppEndpoint()).toBe(
      "https://app.leminai.com/api/v1/messages/template",
    );
  });

  it("normalizes Indian mobile numbers and preserves international numbers", () => {
    expect(normalizeWhatsAppRecipient("9000000000")).toBe("919000000000");
    expect(normalizeWhatsAppRecipient("+91 90000 00000")).toBe("919000000000");
    expect(normalizeWhatsAppRecipient("+1 (415) 555-2671")).toBe("14155552671");
  });

  it("builds the accepted-loan template payload with ordered text parameters", () => {
    expect(buildWhatsAppTemplatePayload(
      "loan_application_accepted",
      "en_US",
      "919000000000",
      ["Test Member", "PL-2026-000001"],
    )).toEqual({
      to: "919000000000",
      template_name: "loan_application_accepted",
      language: "en_US",
      components: [{
        type: "body",
        parameters: [
          { type: "text", text: "Test Member" },
          { type: "text", text: "PL-2026-000001" },
        ],
      }],
    });
  });

  it("uses the registered repayment reminder template name", () => {
    const payload = buildWhatsAppTemplatePayload(
      "payment_due_reminder",
      "en_US",
      "919000000000",
      ["Test Member", "PLA-2026-000001", "5,000", "18 December 2026"],
    );

    expect(payload.template_name).toBe("payment_due_reminder");
    expect(payload.components[0]?.parameters).toHaveLength(4);
  });
});
