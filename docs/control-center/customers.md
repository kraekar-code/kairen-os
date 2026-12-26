# Customers

Kairen shows who uses each of the owner's applications, whether or not the
application sells anything yet: one **Customers** tab per project and one
**Customers** page across them (main navigation). Kairen keeps no copy: each
page reads the applications at load time.

## How it works

Every application exposes one read-only route, the same for all of them
(contract v1):

```text
GET <application URL>/api/kairen/customers
Authorization: Bearer <token>
```

- The application reads the token from its own `KAIREN_CUSTOMERS_TOKEN`
  environment variable (any long random string). Without it the route answers
  404; with a wrong or missing bearer, 401.
- Kairen holds the same token in `KAIREN_CUSTOMERS_TOKENS` under a connection
  name ([configuration](configuration.md#customers)), and each project holds
  its application's URL and the name of its connection (project settings,
  **Customers** card). The token never reaches the store, a page or a log.
- Each call has an 8 s timeout. One application that fails or is slow shows
  an error on its own card; the others are unaffected.

## The answer (contract v1)

```jsonc
{
  "contract": 1,
  "app": "storefront",
  "generatedAt": "2026-10-18T21:00:00.000Z",
  "commercial": true,          // false while the application sells nothing
  "currency": "usd",           // null when not commercial
  "usageLabel": "Vidéos créées",
  "creditUnit": "vidéos",
  "customers": [
    {
      "id": "8fe626bf-…",      // the application's own account id
      "email": "ana@studio.com",
      "name": "Ana Lima",
      "account": "Studio Lima",
      "signedUpAt": "…", "lastSignInAt": "…", "lastActiveAt": "…",
      "members": 3,
      "plan": "Pro",
      "status": "active",      // free | trial | active | complimentary | past_due | canceled
      "periodEnd": "…",
      "cancelAtPeriodEnd": false,
      "paymentFailed": false,
      "totalPaidCents": 14900,
      "credits": { "left": 16, "used": 4, "included": 15 },   // or null
      "usage": { "total": 12, "lastAt": "…" },                // or null
      "aiCost": { "usd": 3.75, "tokens": 1250000, "days": 30 }, // optional
      "alerts": [{ "severity": "warning", "message": "Essai terminé dans 2 j" }]
    }
  ]
}
```

Kairen validates the answer (`src/lib/control-plane/customers/client.ts`):
another contract number, no `app` or no `customers` list is an error; a
customer without an `id` is skipped; a malformed optional field reads as
null; unknown fields are ignored, so an application can add some before
Kairen reads them. `credits.left` of 1,000,000 or more shows as *Unlimited*.
`aiCost` is optional: what the account's AI calls cost the application, in
USD, over the last `days` days (Storefront sends it). Without a non-negative `usd`
it reads as null; `days` that is not a whole positive number reads as unknown.
Alerts are the application's own (it knows its rules) and are shown as they
come, most severe first.

## What the pages show

- **Project → Customers** (`/projects/<slug>/customers`): customers, active
  in the last 30 days, and for an application that sells, paying customers,
  trials and paid to date; *Needs attention* (every customer with an alert);
  every customer in a table that sorts and searches. An application that does
  not sell yet hides the plan, credit and payment figures and columns and
  keeps accounts and activity. An application that sends `aiCost` also gets
  an *AI cost* figure (with its period) and an *AI cost* column; one that
  does not keeps neither. Without a connection, the tab says what to set
  up and links to the settings.
- **Customers** (`/customers`): one card per active project, connected or
  not (*Not connected* links to its settings; *Error* says what failed), the
  totals across applications (distinct people by email, paid to date per
  currency), *Needs attention* and one table of every connected
  application's customers with an *Application* column and filter. A person
  on several applications has one row per application, each naming the
  others ("Also on Backoffice"). The AI cost shows on the card of each
  application that reports it, and as a total across them.

## Setting up an application

1. In the application, add the route above and
   set `KAIREN_CUSTOMERS_TOKEN` on its production deployment.
2. On Kairen's deployment, add the same token to `KAIREN_CUSTOMERS_TOKENS`
   under a name, e.g. `{"storefront":"…","backoffice":"…"}`.
3. In the project's settings, **Customers** card: the application's URL
   (`https://storefront.example`) and the connection, **Save**, then **Test
   connection**, which says which application answers and with how many
   customers.
