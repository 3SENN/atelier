# %APP_NAME%: design brief

- **Who and the one job:** someone using phones as game controllers: scan a code, tilt, press buttons.
- **Build:** kit; the app runs its own web server on the Wi-Fi (permissions.server) and serves phone/ to the phones.
- **Layout:** the join card (QR code, address, four steps) and one card per phone with its tilt, its buttons and Buzz.
- **States:** starting, waiting for phones, phones joined, a phone's motion arriving. The test hook reports whether it's serving and how many phones joined.
