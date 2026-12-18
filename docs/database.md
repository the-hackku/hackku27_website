# Database & Schema

This document covers the PostgreSQL database setup, Drizzle ORM conventions, local development commands, migration workflow, and domain schema for the HackKU platform.

| Concern | Source of truth |
| :--- | :--- |
| Drizzle client (`db`) | [`lib/db.ts`](../lib/db.ts) |
| Schema definitions (tables & enums) | [`db/schema.ts`](../db/schema.ts) |
| Relational-v2 relations | [`db/relations.ts`](../db/relations.ts) |
| Seed script | [`db/seed.ts`](../db/seed.ts) |
| Drizzle Kit configuration | [`drizzle.config.ts`](../drizzle.config.ts) |
| Generated SQL migrations | [`drizzle/`](../drizzle/) |
| Local Postgres & Neon proxy | [`docker-compose.yml`](../docker-compose.yml) |

## Stack & Runtime

HackKU runs on **PostgreSQL** (PostgreSQL 18 in local Docker) using **Drizzle ORM** (v1 RC with `relations-v2`) over Bun's native SQL driver (`drizzle-orm/bun-sql`).

* **Bun runtime required:** Because `lib/db.ts` imports `drizzle-orm/bun-sql`, all database code and scripts must run under **Bun v1.4+** (`bun run <script>`). Do not run database code with plain Node.js.
* **Environment variables:**
  * `DATABASE_URL` — connection string used by the app runtime (`lib/db.ts`) and currently read by `drizzle.config.ts`.
  * `DIRECT_URL` — direct Postgres connection string defined in `.env.example` / `env.ts` (for direct Drizzle CLI connections when `DATABASE_URL` points through a proxy).
* **Local Docker stack:** `docker-compose.yml` starts two services:
  * `db` — `postgres:18` on `localhost:5432` (`hackku` / `hackku`, database `hackku_dev`) with persistent volume `pgdata`.
  * `neon-proxy` — local Neon HTTP proxy on port `4444` forwarding to `db:5432`.

## Database Commands

All commands are defined in [`package.json`](../package.json) and load `.env` automatically under `--bun`:

| Command | Underlying action | When to use |
| :--- | :--- | :--- |
| `bun run db:up` | `docker compose up -d` | Start local Postgres and the Neon proxy in the background. |
| `bun run db:down` | `docker compose down -v` | Stop containers and **delete volumes/data** (destructive reset). |
| `bun run db:dev` | `drizzle-kit push` | Push `db/schema.ts` directly to your local database without generating a migration file (local dev only). |
| `bun run db:generate` | `drizzle-kit generate` | Diff `db/schema.ts` and write a new SQL migration into `drizzle/`. |
| `bun run db:migrate` | `drizzle-kit migrate` | Apply pending SQL migrations from `drizzle/` to the target database. |
| `bun run db:studio` | `drizzle-kit studio` | Launch Drizzle Studio to inspect and edit rows in the browser. |
| `bun run db:seed` | `bun ./db/seed.ts` | Populate the local database with realistic test data (users across all roles, participant info, events, teams, projects, challenges, etc.). |

> [!WARNING]
> `bun run db:down` passes `-v`, which **destroys** the `pgdata` Docker volume and wipes all local data. Run `bun run db:up`, push or migrate the schema, and re-run `bun run db:seed` after a full reset.

## Managing & Migrating the Database

### Schema Change Workflow

1. **Edit [`db/schema.ts`](../db/schema.ts):** Add or modify tables, columns, indexes, foreign keys, and `pgEnum` definitions.
2. **Update [`db/relations.ts`](../db/relations.ts):** Define or update `defineRelations` entries (`r.one` / `r.many`). Every new table that will be queried via `db.query.<table>` must have its relations registered here.
3. **Register auth tables (if applicable):** If a new or modified table is used by Better Auth, also pass it to the `drizzleAdapter` schema map in [`lib/auth/auth.ts`](../lib/auth/auth.ts).
4. **Apply the change:**
   * **During local iteration:** Run `bun run db:dev` to push schema changes directly to your local Postgres instance.
   * **Before committing / deploying:** Run `bun run db:generate` to emit a versioned SQL migration in `drizzle/`, review the generated SQL, commit it alongside your schema changes, and apply it with `bun run db:migrate`.

### Conventions

* **Naming & types:** Export tables and enums in `camelCase` from `db/schema.ts`. Pair every table with inferred `XSelect` (`typeof table.$inferSelect`) and `XInsert` (`typeof table.$inferInsert`) types, and pair every `pgEnum` with an exported union type (`(typeof myEnum.enumValues)[number]`).
* **Primary keys:** Application tables generally use `text().primaryKey().$defaultFn(() => createId())` (CUID2 via `@paralleldrive/cuid2`). Singletons (`judgingConfig`, `infoPageContent`) use `id = "singleton"`.
* **Foreign keys:** Always declare explicit foreign keys (`.references(...)` or `foreignKey(...)` in the table config callback) with deliberate `onUpdate` / `onDelete` behavior—do not add unreferenced FK columns silently.
* **Queries & writes:**
  * **Reads:** Prefer relational queries (`db.query.<table>.findFirst` / `findMany`) using Drizzle relations-v2 object filters (`where: { id }`, `orderBy: { startDate: "asc" }`, `columns: { ... }`, `with: { ... }`).
  * **Writes:** Use `db.insert`, `db.update`, and `db.delete` with `eq()` / operators from `drizzle-orm`.
  * **Multi-table writes:** Wrap multi-step mutations in `db.transaction(async (tx) => { ... })`.

### Seeding Local Data

Running `bun run db:seed` executes [`db/seed.ts`](../db/seed.ts), which creates synthetic users across every role (`@seed.hackku.org` addresses, usable with the dev-only seed login described in [auth.md — 5. Development Seed Login Bypass](./auth.md#5-development-seed-login-bypass)), participant profiles, teams, projects, challenges, and events.

## Schema Reference

### Authentication & Organization Tables

Auth and team tables (`user`, `account`, `session`, `verification`, `twoFactor`, `passkey`, `organization`, `member`, `invitation`) are managed with Better Auth.

* See [auth.md — Data Schema Reference](./auth.md#data-schema-reference) for `user`, `account`, and library-managed tables ([Core Identity](./auth.md#core-identity)) as well as `organization`, `member`, and `invitation` ([Teams (Organizations)](./auth.md#teams-organizations)).

### Judging Tables

Judging tables (`judgingConfig`, `judgeInfo`, `challenge`, `projectVisit`, `projectFlag`, `judgePodium`, `judgingResult`, judging columns on `project`, and judging usage of `auditLog`) and their enums (`EventTrack`, `ProjectVisitType`, `ProjectVisitStatus`, `JudgingResultType`, `JudgePanelType`, `JudgingPhase`, `ProjectFlagType`) are documented in the judging specification.

* See [judging.md — Data Model Reference](./judging.md#data-model-reference).

### Domain Tables

#### Registration & Participants

* **`participantInfo`** — 1:1 registration record for a `user` (`userId` unique FK → `user.id`, cascade delete). Stores personal/demographic details (`firstName`, `lastName`, `phoneNumber`, `age`, `genderIdentity`, `race`, `hispanicOrLatino`, `countryOfResidence`), academic info (`isHighSchoolStudent`, `currentSchool`, `levelOfStudy`, `major`, `minor`, `previousHackathons`), logistics (`tShirtSize`, `dietaryRestrictions`, `specialAccommodations`, optional chaperone fields), consent flags (`agreeHackKUCode`, `agreeMLHCode`, `shareWithMLH`, `receiveEmails`, `shareEmailWithSponsors`), and `resumeUrl` (Vercel Blob URL).

#### Events & Check-In

* **`event`** — Hackathon schedule items (`name`, `startDate`, `endDate`, `location`, `description`, `type` using `EventType`: `FOOD`, `REQUIRED`, `WORKSHOPS`, `SPONSOR`, `ACTIVITIES`).
* **`checkin`** — Verified attendance record linking `userId`, `eventId`, and `adminId` (who scanned them in). FKs restrict delete.
* **`scanAttempt`** — Log of every QR scan attempt (`userId`, `eventId`, `adminId`, optional `checkinId`, `successful` boolean).

#### Projects (Core Fields)

* **`project`** — Hackathon submission with core fields `name`, `description`, `repoURL`, optional unique `teamId` (FK → `organization.id`, cascade), and optional unique `creatorId` (FK → `user.id`, cascade).
* For judging-related columns (`track`, `challengeIds`, `location`, table locks, flags, prioritization, `isDemo`), see [judging.md — `project` (judging fields)](./judging.md#project-judging-fields).

#### Travel Reimbursements

* **`travelReimbursement`** — 1:1 travel stipend request per `user` (`userId` unique FK → `user.id`, cascade). Stores `transportationMethod`, `address`, `reason`, `distance`, and `estimatedCost`.
* **`reimbursementInvite`** — Carpool/group reimbursement invitations linking `reimbursementId` and `userId` (unique pair), with `status` using `ReimbursementInviteStatus` (`PENDING`, `ACCEPTED`, `DECLINED`).

#### Themed Rooms & Reservations

* **`themedRoom`** — Physical themed room definitions (`name`, `location`).
* **`reservationRequest`** — Team request for a themed room (`userId` unique, `teamName`, `memberEmails`, `outOfState`, optional `themedRoomId` FK → `themedRoom.id`, set null on delete).
* **`themedRoomReservation`** — Booked time slot (`userId` unique, `teamName`, `memberEmails`, `timeSlot` using `TimeSlot`, `theme` using `RoomTheme`: `THEME_1`, `THEME_2`, `THEME_3`; unique on `(theme, timeSlot)`).

#### Support & Incident Tickets

* **`ticket`** — Help and incident queue items (`type` using `TicketType`: `MENTOR_HELP`, `INCIDENT_REPORT`; `status` using `TicketStatus`: `OPEN`, `CLAIMED`, `RESOLVED`; `location`, `category`, `description`, `createdById` FK → `user.id`, `claimedById` FK → `user.id`).

#### Info Page & Audit Logs

* **`infoPageContent`** — Singleton row (`id = "singleton"`) storing the editable hacker info page (`title`, `content`, `titleImageUrl`, `logoUrl`).
* **`auditLog`** — Generic append-only audit trail (`type`, `action`, `actorId` FK → `user.id`, `targetType`, `targetId`, `summary`, `metadata`). Supports any subsystem via `type`; see [judging.md — `auditLog`](./judging.md#auditlog) for judging usage.
