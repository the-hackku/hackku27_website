# Registration System

This document covers the HackKU registration platform: individual multi-role registration (`RegistrationInfo`), school/cohort group registrations (`participating` and `visiting`), approval & blocklist workflows, concurrency locking, Better Auth organization hooks, Turnstile bot protection, and the PDF resume upload & optimization pipeline.

| Concern | Source of truth |
| :--- | :--- |
| Individual registration actions (`registerUser`, `updateRegistration`, `deleteRegistration`) | [`app/actions/register.ts`](../app/actions/register.ts) |
| Group registration actions (join, members, manage, action helpers) | [`app/actions/groupRegistration/`](../app/actions/groupRegistration/) (`join.ts`, `members.ts`, `manage.ts`, `actionHelpers.ts`) |
| Shared domain logic (locks, queries, validation, prefilled questions, visitor cleanup, permissions) | [`lib/registration/`](../lib/registration/) (`locks.ts`, `groupQueries.ts`, `groupValidation.ts`, `prefilledQuestions.ts`, `visitorCleanup.ts`, `groupPermissions.ts`) |
| Zod schemas & types | [`types/schemas/participantForm.ts`](../types/schemas/participantForm.ts), [`types/schemas/groupRegistrationOrg.ts`](../types/schemas/groupRegistrationOrg.ts) |
| Client-side constants & cookies | [`types/client-constants.ts`](../types/client-constants.ts), [`lib/clientCookies.ts`](../lib/clientCookies.ts) |
| Registration & group routes | [`app/register/`](../app/register/), [`app/group-registrations/`](../app/group-registrations/), [`app/admin/group-registrations/`](../app/admin/group-registrations/) |
| Forms & group UI components | [`components/forms/`](../components/forms/), [`components/group-registration/`](../components/group-registration/), [`components/pages/register.tsx`](../components/pages/register.tsx) |
| Resume upload API & PDF optimizer | [`app/api/upload/route.ts`](../app/api/upload/route.ts), [`lib/pdf/`](../lib/pdf/) (`pdfUtils.ts`, `pdfOptimizer.worker.ts`, `libpdfOptimize.ts`) |
| Better Auth organization hooks | [`lib/auth/auth.ts`](../lib/auth/auth.ts); see [auth.md](./auth.md) |
| Database tables & enums | [`db/schema.ts`](../db/schema.ts); see [database.md](./database.md) |
| Legacy data migration script | [`scripts/migrate-participant-info.ts`](../scripts/migrate-participant-info.ts) |

---

## Architecture Overview

Registration logic is intentionally split into three layers so that server actions, Better Auth hooks, and React Server Components share a single source of truth without circular dependencies:

```mermaid
flowchart TD
    UI["Pages & Client Components<br/>app/register/*, components/forms/*,<br/>components/group-registration/*"]
    SA["Server Actions<br/>app/actions/register.ts<br/>app/actions/groupRegistration/*"]
    BA["Better Auth Hooks<br/>lib/auth/auth.ts"]
    LIB["Shared Domain Layer<br/>lib/registration/*"]
    DB["PostgreSQL / Drizzle ORM<br/>db/schema.ts"]

    UI --> SA
    UI --> LIB
    SA --> LIB
    BA --> LIB
    LIB --> DB
```

* **`lib/registration/*`** contains pure domain logic, database queries, advisory locks, eligibility validation, prefilled-question resolution, visitor cleanup, and RBAC permission helpers. It never imports from `lib/auth/auth.ts` or `app/actions/*`.
* **`app/actions/*`** handles Next.js Server Action entry points (`getAuthorizedSession`, Turnstile verification, `revalidatePath`, `forbidden()`).
* **`lib/auth/auth.ts`** reuses `lib/registration/*` inside Better Auth's `organizationHooks` so direct `/api/auth/organization/*` REST calls enforce the exact same business rules as Server Actions.

---

## Data Model & Validation Schemas

### `registrationInfo` Table

Replaced the legacy `participantInfo` table with a multi-role model supporting `"hacker"`, `"mentor"`, `"judge"`, and `"visitor"`. Each user may have **at most one** `registrationInfo` row (`uniqueIndex` on `userId`), enforcing mutual exclusivity across roles.

| Column | Type | Notes |
| :--- | :--- | :--- |
| `id` | `text` (CUID2) | Primary key. |
| `userId` | `text` (unique FK → `user.id`, cascade) | 1:1 with `user`. |
| `role` | `RegistrationRole` enum | `"hacker"`, `"mentor"`, `"judge"`, or `"visitor"`. |
| `firstName`, `lastName` | `text` (not null) | Shared across all roles. |
| `resumeUrl` | `text` (nullable) | Strict Vercel Blob public URL (or localhost in dev). |
| `tShirtSize` | `TShirtSize` enum (nullable) | `"S"`, `"M"`, `"L"`, `"XL"`, `"XXL"`, `"XXXL"`. `null` for `visitor`. |
| `dietaryRestrictions`, `specialAccommodations` | `text` (nullable) | Shared logistics fields. |
| `agreeHackKUCode`, `agreeMLHCode`, `photoWaiver` | `boolean` (not null) | Required legal waivers for all roles. |
| `roleInfo` | `jsonb` (not null) | Role-specific payload typed via Drizzle `.$type<RegistrationRoleInfo>()`. |
| `createdAt`, `updatedAt` | `timestamp(3)` | Audit timestamps. |

### Zod Schemas

Defined in [`types/schemas/participantForm.ts`](../types/schemas/participantForm.ts):

* **`baseRegistrationSchema`**: The 9 shared columns (`firstName`, `lastName`, `resumeUrl`, `tShirtSize`, `dietaryRestrictions`, `specialAccommodations`, `agreeHackKUCode`, `agreeMLHCode`, `photoWaiver`).
* **`resumeUrlSchema`**: Accepts only `https://<store-id>.public.blob.vercel-storage.com/<pathname>` (plus `http://localhost:<port>/...` or `http://127.0.0.1:<port>/...` strictly when `NODE_ENV === "development"`).
* **`hackerRoleInfoSchema`**: Participant-only fields (`phoneNumber` via `z.e164()`, `age` 14–100, `genderIdentity`, `race`, `hispanicOrLatino`, `countryOfResidence`, `currentSchool` trimmed min 3 chars, `otherSchool`, `levelOfStudy`, `major`, `minor`, `previousHackathons` integer $\ge 0$, chaperone fields, MLH/sponsor sharing flags) plus `.superRefine(...)` enforcing:
  * High School students require `chaperoneFirstName`, `chaperoneLastName`, `chaperoneEmail` (`z.email()`), and `chaperonePhoneNumber` (`z.e164()`).
  * `currentSchool === "Other"` requires a non-empty `otherSchool`.
* **`mentorRoleInfoSchema` / `judgeRoleInfoSchema` / `visitorRoleInfoSchema`**: Currently `z.object({})` placeholders.
* **Flat client schemas**: `participantRegistrationSchema`, `clientParticipantRegistrationSchema` (also permits a local `File` before `/api/upload` runs), `mentorRegistrationSchema`, `judgeRegistrationSchema`, and `visitorRegistrationSchema` (shortened form: `firstName`, `lastName`, and the 3 legal waivers).
* **`registrationInfoSchema`**: `z.discriminatedUnion("role", [...])` pairing each `RegistrationRole` with its `roleInfo` schema.

---

## Individual Registration Lifecycle

### Server Actions ([`app/actions/register.ts`](../app/actions/register.ts))

All three actions call `getAuthorizedSession({ skipCache: true })`, enforce the event cutoff (`isRegistrationClosed()` comparing `new Date() > new Date(event.endDate)` from [`constants.ts`](../constants.ts)), and acquire a user-level advisory lock inside `db.transaction`.

| Action | Role Rules | Behavior |
| :--- | :--- | :--- |
| `registerUser(data, resumeUrl?, role = "hacker", turnstileToken?)` | Rejects non-registerable roles (`admin`, `volunteer`, sponsors, etc.). For `"visitor"`, requires `session.role` to be `"hacker"` or `"visitor"` and active membership in a `visiting` group. For `"hacker"`, `"mentor"`, `"judge"`, requires exact `session.role === role`. Never grants elevated roles. | Verifies Cloudflare Turnstile token, acquires `userId` advisory lock, rejects duplicates (and maps Postgres `23505` to a clean error), enforces participating group `prefilledQuestions` + High School defaults, inserts `registrationInfo`, sets `user.isRegistered = true` (and `user.role = "visitor"` for visitors), and revalidates `/register` and `/profile`. |
| `updateRegistration(data, resumeUrl?)` | Requires `session.role === existingRegistration.role`. | Enforces participating group `prefilledQuestions`. Distinguishes `resumeUrl: null` / `""` (explicit clear) from `undefined` (preserve existing). |
| `deleteRegistration()` | Requires `session.role === existingRegistration.role`. | Deletes `registrationInfo`, sets `user.isRegistered = false`, and if the deleted registration was `"visitor"`, resets `user.role = "hacker"` and removes the user's visiting-group `member` row. |

### Client Draft Persistence & Session Cache Invalidation

* **User-scoped draft cookies**: [`GenericForm.tsx`](../components/forms/GenericForm.tsx) persists unsaved form drafts to a cookie keyed by `userId` (`hackku_registration_form_<userId>` / `hackku_visitor_form_<userId>`) via [`lib/clientCookies.ts`](../lib/clientCookies.ts) instead of `localStorage`. Locked group fields and file/PDF inputs are never saved and are actively stripped on load. Draft cookies are cleared upon successful submission.
* **JWE session cache refresh**: Because Better Auth caches sessions in an encrypted JWE cookie for 5 minutes (see [auth.md — Cookie Cache](./auth.md#cookie-cache)), [`RegistrationForm.tsx`](../components/forms/RegistrationForm.tsx) and [`VisitorForm.tsx`](../components/forms/VisitorForm.tsx) call `await authClient.getSession({ query: { disableCookieCache: true } })` after `registerUser` succeeds so client `useSession()` immediately reflects `isRegistered: true` and any updated role before redirecting.

---

## Group Registrations

Group registrations allow schools and cohorts to onboard batches of students under Better Auth's `organization` plugin.

### Organization Metadata & Join Code

Group registrations are distinguished from normal hacker teams by `organization.metadata.type === "group_registration"` (validated by `groupRegistrationMetadataSchema` in [`types/schemas/groupRegistrationOrg.ts`](../types/schemas/groupRegistrationOrg.ts)). The organization's `slug` serves as the shareable join code (`/register/group/<slug>`) and can be regenerated by admins or managers if a link leaks.

| Metadata Field | Type | Description |
| :--- | :--- | :--- |
| `type` | `"group_registration"` | Discriminator separating group registrations from project teams. |
| `registrationType` | `"participating" \| "visiting"` | `participating` uses the full hacker form with optional locked fields; `visiting` uses the shortened `VisitorForm` and assigns global role `visitor`. Cannot be changed while student members exist. |
| `requiredSignInProvider` | `"google" \| "github" \| "discord" \| "mymlh" \| "email"` *(optional)* | Restricts sign-in on `/signin?joinCode=...` to a single provider (hiding all others) and is verified server-side against `account.providerId`. |
| `allowedEmailDomain` | `string` *(optional)* | Domain after `@` (e.g., `ku.edu`). Verified server-side against `user.email`. |
| `prefilledQuestions` | `PrefilledQuestions` *(optional)* | Only allowed for `participating` groups. Pre-populated and locked on the form, enforced server-side, and retroactively propagated to existing members when updated. |
| `visitStartTime` | ISO-8601 datetime *(optional)* | Cutoff timestamp after which no new students may join. |
| `headCount` | positive integer *(optional)* | Maximum number of student members (managers are excluded from the count). |
| `requireApproval` | `boolean` *(optional)* | Gates joining behind manager approval using Better Auth's `invitation` table (no email sent). |

> [!NOTE]
> **Lockable vs. non-lockable fields:** `prefilledQuestions` allows `currentSchool`, `otherSchool`, `levelOfStudy`, `countryOfResidence`, `chaperoneFirstName`, `chaperoneLastName`, `chaperoneEmail`, `chaperonePhoneNumber`, `major`, and `minor`. Personal fields (`tShirtSize`, `dietaryRestrictions`, `specialAccommodations`, `shareWithMLH`, `receiveEmails`, `shareEmailWithSponsors`, waivers, and resume) are never lockable.

### High School Defaults & `"Other"` School Resolution

Handled centrally in [`lib/registration/prefilledQuestions.ts`](../lib/registration/prefilledQuestions.ts):

* When `currentSchool === "Other"` and `otherSchool` is non-empty, `resolveOtherSchool()` resolves `currentSchool` to `otherSchool.trim()` and clears `otherSchool` so locked fields never overwrite a resolved school back to `"Other"`.
* When a group locks `levelOfStudy: "High School"` without explicitly setting chaperone fields, missing chaperone values automatically default to the group name (`chaperoneFirstName`), `"Group Chaperone"` (`chaperoneLastName`), `+10000000000` (`chaperonePhoneNumber`), and `chaperone@group.hackku.org` (`chaperoneEmail`) so registrations always satisfy Zod v4 validation.

### Roles & Permissions

* **Global roles**:
  * `group_registrations` RBAC resource (`create`, `view`, `manage`) in [`lib/auth/permissions.ts`](../lib/auth/permissions.ts). Only users with `group_registrations:create` (admins) can create group registrations.
  * `visitor` global role: same grants as `hacker`, minus `projects:create` and `teams:create`.
* **Organization roles**:
  * `org_manager` / `org_owner`: Teachers/group leaders. Can manage **multiple** group registrations, edit settings, regenerate join codes, approve/reject/block requests, and remove student members. Cannot create or delete group registrations.
  * `org_member`: Students. May belong to **at most one** group registration at a time and cannot self-remove (`/organization/leave` is blocked for group registrations).

### Join & Authentication Flow (`/register/group/[joinCode]`)

```mermaid
flowchart TD
    V["Visitor opens /register/group/[joinCode]"] --> AUTH{"Signed in?"}
    AUTH -- No --> PUB["Show minimal public info<br/>(name, requiredSignInProvider, isClosed, isFull)"]
    PUB --> SIGNIN["/signin?callbackURL=...&joinCode=...<br/>Sets hackku_group_join_code cookie"]
    SIGNIN --> NEW{"New account created?"}
    NEW -- Yes --> COOKIE["Better Auth user.create.after sets<br/>httpOnly hackku_group_new_user cookie"]
    NEW -- No --> EVAL
    COOKIE --> EVAL["evaluateGroupJoin(joinCode)"]
    AUTH -- Yes --> EVAL

    EVAL --> MGR{"org_manager?"}
    MGR -- Yes --> MGR_CARD["already_manager card → /group-registrations"]
    MGR -- No --> MEM{"Already student member?"}
    MEM -- Yes --> REDIR["Redirect → /profile or /register"]
    MEM -- No --> CHECKS{"Cutoff / headCount / role /<br/>provider / domain / other group /<br/>blocklist checks pass?"}
    CHECKS -- No --> BLOCKED["Render conflict / blocked card"]
    CHECKS -- Yes --> APPR{"requireApproval &&<br/>not approved?"}
    APPR -- Yes --> REQ["approval_required / approval_pending /<br/>approval_rejected (retry allowed if not blocked)"]
    APPR -- No --> IMP{"httpOnly new-user<br/>cookie matches?"}
    IMP -- Yes --> AUTO["Auto-join (implicit consent)<br/>→ /register (or join_failed error card)"]
    IMP -- No --> CONSENT["ready_consent_new or<br/>ready_consent_overwrite (Turnstile gated)"]
    CONSENT --> JOIN["joinGroupRegistration → /register"]
```

> [!IMPORTANT]
> **Security boundaries on `/register/group/[joinCode]`:**
> * Unauthenticated visitors never receive `prefilledQuestions`, `headCount`, `memberCount`, or `visitStartTime` (and only receive `allowedEmailDomain` when `requiredSignInProvider === "email"` to render the `email@<domain>` input placeholder).
> * Implicit auto-join **never** trusts URL query parameters or client-passed flags; both `evaluateGroupJoin` and `joinGroupRegistration` require the server-set `httpOnly` `GROUP_NEW_USER_COOKIE` matching `${userId}:${group.slug}`.
> * Non-`hacker` / non-`visitor` staff roles (`admin`, `judge`, `mentor`, `volunteer`, sponsors) are blocked from joining groups even when unregistered.

### Approval Workflow & Manager Blocklist

Approval-gated groups reuse Better Auth's `invitation` table (no emails sent) with an added `blocked` boolean column (`default false not null`):

* Student clicks **Request Approval** (`requestGroupApproval`, Turnstile-gated) → inserts `invitation` with `status: "approval_requested"`. Duplicate pending/approved requests and blocked users are rejected with an error.
* Manager approves (`approveGroupJoinRequest` / `bulkApproveGroupJoinRequests`) → sets `status: "pending"`, `blocked: false`, 30-day `expiresAt`. Student refreshes `/register/group/[joinCode]` to proceed.
* Manager declines (`rejectGroupJoinRequest` / `bulkRejectGroupJoinRequests`) → sets `status: "rejected"`, optionally with `{ block: true }` (**Reject & Block**). Non-blocked rejected students may request again; blocked students see `approval_blocked` until a manager calls `unblockGroupUser`.

### Dashboards

* **Manager Dashboard (`/group-registrations`)**: Multi-group switcher, invite link & downloadable PNG/SVG QR code, group settings editor, student roster with 5-step progress tracker (`GroupProgressTracker`), multi-select bulk approve/decline/block/remove, blocked users list, CSV roster export (with formula-injection escaping), and an auto-refreshing (30s) fullscreen **Projector View** (`GroupProjectorOverlay`).
* **Admin Dashboard (`/admin/group-registrations`)**: Create/delete group registrations, view all groups, and open the shared `GroupManagerWorkspace` inside a dialog with an additional **Managers** tab to assign/remove `org_manager` users.

---

## Concurrency, Advisory Locking & Better Auth Hooks

### Deterministic Advisory Locking

To prevent TOCTOU races (concurrent double-registration, head-count oversubscription, `registrationType` flips with live members, or orphaned visitors) without introducing deadlocks, every mutating transaction calls `acquireGroupAndUserLocks` from [`lib/registration/locks.ts`](../lib/registration/locks.ts):

1. Acquire `pg_advisory_xact_lock(hashtext(orgId))` for all involved organization IDs in **sorted lexicographical order**.
2. Acquire `pg_advisory_xact_lock(hashtext(userId))` for all involved user IDs in **sorted lexicographical order**.

### Better Auth Organization Hooks

[`lib/auth/auth.ts`](../lib/auth/auth.ts) wires `lib/registration/*` directly into Better Auth's `organizationHooks` and `databaseHooks`:

* `beforeCreateOrganization`: Enforces `group_registrations:create` for `metadata.type === "group_registration"`, validates metadata, and generates a slug.
* `beforeUpdateOrganization` / `afterUpdateOrganization`: Blocks `registrationType` changes while student members exist (`hasGroupStudentMembers`) and retroactively propagates updated `prefilledQuestions` (`propagatePrefilledQuestionsToMembers`).
* `beforeAcceptInvitation` / `afterAcceptInvitation`: Checks `invitation.blocked`, runs `validateUserEligibleForGroupJoin`, and applies `prefilledQuestions` post-join.
* `beforeAddMember` & `databaseHooks.member.create.before`: Runs `validateUserEligibleForGroupJoin` (cutoff, head count, role, provider, domain, single-group limit, registration conflicts).
* `beforeRemoveMember` / `afterRemoveMember`: Enforces manager/admin removal via `canUserManageGroup` and resets visitor registrations via `resetVisitorRegistrationForUsers` when removing a student from a `visiting` group.
* `hooks.before` (`/organization/leave`): Blocks students from self-leaving group registrations.
* `databaseHooks.user.create.after`: Sets the `httpOnly` `GROUP_NEW_USER_COOKIE` when `GROUP_JOIN_CODE_COOKIE` is present during sign-up.

All group registration mutations also record entries in `auditLog` with `type: "group_registration"` via [`lib/auditLog.ts`](../lib/auditLog.ts).

---

## Resume Upload & PDF Optimization Pipeline

### Client-Side Optimization ([`lib/pdf/`](../lib/pdf/))

When a participant selects or drops a PDF in [`PdfUploadField.tsx`](../components/customui/PdfUploadField.tsx), [`PdfPreviewDialog.tsx`](../components/customui/PdfPreviewDialog.tsx) opens and lazily loads optimization tools **only when a PDF is actually selected**:

1. **Fast validation** ([`pdfUtils.ts`](../lib/pdf/pdfUtils.ts)): Checks `.pdf` extension / `application/pdf` MIME, non-empty size, hard cap (`PDF_MAX_INPUT_BYTES` = 25 MB), and `%PDF-` magic header (`hasPdfMagicHeader`).
2. **QPDF WebAssembly pass** (`native/qpdf/`, compiled via Emscripten to `/wasm/qpdf.mjs` + `/wasm/qpdf.wasm`): Always runs in a Web Worker (`pdfOptimizer.worker.ts`) to linearize, pack object streams, recompress flate streams, remove unreferenced resources, and strip non-resume metadata. Rejects encrypted or corrupted PDFs.
3. **Opt-in deep image optimization** ([`libpdfOptimize.ts`](../lib/pdf/libpdfOptimize.ts)): Uses lazy-loaded `@libpdf/core` to deduplicate identical Image XObjects and downsample images to `PDF_TARGET_IMAGE_DPI` (150 DPI). Prompted when the PDF exceeds `PDF_MAX_UNOPTIMIZED_BYTES` (300 KB), or available opt-in for smaller files. Once optimized, re-optimization is disabled unless the user clears the file.
4. **Submission guard & page warning**: "Use This PDF" is disabled if the file still exceeds `PDF_MAX_UNOPTIMIZED_BYTES` (300 KB). `RegistrationForm.tsx` sets `preferredMaxPages: 2`, displaying a non-blocking UI warning if a resume has more than 2 pages.

### Server Upload Endpoint ([`app/api/upload/route.ts`](../app/api/upload/route.ts))

`POST /api/upload` enforces:

* **Authentication**: Requires a valid Better Auth session (`401` if unauthenticated).
* **Extensible purpose registry (`UPLOAD_PURPOSES`)**: Reads `purpose` from query or form data (defaulting to `"resume"`, rejecting unknown purposes with `400`).
* **Magic-byte & filename validation**: Reuses `hasPdfMagicHeader`, `PDF_MIME_TYPE`, and `PDF_FILE_EXTENSION` from [`lib/pdf/pdfUtils.ts`](../lib/pdf/pdfUtils.ts), sanitizes filenames, and stores blobs under `resumes/<sanitized>`.
* **Streaming size limit**: Enforces `maxBytes` (`PDF_MAX_UNOPTIMIZED_BYTES`) while reading the request stream (`readStreamWithLimit`), protecting against oversized chunked uploads without a `Content-Length` header (`413`).

---

## Turnstile Bot Protection

Invisible Cloudflare Turnstile widgets (`useTurnstile` hook + [`lib/turnstile.ts`](../lib/turnstile.ts)) gate:

* Individual & visitor registration (`registerParticipant`, `registerVisitor`, `registerMentor`, `registerJudge`)
* Explicit group joins (`groupJoin`) and approval requests (`groupApprovalRequest`)

In automated E2E / test environments, Cloudflare's dummy test keys (`1x00000000000000000000BB` / `1x0000000000000000000000000000000AA`) are used so tests run deterministically without external CAPTCHA interference.

---

## Legacy Data Migration & Verification

* **Migrating `participantInfo` → `registrationInfo`**:
  ```bash
  bun run scripts/migrate-participant-info.ts --dry-run   # Preview without committing
  bun run scripts/migrate-participant-info.ts             # Run idempotent transactional migration
  ```
  Legacy records that fail the newer Zod v4 schema are still migrated with a warning logged containing the user/record ID and validation issues.
* **Tests & Checks**:
  * Unit tests: [`tests/actions/register.test.ts`](../tests/actions/register.test.ts), [`tests/actions/groupRegistration.test.ts`](../tests/actions/groupRegistration.test.ts), [`tests/api/upload.test.ts`](../tests/api/upload.test.ts), [`tests/lib/libpdfOptimize.test.ts`](../tests/lib/libpdfOptimize.test.ts) (`bun run test`).
  * Typechecking & linting: `bun check` and `bun run fix`.
