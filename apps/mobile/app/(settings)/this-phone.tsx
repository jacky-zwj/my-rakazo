import { useLingui } from "@lingui/react/macro";
import { APP_USAGE_TODAY } from "@rakazo/contracts";
import { Alert, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
  useStackedSettings,
} from "../../components/settings/settings-group";
import { errorText } from "../../lib/api/user-error";
import {
  appUsageSupported,
  hasUsageAccess,
  openUsageAccessSettings,
} from "../../lib/devices/app-usage";
import { readThisPhone, setAppUsageGrant } from "../../lib/devices/paired-phone";
import { useSideInsets } from "../../lib/layout/side-insets";
import { useThemedStyles } from "../../lib/native/native";
import { accountQuery, queryClient, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { useLocationSharing } from "../../lib/settings/location-sharing";
import { createSettingsPageStyles } from "../../lib/settings/settings-page-styles";

export default function ThisPhone() {
  const sideInsets = useSideInsets();
  const { t } = useLingui();
  const styles = useThemedStyles(createSettingsPageStyles);
  const stacked = useStackedSettings();
  // Read again on return from Android's settings, where Usage access is turned on.
  const phoneRead = accountQuery("thisPhone", readThisPhone);
  const phone = useScreenQuery(phoneRead).data;
  // Pairing is not an rpc, so this save also writes through the pairing route.
  const change = useSave({
    target: ACCOUNT_SETTINGS,
    save: async (granted: boolean, send) => {
      const saved = await setAppUsageGrant(granted, send);
      queryClient.setQueryData(phoneRead.queryKey, { ...saved, usageAccess: hasUsageAccess() });
      return saved;
    },
    stale: [phoneRead.queryKey],
    onSaved: (_saved, granted) => {
      if (granted && !hasUsageAccess()) openUsageAccessSettings();
    },
    onFailed: (cause) => Alert.alert(t`This phone`, errorText(cause, t`Could not save`)),
  });
  const granted = change.pending
    ? change.input === true
    : Boolean(phone?.grants.includes(APP_USAGE_TODAY));
  const location = useLocationSharing({
    onFailed: (cause) => Alert.alert(t`This phone`, errorText(cause, t`Could not save`)),
  });

  return (
    <SafeAreaView edges={["bottom"]} style={styles.screen}>
      <ScrollView
        style={sideInsets}
        contentContainerStyle={[styles.content, stacked && styles.compactContent]}
        contentInsetAdjustmentBehavior="automatic"
      >
        {appUsageSupported && phone ? (
          <SettingsGroup>
            <SettingsSwitch
              label={t`Let bots read app usage`}
              value={granted}
              disabled={change.pending}
              onChange={(next) => change.run(next)}
            />
            {granted && !phone.usageAccess && !change.pending ? (
              <SettingsRow
                title={t`Allow usage access`}
                chevron="right"
                onPress={() => openUsageAccessSettings()}
              />
            ) : null}
          </SettingsGroup>
        ) : null}
        {location.read ? (
          <SettingsGroup>
            <SettingsSwitch
              label={t`Share this phone's location`}
              detail={t`Phone tasks start from where this phone is, while Rakazo is open.`}
              value={location.reporting}
              disabled={location.pending}
              onChange={(next) => location.set(next)}
            />
          </SettingsGroup>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
