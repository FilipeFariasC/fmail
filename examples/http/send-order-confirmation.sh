#!/usr/bin/env bash
# Sends the order-confirmation stored template over HTTP multipart.
#
# Required:
#   FROM  verified sender in ALLOWED_SENDERS for the target environment
#   TO    recipient address (a real mailbox you control for a live send)
# Optional:
#   BASE_URL     default http://127.0.0.1:8787 (local dev-staging)
#   TEMPLATE_ID  default order-confirmation
#   DATA_FILE    default examples/stored-templates/order-confirmation.data.json
#
# The Access header is not sent: local dev-staging uses the explicit local
# bypass. Against a deployed environment with HTTP enabled, add
#   -H "Cf-Access-Jwt-Assertion: $(cloudflared access token --app <url>)"
set -eu

: "${FROM:?set FROM to a verified sender}"
: "${TO:?set TO to the recipient address}"
BASE_URL="${BASE_URL:-http://127.0.0.1:8787}"
TEMPLATE_ID="${TEMPLATE_ID:-order-confirmation}"
DATA_FILE="${DATA_FILE:-examples/stored-templates/order-confirmation.data.json}"

if [ ! -f "$DATA_FILE" ]; then
  echo "Data file not found: $DATA_FILE" >&2
  exit 1
fi

# 16-128 printable ASCII characters; 32 hex characters is well inside that.
IDEMPOTENCY_KEY="$(openssl rand -hex 16)"

# templateData=<file sends the file contents as a text part, not an upload.
curl -sS -i -X POST "$BASE_URL/send" \
  -F "idempotencyKey=$IDEMPOTENCY_KEY" \
  -F "from=$FROM" \
  -F "to=$TO" \
  -F "subject=Your order is on its way" \
  -F "templateId=$TEMPLATE_ID" \
  -F "templateData=<$DATA_FILE" \
  -F "contentType=text/html"
echo
