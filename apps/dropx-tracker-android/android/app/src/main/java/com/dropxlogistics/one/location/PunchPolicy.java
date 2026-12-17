package com.dropxlogistics.one.location;

import java.util.Map;

/** A punch is a hint to refresh attendance. It never authorizes a location read. */
final class PunchPolicy {
  static final String ORIGIN = "https://one.dropxlogistics.com";
  static boolean people(String type) {
    return "employee".equals(type) || "contractor".equals(type);
  }

  static boolean matches(Map<String,String> data, String account, String type, long sent, long now) {
    String punch = data.get("punchId");
    return people(type) && account != null && !account.isEmpty() && account.equals(data.get("accountId"))
      && type.equals(data.get("profileType")) && punch != null
      && punch.matches("(?i)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
      && ("in".equals(data.get("punchType")) || "out".equals(data.get("punchType")))
      && sent > 0 && sent <= now + 60000 && now - sent <= 15 * 60000;
  }

  static boolean hasSession(String cookie) {
    if (cookie == null) return false;
    boolean signedIn = false;
    for (String part : cookie.split(";")) {
      String pair = part.trim();
      if (pair.startsWith("dropx_connect_preview_v1=")) return false;
      if (pair.matches("dropx_connect_session=.+")) signedIn = true;
    }
    return signedIn;
  }
  static boolean mayWake(boolean matches, boolean highPriority, boolean optedIn,
                         boolean allowed, boolean channelVisible) {
    return matches && highPriority && optedIn && allowed && channelVisible;
  }
  static boolean transientStatus(int status) {
    return status == 408 || status == 429 || (status >= 500 && status <= 599);
  }
  static long retryDelay(int attempt) {
    return attempt >= 0 && attempt < 3 ? 15000L << attempt : 0L;
  }
  static boolean accepted(int status, Object ok, Object skipped) {
    return status == 200 && Boolean.TRUE.equals(ok) && (skipped == null || Boolean.FALSE.equals(skipped));
  }
  static boolean usable(long ageMs, float accuracy, boolean mock) {
    return !mock && ageMs >= 0 && ageMs <= 90000 && accuracy > 0 && accuracy <= 100;
  }
}
