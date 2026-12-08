package app.electron.browser;
import org.junit.Test;
import static org.junit.Assert.*;
public class ShieldTest {
  Shield engine(String text){Shield shield=new Shield(null,null,null);shield.compile(text,"");return shield;}
  @Test public void domainBoundaryAndAllowOverride(){Shield s=engine("||ads.example^\n@@||ads.example/allowed^");assertTrue(s.blockCompiled("https://sub.ads.example/a.js","https://site.test"));assertFalse(s.blockCompiled("https://notads.example/a.js","https://site.test"));assertFalse(s.blockCompiled("https://ads.example/allowed/a","https://site.test"));}
  @Test public void scopesAndResourceTypes(){Shield s=engine("/tracking*$script,domain=site.test|~private.site.test");assertTrue(s.blockCompiled("https://cdn.test/tracking.js","https://site.test"));assertFalse(s.blockCompiled("https://cdn.test/tracking.png","https://site.test"));assertFalse(s.blockCompiled("https://cdn.test/tracking.js","https://private.site.test"));assertFalse(s.blockCompiled("https://cdn.test/tracking.js","https://other.test"));}
  @Test public void cachedDecisionsInvalidateAfterRecompile(){Shield s=engine("||ads.example^");assertTrue(s.blockCompiled("https://ads.example/a","https://site.test"));s.compile("","");assertFalse(s.blockCompiled("https://ads.example/a","https://site.test"));}
  @Test public void thirdPartyAndCaseInsensitive(){Shield s=engine("||ads.example^$third-party");assertTrue(s.blockCompiled("https://ADS.example/a","https://site.test"));assertFalse(s.blockCompiled("https://ads.example/a","https://ads.example"));}
}
