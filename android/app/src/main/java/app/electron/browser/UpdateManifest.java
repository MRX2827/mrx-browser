package app.electron.browser;

import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.*;
import org.json.*;

/** Shared wire format: verify exact signed bytes before interpreting any release fields. */
final class UpdateManifest {
  static final String REPOSITORY="MRX2827/mrx-browser";
  static final String ENDPOINT="https://github.com/"+REPOSITORY+"/releases/latest/download/update.json";
  final String version,notes;
  final long androidVersionCode;
  final JSONObject assets;
  private UpdateManifest(JSONObject value)throws Exception{version=value.getString("version");notes=value.getString("notes");androidVersionCode=value.getLong("androidVersionCode");assets=value.getJSONObject("assets");}
  static int[] parts(String version)throws Exception{if(version==null||!version.matches("[0-9]{1,5}\\.[0-9]{1,5}\\.[0-9]{1,5}"))throw new Exception("Неверная версия обновления");return Arrays.stream(version.split("\\.")).mapToInt(Integer::parseInt).toArray();}
  static int compare(String a,String b)throws Exception{int[] x=parts(a),y=parts(b);for(int i=0;i<3;i++)if(x[i]!=y[i])return Integer.compare(x[i],y[i]);return 0;}
  static byte[] decode(String value,int limit)throws Exception{if(value==null||value.length()>limit*2||value.length()%4!=0||!value.matches("[A-Za-z0-9+/]*={0,2}"))throw new Exception("Повреждён манифест");byte[] bytes=Base64.getDecoder().decode(value);if(bytes.length>limit)throw new Exception("Манифест слишком большой");return bytes;}
  static UpdateManifest verify(String text,String pem)throws Exception{
    if(text.getBytes(StandardCharsets.UTF_8).length>262144)throw new Exception("Манифест слишком большой");JSONObject envelope=new JSONObject(text);if(envelope.optInt("schema")!=1)throw new Exception("Формат обновления не поддерживается");
    byte[] payload=decode(envelope.getString("payload"),262144),signature=decode(envelope.getString("signature"),1024);
    String encoded=pem.replace("-----BEGIN PUBLIC KEY-----","").replace("-----END PUBLIC KEY-----","").replaceAll("\\s","");
    PublicKey publicKey=KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(encoded)));
    Signature verifier=Signature.getInstance("SHA256withRSA");verifier.initVerify(publicKey);verifier.update(payload);if(!verifier.verify(signature))throw new Exception("Подлинность обновления не подтверждена");
    JSONObject value=new JSONObject(new String(payload,StandardCharsets.UTF_8));parts(value.getString("version"));if(value.optInt("schema")!=1||!REPOSITORY.equals(value.optString("repository")))throw new Exception("Другой источник обновления");
    double code=value.getDouble("androidVersionCode");if(!Double.isFinite(code)||code!=Math.rint(code)||code<=0||code>Integer.MAX_VALUE)throw new Exception("Неверная версия Android");
    if(!(value.get("notes") instanceof String)||value.getString("notes").length()>12000)throw new Exception("Неверное описание");
    JSONObject assets=value.getJSONObject("assets");Iterator<String> keys=assets.keys();
    while(keys.hasNext()){
      String platform=keys.next(),extension;
      switch(platform){case "android-arm64":extension=".apk";break;case "mac-x64":extension=".zip";break;case "win-x64":case "win-portable":extension=".exe";break;default:throw new Exception("Неверная платформа");}
      JSONObject asset=assets.getJSONObject(platform);String name=asset.getString("name");double size=asset.getDouble("size");
      if(!name.matches("MRX-[A-Za-z0-9.-]+")||!name.startsWith("MRX-"+value.getString("version")+"-")||!name.endsWith(extension)||!Double.isFinite(size)||size<=0||size>2147483648d||size!=Math.rint(size)||!asset.getString("sha256").matches("[a-f0-9]{64}"))throw new Exception("Неверный файл обновления");
      if(!asset.getString("url").equals("https://github.com/"+REPOSITORY+"/releases/download/v"+value.getString("version")+"/"+name))throw new Exception("Неверный адрес обновления");
    }
    return new UpdateManifest(value);
  }
}
