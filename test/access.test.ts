import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { describe, expect, it } from "vitest";
import { AccessError } from "../src/domain/errors";
import { CloudflareAccessVerifier } from "../src/http/access";

const issuer = "https://test.cloudflareaccess.com";
const audience = "test-audience";

async function token(): Promise<{ token: string; jwks: ReturnType<typeof createLocalJWKSet> }> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "test-key";
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const signed = await new SignJWT({ sub: "user-1" })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);

  return { token: signed, jwks };
}

describe("CloudflareAccessVerifier", () => {
  it("returns the validated subject", async () => {
    const { token: jwt, jwks } = await token();
    const verifier = new CloudflareAccessVerifier({ issuer, audience }, jwks);
    const request = new Request("https://example.com/send", {
      headers: { "cf-access-jwt-assertion": jwt },
    });

    await expect(verifier.verify(request)).resolves.toBe("user-1");
  });

  it("rejects a missing token", async () => {
    const { jwks } = await token();
    const verifier = new CloudflareAccessVerifier({ issuer, audience }, jwks);

    await expect(verifier.verify(new Request("https://example.com/send"))).rejects.toBeInstanceOf(
      AccessError,
    );
  });

  it("rejects a token for another audience", async () => {
    const { token: jwt, jwks } = await token();
    const verifier = new CloudflareAccessVerifier({ issuer, audience: "other-audience" }, jwks);
    const request = new Request("https://example.com/send", {
      headers: { "cf-access-jwt-assertion": jwt },
    });

    await expect(verifier.verify(request)).rejects.toBeInstanceOf(AccessError);
  });
});
