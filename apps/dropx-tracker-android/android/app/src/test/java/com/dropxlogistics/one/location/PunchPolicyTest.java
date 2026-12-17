package com.dropxlogistics.one.location;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;
import static org.junit.Assert.*;

public class PunchPolicyTest {
  private final long now = 1000000000L;
  private Map<String,String> notice() {
    Map<String,String> m = new HashMap<>();
    m.put("punchId","00000000-0000-4000-8000-000000000001");
    m.put("accountId","one");
    m.put("profileType","employee");
    m.put("punchType","in");
    return m;
  }
  @Test public void bothDirectionsCheckCurrentState(){
    Map<String,String> m=notice();
    assertTrue(PunchPolicy.matches(m,"one","employee",now,now));
    m.put("punchType","out");
    assertTrue(PunchPolicy.matches(m,"one","employee",now,now));
    m.put("profileType","contractor");
    assertTrue(PunchPolicy.matches(m,"one","contractor",now,now));
  }
  @Test public void ignoreForeignAccountOrNonPunch(){
    Map<String,String> m=notice();
    assertFalse(PunchPolicy.matches(m,"two","employee",now,now));
    assertFalse(PunchPolicy.matches(m,"one","contractor",now,now));
    m.remove("punchId");
    assertFalse(PunchPolicy.matches(m,"one","employee",now,now));
    assertFalse(PunchPolicy.people("workforce"));
  }
  @Test public void noOldOrFutureWake(){
    assertFalse(PunchPolicy.matches(notice(),"one","employee",now-901000,now));
    assertFalse(PunchPolicy.matches(notice(),"one","employee",now+70000,now));
  }
  @Test public void noPreviewOrEmptySession(){
    assertFalse(PunchPolicy.hasSession(null));
    assertFalse(PunchPolicy.hasSession("dropx_connect_session="));
    assertFalse(PunchPolicy.hasSession("dropx_connect_session=test; dropx_connect_preview_v1=demo"));
    assertTrue(PunchPolicy.hasSession("test=ok; dropx_connect_session=test"));
  }
  @Test public void ignoreCachedMockImprecise(){
    assertFalse(PunchPolicy.usable(100000,8,false));
    assertFalse(PunchPolicy.usable(10,8,true));
    assertFalse(PunchPolicy.usable(10,101,false));
    assertTrue(PunchPolicy.usable(1000,15,false));
  }
  @Test public void skippedIsNotSuccess(){
    assertFalse(PunchPolicy.accepted(200,true,true));
    assertFalse(PunchPolicy.accepted(200,null,null));
    assertFalse(PunchPolicy.accepted(401,true,null));
    assertTrue(PunchPolicy.accepted(200,true,null));
  }
  @Test public void retryOnlyTemporaryResponses() {
    assertTrue(PunchPolicy.transientStatus(408));
    assertTrue(PunchPolicy.transientStatus(429));
    assertTrue(PunchPolicy.transientStatus(503));
    for (int code : new int[]{200,302,400,401,403,404}) assertFalse(PunchPolicy.transientStatus(code));
  }
  @Test public void backoffHasAHardStop() {
    assertEquals(15000L, PunchPolicy.retryDelay(0));
    assertEquals(30000L, PunchPolicy.retryDelay(1));
    assertEquals(60000L, PunchPolicy.retryDelay(2));
    assertEquals(0L, PunchPolicy.retryDelay(3));
  }
  @Test public void automaticRequiresAllFiveChecks() {
    for (int mask = 0; mask < 32; mask++) {
      assertEquals(mask == 31, PunchPolicy.mayWake((mask&1)!=0, (mask&2)!=0, (mask&4)!=0,
          (mask&8)!=0, (mask&16)!=0));
    }
  }
}
