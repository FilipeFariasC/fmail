# FMail reference schema (contract version 1.3.0).
#
# This is a RECOMMENDED, non-normative reference for the send contract shared
# by FMail's Service Binding RPC and optional HTTP interface. Cloudflare
# Workers RPC uses Cap'n Proto as its wire protocol but does not consume this
# file: it derives the interface from TypeScript and the WorkerEntrypoint.
# The TypeScript definitions in docs/rpc-contract.md and src/ remain
# authoritative; this schema exists for documentation and interoperability.
#
# It covers the request input, the result, error codes, the HTTP problem body,
# and the server-set request source metadata used in D1 records. It does not
# express runtime constraints (lengths, patterns, byte limits, allowlists):
# validation lives in src/domain/validation.ts and src/config.ts.
#
# Field numbers are permanent. Add new members with the next number; never
# renumber or change a type. See https://capnproto.org/language.html.
#
# Optional validation (requires the capnp compiler):
#   capnp compile -o- schema/fmail.capnp

@0xe7c4a91b3f5d2068;  # Generate real IDs with `capnp id`.

# Mirrors the contract version in docs/api-contract.md and
# docs/rpc-contract.md. Constants do not affect the wire format.
const contractVersion :Text = "1.3.0";

# Mirrors src/domain/types.ts ContentType.
enum ContentType {
  textPlain @0;   # "text/plain"
  textHtml @1;    # "text/html"
}

# Mirrors src/domain/types.ts Broker.
enum Broker {
  awsSes @0;           # "aws-ses"
  cloudflareEmail @1;  # "cloudflare-email"
}

# Mirrors src/domain/types.ts SendStatus.
enum SendStatus {
  pending @0;  # In progress; an identical request is still running.
  sent @1;
  failed @2;
  unknown @3;  # Provider outcome unknown; reconcile manually.
  error @4;
}

# Mirrors src/domain/types.ts SourceKind.
enum SourceKind {
  internal @0;  # RPC through a Service Binding.
  http @1;      # HTTP entrypoint.
}

# Mirrors src/domain/types.ts FmailErrorCode (20 values).
enum ErrorCode {
  validationError @0;
  templateValidationError @1;
  templateNotFound @2;
  senderNotAllowed @3;
  recipientNotAllowed @4;
  recipientSyntax @5;
  mxLookupFailed @6;
  suppressionLookupError @7;
  suppressedRecipient @8;
  payloadTooLarge @9;
  unsupportedMediaType @10;
  quotaExhausted @11;
  providerRejected @12;
  providerUnavailable @13;
  idempotencyConflict @14;
  accessUnauthorized @15;  # HTTP only.
  notFound @16;           # HTTP only.
  methodNotAllowed @17;    # HTTP only.
  configurationError @18;
  internalError @19;
}

# Cap'n Proto has no nullable fields, so optional TypeScript values use these
# wrappers. An unset wrapper means undefined or null.

struct EmailAttachment {
  filename @0 :Text;     # 1-255 chars; no path, control, or unsafe header chars.
  contentType @1 :Text;  # MIME type, for example "application/pdf".
  content @2 :Data;      # Binary; bounded by MAX_MESSAGE_BYTES.
}

struct OptionalText {
  value @0 :Text;
}

struct OptionalAttachment {
  value @0 :EmailAttachment;
}

struct OptionalBroker {
  value @0 :Broker;
}

struct OptionalErrorCode {
  value @0 :ErrorCode;
}

# Arbitrary JSON-compatible template data for stored templates
# (TemplateData in src/domain/types.ts). Rejects non-finite numbers,
# non-plain objects, circular references, and forbidden prototype keys.
struct JsonValue {
  union {
    nullValue @0 :Void;
    booleanValue @1 :Bool;
    numberValue @2 :Float64;
    stringValue @3 :Text;
    arrayValue @4 :List(JsonValue);
    objectValue @5 :JsonObject;
  }
}

struct JsonObject {
  entries @0 :List(JsonEntry>;
}

struct JsonEntry {
  key @0 :Text;
  value @1 :JsonValue;
}

# Flat string data for inline templates.
struct FlatTemplateData {
  entries @0 :List(FlatEntry>;
}

struct FlatEntry {
  key @0 :Text;
  value @1 :Text;
}

# SendEmailRequest | TemplateSendEmailRequest | StoredTemplateSendEmailRequest
# in src/domain/types.ts.
struct SendEmailInput {
  idempotencyKey @0 :Text;  # 16-128 printable ASCII; opaque to FMail.
  from @1 :Text;            # Valid address matching ALLOWED_SENDERS.
  fromDisplayName @2 :OptionalText;  # Unset when omitted.
  to @3 :Text;              # Exactly one valid address in v1.
  subject @4 :Text;         # 1-255 chars; no CR/LF or control characters.
  contentType @5 :ContentType;
  attachment @6 :OptionalAttachment;  # Unset when omitted.

  # Exactly one body source. The union's default (lowest-numbered) member is
  # content, so always set the intended member explicitly.
  body :union {
    content @7 :Text;               # Direct body; non-empty.
    inlineTemplate @8 :InlineTemplate;
    storedTemplate @9 :StoredTemplate;
  }

  # "template" + "templateData" in the request contract.
  struct InlineTemplate {
    template @0 :Text;             # Literal {{key}} template.
    templateData @1 :FlatTemplateData;
  }

  # "templateId" + "templateData" in the request contract.
  struct StoredTemplate {
    templateId @0 :Text;           # [A-Za-z0-9][A-Za-z0-9_-]{0,63}.
    templateData @1 :JsonObject;
  }
}

# Mirrors SendEmailResult in src/domain/types.ts.
struct SendEmailResult {
  sendId @0 :OptionalText;         # Null when validation failed early.
  status @1 :SendStatus;
  broker @2 :OptionalBroker;       # Null unless a provider was used.
  providerMessageId @3 :OptionalText;
  errorCode @4 :OptionalErrorCode;
  requestId @5 :Text;              # Per-call correlation ID; safe to log.
  duplicate @6 :Bool;
}

# RFC 9457 problem body returned by the HTTP interface
# (application/problem+json). type and instance are opaque URIs under
# https://fmail.example; code and requestId are FMail extensions.
struct Problem {
  type @0 :Text;
  title @1 :Text;
  status @2 :UInt16;  # 100-599; equals the HTTP response status.
  detail @3 :Text;    # Safe message; never echoes request content.
  instance @4 :Text;
  code @5 :ErrorCode;
  requestId @6 :Text;
}

# Server-set metadata for a request, stored in D1 records. Callers cannot
# supply it: RPC always uses internal with no identity, HTTP derives the
# identity from the Access JWT.
struct RequestSource {
  kind @0 :SourceKind;
  identityHmac @1 :OptionalText;  # Unset for RPC.
}

# Conceptual mapping to the Worker method. Workers RPC does not generate from
# this file; see docs/rpc-contract.md.
interface Fmail {
  sendEmail @0 (input :SendEmailInput) -> (result :SendEmailResult);
}
