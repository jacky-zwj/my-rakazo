import { requestLocationPermission, setLocationReporting } from "../devices/location-report";
import { accountRpcQuery, useSave } from "../query/query";
import { useScreenQuery } from "../query/screen-query";
import { ACCOUNT_SETTINGS } from "../query/settings-target";

/** The "Share this phone's location" switch: what the server holds, and what turning it does. */
export function useLocationSharing({ onFailed }: { onFailed: (cause: unknown) => void }) {
  const locationRead = accountRpcQuery("location/status");
  const location = useScreenQuery(locationRead).data;
  const change = useSave({
    target: ACCOUNT_SETTINGS,
    save: async (on: boolean, send) => {
      if (on) await requestLocationPermission();
      await setLocationReporting(on, send);
    },
    stale: [locationRead.queryKey],
    onFailed,
  });
  return {
    /** Until the server has answered, the switch is not offered. */
    read: location !== undefined,
    reporting: change.pending ? change.input === true : location?.enabled === true,
    pending: change.pending,
    set: change.run,
  };
}
