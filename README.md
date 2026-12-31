# 🍐❤️ PearCare

**Private care reminders for Android and iOS.**

PearCare reminds you, or someone you look after, to take pills, move and eat, in a voice you pick. It works for yourself, someone else, a child or a pet. There is no account and no ads, and your care log stays on your own phones and the phones you choose to share it with.

Part of the [PeerLoom](https://peerloomllc.com) suite of account-free, peer-to-peer apps.

---

## Download

- **Android:** [Zapstore](https://zapstore.dev) or the APK from [GitHub Releases](../../releases)
- **iPhone:** [App Store](https://apps.apple.com/us/app/pearcare-care-reminders/id6841224611)
- **Google Play:** in early testing. [Join the tester list](https://groups.google.com/g/pearcare-testers) with the Google account you use on the Play Store

---

## Features

- **Reminders in a voice you pick** - pills, movement, meals and tasks, worded the way you like
- **Took it and Later on the reminder** - tap right on the notification, even when the app is closed
- **More than one person on one phone** - yourself, someone else, a child or a pet, each with their own plan
- **Did it** - note medicines and tasks as they happen, with a 14-day care log
- **Can see** - family can see whether pills were taken that day. They cannot change anything, and you can stop sharing any time
- **Can help** - a helper can mark pills and tasks done from their own phone, once you approve them. You can stop it any time, and a helper can leave on their own
- **Your own devices** - link a second phone or tablet and they stay in step
- **Travel** - your reminders keep their clock time when you change time zone, and someone you look after stays on their own time until you say they are with you
- **Easy to read** - four text sizes and a light or dark look
- **No accounts** - your identity is a key pair made on your phone, not an email or phone number

---

## How It Works

PearCare uses **peer-to-peer technology** built on [Hypercore Protocol](https://hypercore-protocol.org) to sync directly between your own devices and the people you share with.

### No servers
PearCare has no central server. Your care log is not stored with PeerLoom or anyone else.

### Separate stores for separate people
- Your **care log** syncs between your own devices and the helpers you approve. Only your own devices can add or remove a helper.
- Each **Can see** share is a separate store that holds only what you chose to show. A viewer can read it but never change your care log.
- When you stop a helper, PearCare moves the care log to a fresh store with new keys, so the removed phone gets nothing new.

### How sync works
When phones are online at the same time, on the same Wi-Fi or anywhere on the internet, they find each other through a distributed hash table (DHT), much like BitTorrent, and sync directly. If two phones cannot reach each other directly, a PeerLoom relay passes on the encrypted data. The relay cannot read it. You can turn this off with "Connect anywhere" in Settings > Connection.

### Backup File
One file, locked with a password you choose, holds the people you look after, their medicines and the whole care log. Send it to yourself or to someone you trust and open it on a new phone. Someone who helps can make one too. Helpers and family are invited again afterwards.

### Optional PeerLoom Seeder
If you run a [PeerLoom Seeder](https://github.com/peerloomllc/peerloom-seeder) on a computer you trust, it keeps an encrypted copy so updates reach the other phones while yours is off. It is off unless you set it up.

### Encrypted and signed
All sync traffic is encrypted, and every entry is signed by the device that wrote it, so nobody can forge entries in your care log.

### Invites
You share by a link or QR code. A help invite works once and ends after 24 hours. A link for someone who only sees your day works for whoever has it until you stop sharing, and PearCare lists everyone who opened it.

---

## Privacy

- No accounts or sign-up
- No analytics, tracking or telemetry
- No ads and no third-party SDKs
- All sync traffic is encrypted end to end
- Your care log stays on your own devices and the devices you share it with
- A viewer only sees what you choose, and can never change it

See the [full privacy policy](https://peerloomllc.com/pearcare/privacy).

---

## Permissions

- **Notifications** - to show your reminders. Their content never leaves the phone.
- **Alarms and reminders (Android)** - so reminders arrive on time.
- **Run at startup (Android)** - to put reminders back after the phone restarts.
- **Camera** - only to scan an invite QR code. Nothing is recorded or sent.
- **Network** - only for peer-to-peer connections to your own devices and the people you share with, plus the relay when phones cannot connect directly.
- **Background sync (Android)** - keeps PearCare connected for a while after you leave the app, so changes reach the other phones.

---

## Not medical advice

PearCare is a reminder app. It does not give medical advice and does not replace a doctor, nurse or pharmacist. Do not rely on it alone for a medicine that must never be missed.

---

## Known Limitations

- **Phones sync when they are online at the same time**, unless a PeerLoom Seeder is running. You can always read and mark your own care log offline.
- **Reminders are set up to 14 days ahead.** iOS allows only 64 at a time, so an iPhone with reminders at many different times of the day has about 3 days. Open PearCare every few days so they keep coming. If they run out, a notice asks you to open it, once a day for a week.
- **iOS pauses apps in the background**, so on an iPhone sync happens while PearCare is open.
- **Nobody else keeps a copy.** With PearCare on one phone only, losing that phone loses the care log. Link a second phone or tablet, or make a backup in Settings. Link a new phone before you clear the old one.
- **A forgotten backup password cannot be recovered.** While the phone works, Settings shows it.
- **No web or desktop version** - there is no server to show one.

---

## Feedback & Bug Reports

Please open an [issue](../../issues) on GitHub. Include your platform (Android or iOS), OS version and what happened. For anything sensitive, email [peerloomllc@proton.me](mailto:peerloomllc@proton.me?subject=[PearCare]).

---

## License

[MIT](LICENSE) © 2026 PeerLoom LLC
