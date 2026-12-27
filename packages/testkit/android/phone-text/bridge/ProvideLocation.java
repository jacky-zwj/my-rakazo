package app.rakazo.test.phonebridge;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.location.Criteria;
import android.location.Location;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.SystemClock;

/**
 * Feeds Android one mock GPS fix every second until this instrumentation is stopped. The app
 * must be the phone's selected mock location app, or Android refuses the test provider.
 * With {@code -e remove true} it takes an earlier fix off instead.
 */
public class ProvideLocation extends Instrumentation {
    private static final long INTERVAL_MS = 1000;
    private static final float ACCURACY_METERS = 5f;
    private Bundle options;

    @Override
    public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        options = arguments;
        start();
    }

    @Override
    public void onStart() {
        String provider = LocationManager.GPS_PROVIDER;
        LocationManager manager = (LocationManager)
                getTargetContext().getSystemService(Context.LOCATION_SERVICE);
        // A fix stays registered after its provider stops, until it is taken off.
        if ("true".equals(options.getString("remove"))) {
            try {
                manager.removeTestProvider(provider);
                finish(Activity.RESULT_OK, outcome("removed"));
            } catch (RuntimeException ex) {
                finish(Activity.RESULT_CANCELED, outcome("not_allowed"));
            }
            return;
        }
        String outcome = "invalid";
        try {
            double latitude = Double.parseDouble(String.valueOf(options.get("latitude")));
            double longitude = Double.parseDouble(String.valueOf(options.get("longitude")));
            if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
                throw new IllegalArgumentException("Fix outside the globe");
            }
            outcome = "not_allowed";
            manager.addTestProvider(provider, false, false, false, false,
                    true, true, true, Criteria.POWER_LOW, Criteria.ACCURACY_FINE);
            manager.setTestProviderEnabled(provider, true);
            sendStatus(0, outcome("providing"));
            while (true) {
                Location fix = new Location(provider);
                fix.setLatitude(latitude);
                fix.setLongitude(longitude);
                fix.setAccuracy(ACCURACY_METERS);
                fix.setTime(System.currentTimeMillis());
                fix.setElapsedRealtimeNanos(SystemClock.elapsedRealtimeNanos());
                manager.setTestProviderLocation(provider, fix);
                SystemClock.sleep(INTERVAL_MS);
            }
        } catch (RuntimeException ex) {
            finish(Activity.RESULT_CANCELED, outcome(outcome));
        }
    }

    private Bundle outcome(String result) {
        Bundle bundle = new Bundle();
        bundle.putString("rakazo.result", result);
        return bundle;
    }
}
