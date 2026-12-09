import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
      miniflare: {
        bindings: {
          // Pinned so an untracked local .env cannot change the test profile.
          ENVIRONMENT: "local",
          HTTP_API_ENABLED: "false",
          LOCAL_HTTP_AUTH_BYPASS: "false",
          ADDRESS_HASH_KEY: "test-only-address-hash-key-change-me-123456",
          AWS_ACCESS_KEY_ID: "test-access-key",
          AWS_SECRET_ACCESS_KEY: "test-secret-key",
          AWS_SES_REGION: "us-east-1",
          ALLOWED_SENDERS: "sender@example.com",
          CLOUDFLARE_ACCESS_AUDIENCE: "test-audience",
          CLOUDFLARE_ACCESS_ISSUER: "https://test.cloudflareaccess.com",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
  },
});
