import { createId } from "@paralleldrive/cuid2";
// biome-ignore lint/performance/noNamespaceImport: Seed script, this guarantees schema tables are available
import * as schema from "@/db/schema";
import { db } from "@/lib/db";

const ROLE_COUNTS = [
  { role: "hacker", count: 101 },
  { role: "judge", count: 30 },
  { role: "mentor", count: 6 },
  { role: "bronze_sponsor", count: 3 },
  { role: "silver_sponsor", count: 3 },
  { role: "gold_sponsor", count: 3 },
  { role: "volunteer", count: 6 },
  { role: "writer", count: 2 },
  { role: "admin", count: 3 },
] as const;

const TOTAL_USERS = ROLE_COUNTS.reduce((sum, entry) => sum + entry.count, 0);
const PROJECT_COUNT = 100;

const FIRST_NAMES = [
  "Alex",
  "Jordan",
  "Taylor",
  "Morgan",
  "Casey",
  "Riley",
  "Avery",
  "Quinn",
  "Skyler",
  "Parker",
  "Drew",
  "Jamie",
  "Reese",
  "Rowan",
  "Sage",
  "Devon",
  "Cameron",
  "Dakota",
  "Emerson",
  "Finley",
  "Harper",
  "Hayden",
  "Kendall",
  "Logan",
  "Marley",
  "Micah",
  "Peyton",
  "Phoenix",
  "River",
  "Sawyer",
  "Sloane",
  "Tatum",
];

const LAST_NAMES = [
  "Patel",
  "Kim",
  "Garcia",
  "Nguyen",
  "Smith",
  "Johnson",
  "Chen",
  "Martinez",
  "Brown",
  "Williams",
  "Davis",
  "Miller",
  "Wilson",
  "Moore",
  "Anderson",
  "Thomas",
  "Jackson",
  "White",
  "Harris",
  "Martin",
  "Thompson",
  "Robinson",
  "Clark",
  "Rodriguez",
  "Lewis",
  "Lee",
  "Walker",
  "Hall",
  "Allen",
  "Young",
  "Hernandez",
  "King",
];

const SCHOOLS = [
  "University of Kansas",
  "Kansas State University",
  "University of Missouri-Kansas City",
  "Wichita State University",
  "Iowa State University",
  "University of Nebraska-Lincoln",
];

const MAJORS = [
  "Computer Science",
  "Computer Engineering",
  "Electrical Engineering",
  "Data Science",
  "Information Technology",
  "Mathematics",
];

const LEVELS_OF_STUDY = ["Undergraduate", "Graduate", "Other"] as const;

const TSHIRT_SIZES = schema.tShirtSize.enumValues;

const REGISTERABLE_ROLES = new Set<schema.RegistrationRole>([
  "hacker",
  "judge",
  "mentor",
]);

const SEED_CHALLENGES = [
  {
    id: "challenge-best-ai",
    name: "Best AI / ML Hack",
    isSponsor: false,
    description: "Most impactful application of machine learning or LLMs.",
  },
  {
    id: "challenge-best-hardware",
    name: "Best Hardware & IoT Hack",
    isSponsor: false,
    description: "Best physical computing, embedded, or hardware prototype.",
  },
  {
    id: "challenge-best-design",
    name: "Best UI / UX Design",
    isSponsor: false,
    description: "Most polished, accessible, and intuitive user experience.",
  },
  {
    id: "challenge-sponsor-cloud",
    name: "Best Use of Cloud APIs",
    isSponsor: true,
    description: "Sponsor challenge for creative cloud API integration.",
  },
  {
    id: "challenge-sponsor-fintech",
    name: "Best FinTech Hack",
    isSponsor: true,
    description: "Sponsor challenge for financial technology innovation.",
  },
] as const;

const SEED_EVENTS: Array<{
  name: string;
  location: string;
  description: string;
  type: schema.EventType;
  offsetHours: number;
  durationHours: number;
}> = [
  {
    name: "Check-in",
    location: "Learned Engineering Expansion Phase 2 Lobby",
    description: "Pick up your badge, swag, and get settled in.",
    type: "REQUIRED",
    offsetHours: 0,
    durationHours: 2,
  },
  {
    name: "Opening Ceremony",
    location: "Budig Hall",
    description: "Welcome remarks, theme reveal, and sponsor introductions.",
    type: "REQUIRED",
    offsetHours: 2,
    durationHours: 1,
  },
  {
    name: "Intro to Full-Stack with Drizzle Workshop",
    location: "Eaton Hall Room 1001",
    description: "Hands-on workshop building type-safe apps with Drizzle ORM.",
    type: "WORKSHOPS",
    offsetHours: 4,
    durationHours: 1,
  },
  {
    name: "Sponsor Career Fair",
    location: "Engineering Courtyard",
    description: "Meet engineers and recruiters from HackKU sponsors.",
    type: "SPONSOR",
    offsetHours: 5,
    durationHours: 2,
  },
  {
    name: "Midnight Pizza & Energy Drinks",
    location: "Kansas Union - 5th Floor Ballroom",
    description: "Late-night fuel for hackers.",
    type: "FOOD",
    offsetHours: 10,
    durationHours: 1,
  },
  {
    name: "Cup Stacking Challenge",
    location: "Learned Hall Room 2111",
    description: "Take a break and compete for mini prizes.",
    type: "ACTIVITIES",
    offsetHours: 12,
    durationHours: 1,
  },
  {
    name: "Hacking Submission Deadline",
    location: "Kansas Union - 5th Floor Ballroom",
    description: "Submit your project on Devpost before the cutoff.",
    type: "REQUIRED",
    offsetHours: 34,
    durationHours: 1,
  },
  {
    name: "Project Expo & Judging",
    location: "Kansas Union - 5th Floor Ballroom",
    description: "Demo your project to track and sponsor judges.",
    type: "REQUIRED",
    offsetHours: 36,
    durationHours: 2,
  },
  {
    name: "Closing & Awards Ceremony",
    location: "Kansas Union - Alderson Auditorium",
    description: "Live demos from finalists and prize announcements.",
    type: "REQUIRED",
    offsetHours: 39,
    durationHours: 1,
  },
];

const PROJECT_ADJECTIVES = [
  "Jayhawk",
  "Crimson",
  "Quantum",
  "Pulse",
  "Civic",
  "Solar",
  "Echo",
  "Atlas",
  "Beacon",
  "Nova",
  "Apex",
  "Cobalt",
  "Ember",
  "Flux",
  "Helix",
  "Kinetic",
  "Lumen",
  "Meridian",
  "Nebula",
  "Orbit",
  "Prism",
  "Radiant",
  "Stratos",
  "Summit",
  "Vector",
  "Zephyr",
];

const PROJECT_NOUNS = [
  "Navigator",
  "Sync",
  "Forge",
  "Lens",
  "Flow",
  "Grid",
  "Craft",
  "Bridge",
  "Scout",
  "Studio",
  "Canvas",
  "Compass",
  "Engine",
  "Harbor",
  "Hub",
  "Ledger",
  "Matrix",
  "Mesh",
  "Nexus",
  "Pilot",
  "Radar",
  "Relay",
  "Sentinel",
  "Spark",
  "Vault",
  "Wave",
];

async function main() {
  console.log("Seeding database with deterministic test data...");

  const userRows: schema.UserInsert[] = [];
  const hackerIds: string[] = [];
  const judgeIds: string[] = [];
  const registeredUsers: Array<{
    id: string;
    firstName: string;
    lastName: string;
    role: schema.RegistrationRole;
    index: number;
  }> = [];

  let userIndex = 0;
  for (const { role, count } of ROLE_COUNTS) {
    const registeredCount = REGISTERABLE_ROLES.has(
      role as schema.RegistrationRole,
    )
      ? Math.floor(count / 2)
      : 0;

    for (let i = 0; i < count; i++) {
      const id = createId();
      const firstName = FIRST_NAMES[userIndex % FIRST_NAMES.length] ?? "Alex";
      const lastName =
        LAST_NAMES[
          Math.floor(userIndex / FIRST_NAMES.length) % LAST_NAMES.length
        ] ?? "Smith";
      const email = `${role}.${i + 1}@seed.hackku.org`;
      const isRegistered = i < registeredCount;

      userRows.push({
        id,
        name: `${firstName} ${lastName}`,
        email,
        emailVerified: true,
        role,
        isRegistered,
        twoFactorEnabled: role === "admin",
      });

      if (isRegistered) {
        registeredUsers.push({
          id,
          firstName,
          lastName,
          role: role as schema.RegistrationRole,
          index: i,
        });
      }

      if (role === "hacker") {
        hackerIds.push(id);
      } else if (role === "judge") {
        judgeIds.push(id);
      }
      userIndex++;
    }
  }

  const baseStart = new Date();
  baseStart.setMinutes(0, 0, 0);

  await db.transaction(async (tx) => {
    await tx.insert(schema.user).values(userRows).onConflictDoNothing();

    // Seed registration info for registered hackers, judges, and mentors
    const registrationRows: schema.RegistrationInfoInsert[] =
      registeredUsers.map(
        ({
          id: userId,
          firstName,
          lastName,
          role,
          index,
        }): schema.RegistrationInfoInsert => {
          const shared = {
            userId,
            role,
            firstName,
            lastName,
            tShirtSize: TSHIRT_SIZES[index % TSHIRT_SIZES.length] ?? "M",
            dietaryRestrictions: "None",
            agreeHackKUCode: true,
            agreeMLHCode: true,
            photoWaiver: true,
          };

          if (role === "hacker") {
            return {
              ...shared,
              roleInfo: {
                phoneNumber: `+1785555${String(1000 + index).slice(-4)}`,
                age: 18 + (index % 8),
                genderIdentity: "Prefer not to Answer",
                race: ["Prefer not to answer"],
                hispanicOrLatino: "Prefer not to answer",
                countryOfResidence: "United States",
                currentSchool:
                  SCHOOLS[index % SCHOOLS.length] ?? "University of Kansas",
                levelOfStudy:
                  LEVELS_OF_STUDY[index % LEVELS_OF_STUDY.length] ??
                  "Undergraduate",
                major: [MAJORS[index % MAJORS.length] ?? "Computer Science"],
                previousHackathons: index % 5,
                shareWithMLH: true,
                receiveEmails: false,
                shareEmailWithSponsors: false,
              },
            };
          }

          return {
            ...shared,
            roleInfo: {},
          };
        },
      );

    if (registrationRows.length > 0) {
      await tx
        .insert(schema.registrationInfo)
        .values(registrationRows)
        .onConflictDoNothing();
    }

    // Seed events
    const eventRows = SEED_EVENTS.map((evt) => {
      const startDate = new Date(
        baseStart.getTime() + evt.offsetHours * 3_600_000,
      );
      const endDate = new Date(
        startDate.getTime() + evt.durationHours * 3_600_000,
      );
      return {
        id: createId(),
        name: evt.name,
        location: evt.location,
        description: evt.description,
        type: evt.type,
        startDate,
        endDate,
      };
    });

    await tx.insert(schema.event).values(eventRows).onConflictDoNothing();

    // Seed hackathon and sponsor challenges
    await tx
      .insert(schema.challenge)
      .values(
        SEED_CHALLENGES.map((c) => ({
          id: c.id,
          name: c.name,
          isSponsor: c.isSponsor,
          description: c.description,
        })),
      )
      .onConflictDoNothing();

    // Seed judgeInfo rows for all 30 judges (split across GENERAL and THEME tracks)
    if (judgeIds.length > 0) {
      await tx
        .insert(schema.judgeInfo)
        .values(
          judgeIds.map((userId, index) => ({
            userId,
            track: (index % 2 === 0 ? "GENERAL" : "THEME") as schema.EventTrack,
          })),
        )
        .onConflictDoNothing();
    }

    // Seed 100 projects, each owned by a distinct hacker (leaving 1 hacker without a project)
    const projectRows: schema.ProjectInsert[] = hackerIds
      .slice(0, PROJECT_COUNT)
      .map((creatorId, index) => {
        const track: schema.EventTrack = index < 50 ? "GENERAL" : "THEME";
        const tablePrefix = track === "GENERAL" ? "G" : "T";
        const tableNumber = String((index % 50) + 1).padStart(2, "0");
        const adjective =
          PROJECT_ADJECTIVES[index % PROJECT_ADJECTIVES.length] ?? "HackKU";
        const noun =
          PROJECT_NOUNS[Math.floor(index / 10) % PROJECT_NOUNS.length] ??
          "Project";
        const challengeIds = [
          SEED_CHALLENGES[index % 3].id,
          ...(index % 4 === 0 ? [SEED_CHALLENGES[3 + (index % 2)].id] : []),
        ];

        return {
          creatorId,
          name: `${adjective} ${noun} #${index + 1}`,
          description: `HackKU27 ${track.toLowerCase()} track submission built by team ${index + 1}.`,
          repoURL: `https://github.com/hackku27/project-${index + 1}`,
          location: `${tablePrefix}-${tableNumber}`,
          track,
          challengeIds,
        };
      });

    if (projectRows.length > 0) {
      await tx.insert(schema.project).values(projectRows);
    }
  });

  console.log(
    `Database seeded successfully! (${TOTAL_USERS} users: ${hackerIds.length} hackers, ${judgeIds.length} judges, ${PROJECT_COUNT} projects)`,
  );
}

main().catch((err) => {
  console.error("Seeding failed:", err);
  process.exit(1);
});
