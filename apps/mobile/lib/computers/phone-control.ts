import { t } from "@lingui/core/macro";
import { PHONE_PROJECTION_ACTIVE, USER_DEVICE_PATH } from "@rakazo/contracts";
import { readBoundedJsonResponse, requestDeadline } from "@rakazo/core";
import { fetch as streamFetch } from "expo/fetch";
import { captureApiRequestContext, rejectAccountSession } from "../api/api";
import { serverHeaders } from "../api/server-headers";

export class PhoneControlLost extends Error {}
export class PhoneProjectionBlocked extends Error {}

/** Pin every request, including a late release, to the account and server that opened the phone. */
export async function phoneConnection(deviceId: string, bindingId: string) {
  const context = await captureApiRequestContext();
  const base = `${context.apiBase + USER_DEVICE_PATH}/${encodeURIComponent(deviceId)}`;
  const headers = {
    ...serverHeaders(context.apiBase),
    ...context.headers,
    "content-type": "application/json",
  };
  async function post(path: string, body: object, signal: AbortSignal) {
    const response = await streamFetch(`${base}/${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers,
      redirect: "error",
      signal,
    });
    if (response.status === 401) await rejectAccountSession(context);
    return response;
  }
  return {
    bindingId,
    live: (body: object, signal: AbortSignal) => post("phone-live", body, signal),
    applyLive: (body: object, signal: AbortSignal) => post("phone-apply", body, signal),
    async json(path: "phone-control" | "phone-preview" | "phone-apply", body: object) {
      const timeout = requestDeadline(30_000, t`Phone unavailable`);
      try {
        const response = await post(path, body, timeout.signal);
        const result = await readBoundedJsonResponse<unknown>(
          response,
          path === "phone-preview" && response.ok ? 12 * 1024 * 1024 : 4096,
          timeout.signal,
        );
        if (!response.ok) {
          if (
            result &&
            typeof result === "object" &&
            "code" in result &&
            result.code === "CONTROL_UNAVAILABLE"
          )
            throw new PhoneControlLost(t`Phone unavailable`);
          if (
            result &&
            typeof result === "object" &&
            "error" in result &&
            result.error === PHONE_PROJECTION_ACTIVE
          )
            throw new PhoneProjectionBlocked(
              t`Close the projection on the target phone, then try again.`,
            );
          throw new Error(
            result &&
              typeof result === "object" &&
              "error" in result &&
              typeof result.error === "string"
              ? result.error
              : t`Phone unavailable`,
          );
        }
        return result;
      } finally {
        timeout.dispose();
      }
    },
  };
}
export type PhoneConnection = Awaited<ReturnType<typeof phoneConnection>>;
