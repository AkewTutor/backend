import { z } from 'zod';

export const provideJitsiLinkSchema = z.object({
  body: z.object({
    // Only web links: the URL is rendered as a clickable link for students, so
    // schemes such as javascript: must never be accepted.
    jitsiLinkUrl: z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), 'Link must start with http:// or https://'),
  }),
});
