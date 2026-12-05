export const SAMPLE_ERROR_LOGS = `2026-12-05T14:21:03Z ERROR [payments-api] status=502 req=req_91f2a latency_ms=1842 Upstream Stripe gateway timed out on /v1/charges
    at StripeClient.charge (/srv/payments/stripe.ts:142:11)
    at CheckoutHandler.submit (/srv/payments/handler.ts:88:23)
2026-12-05T14:21:09Z ERROR [payments-api] status=502 req=req_91f4c latency_ms=1905 Upstream Stripe gateway timed out on /v1/charges
    at StripeClient.charge (/srv/payments/stripe.ts:142:11)
2026-12-05T14:21:14Z CRITICAL [checkout-worker] status=500 req=req_91f7e latency_ms=412 Database connection pool exhausted (active=50/50, waiting=19)
    at PgPool.acquire (/srv/worker/db.ts:67:17)
    at OrderProcessor.finalize (/srv/worker/orders.ts:210:9)
2026-12-05T14:21:18Z WARN [auth-gateway] status=429 req=req_91f91 latency_ms=14 Rate limit exceeded for tenant=acme_corp endpoint=/oauth/token
2026-12-05T14:21:24Z WARN [auth-gateway] status=401 req=req_91fa0 latency_ms=9 Expired JWT signature rejected for client_id=cli_desktop_v2
2026-12-05T14:21:31Z ERROR [payments-api] status=502 req=req_91fc8 latency_ms=2011 Upstream Stripe gateway timed out on /v1/charges
2026-12-05T14:21:44Z ERROR [notifications-svc] status=503 req=req_91fe2 latency_ms=980 Push relay unavailable (APNs circuit breaker OPEN)
    at ApnsDispatcher.send (/srv/notify/apns.ts:95:15)
2026-12-05T14:21:52Z WARN [checkout-worker] status=409 req=req_92004 latency_ms=63 Idempotency key collision for order_id=ord_77412`;

export const SAMPLE_WEBHOOK_JSON = JSON.stringify(
  [
    {
      id: "evt_3Q9xLm2eZvKYlo2C01a",
      type: "invoice.payment_failed",
      created: "2026-12-05T14:15:00Z",
      livemode: true,
      data: {
        object: {
          id: "in_1Q9xLl2eZvKYlo2C",
          status: "open",
          currency: "usd",
          amount_due: 4900,
          attempt_count: 2,
          customer: {
            id: "cus_R91kP01",
            email: "billing@northstar.dev",
            name: "Northstar Labs",
            tier: "teams_pro",
          },
          lines: [
            {
              price_id: "price_pro_monthly",
              description: "Raycast Teams Pro (5 seats)",
              amount: 4900,
            },
          ],
          failure: {
            code: "insufficient_funds",
            decline_code: "insufficient_funds",
            retryable: true,
          },
        },
      },
      metadata: {
        region: "eu-central-1",
        source: "stripe-webhook-relay",
      },
    },
    {
      id: "evt_3Q9xPn2eZvKYlo2C02b",
      type: "invoice.paid",
      created: "2026-12-05T14:18:22Z",
      livemode: true,
      data: {
        object: {
          id: "in_1Q9xPm2eZvKYlo2C",
          status: "paid",
          currency: "usd",
          amount_due: 15000,
          attempt_count: 1,
          customer: {
            id: "cus_R91kQ88",
            email: "ops@vanguard.io",
            name: "Vanguard Systems",
            tier: "enterprise",
          },
          lines: [
            {
              price_id: "price_enterprise_seat",
              description: "Raycast Enterprise (10 seats)",
              amount: 12000,
            },
            {
              price_id: "price_ai_pack",
              description: "AI Credits Top-Up",
              amount: 3000,
            },
          ],
          failure: {
            code: null,
            decline_code: null,
            retryable: false,
          },
        },
      },
      metadata: {
        region: "us-east-1",
        source: "stripe-webhook-relay",
      },
    },
  ],
  null,
  2,
);
