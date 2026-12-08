import type { Money } from "@paypal/paypal-server-sdk";

export type PaypalOptions = {
  /** Client ID of the PayPal REST app (developer.paypal.com > Apps & Credentials). */
  clientId: string;
  /** Secret of the PayPal REST app. */
  clientSecret: string;
  /** "production" uses live PayPal; anything else the PayPal sandbox. */
  environment?: "sandbox" | "production";
  /** Language of PayPal's checkout window, as a BCP 47 tag ("es-ES"). Defaults to the shopper's. */
  locale?: string;
  /** Business name shown in PayPal's checkout window. Defaults to the PayPal account's. */
  brandName?: string;
};

/** What the provider stores in the payment session's `data`. */
export type PaypalSessionData = {
  session_id: string;
  /** The PayPal order the storefront's PayPal button approves. */
  order_id: string;
  /** The order's amount, as sent to PayPal. */
  amount: Money;
  /** The PayPal capture, set once the order is captured for the session's amount. */
  capture_id?: string;
  /** The last PayPal refund. */
  refund_id?: string;
};
