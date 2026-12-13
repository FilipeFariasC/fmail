import { copyFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Wrangler infers the configuration format from the file extension, so the
// tracked `.example` file is copied to a parseable path before the plugin
// reads it. The copy stays in the project root so relative paths resolve.
const testWranglerConfig = ".wrangler.test.jsonc";
copyFileSync("wrangler.jsonc.example", testWranglerConfig);

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: {
        configPath: testWranglerConfig,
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
