package app.electron.browser;

import static org.junit.Assert.*;

import java.util.*;
import org.json.*;
import org.junit.Test;

public class SecurityTest {
  @Test
  public void originIsExact() {
    assertEquals("https://one.co.uk", Store.origin("https://one.co.uk/login"));
    assertNotEquals(Store.origin("https://one.co.uk"), Store.origin("https://two.co.uk"));
    assertNotEquals(Store.origin("http://one.co.uk"), Store.origin("https://one.co.uk"));
    assertNotEquals(Store.origin("https://one.co.uk:444"), Store.origin("https://one.co.uk"));
    assertEquals("https://one.test", Store.origin("https://one.test:443"));
    assertEquals("", Store.origin("file:///etc/passwd"));
  }

  @Test
  public void csvPreservesWhitespace() {
    var rows =
        Store.csv("url,username,password\r\nhttps://a.test,\" user \",\"  p,\"\"q\"\"  \"\r\n");
    assertEquals(" user ", rows.get(1).get(1));
    assertEquals("  p,\"q\"  ", rows.get(1).get(2));
  }

  @Test
  public void csvPreservesEmbeddedNewlines() {
    var rows = Store.csv("url,username,password\nhttps://a.test,u,\"a\nb\"");
    assertEquals("a\nb", rows.get(1).get(2));
  }

  @Test
  public void supportsSixProtocolFamilies() throws Exception {
    String vm =
        Base64.getEncoder()
            .encodeToString(
                "{\"add\":\"example.test\",\"port\":443,\"id\":\"uuid\",\"net\":\"ws\",\"tls\":\"tls\"}"
                    .getBytes());
    String ss = Base64.getEncoder().encodeToString("chacha20-ietf-poly1305:p@ss:word".getBytes());
    for (String link :
        new String[] {
          "vless://uuid@example.test:443?security=tls&type=ws",
          "vmess://" + vm,
          "trojan://password@example.test:443",
          "ss://" + ss + "@example.test:443",
          "socks5://user:pass@example.test:1080",
          "https://user:pass@example.test:443"
        }) {
      JSONObject c = VpnConfig.config(link, 10808, 10809, true);
      assertEquals(2, c.getJSONArray("inbounds").length());
      assertEquals("127.0.0.1", c.getJSONArray("inbounds").getJSONObject(0).getString("listen"));
      assertEquals("proxy", c.getJSONArray("outbounds").getJSONObject(0).getString("tag"));
    }
  }

  @Test
  public void realityRequiresPublicKey() {
    assertThrows(
        Exception.class, () -> VpnConfig.outbound("vless://id@example.test:443?security=reality"));
  }

  @Test
  public void defaultPortsAndCredentials() throws Exception {
    JSONObject e =
        VpnConfig.outbound("https://user:pass@example.test")
            .getJSONObject("settings")
            .getJSONArray("servers")
            .getJSONObject(0);
    assertEquals(443, e.getInt("port"));
    assertEquals("pass", e.getJSONArray("users").getJSONObject(0).getString("pass"));
  }

  @Test
  public void subtitlesHaveCorrectTiming() throws Exception {
    JSONArray c =
        MediaTools.cues(
            new JSONObject(
                "{\"events\":[{\"tStartMs\":1000,\"dDurationMs\":2000,\"segs\":[{\"utf8\":\"Привет\"}]}]}"));
    assertEquals(1, c.length());
    assertEquals(1, c.getJSONObject(0).getDouble("start"), .001);
    assertEquals(3, c.getJSONObject(0).getDouble("end"), .001);
  }
}
