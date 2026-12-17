package com.dropxlogistics.one.location;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.webkit.CookieManager;
import androidx.core.app.NotificationManagerCompat;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Map;
import org.json.JSONObject;

/** Uses the same authenticated shift decision as the DropX One WebView. */
public final class PunchSync {
  private PunchSync() {}
  static final String RECHECK = "com.dropxlogistics.one.RECHECK_PUNCH";
  private static boolean visible(Context context, String id) {
    if (Build.VERSION.SDK_INT < 26) return true;
    android.app.NotificationChannel channel = context.getSystemService(android.app.NotificationManager.class)
        .getNotificationChannel(id);
    return channel == null || channel.getImportance() != android.app.NotificationManager.IMPORTANCE_NONE;
  }

  static boolean allowed(Context context) {
    return TrackingPrefs.hasShownInitialConsent(context)
      && visible(context, "dropx_one_location_tracking")
      && DropxOnePlugin.hasMandatoryLocationAccess(context)
      && NotificationManagerCompat.from(context).areNotificationsEnabled()
      && PunchPolicy.ORIGIN.equals(TrackingPrefs.serverUrl(context));
  }

  public static boolean matches(Context context, Map<String,String> data, long sent) {
    return PunchPolicy.matches(data, TrackingPrefs.accountId(context), TrackingPrefs.profileType(context),
        sent, System.currentTimeMillis());
  }

  // Only called after the existing user-visible punch notification has been posted.
  public static void refresh(Context context, Map<String,String> data, long sent, boolean highPriority) {
    if (!PunchPolicy.mayWake(matches(context, data, sent), highPriority, TrackingPrefs.automatic(context),
        allowed(context), visible(context, "dropx_one_notifications"))) return;
    Intent intent = new Intent(context, LocationTrackingService.class).setAction(RECHECK)
      .putExtra("account", data.get("accountId")).putExtra("type",data.get("profileType"));
    try {
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
      else context.startService(intent);
    } catch (RuntimeException denied) {
      // Android can deny the background launch. The punch notification still opens One.
      android.util.Log.w("DropxPunch", "Open DropX One to check the shift.");
    }
  }

  static boolean same(Context c, String account, String type) {
    return account.equals(TrackingPrefs.accountId(c)) && type.equals(TrackingPrefs.profileType(c));
  }

  // Worker thread only. Never send coordinates or follow redirects during this check.
  enum Shift { OPEN, CLOSED, RETRY }
  static Shift check(Context context, String account, String type) {
    if (!PunchPolicy.people(type) || account.isEmpty() || !same(context,account,type) || !allowed(context)) return Shift.CLOSED;
    HttpURLConnection connection = null;
    try {
      String cookie = CookieManager.getInstance().getCookie(PunchPolicy.ORIGIN);
      if (!PunchPolicy.hasSession(cookie)) return Shift.CLOSED;
      URL url = new URL(PunchPolicy.ORIGIN + "/api/connect/attendance/punch?accountId="
        + URLEncoder.encode(account,"UTF-8") + "&profileType=" + type);
      connection = (HttpURLConnection)url.openConnection();
      connection.setInstanceFollowRedirects(false);
      connection.setUseCaches(false);
      connection.setConnectTimeout(4500);
      connection.setReadTimeout(6500);
      connection.setRequestProperty("Cookie",cookie);
      connection.setRequestProperty("Cache-Control","no-store");
      int status = connection.getResponseCode();
      if (PunchPolicy.transientStatus(status)) return Shift.RETRY;
      if (status != 200) return Shift.CLOSED;
      try (java.util.Scanner input = new java.util.Scanner(connection.getInputStream(), "UTF-8").useDelimiter("\\A")) {
        if (!input.hasNext()) return Shift.CLOSED;
        return Boolean.TRUE.equals(new JSONObject(input.next()).getJSONObject("shift").opt("trackingOpen")) ? Shift.OPEN : Shift.CLOSED;
      }
    } catch (java.io.IOException temporary) {
      return Shift.RETRY;
    } catch (Exception unavailable) {
      return Shift.CLOSED;
    } finally {
      if (connection!=null) connection.disconnect();
    }
  }
}
