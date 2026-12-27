# MyLine

A prototype chat web app for Myanmar workers in Thailand — Burmese-first UI,
big tap targets, mobile-first with a Viber-style bottom tab bar.

Static site (no build step) + Supabase backend. Deployable on Vercel as-is.

## Features (v1)

- Splash / welcome screen (Burmese + Thai greeting)
- Language switching မြန်မာ | English (`i18n.js`, no libraries): toggle on
  splash, auth, top bar and Profile; choice persists in localStorage
  (`myline-lang`), Myanmar is the default, `?lang=en` also works.
  All UI strings are translated; user content (names, messages, job
  posts, bios) stays as written.
- Themes: ပန်းရောင် Flower Pink (default) / အပြာ Blue / အစိမ်း Green /
  အမှောင် Dark + movie styles Superhero / K-pop / Hollywood (black-gold) /
  Bollywood / တရုတ်သိုင်းကား Chinese Wuxia (generic colours only, no
  logos/images) — CSS variables in `styles.css`, picker in Profile plus a
  cycle button in the top bar, persisted in localStorage
  (`myline-theme`), applied instantly; `?theme=hollywood` also works.
  Customize in Profile: own accent colour (10 presets + colour picker,
  `myline-accent`) and light/dark base over any theme (`myline-base`).
- Login three ways:
  - **Phone number + password** (ဖုန်းနံပါတ် tab) — no SMS. Internally the
    number maps to a synthetic email `<digits>@phone.myline.app` for
    Supabase Auth. Thai numbers are normalised (`+66…` and `0…` become the
    same account). **Limitation: the number is not verified** — anyone can
    register any number. Real SMS OTP needs a paid SMS provider and is a
    later step. Note: if Supabase "Confirm email" is ON, phone sign-ups
    cannot confirm (the synthetic address receives no mail), so turn
    Confirm email OFF for phone login to work.
  - **Gmail / Email + password** (Gmail tab)
  - **"Gmail ဖြင့် ဝင်ရန်" Google OAuth button**
    (`signInWithOAuth({provider: "google"})`). The Google provider must be
    enabled in the Supabase dashboard (Auth → Providers → Google, with a
    Google Cloud OAuth client) and the app URL added to Auth → URL
    Configuration redirect URLs, otherwise the button errors.
- 18+ age gate on sign-up and profile (age validated 18–100)
- Self-service name/photo: after login/signup, an account whose
  display name is empty, phone-like or an email gets a required
  "complete your profile" modal (name required, photo optional via the
  same upload) that cannot be dismissed until a valid name is saved;
  the Profile tab also shows a hint while the name is missing.
- Tap-a-person profile view: tapping a person on a People card, chat
  list row or chat header opens their profile — large photo, name, age,
  gender, area, factory, looking-for, bio, Chat / Like / Friend buttons
  (phone numbers are never shown there).
- Profile: display name, factory/workplace, optional phone (prefilled from
  phone sign-up), area (province/district), optional location sharing
  (browser geolocation, stored rounded to ~2 decimals ≈ 1 km), gender,
  age, bio, profile photo upload (Supabase Storage `avatars` bucket,
  URL field kept as fallback), looking-for
  (သူငယ်ချင်း / ချစ်သူ / နှစ်မျိုးလုံး)
- People / dating discovery: search; filter chips အားလုံး / အနီးနား /
  မိန်းကလေး / ယောက်ျားလေး / သူငယ်ချင်းများ. Nearby sorts same-area
  first, then by approximate distance (shown when both share location).
  Cards show photo or initial avatar, age, area/distance, bio.
- Likes & matches: big ♥ heart button ("ကြိုက်တယ်", filled red when
  liked); mutual like = match (တွဲဖက်ဖြစ်ပြီ) with a celebratory modal
  and one-tap chat — the modal also appears for the first liker when the
  other person likes back (detected on realtime/poll refresh)
- Location prompt: on entering the app, users who are not sharing
  location are asked (my/en) with Allow / Later; Later snoozes 7 days
  (`myline-loc-prompt-until`), Allow stores rounded coords +
  `share_location=true`; Profile toggle remains the permanent control
- Preset avatars: 12 built-in SVG pictures (cat, dog, rabbit, panda,
  bear, fox, faces, flower, star, heart, butterfly) selectable in
  Profile and complete-profile for users who don't want their own
  photo; stored as a data URI in `profiles.photo_url`, rendered in
  people cards, chat list, profile view and chat header
- Chat list: photo/preset avatar, name, last-message preview, time,
  unread dot + badge + bold emphasis (last-opened remembered per device
  in `myline-last-read`), and search by account name on the Chats tab
  (People search matches name/factory/area, partial, case-insensitive)
- Profile tab opens with a big photo hero (tap photo or button to
  upload) and the preset avatar picker; theme picker shows preview
  cards with names and a check on the active theme
- Friends: send/accept/decline requests, friends list, unfriend
- Safety: block user (hidden from people and chat lists), report button
  (reports readable by admins only)
- Jobs tab (အလုပ်အကိုင်): anyone signed in posts a job (title, company,
  area, salary, phone, description); poster or admin deletes; tap to chat
  the poster or call the phone number
- Group chats: create a group and pick members from the people list
- Chat view with message bubbles and timestamps; realtime via Supabase
  Realtime, with an 8-second polling fallback while a chat is open
- Roles: `admin` / `user` in the `profiles` table
- Demo mode: with placeholder config the app runs on clearly fake sample
  data (sample people, chats, fake auto-reply)

## Run locally (demo mode)

```bash
cd harayo-chat-app
python3 -m http.server 8000
# open http://localhost:8000
```

With the placeholder values in `config.js` the app starts in DEMO mode —
no backend needed.

## Go live with Supabase

1. Create a free Supabase project (supabase.com → New project).
2. Run `supabase/schema.sql` once in the SQL editor (it also creates the
   public-read `avatars` storage bucket; `supabase/storage.sql` is the same
   storage part on its own). It creates the tables
   (`profiles`, `conversations`, `conversation_members`, `messages`,
   `jobs`, `friendships`, `likes`, `blocks`, `reports`),
   row-level security, grants, the auto-profile trigger,
   and enables realtime on `messages`.
3. In Supabase → Project Settings → API, copy the **Project URL** and the
   **publishable / anon key** into `config.js`.
   Never put the secret / service_role key in `config.js`.
4. Decide on sign-ups: Auth → Providers → Email. If "Confirm email" is on,
   new users must click the confirmation link before logging in.
5. Make yourself admin after signing up:
   `update public.profiles set role = 'admin' where email = 'you@example.com';`

## Deploy on Vercel

Import the folder/repo into Vercel as a static site (framework preset:
Other, no build command, root directory = this folder). Every push then
redeploys automatically if connected to GitHub.

## Security notes

- RLS: profiles are readable by signed-in users; messages are only
  readable/writable by conversation members. Non-admins cannot change
  their own role (trigger-enforced). Jobs are readable by signed-in
  users, deletable by poster/admin. Friendships and likes are readable
  only by the two parties. Blocks are private to the blocker. Reports
  can be inserted by any signed-in user and read only by admins.
- Location privacy: coordinates are rounded to ~2 decimals (~1 km)
  before saving and only stored when the user enables sharing; turning
  sharing off clears them. Distance is approximate.
- Phone numbers are **not verified** yet (no SMS OTP) — see login notes.
- The publishable key in `config.js` is safe to ship; RLS is the guard.
- No real personal data is included in this prototype.

## Limitations / next steps

- Chat supports photo/video/file attachments (25 MB, `chat-files` bucket),
  link cards, reactions, pin, unsend, seen receipts and per-chat nicknames.
  No voice/video calls, stickers, or push notifications yet — friend requests, likes and
  matches have no push notification.
- Phone login has no SMS OTP verification yet (paid provider needed later).
- Block/report exist, but there is no admin moderation UI yet — reports must
  be reviewed in the Supabase table editor before a public launch.
- Message history loads the latest 300 messages per chat.
- Play Store: wrap this web app (e.g. TWA) after the web version is tested;
  a Google Play developer account (one-time 25 USD) and a privacy policy
  page will be needed.

## Chat upgrade schema

Run `supabase/chat-upgrade.sql` once on the live project (or re-run the
whole `supabase/schema.sql`): message kind/attachment/unsent/pinned
columns, member nickname + last_read_at, message_reactions table with
RLS, and the private `chat-files` storage bucket (25 MB) — attachments
are served via short-lived signed URLs to conversation members only
(see `supabase/security-fix.sql`; also restricts profiles phone/email
to owner/admin via the `public_profiles` view, and member-adding to
the conversation creator/admin).

## Features upgrade (2026-12-27)
Emoji/stickers, voice messages, reply/forward/edit, typing indicator,
location/contact sharing, audio rendering, online/last-seen, @username + QR,
privacy settings (hide last seen/online, disable seen, notification sound),
in-app message/call notifications, message search, disappearing messages,
message translation (MyMemory free API), chat backup export, Stories (24h),
Channels, rule-based MyLine AI helper, call history/duration/missed +
camera/speaker toggles, and an admin panel (stats, reports, ban/unban).
Run `supabase/features-upgrade.sql` once (also appended to
`supabase/chat-upgrade.sql` and `supabase/schema.sql`).
Not yet: real push notifications (needs native/Play Store), true E2E
encryption, group video call (needs SFU), two-step verification.
