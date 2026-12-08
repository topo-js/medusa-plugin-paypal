import { PaymentActions } from "@medusajs/framework/utils";
import PaypalProviderService from "../service";
import type { PaypalOptions } from "../types";

const options: PaypalOptions = {
  clientId: "client-id",
  clientSecret: "client-secret",
  locale: "es-ES",
  brandName: "Shop",
};

const createOrder = jest.fn();
const captureOrder = jest.fn();
const refundCapturedPayment = jest.fn();
const logger = { error: jest.fn(), info: jest.fn() };

const provider = new PaypalProviderService({ logger } as never, options);

// The PayPal API, stubbed: no request leaves the test.
Object.assign(provider, {
  orders_: { createOrder, captureOrder },
  payments_: { refundCapturedPayment },
});

const amount = { currencyCode: "EUR", value: "56.27" };
const data = { session_id: "payses_1", order_id: "ORDER1", amount };

const captured = (overrides: Record<string, unknown> = {}) => ({
  result: {
    id: "ORDER1",
    status: "COMPLETED",
    purchaseUnits: [
      {
        payments: {
          captures: [
            {
              id: "CAP1",
              status: "COMPLETED",
              customId: "payses_1",
              amount,
              ...overrides,
            },
          ],
        },
      },
    ],
  },
});

const authorize = () =>
  provider.authorizePayment({
    data,
    context: { idempotency_key: "payses_1" },
  });

afterEach(() => jest.clearAllMocks());

describe("PaypalProviderService.validateOptions", () => {
  it("requires the REST app credentials", () => {
    expect(() => PaypalProviderService.validateOptions({})).toThrow(
      'PayPal: the "clientId" option is required',
    );
    expect(() =>
      PaypalProviderService.validateOptions({ clientId: "x" }),
    ).toThrow('PayPal: the "clientSecret" option is required');
    expect(() =>
      PaypalProviderService.validateOptions(options as never),
    ).not.toThrow();
  });
});

describe("PaypalProviderService.initiatePayment", () => {
  it("creates a PayPal order for the session amount", async () => {
    createOrder.mockResolvedValue({ result: { id: "ORDER1" } });

    const result = await provider.initiatePayment({
      amount: 56.27,
      currency_code: "eur",
      data: { session_id: "payses_1" },
      context: { idempotency_key: "payses_1" },
    });

    expect(result).toEqual({ id: "ORDER1", data });

    const { body } = createOrder.mock.calls[0][0];

    expect(body.intent).toBe("CAPTURE");
    expect(body.purchaseUnits).toEqual([{ customId: "payses_1", amount }]);
    expect(body.paymentSource.paypal.experienceContext).toEqual({
      userAction: "PAY_NOW",
      shippingPreference: "NO_SHIPPING",
      locale: "es-ES",
      brandName: "Shop",
    });
  });

  it("drops data the storefront sent", async () => {
    createOrder.mockResolvedValue({ result: { id: "ORDER1" } });

    const { data: session } = await provider.initiatePayment({
      amount: 10,
      currency_code: "eur",
      data: { session_id: "payses_1", capture_id: "CAP_FORGED" },
      context: { idempotency_key: "payses_1" },
    });

    expect(session).not.toHaveProperty("capture_id");
  });

  it("sends a zero-decimal currency without decimals", async () => {
    createOrder.mockResolvedValue({ result: { id: "ORDER1" } });

    await provider.initiatePayment({
      amount: 1500,
      currency_code: "jpy",
      data: { session_id: "payses_1" },
    });

    expect(createOrder.mock.calls[0][0].body.purchaseUnits[0].amount).toEqual({
      currencyCode: "JPY",
      value: "1500",
    });
  });
});

describe("PaypalProviderService.updatePayment", () => {
  it("creates a new order for the new amount", async () => {
    createOrder.mockResolvedValue({ result: { id: "ORDER2" } });

    const result = await provider.updatePayment({
      data,
      amount: 60,
      currency_code: "eur",
    });

    expect(result.data).toEqual({
      session_id: "payses_1",
      order_id: "ORDER2",
      amount: { currencyCode: "EUR", value: "60.00" },
    });
  });
});

describe("PaypalProviderService.authorizePayment", () => {
  it("captures the order once, keyed by the session", async () => {
    captureOrder.mockResolvedValue(captured());

    expect(await authorize()).toEqual({
      status: "captured",
      data: { ...data, capture_id: "CAP1" },
    });
    expect(captureOrder).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ORDER1", paypalRequestId: "payses_1" }),
    );
  });

  it.each([
    ["not complete", { status: "PENDING" }],
    ["for another session", { customId: "payses_2" }],
  ])("errors when the capture is %s", async (_, overrides) => {
    captureOrder.mockResolvedValue(captured(overrides));

    expect(await authorize()).toEqual({ status: "error", data });
  });

  it("errors and logs when PayPal was paid another amount", async () => {
    captureOrder.mockResolvedValue(
      captured({ amount: { currencyCode: "EUR", value: "1.00" } }),
    );

    expect((await authorize()).status).toBe("error");
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("PayPal capture CAP1"),
    );
  });

  it("throws when PayPal rejects the capture", async () => {
    captureOrder.mockRejectedValue(new Error("ORDER_NOT_APPROVED"));

    await expect(authorize()).rejects.toThrow("ORDER_NOT_APPROVED");
  });
});

describe("PaypalProviderService.getPaymentStatus", () => {
  it("is captured once the order has a capture", async () => {
    expect(
      (
        await provider.getPaymentStatus({
          data: { ...data, capture_id: "CAP1" },
        })
      ).status,
    ).toBe("captured");
    expect((await provider.getPaymentStatus({ data })).status).toBe("pending");
  });
});

describe("PaypalProviderService.refundPayment", () => {
  it("refunds the given amount of the capture", async () => {
    refundCapturedPayment.mockResolvedValue({ result: { id: "REF1" } });

    const result = await provider.refundPayment({
      data: { ...data, capture_id: "CAP1" },
      amount: 10,
      context: { idempotency_key: "ref_1" },
    });

    expect(result.data?.refund_id).toBe("REF1");
    expect(refundCapturedPayment).toHaveBeenCalledWith({
      captureId: "CAP1",
      paypalRequestId: "ref_1",
      body: { amount: { currencyCode: "EUR", value: "10.00" } },
    });
  });

  it("refuses a session that was never captured", async () => {
    await expect(provider.refundPayment({ data, amount: 10 })).rejects.toThrow(
      "PayPal order ORDER1 has no capture to refund",
    );
  });
});

describe("PaypalProviderService.getWebhookActionAndData", () => {
  it("does not use webhooks", async () => {
    expect(await provider.getWebhookActionAndData()).toEqual({
      action: PaymentActions.NOT_SUPPORTED,
    });
  });
});
