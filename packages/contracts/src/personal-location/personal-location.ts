import * as z from "zod";

export const LocationActions = { get_current_location: z.strictObject({}) };

export const LocationOperation = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("get_current_location"),
    input: LocationActions.get_current_location,
  }),
]);
export type LocationOperation = z.infer<typeof LocationOperation>;

/** One fix from a device the owner carries. The Mac tool keeps it for the run that asked; the
 * phone app's reports stay stored until the owner turns reporting off. */
export const LocationFix = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyMeters: z.number().positive().optional(),
  capturedAt: z.iso.datetime({ offset: true }),
});
export type LocationFix = z.infer<typeof LocationFix>;

export const LocationResults = { get_current_location: LocationFix };

/** A reported fix older than this is where the person was, not where they are. */
export const LOCATION_REPORT_MAX_AGE_MS = 2 * 60_000;
/** A phone task applies a stored fix only when it is this fresh. */
export const LOCATION_FRESH_FOR_MS = 15 * 60_000;
/** A stored fix nobody has refreshed for this long is deleted. */
export const LOCATION_RETENTION_MS = 7 * 24 * 60 * 60_000;

/** Whether the owner's phone app reports their location, and when it last did. No coordinates. */
export const UserLocationStatus = z.object({
  enabled: z.boolean(),
  updatedAt: z.iso.datetime().nullable(),
});
export type UserLocationStatus = z.infer<typeof UserLocationStatus>;
