# Authentication & Authorization

This document covers the identity model, session lifecycle, caching boundaries, and Role-Based Access Control (RBAC) for the HackKU platform. Read it before touching anything under `lib/auth/`, `proxy.ts`, or any Server Action that needs a permission check.

| Concern | Source of truth |
| :--- | :--- |
| Server configuration, `getAuthorizedSession` | [`lib/auth/auth.ts`](../lib/auth/auth.ts) |
| Client helpers (`useSession`, `authClient`) | [`lib/auth/auth-client.ts`](../lib/auth/auth-client.ts) |
| Permission statements and roles | [`lib/auth/permissions.ts`](../lib/auth/permissions.ts) |
| Optimistic redirects | [`proxy.ts`](../proxy.ts) |
| Tables | [`db/schema.ts`](../db/schema.ts) |

## Architecture Overview

HackKU uses [Better Auth](https://www.better-auth.com) as its authentication library. Identity centers on a single canonical `User` record tied to a unique email address.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant P as proxy.ts
    participant S as Server Component / Action
    participant A as Better Auth
    participant DB as Database

    B->>P: Request
    Note over P: Cookie *presence* check only.<br/>Optimistic redirect, never an authority.
    P->>S: Forward request
    S->>A: getAuthorizedSession({ skipCache }, { resource: [action] })
    A->>DB: getSession (cookie cache or DB)
    alt No session
        A-->>S: unauthorized() (401)
    else Admin without 2FA
        A-->>S: forbidden() (403)
    else Permissions requested
        A->>DB: userHasPermission(userId, ...)
        DB-->>A: Role lookup
        alt Role lacks permission
            A-->>S: forbidden() (403)
        else Allowed
            A-->>S: session
        end
    else No permissions requested
        A-->>S: session
    end
```

### Key Constraints

* **Canonical identity:** Email addresses are unique across all authentication methods.
* **Unified sign-in and sign-up:** There is one flow; unknown emails get an account automatically.
* **Passkeys are secondary:** A passkey can only be registered by an already-authenticated user.
* **Admin security:** Admins must have two-factor authentication (TOTP) enabled. Enforced in `getAuthorizedSession`; see [Two-Factor Authentication](#4-two-factor-authentication).

### Enabled Better Auth Features

| Feature | Configuration |
| :--- | :--- |
| Email OTP | Codes expire after **10 minutes**; delivered through Resend. |
| Social OAuth | Google, GitHub, Discord. |
| Generic OAuth | MyMLH (`providerId: "mymlh"`). |
| Passkeys | Relying party `hackku.org`. |
| Two-factor | TOTP, with `allowPasswordless: true`. |
| Admin plugin | Roles from `permissions.ts`; default role `hacker`. |
| Organization plugin | Used for hacker teams and mass-registration groups. |
| Custom session | Copies `role`, `isRegistered`, and `twoFactorEnabled` onto `session.session`. |

## Authentication Flows

### 1. Unified Sign-In / Sign-Up

If the email does not exist during an Email OTP or OAuth attempt, a new `User` is created automatically.

> [!NOTE]
> GitHub and Discord accounts without a public email get a synthetic address (`<id>@placeholder.github.com` or `<id>@placeholder.discord.com`). These pass the uniqueness constraint but cannot receive email.

### 2. Account Linking

A user may have several sign-in methods. Linking is restricted:

| Situation | Result |
| :--- | :--- |
| Signed in and linking another provider | Allowed. |
| Signed out, and the provider returns an email that already has a **linked** account | **Rejected** with "Please sign in with an account already linked to your profile." |
| Signed out, and the matching `User` has **no** linked accounts (an "orphaned" record) | Allowed; the new account is attached. |

`google`, `github`, `discord`, and `mymlh` are trusted providers for linking. The orphan exception is temporary and should be removed once every user has a linked account (see the comment in `lib/auth/auth.ts`).

### 3. Passkey Authentication

Unauthenticated users cannot create an account with a passkey alone. They must first authenticate with Email OTP or OAuth, then register the passkey from their account settings.

### 4. Two-Factor Authentication

* Any user may optionally register a TOTP authenticator.
* **Admin requirement:** Accounts with the `admin` role cannot perform operations guarded by `getAuthorizedSession` until `twoFactorEnabled` is `true`; otherwise `forbidden()` (403) is thrown.
* Always use `getAuthorizedSession` (rather than calling `auth.api.getSession` directly) on protected routes and Server Actions so this check is never bypassed.

### 5. Development Seed Login Bypass

Strictly in local development (`NODE_ENV === "development"`), submitting an email ending in `@seed.hackku.org` on `/signin` calls a dev-only Better Auth plugin endpoint (`POST /api/auth/dev-seed-login`, defined in [`lib/auth/dev-seed-login.ts`](../lib/auth/dev-seed-login.ts)) that:

* Verifies the `@seed.hackku.org` user already exists in the database (rejects with `404 Seed user not found.` if missing — it never auto-creates users or sends OTP emails).
* Creates a real Better Auth session and sets the session cookie directly, bypassing Email OTP and 2FA prompts.

The plugin is not registered outside `NODE_ENV === "development"`, and the handler also enforces `NODE_ENV === "development"` server-side.

## Session Management

### Session Lifecycle

| Property | Value | Meaning |
| :--- | :--- | :--- |
| Lifetime | 7 days | A session expires 7 days after it was last extended. |
| Refresh interval | 24 hours | If a request arrives and the session was last extended more than 24 hours ago, its expiry is pushed to **7 days from now**. It is extended at most once per 24 hours. |
| Source of truth | Database | The `session` table is authoritative for validity. |

In practice a user who visits at least once every 7 days stays signed in indefinitely. These values are configured explicitly via `session.expiresIn` and `session.updateAge` in `lib/auth/auth.ts`.

### Cookie Cache

`lib/auth/auth.ts` enables `session.cookieCache` with `strategy: "jwe"` and `maxAge: 300`, caching an **encrypted** session payload in a cookie for up to **5 minutes** to avoid a database read on every page load.

> [!IMPORTANT]
> **Security boundary: proxy and cache bypass**
>
> * `proxy.ts` is never an authority for access control. Every protected page, Server Action, and route handler must validate the session on the server.
> * The cookie cache **must** be bypassed (forcing a database lookup) for:
>   1. Any state-changing request (writes and deletes).
>   2. Any action performed by a `volunteer`.
>   3. Any action performed by an `admin`.

```ts
const session = await getAuthorizedSession(
  { skipCache: true }, // required for the cases above
  { checkins: ["perform"] },
);
```

`getAuthorizedSession` passes `disableCookieCache: options.skipCache ?? false` to `auth.api.getSession`, checks admin 2FA on the session, and then calls `auth.api.userHasPermission` by `userId` in the database (so permission checks are never stale). Setting `skipCache: true` ensures fields read *from the session object itself* (`role`, `isRegistered`, `twoFactorEnabled`) are also fresh from the database.

## Authorization Model (RBAC)

Access control is defined in `permissions.ts` by mapping **roles** to **resources** and **actions**, and is enforced with `getAuthorizedSession`.

### Resources and Supported Actions

| Resource | Supported Actions | Description |
| :--- | :--- | :--- |
| `mentor_tickets` | `create`, `manage`, `claim`, `view` | Support requests from hackers to mentors. |
| `organizer_tickets` | `create`, `manage`, `claim`, `view` | Operational requests from hackers to volunteers. |
| `travel_reimbursements` | `request`, `manage`, `invite`, `view`, `delete` | Travel stipend applications and approvals. |
| `room_reservations` | `create`, `manage`, `view`, `delete` | Booking requests for physical event spaces. |
| `themed_rooms` | `create`, `manage`, `view`, `delete` | Themed room assignments and management. |
| `projects` | `create`, `disqualify`, `view`, `delete` | Hackathon project submissions and moderation. |
| `teams` | `create`, `view`, `invite` | Team (organization) collaboration. |
| `quests` | `create`, `view`, `complete`, `force_complete` | Gamification tasks and completion tracking. |
| `info_pages` | `manage` | Public information pages. |
| `blog_posts` | `create`, `manage`, `delete` | Announcements and editorial content. |
| `checkins` | `perform`, `view`, `manage`, `delete` | Event check-in and QR scan operations. |
| `events` | `create`, `manage`, `delete` | Schedule and activity records. |
| `organizer_tasks` | `create`, `view`, `manage` | Internal task delegation for staff. |
| `judging` | `participate`, `manage`, `view` | Judging participation, administration, and monitoring. See [judging.md](./judging.md). |
| `user_data` | `view_resumes`, `view`, `manage` | PII access, including resumes. |
| `group_registrations` | `create`, `view`, `manage` | Bulk registration for schools and groups. |

The Better Auth admin plugin contributes its own `user` and `session` resources (user management, banning, impersonation), which only `admin` receives.

### Role Grants

Each role receives exactly the grants listed here, nothing implicit. Grants are written `resource:action`.

| Role | Purpose | Grants |
| :--- | :--- | :--- |
| `hacker` (default) | Standard participant | `mentor_tickets:create`, `organizer_tickets:create`, `travel_reimbursements:request`, `projects:create`, `teams:create`, `quests:view`, `quests:complete` |
| `visitor` | Visiting group student | `mentor_tickets:create`, `organizer_tickets:create`, `travel_reimbursements:request`, `quests:view`, `quests:complete` |
| `mentor` | Participant support | `mentor_tickets:claim`, `mentor_tickets:view`, `organizer_tickets:create` |
| `judge` | Evaluator | `judging:participate`, `organizer_tickets:create` |
| `bronze_sponsor` | Sponsor, bronze tier | `organizer_tickets:create` |
| `silver_sponsor` | Sponsor, silver tier | Bronze grants + `user_data:view_resumes` |
| `gold_sponsor` | Sponsor, gold tier | Same as silver (currently no gold-only grants) |
| `volunteer` | Event operations | `mentor_tickets:view`, `organizer_tickets:claim`, `organizer_tickets:view`, `projects:view`, `teams:view`, `teams:invite`, `quests:view`, `quests:force_complete`, `checkins:perform`, `checkins:view`, `organizer_tasks:view`, `judging:view`, `group_registrations:view` |
| `writer` | Content editor | Volunteer grants + `blog_posts:create`, `blog_posts:manage` |
| `admin` | Organizer | Admin-plugin statements + `mentor_tickets:{manage,claim,view}`, `organizer_tickets:{manage,claim,view}`, `travel_reimbursements:{manage,view}`, `projects:{disqualify,view,delete}`, `teams:{view,invite}`, `quests:{create,view,force_complete}`, `blog_posts:{create,manage,delete}`, `checkins:*`, `events:*`, `organizer_tasks:*`, `judging:*`, `user_data:*`, `group_registrations:*` |

> [!WARNING]
> `admin` is **not** a superuser in this matrix. For example, it has no `info_pages`, `themed_rooms`, or `room_reservations` grants, and it cannot `projects:create` or `travel_reimbursements:invite`.

## Enforcing Access in Code

Every protected Server Component, Server Action, and route handler should authorize through `getAuthorizedSession` from [`lib/auth/auth.ts`](../lib/auth/auth.ts) rather than calling `auth.api.getSession` manually:

1. Call `await getAuthorizedSession({ skipCache }, resources?)` (with `skipCache: true` for state-changing, volunteer, and admin paths).
2. Validate input (e.g. with Zod), then read or write.

```ts
import { getAuthorizedSession } from "@/lib/auth/auth";

// Authentication + RBAC permission check (with cache bypass for writes/staff)
const session = await getAuthorizedSession(
  { skipCache: true },
  { checkins: ["perform"] },
);

// Authentication + admin 2FA check only (no specific RBAC resource required)
const authedSession = await getAuthorizedSession({ skipCache: false });
```

`getAuthorizedSession` behaves as follows:

| Condition | Behavior |
| :--- | :--- |
| No session | Calls `unauthorized()` (401, never returns). |
| `session.session.role === "admin"` and `!session.session.twoFactorEnabled` | Calls `forbidden()` (403, never returns). |
| `resources` omitted or empty | Returns `session`. |
| Role lacks any requested action | Calls `forbidden()` (403, never returns). |
| Allowed | Returns `session`. |

Because the denial cases throw Next.js framework control-flow errors, **never wrap `getAuthorizedSession` in a `try`/`catch` that swallows errors**.

When you need a non-throwing authorization check (for example, conditionally rendering an admin link or optional UI in a Server Component), use `getAuthorizedAdminSessionNoThrow({ skipCache }, resources)`: it delegates to `getAuthorizedSession` and returns `null` instead of throwing on unauthenticated or unauthorized users.

### The Proxy

`proxy.ts` (Next.js 16's replacement for middleware) only checks that a session cookie *exists*:

* Unauthenticated requests to `/register`, `/profile`, `/judging` (`/judging/:path*`), or `/admin` (`/admin/:path*`) are redirected to `/signin`.
* Signed-in users visiting `/signin` are not redirected.

## Data Schema Reference

### Core Identity

#### `user`

Central identity model.

| Field | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` | Primary key. |
| `name` | `string` | Display name. |
| `email` | `string` | Unique email address. |
| `emailVerified` | `boolean` | Email verification status (default `false`). |
| `image` | `string?` | Avatar URL. |
| `role` | `string` | Primary system role (default `hacker`). Not nullable. |
| `twoFactorEnabled` | `boolean?` | Whether 2FA is active (default `false`). |
| `banned` / `banReason` / `banExpires` | `boolean?` / `string?` / `timestamp?` | Ban tracking. |
| `isRegistered` | `boolean` | Whether event registration is complete. |
| `prefillData` | `json?` | Registration form pre-fill, populated from OAuth profiles. |
| `totpSecret` / `totpBackupCodes` | `string?` / `string[]` | **Unused.** Better Auth stores TOTP secrets and backup codes in the `twoFactor` table. |
| `createdAt` / `updatedAt` | `timestamp` | Audit timestamps. |

#### `account`

One row per linked sign-in provider.

| Field | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` | Primary key. |
| `userId` | `string` | Foreign key to `user`. |
| `providerId` | `string` | Provider name, e.g. `google`, `github`, `discord`, `mymlh`. |
| `accountId` | `string` | The provider's identifier for the user. |
| `accessToken` / `refreshToken` | `string?` | OAuth tokens. |
| `accessTokenExpiresAt` / `refreshTokenExpiresAt` | `timestamp?` | Token expiry. |
| `scope` / `idToken` | `string?` | OAuth metadata. |
| `password` | `string?` | Unused; the platform has no password login. |

> [!NOTE]
> A user created through Email OTP will have an `account` row, and WILL NOT be orphaned.

#### Library-managed tables

`session`, `verification`, `twoFactor`, and `passkey` are written and read only by Better Auth. Application code should use the Better Auth API rather than querying them directly.

### Teams (Organizations)

Organizations represent hacker teams, mass-registration groups, and similar collections.

| Table | Purpose |
| :--- | :--- |
| `organization` | Group with a unique `slug`, optional `logo`, and `creatorId`. A hackathon `project` links to it through `project.teamId`. |
| `member` | Joins a `user` to an `organization` with an organization-level `role` (default `member`). |
| `invitation` | Pending invites by `email`, with `status` (default `pending`; Better Auth also writes `accepted`, `rejected`, `canceled`) and `expiresAt`. |