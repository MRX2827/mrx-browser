# Выпуск обновлений MRX после форматирования

Код: https://github.com/MRX2827/mrx-browser. Сборки: GitHub Releases. Сохранённые ключи находятся на флешке в одной папке **MRX-КЛЮЧИ**. Для выпуска обновления нужны оба прежних ключа: Android keystore и OTA RSA. Пароли находятся в приватном архиве рядом с ключами; в Git их не добавляют.

1. Восстановите исходники и приватный архив. Установите Node, JDK 21, Android SDK 36 / build-tools 36 и GitHub CLI; войдите через `gh auth login`.
2. Измените `package.json`/`package-lock.json` и Android `versionName`; увеличьте Android `versionCode`. Например, после 1.6.0 / 160 выпускайте 1.6.1 / 161. Сохраните прежние applicationId, сертификат APK и `ota-public.pem`.
3. Запустите `npm ci`, `npm test`, Android unit tests / lint. Соберите Mac Intel, Windows x64 и Android ARM64 по README.
4. Подпишите Android APK прежним `android-release.jks`, alias `electron-release`. Используйте zipalign перед подписью. Пароль передаётся apksigner через файл, а не пишется в команду:

```sh
zipalign -p -f 4 app-release-unsigned.apk aligned.apk
apksigner sign --ks "/путь/к/ключам/android-release.jks" \
  --ks-key-alias electron-release \
  --ks-pass "file:/путь/к/ключам/android-key-password.txt" \
  --out MRX-1.6.1-android-arm64.apk aligned.apk
apksigner verify --verbose --print-certs MRX-1.6.1-android-arm64.apk
```

5. Подготовьте одну папку релиза со следующими именами, подставив новую версию:

- `MRX-1.6.1-android-arm64.apk`
- `MRX-1.6.1-mac-x64.dmg` — ручная установка
- `MRX-1.6.1-mac-x64.zip` — OTA: внутри ровно MRX.app, без __MACOSX
- `MRX-1.6.1-win-x64.exe` — NSIS
- `MRX-1.6.1-portable.exe`
- `MRX-1.6.1-sources.zip`
- `RELEASE-NOTES.txt` — описание изменений обычным текстом

На Mac создайте OTA ZIP так:

```sh
ditto -c -k --keepParent --norsrc dist/mac/MRX.app release/MRX-1.6.1-mac-x64.zip
```

6. Подпишите точные размеры и SHA-256 всех OTA-файлов прежним OTA-ключом:

```sh
export MRX_OTA_PRIVATE_KEY_FILE="/путь/к/ключам/ota-release-private.pem"
export MRX_OTA_PASSWORD_FILE="/путь/к/ключам/ota-key-password.txt"
node scripts/create-update.cjs release
```

Скрипт сверяет приватный ключ с публичным ключом исходников. Появятся `update.json` и `SHA256SUMS.txt`. После подписи файлы не изменять.

7. Сохраните исходники в Git и создайте тег новой версии. Загрузите его на GitHub, затем опубликуйте релиз:

```sh
git add .
git commit -m "MRX 1.6.1"
git tag -a v1.6.1 -m "MRX 1.6.1"
git push origin HEAD
git push origin v1.6.1
node scripts/publish-release.cjs release
```

Скрипт сначала создаёт черновик, загружает только разрешённые файлы, сверяет размеры и серверные SHA-256, затем делает релиз публичным Latest. Незавершённый набор не становится доступным клиентам OTA. Если публикация прервалась, черновик остаётся на GitHub: исправьте загрузку/удалите незавершённый черновик перед повтором скрипта.

## Как обновляются приложения

MRX 1.6+ проверяет обновления при открытом браузере не чаще одного раза в сутки; ручная проверка есть в меню обновлений. Баннер появляется только для более новой версии. После нажатия файл скачивается, проверяется подпись/контрольная сумма, затем отдельно предлагается установка. Закрытие или сворачивание останавливает загрузку; службы и автозапуск не создаются.

Android проверяет package name, versionCode и прежний сертификат APK, затем показывает системное разрешение/установщик. Mac проверяет bundle ID/версию, готовит новую копию на том же томе, после выхода заменяет приложение с резервной копией. Windows запускает проверенный NSIS либо заменяет portable после выхода.

Версии 1.5 и раньше ещё не умеют OTA: их нужно один раз обновить вручную до 1.6 или новее. Системные запросы Android и разрешения macOS/Windows остаются обязательными. Потеря Android-ключа лишает возможности обновлять прежнюю APK; потеря OTA-ключа потребует отдельного перехода доверия. Поэтому сохраните приватный архив отдельно от компьютера.
