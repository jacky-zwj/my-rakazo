import type { ConnectorTool } from "@rakazo/adapter-kit";
import { PHONE_NAVIGATION_TOOL } from "@rakazo/contracts";
import { z } from "zod";

export { PHONE_NAVIGATION_TOOL };

export const PHONE_SCROLL_LIMIT = 8;

export const phoneNavigationArgs = z
  .strictObject({
    apps: z.array(z.string().min(1).max(128)).min(1).max(4),
    scroll: z
      .strictObject({
        direction: z.enum(["up", "down"]),
        count: z.number().int().min(1).max(PHONE_SCROLL_LIMIT),
      })
      .optional(),
    replace_text: z.string().max(4096).optional(),
    enter_text: z.string().max(4096).optional(),
    return_home: z.boolean().optional(),
  })
  .refine(({ apps, scroll, replace_text, enter_text }) =>
    replace_text === undefined && enter_text === undefined
      ? !scroll || apps.length === 1
      : apps.length === 1 && !scroll && (replace_text === undefined || enter_text === undefined),
  );

export function phoneNavigationTool(
  apps?: readonly { name: string; textInput?: true }[],
): ConnectorTool {
  // A fixture app has its field focused; in any other app the phone model finds the field.
  const focused = apps?.filter((app) => app.textInput).map((app) => app.name) ?? [];
  const found = apps?.filter((app) => !app.textInput).map((app) => app.name) ?? [];
  return {
    name: PHONE_NAVIGATION_TOOL,
    description:
      "Open the selected phone apps in order. Can scroll within a single selected app, enter text into one of them, or return to the phone home screen.",
    deferred: false,
    inputSchema: {
      type: "object",
      properties: {
        apps: {
          type: "array",
          items: { type: "string", ...(apps && { enum: apps.map((app) => app.name) }) },
          minItems: 1,
          maxItems: 4,
        },
        scroll: {
          type: "object",
          description: "Scroll within one selected app when requested. Use exactly one app.",
          properties: {
            direction: {
              type: "string",
              enum: ["up", "down"],
              description: "Direction through the content.",
            },
            count: { type: "integer", minimum: 1, maximum: PHONE_SCROLL_LIMIT },
          },
          required: ["direction", "count"],
          additionalProperties: false,
        },
        ...(focused.length && {
          replace_text: {
            type: "string",
            maxLength: 4096,
            description: `Replace the focused text field with the exact text requested by the user. An empty string clears the field. Use one of ${JSON.stringify(focused)} and omit scroll and enter_text.`,
          },
        }),
        ...(found.length && {
          enter_text: {
            type: "string",
            maxLength: 4096,
            description: `Enter the exact text requested by the user into this app's search box or text field; the phone model finds the field first. Use one of ${JSON.stringify(found)}, and omit scroll and replace_text.`,
          },
        }),
        return_home: {
          type: "boolean",
          description: "Return to the phone home screen at the end.",
        },
      },
      required: ["apps"],
      additionalProperties: false,
    },
  };
}
