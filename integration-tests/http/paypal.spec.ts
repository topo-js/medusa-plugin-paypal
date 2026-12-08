import path from "path";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { createAdminHeaders } from "../helpers/auth";

jest.setTimeout(120 * 1000);

// Creating a session calls PayPal, which CI can't reach without credentials:
// the provider's PayPal calls are covered by the unit specs.
medusaIntegrationTestRunner({
  cwd: path.join(__dirname, "../app"),
  env: {},
  testSuite: ({ api, getContainer }) => {
    describe("GET /admin/payments/payment-providers", () => {
      it("lists the PayPal provider", async () => {
        const headers = await createAdminHeaders(getContainer());
        const response = await api.get(
          "/admin/payments/payment-providers",
          headers,
        );

        expect(response.status).toBe(200);
        expect(response.data.payment_providers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: "pp_paypal_paypal",
              is_enabled: true,
            }),
          ]),
        );
      });
    });
  },
});
