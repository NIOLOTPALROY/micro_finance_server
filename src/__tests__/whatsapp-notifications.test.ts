import { describe, expect, it, vi } from "vitest";
import {
  buildLeminAiWhatsAppEndpoint,
  buildWhatsAppTemplatePayload,
  normalizeWhatsAppRecipient,
  sendMemberActivationOtp,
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

  it("sends an activation code using the configured approved template", async () => {
    const previousKey = process.env.LEMINAI_API_KEY;
    const previousTemplate = process.env.LEMINAI_MEMBER_OTP_TEMPLATE_NAME;
    const previousLanguage = process.env.WHATSAPP_TEMPLATE_LANGUAGE;
    process.env.LEMINAI_API_KEY = "test-api-key";
    process.env.LEMINAI_MEMBER_OTP_TEMPLATE_NAME = "member_activation_code";
    process.env.WHATSAPP_TEMPLATE_LANGUAGE = "en_US";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message_id: "wamid.test" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      await sendMemberActivationOtp("+91 90000 00000", "123456");

      expect(fetchMock).toHaveBeenCalledOnce();
      const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect(request.headers).toEqual({
        Authorization: "Bearer test-api-key",
        "Content-Type": "application/json",
      });
      expect(JSON.parse(String(request.body))).toEqual({
        to: "919000000000",
        template_name: "member_activation_code",
        language: "en_US",
        components: [{
          type: "body",
          parameters: [{ type: "text", text: "123456" }],
        }, {
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: "123456" }],
        }],
      });
    } finally {
      vi.unstubAllGlobals();
      if (previousKey === undefined) delete process.env.LEMINAI_API_KEY;
      else process.env.LEMINAI_API_KEY = previousKey;
      if (previousTemplate === undefined) delete process.env.LEMINAI_MEMBER_OTP_TEMPLATE_NAME;
      else process.env.LEMINAI_MEMBER_OTP_TEMPLATE_NAME = previousTemplate;
      if (previousLanguage === undefined) delete process.env.WHATSAPP_TEMPLATE_LANGUAGE;
      else process.env.WHATSAPP_TEMPLATE_LANGUAGE = previousLanguage;
    }
  });
});
