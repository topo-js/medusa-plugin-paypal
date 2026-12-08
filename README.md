# @topo-js/medusa-plugin-paypal

[PayPal](https://www.paypal.com) payment provider for [Medusa](https://medusajs.com) 2.23+. The shopper pays in PayPal's own checkout window (PayPal balance, card, Pay Later... whatever PayPal offers them) through [PayPal Checkout](https://developer.paypal.com/docs/checkout/) (Orders v2), with PayPal's official [server SDK](https://www.npmjs.com/package/@paypal/paypal-server-sdk).

## Install

```bash
npm install @topo-js/medusa-plugin-paypal
```

Register the provider in the Payment Module:

```ts
// medusa-config.ts
module.exports = defineConfig({
  // ...
  modules: [
    {
      resolve: "@medusajs/medusa/payment",
      options: {
        providers: [
          {
            resolve: "@topo-js/medusa-plugin-paypal/providers/paypal",
            id: "paypal",
            options: {
              clientId: process.env.PAYPAL_CLIENT_ID,
              clientSecret: process.env.PAYPAL_CLIENT_SECRET,
              environment: process.env.PAYPAL_ENV, // "production" or "sandbox"
              locale: "es-ES",
            },
          },
        ],
      },
    },
  ],
});
```

Then enable **PayPal** (`pp_paypal_paypal`) in your regions. The plugin has no tables, routes or workflows, so there is nothing to migrate and no need to list it under `plugins`.

## Options

| Option         | Required | Description                                                                                                 |
| -------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `clientId`     | yes      | Client ID of a PayPal REST app ([Apps & Credentials](https://developer.paypal.com/dashboard/applications)). |
| `clientSecret` | yes      | Secret of that app.                                                                                         |
| `environment`  | no       | `"production"` uses live PayPal; anything else the PayPal sandbox.                                          |
| `locale`       | no       | Language of PayPal's window, as a BCP 47 tag (`"es-ES"`). Default: the shopper's.                           |
| `brandName`    | no       | Business name shown in PayPal's window. Default: the PayPal account's.                                      |

## How it works

1. **Create the session.** When the storefront creates a PayPal payment session, the provider creates a PayPal order (intent `CAPTURE`, `custom_id` = session id, no shipping: Medusa's checkout collects the address) and stores it in the session's `data`:

   ```json
   {
     "session_id": "payses_...",
     "order_id": "5O190127TN364715T",
     "amount": { "currencyCode": "EUR", "value": "56.27" }
   }
   ```

   A PayPal order's amount is fixed once approved, so every amount change (`updatePayment`) creates a new order.

2. **Approve.** The storefront's PayPal button opens PayPal's window with `order_id`. The shopper approves the payment; nothing is charged yet.
3. **Complete the cart.** On approval, the storefront completes the cart. Authorizing the session captures the PayPal order, keyed by the session id, so a retry replays the same capture instead of charging twice.

The provider authorizes a session only when the capture is `COMPLETED`, for this session (`custom_id`) and for the session's amount and currency. A paid capture for another amount (the cart changed in another tab) is an error and is logged: refund it from PayPal. A `PENDING` capture (held by PayPal for review) is an error too.

Refunds from the Medusa admin refund the capture in PayPal, fully or partly. Medusa also refunds through the provider when completing the cart fails after the capture.

The provider does not use webhooks: the order is only charged when Medusa captures it, so Medusa always knows the result.

## Storefront

With the [Next.js starter](https://github.com/medusajs/nextjs-starter-medusa) and [`@paypal/react-paypal-js`](https://www.npmjs.com/package/@paypal/react-paypal-js), the checkout creates the session and hands its `order_id` to PayPal's button:

```ts
// src/lib/data/paypal.ts ("use server")
export async function getPaypalOrderId(cart: HttpTypes.StoreCart) {
  const { payment_collection } = await sdk.store.payment.initiatePaymentSession(
    cart,
    { provider_id: "pp_paypal_paypal" },
    {},
    await getAuthHeaders(),
  );

  const session = payment_collection.payment_sessions?.find(
    (s) => s.provider_id === "pp_paypal_paypal",
  );

  return session!.data.order_id as string;
}
```

```tsx
// the payment button (client component)
import {
  PayPalOneTimePaymentButton,
  PayPalProvider,
} from "@paypal/react-paypal-js/sdk-v6";

<PayPalProvider
  clientId={process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID!}
  environment="sandbox" // or "production"
  components={["paypal-payments"]}
  pageType="checkout"
>
  <PayPalOneTimePaymentButton
    createOrder={async () => ({ orderId: await getPaypalOrderId(cart) })}
    // Completing the cart captures the PayPal order.
    onApprove={() => placeOrder()}
    onError={() => setError("PayPal payment failed")}
  />
</PayPalProvider>;
```

The storefront uses the same REST app's client ID (it is public); the secret stays in the backend.

To charge a surcharge for PayPal, use [`@topo-js/medusa-plugin-payment-surcharge`](https://www.npmjs.com/package/@topo-js/medusa-plugin-payment-surcharge): create the session after the surcharge is on the cart, so the PayPal order includes it.

## Testing payments

With `environment` other than `"production"`, use the REST app's sandbox credentials and pay with a [sandbox buyer account](https://developer.paypal.com/tools/sandbox/accounts/).

## Development

```bash
npm install
npm run build                       # medusa plugin:build, into .medusa/server
npm run lint
npm run typecheck
npm run test:unit                   # the provider, with the PayPal API stubbed
npm run test:integration:http       # CI; locally needs a Postgres and a build: the provider is registered
```

The HTTP integration tests boot a bare Medusa app (`integration-tests/app/medusa-config.ts`) that loads the provider from the build, so run `npm run build` first. They don't call PayPal. They need a Postgres, so they run in CI (the Tests workflow, with a Postgres service) on every push and pull request; locally, run lint, typecheck and the unit tests. To run them locally anyway, point `DB_HOST`, `DB_PORT`, `DB_USERNAME` and `DB_PASSWORD` at a Postgres; each run creates and drops its own database.

To try it in a Medusa app while developing, run `npx medusa plugin:publish` here and `npx medusa plugin:add @topo-js/medusa-plugin-paypal` in the app, then `npm run dev` here to rebuild on change.

## Release

```bash
npm version minor        # or patch / major
git push --follow-tags   # the Release workflow publishes the tag to npm
```

The workflow publishes with npm [Trusted Publishing](https://docs.npmjs.com/trusted-publishers), no token: the package's settings on npmjs.com trust this repository and `release.yml`. The first version is published by hand (`npm publish --access public`).

## License

MIT
