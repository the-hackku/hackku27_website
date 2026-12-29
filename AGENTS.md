# CLAUDE.md

Guidance for agents when working in this repo (HackKU hackathon platform). Stack: **Next.js 16 App Router, React 19, TypeScript 6, Tailwind 4, shadcn/ui (+ Base UI), Drizzle ORM (v1 RC, relations v2) on PostgreSQL (via Bun SQL), Better Auth, Zod 4, react-hook-form, Biome, Bun Test, Playwright**.

## Commands & Workflow

Bun is the package manager and runtime. Scripts load `.env` and run with `--bun`; always use `bun run <script>` (not npm/npx). Copy `.env.example` → `.env` when setting up the project.

```bash
bun install
bun run dev            # next dev
bun run build          # next build
bun run start          # next start
bun run fix            # biome check --write . / (lint + format)
bun run fix:error      # biome check --write --diagnostic-level=error .
bun run test           # bun test
bun run test:ci        # bun test --check --env-file .env.example
bun run test:watch     # bun test --watch
bun run test:e2e       # bunx --bun playwright test
bun run test:e2e:report # bunx --bun playwright show-report
bun run db:up          # docker compose up -d (local Postgres)
bun run db:down        # docker compose down -v  (DESTROYS volumes/data)
bun run db:dev         # drizzle-kit push (sync schema directly; local dev only)
bun run db:generate    # drizzle-kit generate (create SQL migration from schema diff)
bun run db:migrate     # drizzle-kit migrate (apply migrations)
bun run db:studio      # drizzle-kit studio
bun run db:seed        # bun ./db/seed.ts
bun run native:judging # make -C native/judging
bun run native:judging:release # make -C native/judging release
```

- Verify with `bun run build`, `bun run fix`, and `bun run test`. Use `bun run test:e2e` for end-to-end tests. Run `bun run --bun biome check --write <file_name>` to check specific files and directories.
- Env: `DATABASE_URL` (app runtime), `DIRECT_URL` (Drizzle CLI, see `drizzle.config.ts`), `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `AUTH_{GOOGLE,GITHUB,DISCORD,MYMLH}_{ID,SECRET}`, `AUTH_RESEND_KEY`, `BLOB_READ_WRITE_TOKEN`, `NEXT_PUBLIC_GOOGLE_API_KEY`, `NEXT_PUBLIC_OPENROUTESERVICE_API_KEY`.
- Bun gotchas: project is tuned for Bun v1.4+. The DB client uses `drizzle-orm/bun-sql`, so it only works under Bun v1.4 (don't run db code via plain Node).
- Path alias: `@/` = repo root. Biome formatting: 2 spaces, double quotes, imports auto-sorted — run `bun run fix` before finishing.

## Architecture & Project Layout

- `app/` — routes (`admin` [`events`, `judging`], `judging` [`checkin`], `profile`, `register`, `schedule`, `scanner`, `signin` [`verify`], `signout`, `rules`, `legal` [`code-of-conduct`, `privacy-policy`, `waiver`], `auth-error.tsx`), `app/api/auth` (Better Auth handler), `app/api/upload` (resume upload to Vercel Blob).
  - `ui/` — shadcn primitives; don't put app logic here.
  - `customui/` — app-wide custom inputs (`CountrySelect`, `PhoneInput`, `TimeInput`) and `customui/form-inputs/` (`FormInputField`, `FormSelectField`, `FormCheckboxField`, `FormCombobox`, `FormCountryField`, `FormPhoneField`, `OTPInput`) — react-hook-form-bound field wrappers; reuse these instead of raw inputs.
  - `forms/` — form components (`GenericForm` config-driven, `RegistrationForm`, `eventForm`) plus option data (`predefinedOptions.ts`, `schools.ts`).
  - `admin/` — admin dashboard pieces (tables, editable cells, dialogs, `charts/`, `judging/`, `ManualCheckin`, `EventEditor`, `RoomReservationsTab`).
  - `judging/` — judge-facing workspace components (`JudgingWorkspace`, `TrackEvaluationForm`, `PodiumWorkspace`, `FinalsPanelWorkspace`, `SponsorVisitView`, `SponsorWinnerWorkspace`, `JudgeCheckInCard`, `TableLockGuard`, etc.).
  - `pages/` — page-level client views (`home`, `register`, `signin_verify`) composed by thin `app/**/page.tsx` files.
  - `hooks/` — client hooks (`use-mobile`).
  - Root-level shared components: `Header`, `HeaderWrapper`, `Footer`, `ScheduleGrid`, `ScannerComponent`, `UserQRCode`, `LocalDateTime`, `PageCard`, `RegisterAlert`, `DoodleBackground`.
- `lib/` — `db.ts` (Drizzle client w/ relations), `auth/` (`auth.ts` server, `auth-client.ts` client, `permissions.ts` RBAC, `dev-seed-login.ts`, `dev-seed-login-client.ts`), `judging.ts` (WASM bridge & judging helpers), `auditLog.ts`, `resend.ts`, `getDoodles.ts`, `utils.ts`.
- `native/judging/` — freestanding C23/WebAssembly ranking & BLUP engine compiled to `build/judging.wasm` (see `docs/judging.md`).
- `db/` — `schema.ts`, `relations.ts`, `seed.ts`. `drizzle/` — generated SQL migrations.
- Placement: a new feature = route in `app/<feature>/page.tsx` (server component, does auth) → UI in `components/pages/` or a feature folder → mutations in `app/actions/<feature>.ts` → Zod schema in `types/schemas/` → tables in `db/schema.ts`.

## Authentication & Authorization

**Only if your task may interact with authentication, sessions, roles/permissions, `proxy.ts`, or protected pages/Server Actions**, read [`docs/auth.md`](./docs/auth.md) before making changes. Skip it for unrelated work.

## Registration & Group Registration

**Only if your task is related to event registration or group registration**, read [`docs/registration.md`](./docs/registration.md) before making changes. Skip it for unrelated work.

## Data Mutations & Validation

- Mutations are `"use server"` functions in `app/actions/*.ts`, called directly from client components (no REST layer, except `/api/upload` for files).
- Order inside every action: (1) session via `auth.api.getSession` → (2) `hasPermissions` (or explicit ownership/`isRegistered` checks) → (3) validate input → (4) DB write (use `db.transaction` for multi-table writes) → (5) `revalidatePath(...)` for affected pages → (6) return.
- Validation: Zod 4 schemas shared between client form and server live in `types/schemas/` (e.g. `RegistrationData` from `types/schemas/participantForm.ts`). Client forms validate with `zodResolver`; **re-validate in the action with `schema.parse/safeParse`** — don't trust client types alone (some existing actions, e.g. `register.ts`/`events.ts`, only type-check; new/edited actions should parse).
- Reads: use `db.query.<table>.findFirst/findMany` with relational-v2 object filters (`where: { id }`, `orderBy: { startDate: "asc" }`, `columns: {...}`); use `db.insert/update/delete` with `eq()` from `drizzle-orm` for writes.
- Forms: `components/forms/GenericForm.tsx` takes `{ schema, config, onSubmit, defaultValues, localStorageKey }` and uses react-hook-form (`mode: "onChange"`, `zodResolver`), with progress tracking and optional localStorage persistence. `RegistrationForm` uploads the resume to `POST /api/upload` first, then calls `registerUser(finalData, resumeUrl)`.

## Database & Schema

See [`docs/database.md`](./docs/database.md) for the Drizzle ORM setup, database commands, migration workflow, conventions, and schema reference (with links to `docs/auth.md` and `docs/judging.md` for auth and judging tables).

## Integrations & Emails

- **Vercel Blob** — resume PDFs, uploaded via `app/api/upload` (`BLOB_READ_WRITE_TOKEN`); the resulting URL is stored in `participantInfo.resumeUrl`.
- **Resend** — email delivery (`lib/resend.ts`, `AUTH_RESEND_KEY`; `@react-email/render` to render templates). Used by Better Auth Email OTP: `components/email/MagicLink.tsx` takes `{ email, otp }`, builds a `${BETTER_AUTH_URL}/signin/verify?email=…&otp=…` link plus the PIN. Email conventions: plain table-free JSX with **inline styles** (no Tailwind/CSS classes from the app), a header, content, footer, support address from `constants.supportEmail`. (Mailgun from the old setup is gone.)
- **Google APIs / Sheets** — `googleapis` used for Sheets backup/export (admin page, `app/actions/reservationRequest.ts`) and public Google Maps key; `scripts/emailExporter.ts` for one-off exports. Verify current usage before relying on it.
- **MyMLH / OAuth providers** — configured in `lib/auth/auth.ts`; profile mapping fills `prefillData` for registration.
- **OpenRouteService / Leaflet** — maps/travel features (public key env var).
- Analytics: `@vercel/analytics`, `@vercel/speed-insights`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
