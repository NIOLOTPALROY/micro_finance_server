import { describe, expect, it } from "vitest";
import {
  buildFast2SmsWhatsAppEndpoint,
  buildWhatsAppTemplatePayload,
  normalizeWhatsAppRecipient,
} from "../modules/whatsapp/whatsapp-notifications";

describe("Fast2SMS WhatsApp notifications", () => {
  it("uses the Fast2SMS WhatsApp API endpoint", () => {
    expect(buildFast2SmsWhatsAppEndpoint("v26.0", "123456789")).toBe(
      "https://www.fast2sms.com/dev/whatsapp/v26.0/123456789/messages",
    );
    expect(buildFast2SmsWhatsAppEndpoint("26.0", "123456789")).toBe(
      "https://www.fast2sms.com/dev/whatsapp/v26.0/123456789/messages",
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
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919000000000",
      type: "template",
      template: {
        name: "loan_application_accepted",
        language: { code: "en_US" },
        components: [{
          type: "body",
          parameters: [
            { type: "text", text: "Test Member" },
            { type: "text", text: "PL-2026-000001" },
          ],
        }],
      },
    });
  });

  it("uses the registered repayment reminder template name", () => {
    const payload = buildWhatsAppTemplatePayload(
      "payment_due_reminder",
      "en_US",
      "919000000000",
      ["Test Member", "PLA-2026-000001", "5,000", "18 December 2026"],
    );

    expect(payload.template.name).toBe("payment_due_reminder");
    expect(payload.template.components[0]?.parameters).toHaveLength(4);
  });
});
