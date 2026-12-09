import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { AccessConfig } from "../config";
import { AccessError } from "../domain/errors";

export interface AccessVerifier {
  verify(request: Request): Promise<string>;
}

// Only reachable when ENVIRONMENT=local and LOCAL_HTTP_AUTH_BYPASS=true.
// It gives local HTTP requests a stable identity without pretending to validate a JWT.
export class LocalAccessVerifier implements AccessVerifier {
  verify(): Promise<string> {
    return Promise.resolve("local-development");
  }
}

export class CloudflareAccessVerifier implements AccessVerifier {
  private readonly jwks: JWTVerifyGetKey;

  constructor(
    private readonly config: AccessConfig,
    jwks?: JWTVerifyGetKey,
  ) {
    this.jwks = jwks ?? createRemoteJWKSet(new URL(`${config.issuer}/cdn-cgi/access/certs`));
  }

  async verify(request: Request): Promise<string> {
    const token = request.headers.get("Cf-Access-Jwt-Assertion");
    if (!token) {
      throw new AccessError("Missing Cloudflare Access JWT.");
    }

    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.config.issuer,
        audience: this.config.audience,
        clockTolerance: 60,
      });

      const subject = accessSubject(payload);
      if (subject === null) {
        throw new AccessError("Access token has no subject.");
      }

      return subject;
    } catch {
      throw new AccessError();
    }
  }
}

function accessSubject(payload: { sub?: unknown; common_name?: unknown }): string | null {
  if (typeof payload.sub === "string" && payload.sub.length > 0) {
    return payload.sub;
  }
  if (typeof payload.common_name === "string" && payload.common_name.length > 0) {
    return payload.common_name;
  }
  return null;
}
