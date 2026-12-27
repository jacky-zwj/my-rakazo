import { bestEffort } from "@rakazo/logging/best-effort";
import { useQuery } from "@tanstack/react-query";
import { usePathname } from "expo-router";
import { useEffect } from "react";
import { useAppForeground } from "../platform/app-foreground";
import { accountRpcQuery, queryClient } from "../query/query";
import { startLocationReporting, stopLocationReporting } from "./location-report";

/** Keeps the server told where this phone is, while the owner shares it and the app is on screen. */
export function useLocationReporting(): void {
  const signedIn = usePathname() !== "/sign-in";
  const foreground = useAppForeground();
  const read = accountRpcQuery("location/status");
  const status = useQuery({ ...read, enabled: signedIn }, queryClient);
  const enabled = status.data?.enabled === true;
  useEffect(() => {
    if (!(signedIn && foreground && enabled)) return stopLocationReporting();
    // Reporting was turned on before the app last closed, or ended a moment ago with the app open.
    void bestEffort("share this phone's location", startLocationReporting());
  }, [signedIn, foreground, enabled]);
}
