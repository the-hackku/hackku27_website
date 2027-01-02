// constants.ts
export const event = {
  hackathonName: "HackKU 2027",
  dates: "April 9th - 11th, 2027",
  location: "The University of Kansas School of Engineering",
  country: "US",
  supportEmail: "hack@ku.edu",
  socials: {
    discordInvite: "https://discord.gg/...",
    instagramUrl: "https://instagram.com/hackku",
  },
  dateRanges: ["2027-04-09", "2027-04-10", "2027-04-11"],
  cutoffDate: "2027-04-09T00:00:00.000Z",
  startDate: "2027-04-09T22:00:00.000Z", // 5 PM CDT Friday (check-in open)
  endDate: "2027-04-11T20:00:00.000Z", // 3 PM CDT Sunday (closing ceremony end)
  checkinEventId: "cm6vgqdwr0000l703iuxogwcy",
} as const;

export const judging = {
  lockDuration: 10 * 60 * 1000, // 10 minutes in milliseconds
  lockWarningThreshold: 2 * 60 * 1000, // Warn when <= 2 minutes remain on lock
  pitchCountdownDuration: 5 * 60 * 1000, // 5 minutes in milliseconds
  pitchQuestionPromptAt: 3.5 * 60 * 1000, // 3.5 minutes elapsed -> Q&A reminder
  pitchOvertimeVibrationInterval: 2 * 60 * 1000, // Vibrate every 2 minutes in overtime
  rankingSeed: 20_270_409, // Deterministic Monte Carlo seed for post-Main-Expo finalist shortlists
  questionBank: {
    generic: [
      "What was the hardest technical problem you ran into, and how did you solve it?",
      "If you had another 24 hours to work on this, what would you build or improve next?",
      "Which part of the project are you most proud of building from scratch?",
      "How did your team split up the work over the weekend?",
      "What part of your demo is live right now versus mocked or hardcoded?",
      "Who is the target user for this, and how would they actually discover and use it?",
      "What trade-offs or shortcuts did you have to make to ship before the deadline?",
      "Did you pivot your idea at any point during the hackathon? Why?",
      "What happens if something fails—bad input, offline network, or high traffic?",
      "What did you learn this weekend that you didn't know before HackKU?",
    ],
    general: [
      "How is your solution meaningfully different from existing tools or apps in this space?",
      "Walk me through the architecture—how does data flow from the user to your backend and back?",
      "What makes this technically challenging or novel compared to a standard CRUD app?",
      "How would this scale if 10,000 people started using it tomorrow?",
      "What APIs, models, or libraries did you integrate, and what custom logic did you write on top?",
      "How did you test or validate that your core feature actually works accurately?",
    ],
    theme: [
      "How did the theme shape your core idea rather than just the visual styling?",
      "What creative or unexpected twist did you bring to the theme?",
      "Why does this project belong in the Theme track specifically?",
      "How does the user experience reinforce the theme throughout the demo?",
      "What inspired this particular interpretation of the theme?",
      "If someone used this without knowing the theme, what would stand out most?",
    ],
  },
} as const;

export const i18n = {
  cookieName: "locale",
  supportedLocales: ["en"] as const,
  defaultLocale: "en",
  defaultTimeZone: "America/Chicago",
  cookieMaxAgeSeconds: 60 * 60 * 24 * 365,
} as const;

export type AppLocale = (typeof i18n.supportedLocales)[number];
