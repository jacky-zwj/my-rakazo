package app.rakazo.test.phonebridge;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

/**
 * Reports the next GPS fix Android delivers, for checking where a phone believes it is. Needs
 * the location permission granted with {@code pm grant}.
 */
public class ReadLocation extends Instrumentation {
    private static final long WAIT_MS = 8_000;

    @Override
    public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        start();
    }

    @Override
    public void onStart() {
        LocationManager manager = (LocationManager)
                getTargetContext().getSystemService(Context.LOCATION_SERVICE);
        Looper.prepare();
        LocationListener listener = new LocationListener() {
            @Override
            public void onLocationChanged(Location location) {
                Bundle result = outcome("fix");
                result.putString("rakazo.latitude", String.valueOf(location.getLatitude()));
                result.putString("rakazo.longitude", String.valueOf(location.getLongitude()));
                finish(Activity.RESULT_OK, result);
            }

            @Override
            public void onStatusChanged(String provider, int status, Bundle extras) {}

            @Override
            public void onProviderEnabled(String provider) {}

            @Override
            public void onProviderDisabled(String provider) {}
        };
        try {
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0, 0, listener, Looper.myLooper());
            new Handler(Looper.myLooper()).postDelayed(
                    () -> finish(Activity.RESULT_CANCELED, outcome("none")), WAIT_MS);
            Looper.loop();
        } catch (RuntimeException ex) {
            finish(Activity.RESULT_CANCELED, outcome("not_allowed"));
        } finally {
            manager.removeUpdates(listener);
        }
    }

    private Bundle outcome(String result) {
        Bundle bundle = new Bundle();
        bundle.putString("rakazo.result", result);
        return bundle;
    }
}
