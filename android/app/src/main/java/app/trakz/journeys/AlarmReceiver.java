package app.trakz.journeys;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 15 minutes before a journey (and after the phone restarts): start following it. */
public class AlarmReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        TrackerService.schedule(c);
    }
}
