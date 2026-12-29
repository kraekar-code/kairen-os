# Kairen authentication

Kairen uses Auth.js / NextAuth with Google OAuth. A Kairen that hosts [people who each have their own account](hosting-for-others.md) signs them in with GitHub instead, and nothing about Google below applies to it. Every page except `/login` requires an authenticated, allowed Google account: the control center (dashboard and projects) and the mobile app (`/m`).

## Environment variables

Configure these values locally and in Vercel. Never commit them.

```text
AUTH_GOOGLE_ID=<Google OAuth client id>
AUTH_GOOGLE_SECRET=<Google OAuth client secret>
AUTH_SECRET=<long random secret>
KAIREN_ALLOWED_EMAILS=first@example.com,second@example.com
```

`KAIREN_ALLOWED_EMAILS` is required and fails closed when empty. Email matching is normalized and case-insensitive.

On Vercel, Kairen finds its own address. Elsewhere, set `AUTH_URL` (or its former name `NEXTAUTH_URL`) to it.

Generate a strong Auth.js secret with a cryptographically secure secret generator (Auth.js also provides `npx auth secret` when the package is installed).

## Google Cloud OAuth client

Create a Google OAuth 2.0 Web application client and configure the callback URI exactly.

Local development:

```text
http://localhost:3000/api/auth/callback/google
```

Production, with your own domain (add a former one too while sign-ins there still need to work):

```text
https://kairen.example.com/api/auth/callback/google
```

Google requires exact redirect URIs. For a Vercel preview deployment, either use a stable preview/custom domain or add that preview deployment's exact `/api/auth/callback/google` URL to the Google OAuth client before testing sign-in.

## Routing

```text
/                         protected control-center dashboard
/projects/*               protected projects, missions, merge queue, releases
/login                    sign-in page
/api/auth/*               Auth.js endpoints
/m, /m/*                  protected mobile app (Kairen Pocket)
```

Unauthenticated page requests are redirected to `/login` with a sanitized `callbackUrl` (the dashboard, a `/projects` page or a `/m` page — nothing else). Unauthenticated API requests return JSON `401`. Control-center mutations are Server Actions; each one re-checks the session and the project's owner.

## Ownership

Project ownership is derived server-side from the Google account's provider identifier stored in the Auth.js JWT session (`google_<providerAccountId>`), or from the GitHub account's number (`github_<id>`) where people sign in with GitHub. Browser request bodies and query parameters are never trusted for owner identity.

## Sign-out

The control center's sidebar shows the current user and a `Sign out` action. Signing out clears the Auth.js session and returns to the login page.

## Security notes

- OAuth state/nonce/PKCE and CSRF protections are handled by Auth.js, not custom code.
- Auth.js is pinned to `next-auth@5.0.0-beta.32`, the security-fixed v5 release used with Next.js 16.
- Protected checks require a concrete `session.user.id` and an email that is still present in `KAIREN_ALLOWED_EMAILS`; with GitHub sign-in, a username of `KAIREN_HOSTS` or an invitation that is still there, for that same GitHub account. Configuration errors fail closed.
- `callbackUrl` is restricted to in-app paths (`/`, `/projects/…`, `/m/…`), preventing open redirects.
- Provider secrets and Auth.js session tokens are never written to stored records.
