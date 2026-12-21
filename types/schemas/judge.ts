import { z } from "zod";



export const judgeRegistrationSchema = z.object({

  firstName: z.string().min(2, {

    message: "First name must be at least 2 characters.",

  }),

  lastName: z.string().min(2, {

    message: "Last name must be at least 2 characters.",

  }),

  // NOTE: unsure if email is retrieved from elsewhere (e.g. the auth session)

  email: z.email({ message: "Please enter a valid email address." }),

  discordUsername: z.string().optional(),

  company: z.string().optional(),

  tShirtSize: z.enum(["S", "M", "L", "XL", "XXL", "XXXL"]),

  dietaryRestrictions: z.string().optional(),

  specialAccommodations: z.string().optional(),

  resumeUrl: z.any().optional(),



  agreeHackKUCode: z.boolean().refine((value) => value === true, {

    message: "You must agree to the HackKU Code of Conduct.",

  }),

  agreeMLHCode: z.boolean().refine((value) => value === true, {

    message: "You must agree to the MLH Code of Conduct.",

  }),

  shareWithMLH: z.boolean().refine((value) => value === true, {

    message: "You must agree to share your data with MLH and DEV.",

  }),

  photoWaiver: z.boolean().refine((value) => value === true, {

    message: "You must agree to the photo waiver.",

  }),

});



export type JudgeRegistrationData = z.infer<typeof judgeRegistrationSchema>;
