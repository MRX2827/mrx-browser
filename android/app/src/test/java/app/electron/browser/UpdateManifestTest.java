package app.electron.browser;
import org.junit.Test;
import static org.junit.Assert.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.json.*;
public class UpdateManifestTest {
 String resource(String name)throws Exception{try(InputStream in=getClass().getResourceAsStream("/"+name)){return new String(in.readAllBytes(),StandardCharsets.UTF_8);}}
 @Test public void validSignatureAndFields()throws Exception{UpdateManifest value=UpdateManifest.verify(resource("update-test.json"),resource("update-test-public.pem"));assertEquals("1.6.1",value.version);assertEquals(161,value.androidVersionCode);assertTrue(value.assets.has("android-arm64"));}
 @Test public void payloadModificationIsRejected()throws Exception{JSONObject envelope=new JSONObject(resource("update-test.json"));JSONObject payload=new JSONObject(new String(Base64.getDecoder().decode(envelope.getString("payload")),StandardCharsets.UTF_8));payload.put("version","9.9.9");envelope.put("payload",Base64.getEncoder().encodeToString(payload.toString().getBytes(StandardCharsets.UTF_8)));assertThrows(Exception.class,()->UpdateManifest.verify(envelope.toString(),resource("update-test-public.pem")));}
 @Test public void damagedSignatureIsRejected()throws Exception{JSONObject envelope=new JSONObject(resource("update-test.json"));byte[] signature=Base64.getDecoder().decode(envelope.getString("signature"));signature[0]^=1;envelope.put("signature",Base64.getEncoder().encodeToString(signature));assertThrows(Exception.class,()->UpdateManifest.verify(envelope.toString(),resource("update-test-public.pem")));}
 @Test public void versionsAreComparedNumerically()throws Exception{assertTrue(UpdateManifest.compare("1.10.0","1.9.9")>0);assertTrue(UpdateManifest.compare("1.5.0","1.6.0")<0);assertEquals(0,UpdateManifest.compare("1.6.0","1.6.0"));assertThrows(Exception.class,()->UpdateManifest.parts("1.6.0-beta"));}
 @Test public void oversizedInputIsRejected(){assertThrows(Exception.class,()->UpdateManifest.verify("x".repeat(262145),""));}
}
