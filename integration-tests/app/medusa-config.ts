import { defineConfig } from "@medusajs/framework/utils";

// A bare Medusa app that loads this plugin from its build in .medusa/server.
// medusaIntegrationTestRunner overrides the database settings.
module.exports = defineConfig({
  projectConfig: {
    http: {
      storeCors: "http://localhost:8000",
      adminCors: "http://localhost:9000",
      authCors: "http://localhost:8000,http://localhost:9000",
      jwtSecret: "test-jwt-secret",
      cookieSecret: "test-cookie-secret",
    },
  },
  admin: { disable: true },
  plugins: [{ resolve: "@topo-js/medusa-plugin-paypal", options: {} }],
  modules: [
    {
      resolve: "@medusajs/medusa/payment",
      options: {
        providers: [
          {
            resolve: "@topo-js/medusa-plugin-paypal/providers/paypal",
            id: "paypal",
            // Never called: the specs don't reach PayPal.
            options: {
              clientId: "test-client-id",
              clientSecret: "test-secret",
            },
          },
        ],
      },
    },
  ],
});
