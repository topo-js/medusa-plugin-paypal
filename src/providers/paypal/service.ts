import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  BigNumberInput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  Logger,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types";
import {
  AbstractPaymentProvider,
  BigNumber,
  MedusaError,
  PaymentActions,
  PaymentSessionStatus,
} from "@medusajs/framework/utils";
import {
  CheckoutPaymentIntent,
  Client,
  Environment,
  OrdersController,
  PaymentsController,
  PaypalExperienceUserAction,
  PaypalWalletContextShippingPreference,
  type Money,
} from "@paypal/paypal-server-sdk";
import type { PaypalOptions, PaypalSessionData } from "./types";

type InjectedDependencies = {
  logger: Logger;
};

/** Currencies PayPal takes without decimals. */
const ZERO_DECIMAL_CURRENCIES = ["HUF", "JPY", "TWD"];

/**
 * PayPal Checkout (Orders v2, official server SDK).
 *
 * Each session creates a PayPal order that the shopper approves in PayPal's window (the
 * storefront's PayPal button); the storefront then completes the cart, and authorization
 * captures the order. Nothing is charged before that, so no webhook is needed.
 */
class PaypalProviderService extends AbstractPaymentProvider<PaypalOptions> {
  static identifier = "paypal";

  protected logger_: Logger;
  protected options_: PaypalOptions;
  protected orders_: OrdersController;
  protected payments_: PaymentsController;

  static validateOptions(options: Record<string, unknown>) {
    for (const key of ["clientId", "clientSecret"]) {
      if (!options[key]) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `PayPal: the "${key}" option is required`,
        );
      }
    }
  }

  constructor(container: InjectedDependencies, options: PaypalOptions) {
    super(container, options);

    this.logger_ = container.logger;
    this.options_ = options;

    // The SDK caches the OAuth token in the client.
    const client = new Client({
      clientCredentialsAuthCredentials: {
        oAuthClientId: options.clientId,
        oAuthClientSecret: options.clientSecret,
      },
      environment:
        options.environment === "production"
          ? Environment.Production
          : Environment.Sandbox,
    });

    this.orders_ = new OrdersController(client);
    this.payments_ = new PaymentsController(client);
  }

  async initiatePayment(
    input: InitiatePaymentInput | UpdatePaymentInput,
  ): Promise<InitiatePaymentOutput> {
    // The payment module sets the idempotency key to the session id.
    const sessionId = (input.context?.idempotency_key ??
      input.data?.session_id) as string;

    const amount = this.toPaypalAmount(input.amount, input.currency_code);

    const { result: order } = await this.orders_.createOrder({
      body: {
        intent: CheckoutPaymentIntent.Capture,
        purchaseUnits: [{ customId: sessionId, amount }],
        paymentSource: {
          paypal: {
            experienceContext: {
              userAction: PaypalExperienceUserAction.PayNow,
              // Medusa's checkout collects the address, not PayPal.
              shippingPreference:
                PaypalWalletContextShippingPreference.NoShipping,
              locale: this.options_.locale,
              brandName: this.options_.brandName,
            },
          },
        },
      },
    });

    // What the provider returns replaces the data the storefront sent.
    const data: PaypalSessionData = {
      session_id: sessionId,
      order_id: order.id!,
      amount,
    };

    return { id: order.id!, data };
  }

  /** A PayPal order's amount is fixed once approved, so a new amount gets a new order. */
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    return this.initiatePayment(input);
  }

  async authorizePayment(
    input: AuthorizePaymentInput,
  ): Promise<AuthorizePaymentOutput> {
    const data = input.data as PaypalSessionData;
    const sessionId = input.context?.idempotency_key ?? data.session_id;

    const { result: order } = await this.orders_.captureOrder({
      id: data.order_id,
      // PayPal replays the first capture for a repeated request id.
      paypalRequestId: sessionId,
      prefer: "return=representation",
    });

    const capture = order.purchaseUnits?.[0]?.payments?.captures?.[0];

    // A PENDING capture (held by PayPal for review) is not paid yet.
    if (capture?.status !== "COMPLETED" || capture.customId !== sessionId) {
      return { status: PaymentSessionStatus.ERROR, data };
    }

    // The cart may have changed after the approval: never accept a different amount.
    if (
      capture.amount?.value !== data.amount.value ||
      capture.amount?.currencyCode !== data.amount.currencyCode
    ) {
      this.logger_.error(
        `PayPal capture ${capture.id} was paid ${capture.amount?.value} ${capture.amount?.currencyCode} ` +
          `but payment session ${sessionId} expects ${data.amount.value} ${data.amount.currencyCode}; refund it from PayPal`,
      );

      return { status: PaymentSessionStatus.ERROR, data };
    }

    return {
      status: PaymentSessionStatus.CAPTURED,
      data: { ...data, capture_id: capture.id },
    };
  }

  async getPaymentStatus(
    input: GetPaymentStatusInput,
  ): Promise<GetPaymentStatusOutput> {
    return {
      status: input.data?.capture_id
        ? PaymentSessionStatus.CAPTURED
        : PaymentSessionStatus.PENDING,
      data: input.data,
    };
  }

  /** The order is captured when it is authorized. */
  async capturePayment(
    input: CapturePaymentInput,
  ): Promise<CapturePaymentOutput> {
    return { data: input.data };
  }

  /** Refunds part or all of the capture. Also used when completing the cart fails after the capture. */
  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const data = input.data as PaypalSessionData;

    if (!data.capture_id) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `PayPal order ${data.order_id} has no capture to refund`,
      );
    }

    const { result: refund } = await this.payments_.refundCapturedPayment({
      captureId: data.capture_id,
      paypalRequestId: input.context?.idempotency_key,
      body: {
        amount: this.toPaypalAmount(input.amount, data.amount.currencyCode),
      },
    });

    return { data: { ...data, refund_id: refund.id } };
  }

  /** An approved but uncaptured PayPal order charges nothing and expires on its own. */
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    return { data: input.data };
  }

  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    return { data: input.data };
  }

  async retrievePayment(
    input: RetrievePaymentInput,
  ): Promise<RetrievePaymentOutput> {
    return { data: input.data };
  }

  async getWebhookActionAndData(): Promise<WebhookActionResult> {
    return { action: PaymentActions.NOT_SUPPORTED };
  }

  /** An amount in PayPal's format: the currency's decimals, as a string. */
  protected toPaypalAmount(
    amount: BigNumberInput,
    currencyCode: string,
  ): Money {
    const currency = currencyCode.toUpperCase();
    const decimals = ZERO_DECIMAL_CURRENCIES.includes(currency) ? 0 : 2;

    return {
      currencyCode: currency,
      value: new BigNumber(amount).numeric.toFixed(decimals),
    };
  }
}

export default PaypalProviderService;
