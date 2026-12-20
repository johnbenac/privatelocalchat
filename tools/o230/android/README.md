# T3210 disposable WebView

Build from the repository root on Linux with Bash, OpenJDK 21.0.12.1,
curl, unzip, zip, OpenSSL and sha256sum. The build uses Android SDK
Platform 28 revision 6 and Build Tools 36.0.0. It creates a new private
directory under the ignored `work/` folder. It does not install the app.

```bash
(
set -euo pipefail
umask 077
S="$PWD/tools/o230/android"
mkdir -p work
cd "$(mktemp -d "$PWD/work/t3210-android.XXXXXXXX")"
pwd
for file in platform-28_r06.zip build-tools_r36_linux.zip; do
  curl -fsSLO "https://dl.google.com/android/repository/$file"
done
sha256sum -c <<'PINS'
8452dbbf9668a428abb243c4f02a943b7aa83af3cca627629a15c4c09f28e7bd  platform-28_r06.zip
5d9ac77fb6ff43d9da518a337b4fcf8f9097113df531d99ccefe80ef7ce8250b  build-tools_r36_linux.zip
PINS
unzip -q platform-28_r06.zip '*/android.jar'
unzip -q build-tools_r36_linux.zip
B=android-16
J=android-9/android.jar
mkdir classes
java -m jdk.compiler/com.sun.tools.javac.Main -g:none -Xlint:-options \
  -source 8 -target 8 -bootclasspath "$J" -d classes "$S/MainActivity.java"
java -cp "$B/lib/d8.jar" com.android.tools.r8.D8 --lib "$J" --min-api 28 \
  classes/com/cosmoshot/plc/t3210/*.class
"$B/aapt" package -f -M "$S/AndroidManifest.xml" -S "$S/res" -I "$J" -F base.apk
zip -q -0 base.apk classes.dex
"$B/zipalign" -p -f 4 base.apk aligned.apk

trap 'test ! -e disposable.p12 || unlink disposable.p12; unset KS_PASS' EXIT
KS_PASS=$(openssl rand -hex 24)
export KS_PASS
keytool -genkeypair -keystore disposable.p12 -storepass:env KS_PASS \
  -keyalg RSA -keysize 2048 -alias disposable -validity 7 -dname 'CN=Disposable PLC T3210'
"$B/apksigner" sign --ks disposable.p12 --ks-pass env:KS_PASS \
  --v4-signing-enabled false --out t3210.apk aligned.apk
"$B/apksigner" verify --verbose --print-certs t3210.apk
"$B/zipalign" -c 4 t3210.apk
"$B/aapt" dump xmltree t3210.apk AndroidManifest.xml
"$B/aapt" dump xmltree t3210.apk res/xml/network_security_config.xml
sha256sum t3210.apk
)
```

Check for a valid v3 signature, package `com.cosmoshot.plc.t3210`, only
`android.permission.INTERNET`, backup disabled and cleartext restricted to
`127.0.0.1`. The activity and worker allow only GET requests to
`http://127.0.0.1:23210/`, `/sw.js` and `/producer.mjs` on that origin.

Each build uses a fresh signing key that the subshell deletes on exit.
The resulting APK differs from the original private APK. Keep the exact
APK and its SHA-256 with the run evidence. A rebuild cannot update a
copy signed with the earlier key.
