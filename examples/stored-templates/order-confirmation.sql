-- Example admin-managed stored template: order confirmation (HTML).
-- Uses conditionals, case/when, capture, loops with for-else, nested objects,
-- assign with arithmetic, and forloop helpers.
--
-- Under strictVariables every referenced key must exist in templateData:
-- send null, false, or an empty array for optional values.
--
-- Load locally (no remote change):
--   wrangler d1 execute fmail-staging --local --env staging --file examples/stored-templates/order-confirmation.sql
-- Re-running the file updates the existing row.
INSERT INTO stored_templates (template_id, content, content_type, created_at, updated_at)
VALUES (
  'order-confirmation',
  '<h1>Thanks {{ customer.firstName }}, order {{ order.id }} is {{ order.status }}</h1>
{% if customer.vip %}<p>Welcome back. Your tier is {{ customer.loyaltyTier | default: "standard" }}.</p>{% endif %}
{% case order.status %}{% when "shipped" %}<p>Your order has left our warehouse.</p>{% when "delivered" %}<p>Your order was delivered.</p>{% else %}<p>We are preparing your order.</p>{% endcase %}
{% capture heading %}Items in order {{ order.id }}{% endcapture %}
<h2>{{ heading }}</h2>
<table>
<tr><th>Item</th><th>Qty</th><th>Line total</th></tr>
{% assign subtotal = 0 %}
{% for item in items %}
{% assign line = item.unitPrice | times: item.quantity %}
{% assign subtotal = subtotal | plus: line %}
<tr>
<td>{{ item.name }}{% if item.gift %} (gift){% endif %}{% for opt in item.options %} {{ opt.name }}: {{ opt.value }}{% endfor %}</td>
<td>{{ item.quantity }}</td>
<td>{{ line | round: 2 }}</td>
</tr>
{% endfor %}
</table>
{% if discount %}<p>Discount {{ discount.code }}: -{{ discount.amount | round: 2 }}</p>{% assign total = subtotal | minus: discount.amount %}{% else %}{% assign total = subtotal %}{% endif %}
<p>Total: {{ total | round: 2 }} {{ order.currency }}</p>
{% if order.trackingUrl %}<p><a href="{{ order.trackingUrl }}">Track your order</a></p>{% endif %}
<h3>Delivery notes</h3>
<ul>
{% for note in notes %}<li>{{ note }}{% unless forloop.last %},{% endunless %}</li>{% else %}<li>None</li>{% endfor %}
</ul>
{% if giftMessage %}<blockquote>{{ giftMessage }}</blockquote>{% endif %}',
  'text/html',
  '2026-12-13T00:00:00.000Z',
  '2026-12-13T00:00:00.000Z'
)
ON CONFLICT (template_id) DO UPDATE SET
  content = excluded.content,
  content_type = excluded.content_type,
  updated_at = excluded.updated_at;
