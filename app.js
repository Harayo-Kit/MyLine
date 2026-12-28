"use strict";
/* MyLine — static app, Supabase backend, demo mode when unconfigured.
   Audience: Myanmar workers in Thailand. Burmese-first UI. */

const t = window.I18N.t;
const cfg = window.APP_CONFIG || {};
const CONFIGURED = cfg.supabaseUrl && !cfg.supabaseUrl.includes("YOUR_") &&
                   cfg.supabaseAnonKey && !cfg.supabaseAnonKey.includes("YOUR_");
const sb = CONFIGURED && window.supabase
  ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;

const state = {
  demo: !CONFIGURED,
  me: null,            // {id,email,display_name,factory,phone,role}
  people: [],          // profiles (excluding me)
  conversations: [],   // {id,is_group,title,memberIds:[],lastMessage,lastAt}
  messages: {},        // conversationId -> [messages]
  jobs: [],
  friendships: [],     // {requester_id,addressee_id,status,created_at}
  likes: [],           // {liker_id,liked_id,created_at}
  blocks: [],          // {blocker_id,blocked_id}
  reactions: [],       // {message_id,user_id,reaction}
  photoReactions: [],  // {owner_id,photo_url,reactor_id,reaction}
  reactionFor: null,   // message id with open reaction picker
  peopleFilter: "all", // all | nearby | friends | likedMe
  peopleMode: "discover", // discover (Tinder-style swipe) | list
  swipePasses: null,   // Set of passed person ids (loaded per account)
  swipeBusy: false,
  tab: "people", // Discover swipe is the first screen
  openChatId: null,
  openChatOtherId: null, // other person in the open 1-1 chat (captured on open)
  prevAccountId: null,   // account signed in before the current one (same phone)
  profileViewId: null, // person whose profile view modal is open
  chatSearch: "",
  lastRead: {},        // conversationId -> ISO time last opened (unread dots)
  knownMatches: null,  // Set of matched person ids, for new-match modal
  likeQuotaServer: null, // {used,remaining,reset_at} from my_like_status()
  myLikeEvents: [],    // demo/fallback like timestamps (unlike never refunds)
  realtimeChannel: null,
  pollTimer: null
};

const $ = (id) => document.getElementById(id);

/* Logo is embedded base64 in logo.js (binary cannot be pushed to GitHub). */
if (window.MYLINE_LOGO) {
  document.querySelectorAll("img[data-logo]").forEach((img) => { img.src = window.MYLINE_LOGO; });
  const fav = $("faviconLink"); if (fav) fav.href = window.MYLINE_LOGO;
  const touch = $("appleTouchIcon"); if (touch) touch.href = window.MYLINE_LOGO;
}
const esc = (s) => String(s ?? "").replace(/[&<>"]/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const initial = (name) => (String(name || "?").trim()[0] || "?").toUpperCase();

function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
  setTimeout(() => t.classList.add("hidden"), 2800);
}
function fmtTime(iso) {
  const d = new Date(iso); if (isNaN(d)) return "";
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return sameDay ? hm : d.toLocaleDateString([], { day: "numeric", month: "short" }) + " " + hm;
}
const personById = (id) =>
  id === state.me?.id ? state.me : state.people.find((p) => p.id === id);

/* Names only, never phone numbers: older accounts may have a phone number
   (or email) saved as display_name. Show a neutral fallback instead. */
function looksLikePhone(name) {
  const s = String(name || "").trim();
  return /^\+?[\d\s\-()]+$/.test(s) && s.replace(/\D/g, "").length >= 7;
}
function rawName(person) {
  return String((person && typeof person === "object"
    ? person.display_name : person) || "").trim();
}
/* A usable name: present, not a phone number, not an email. Accounts
   without one must complete their profile before using the app. */
function hasValidName(person) {
  const raw = rawName(person);
  return !!raw && !looksLikePhone(raw) && !raw.includes("@");
}
function displayName(person) {
  return hasValidName(person) ? rawName(person) : t("userFallback");
}
const convById = (id) => state.conversations.find((c) => c.id === id);

/* ---------------- One chat box per person ----------------
   state.conversations holds ONLY chats the current user is a member
   of (loadAll scopes its queries and filters client-side, so admin
   read policies can never leak other people's chats into the list).
   Old duplicate 1-1 conversations with the same person (created
   before the fresh-check existed) are presented as ONE box: the
   earliest-created conversation is canonical, messages from all
   duplicates merge into it sorted by time, and sending always goes
   to the canonical conversation. Groups are never merged. */
function otherIdOf(c, uid = state.me?.id) {
  if (!c || c.is_group) return null;
  return (c.memberIds || []).find((id) => id !== uid) || null;
}
function directDupConvs(c) {
  if (!c) return [];
  const otherId = otherIdOf(c);
  if (!otherId || (c.memberIds || []).length !== 2) return [c];
  const uid = state.me?.id;
  return state.conversations
    .filter((x) => !x.is_group && (x.memberIds || []).length === 2 &&
      x.memberIds.includes(uid) && x.memberIds.includes(otherId))
    .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")) ||
      String(a.id).localeCompare(String(b.id)));
}
function dupConvIds(convId) {
  const c = convById(convId);
  return c ? directDupConvs(c).map((x) => x.id) : [convId];
}
function canonicalConvId(convId) {
  return dupConvIds(convId)[0] || convId;
}
/* Merge every duplicate's messages into the canonical list (deduped
   by message id, sorted by time) so the open chat and the list
   preview always show the full history in one box. */
function mergeDupMessages() {
  const done = new Set();
  for (const c of state.conversations) {
    const dups = directDupConvs(c);
    if (dups.length < 2 || done.has(dups[0].id)) continue;
    done.add(dups[0].id);
    const byId = new Map();
    for (const d of dups)
      for (const m of state.messages[d.id] || [])
        if (!byId.has(m.id)) byId.set(m.id, m);
    state.messages[dups[0].id] = [...byId.values()].sort((a, b) =>
      String(a.created_at || "").localeCompare(String(b.created_at || "")));
  }
}
/* Chat-list entries: one per person (canonical conversation), with
   the latest message/time/sender across duplicates. Nickname,
   hidden and restricted come from my member row on the canonical
   conversation. Sorted newest first. */
function dedupedChatEntries() {
  const byKey = new Map();
  for (const c of state.conversations) {
    const dups = directDupConvs(c);
    const canon = dups[0];
    const key = canon.id;
    if (byKey.has(key)) continue;
    let last = canon;
    for (const d of dups)
      if (String(d.lastAt || "") > String(last.lastAt || "")) last = d;
    byKey.set(key, {
      c: canon,
      dupIds: dups.map((d) => d.id),
      otherId: otherIdOf(canon),
      lastMessage: last.lastMessage || "",
      lastAt: last.lastAt || null,
      lastSenderId: last.lastSenderId || null,
      lastConv: last
    });
  }
  return [...byKey.values()].sort((a, b) =>
    String(b.lastAt || "").localeCompare(String(a.lastAt || "")));
}

/* Built-in preset avatars for users who don't want their own photo.
   Inline SVG (no emoji), stored as a data URI in profiles.photo_url
   (text column), so they render everywhere a photo does. */
function presetAvatar(bg, inner) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
    `<rect width="100" height="100" fill="${bg}"/>${inner}</svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}
const face = (skin, hair) =>
  `<circle cx="50" cy="56" r="26" fill="${skin}"/>` +
  `<path d="M24 52a26 26 0 0 1 52 0l0-8a26 20 0 0 0-52 0z" fill="${hair}"/>` +
  `<circle cx="41" cy="57" r="3.2" fill="#263238"/><circle cx="59" cy="57" r="3.2" fill="#263238"/>` +
  `<path d="M42 68q8 7 16 0" stroke="#263238" stroke-width="3" fill="none" stroke-linecap="round"/>` +
  `<circle cx="34" cy="65" r="4.5" fill="#f8bbd0" opacity=".8"/><circle cx="66" cy="65" r="4.5" fill="#f8bbd0" opacity=".8"/>`;
const CUTE_AVATARS = [
  presetAvatar("#fde68a", `<circle cx="50" cy="54" r="27" fill="#fff7ed"/><path d="M28 38l-6-16 18 8zM72 38l6-16-18 8z" fill="#fb923c"/><circle cx="41" cy="52" r="3.4" fill="#263238"/><circle cx="59" cy="52" r="3.4" fill="#263238"/><path d="M46 62q4 4 8 0" stroke="#263238" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M20 58h14M66 58h14" stroke="#fdba74" stroke-width="3" stroke-linecap="round"/>`), // cat
  presetAvatar("#bfdbfe", `<ellipse cx="26" cy="48" rx="10" ry="20" fill="#92400e"/><ellipse cx="74" cy="48" rx="10" ry="20" fill="#92400e"/><circle cx="50" cy="54" r="27" fill="#fde68a"/><circle cx="41" cy="52" r="3.4" fill="#263238"/><circle cx="59" cy="52" r="3.4" fill="#263238"/><ellipse cx="50" cy="62" rx="6" ry="4.5" fill="#78350f"/><path d="M50 66v5M42 74q8 5 16 0" stroke="#78350f" stroke-width="3" fill="none" stroke-linecap="round"/>`), // dog
  presetAvatar("#fbcfe8", `<ellipse cx="36" cy="24" rx="8" ry="20" fill="#fff"/><ellipse cx="64" cy="24" rx="8" ry="20" fill="#fff"/><ellipse cx="36" cy="26" rx="4" ry="13" fill="#f9a8d4"/><ellipse cx="64" cy="26" rx="4" ry="13" fill="#f9a8d4"/><circle cx="50" cy="62" r="25" fill="#fff"/><circle cx="42" cy="60" r="3.2" fill="#263238"/><circle cx="58" cy="60" r="3.2" fill="#263238"/><path d="M47 68q3 3 6 0" stroke="#ec4899" stroke-width="3" fill="none" stroke-linecap="round"/>`), // rabbit
  presetAvatar("#ddd6fe", `<circle cx="28" cy="32" r="11" fill="#fff"/><circle cx="72" cy="32" r="11" fill="#fff"/><circle cx="28" cy="32" r="5" fill="#263238"/><circle cx="72" cy="32" r="5" fill="#263238"/><circle cx="50" cy="56" r="28" fill="#fff"/><ellipse cx="39" cy="52" rx="7" ry="9" fill="#263238" transform="rotate(-15 39 52)"/><ellipse cx="61" cy="52" rx="7" ry="9" fill="#263238" transform="rotate(15 61 52)"/><circle cx="40" cy="51" r="2.4" fill="#fff"/><circle cx="60" cy="51" r="2.4" fill="#fff"/><ellipse cx="50" cy="64" rx="5" ry="3.6" fill="#263238"/>`), // panda
  presetAvatar("#bbf7d0", `<circle cx="30" cy="34" r="12" fill="#b45309"/><circle cx="70" cy="34" r="12" fill="#b45309"/><circle cx="30" cy="34" r="6" fill="#fde68a"/><circle cx="70" cy="34" r="6" fill="#fde68a"/><circle cx="50" cy="57" r="27" fill="#d97706"/><ellipse cx="50" cy="66" rx="13" ry="10" fill="#fde68a"/><circle cx="41" cy="54" r="3.4" fill="#263238"/><circle cx="59" cy="54" r="3.4" fill="#263238"/><ellipse cx="50" cy="63" rx="5" ry="3.6" fill="#78350f"/>`), // bear
  presetAvatar("#fed7aa", `<path d="M26 44L18 16l26 14zM74 44l8-28-26 14z" fill="#ea580c"/><circle cx="50" cy="56" r="27" fill="#f97316"/><path d="M28 62q22 26 44 0q-6 20-22 20t-22-20z" fill="#fff7ed"/><circle cx="41" cy="53" r="3.4" fill="#263238"/><circle cx="59" cy="53" r="3.4" fill="#263238"/><ellipse cx="50" cy="64" rx="5" ry="3.8" fill="#263238"/>`), // fox
  presetAvatar("#fce7f3", face("#ffe0bd", "#7c2d12")), // girl face
  presetAvatar("#dbeafe", face("#f1c27d", "#111827")), // boy face
  presetAvatar("#fef9c3", `<g fill="#f472b6"><circle cx="50" cy="30" r="13"/><circle cx="30" cy="46" r="13"/><circle cx="70" cy="46" r="13"/><circle cx="38" cy="66" r="13"/><circle cx="62" cy="66" r="13"/></g><circle cx="50" cy="50" r="12" fill="#facc15"/><circle cx="46" cy="48" r="2" fill="#92400e"/><circle cx="54" cy="48" r="2" fill="#92400e"/><path d="M45 54q5 4 10 0" stroke="#92400e" stroke-width="2.6" fill="none" stroke-linecap="round"/>`), // flower
  presetAvatar("#e0e7ff", `<path d="M50 14l9 22 23 2-17 15 5 23-20-12-20 12 5-23L18 38l23-2z" fill="#facc15"/><circle cx="44" cy="48" r="2.6" fill="#92400e"/><circle cx="56" cy="48" r="2.6" fill="#92400e"/><path d="M44 56q6 5 12 0" stroke="#92400e" stroke-width="2.8" fill="none" stroke-linecap="round"/>`), // star
  presetAvatar("#ffe4e6", `<path d="M50 82S16 58 16 36a17 17 0 0 1 34-6 17 17 0 0 1 34 6c0 22-34 46-34 46z" fill="#e11d48"/><circle cx="40" cy="42" r="2.8" fill="#fff"/><circle cx="60" cy="42" r="2.8" fill="#fff"/><path d="M42 52q8 7 16 0" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/>`), // heart
  presetAvatar("#cffafe", `<ellipse cx="32" cy="42" rx="17" ry="12" fill="#38bdf8" transform="rotate(-30 32 42)"/><ellipse cx="68" cy="42" rx="17" ry="12" fill="#f472b6" transform="rotate(30 68 42)"/><ellipse cx="34" cy="66" rx="14" ry="10" fill="#818cf8" transform="rotate(25 34 66)"/><ellipse cx="66" cy="66" rx="14" ry="10" fill="#fbbf24" transform="rotate(-25 66 66)"/><rect x="46" y="34" width="8" height="38" rx="4" fill="#334155"/><path d="M48 34q-8-12-14-13M52 34q8-12 14-13" stroke="#334155" stroke-width="3" fill="none" stroke-linecap="round"/>`), // butterfly
];

/* Generic cartoon archetypes (original designs — no copyrighted
   characters, logos, costumes or celebrity likenesses). */
const eyes = (y=56,c="#263238") =>
  `<circle cx="41" cy="${y}" r="3.2" fill="${c}"/><circle cx="59" cy="${y}" r="3.2" fill="${c}"/>`;
const smile = (y=67,c="#263238") =>
  `<path d="M42 ${y}q8 7 16 0" stroke="${c}" stroke-width="3" fill="none" stroke-linecap="round"/>`;
const blush = `<circle cx="33" cy="64" r="4.5" fill="#f8bbd0" opacity=".85"/><circle cx="67" cy="64" r="4.5" fill="#f8bbd0" opacity=".85"/>`;
const head = (skin) => `<circle cx="50" cy="54" r="25" fill="${skin}"/>`;
const body = (color, extra="") =>
  `<path d="M18 100q4-24 32-24t32 24z" fill="${color}"/>${extra}`;
const longHair = (color) =>
  `<path d="M24 88V48a26 26 0 0 1 52 0v40l-10-6V50a16 15 0 0 0-32 0v32z" fill="${color}"/>`;
const shortHair = (color) =>
  `<path d="M25 50a25 25 0 0 1 50 0l-2-10a25 18 0 0 0-46 0z" fill="${color}"/>`;
const mic = `<rect x="72" y="62" width="6" height="22" rx="3" fill="#334155" transform="rotate(18 75 73)"/><circle cx="79" cy="58" r="8" fill="#64748b"/><circle cx="79" cy="58" r="4" fill="#cbd5e1"/>`;
const star = (cx,cy,r,fill) =>
  `<path d="M${cx} ${cy-r}l${r*.32} ${r*.68} ${r*.74} ${r*.1}-${r*.54} ${r*.5} ${r*.14} ${r*.73}-${r*.66}-${r*.36}-${r*.66} ${r*.36} ${r*.14}-${r*.73}-${r*.54}-${r*.5} ${r*.74}-${r*.1}z" fill="${fill}"/>`;

const SUPERHERO_AVATARS = [
  // cape hero (generic red/blue, gold star emblem)
  presetAvatar("#dbeafe", `<path d="M14 100V44l14 8v48zM86 100V44l-14 8v48z" fill="#dc2626"/>` +
    body("#2563eb", star(50,88,9,"#facc15")) + head("#f1c27d") + shortHair("#111827") +
    `<path d="M25 50h50v9q-12 6-25 0t-25 0z" fill="#1d4ed8"/>` +
    `<ellipse cx="41" cy="54" rx="5" ry="3.4" fill="#fff"/><ellipse cx="59" cy="54" rx="5" ry="3.4" fill="#fff"/>` + smile(68)),
  // dark knight-style hero (generic hood + mask, moon)
  presetAvatar("#1e293b", `<circle cx="80" cy="20" r="10" fill="#fde68a"/><circle cx="76" cy="17" r="9" fill="#1e293b"/>` +
    body("#334155", `<rect x="34" y="90" width="32" height="7" rx="3" fill="#facc15"/>`) +
    `<path d="M24 82V46a26 26 0 0 1 52 0v36l-12-8V48a14 13 0 0 0-28 0v26z" fill="#0f172a"/>` +
    head("#e8b88a") + `<path d="M25 48h50v10q-12 6-25 0t-25 0z" fill="#0f172a"/>` +
    `<ellipse cx="41" cy="53" rx="5" ry="3.2" fill="#fff"/><ellipse cx="59" cy="53" rx="5" ry="3.2" fill="#fff"/>` + smile(68)),
  // web hero (generic full mask, web lines, no emblem)
  presetAvatar("#fee2e2", body("#1d4ed8", `<path d="M34 82h32l-4 18H38z" fill="#dc2626"/>`) +
    `<circle cx="50" cy="52" r="26" fill="#dc2626"/>` +
    `<path d="M50 26v52M26 40q24 10 48 0M26 64q24-10 48 0M34 32q8 20 0 40M66 32q-8 20 0 40" stroke="#991b1b" stroke-width="2" fill="none"/>` +
    `<ellipse cx="40" cy="52" rx="7" ry="9" fill="#fff" transform="rotate(-14 40 52)"/><ellipse cx="60" cy="52" rx="7" ry="9" fill="#fff" transform="rotate(14 60 52)"/>`),
  // heroine (generic purple/gold, tiara, cape)
  presetAvatar("#ede9fe", `<path d="M14 100V48l13 7v45zM86 100V48l-13 7v45z" fill="#7c3aed"/>` +
    longHair("#4a044e") + body("#a855f7", star(50,88,8,"#fde68a")) + head("#ffe0bd") +
    `<path d="M28 42q22-16 44 0l-4-13-9 7-9-10-9 10-9-7z" fill="#facc15"/>` +
    eyes(56) + blush + `<path d="M43 67q7 6 14 0" stroke="#be185d" stroke-width="3.4" fill="none" stroke-linecap="round"/>`),
];
const KPOP_AVATARS = [
  // K-pop boy singer (pastel hair, mic, earring)
  presetAvatar("#fce7f3", body("#111827", `<path d="M42 78l8 10 8-10v22H42z" fill="#f9a8d4"/>`) +
    head("#ffe0bd") + `<path d="M24 54a26 26 0 0 1 52-4l-6-16a28 20 0 0 0-40 2z" fill="#f472b6"/>` +
    `<path d="M24 54q14-12 28-8t24 4l-4-14q-24-10-44 4z" fill="#ec4899"/>` +
    eyes(58) + blush + smile(69) + `<circle cx="26" cy="66" r="3" fill="none" stroke="#facc15" stroke-width="2.4"/>` + mic),
  // K-pop girl singer (lavender hair, bow, mic)
  presetAvatar("#f5d0fe", longHair("#a855f7") + body("#ec4899", star(50,88,7,"#fff")) +
    head("#fff1e6") + `<path d="M25 48a25 25 0 0 1 50 0l-3-9a25 17 0 0 0-44 0z" fill="#c084fc"/>` +
    `<path d="M62 28l14-8v16zM62 28L48 20v16z" fill="#f472b6"/><circle cx="62" cy="28" r="5" fill="#db2777"/>` +
    eyes(57) + blush + `<path d="M43 68q7 6 14 0" stroke="#db2777" stroke-width="3.4" fill="none" stroke-linecap="round"/>` + mic),
  // Korean drama lead, male (neat hair, coat + turtleneck)
  presetAvatar("#e0f2fe", body("#475569", `<rect x="41" y="74" width="18" height="26" rx="4" fill="#f8fafc"/>`) +
    head("#ffe0bd") + `<path d="M25 52a25 25 0 0 1 50-2l-3-13a26 18 0 0 0-43 1z" fill="#1f2937"/>` +
    `<path d="M25 50q16-13 34-9l16 5-5-12q-26-9-42 5z" fill="#111827"/>` +
    eyes(58) + smile(69)),
  // Korean drama lead, female (beret, scarf)
  presetAvatar("#fef3c7", longHair("#78350f") + body("#b45309") + head("#fff1e6") +
    `<ellipse cx="50" cy="34" rx="27" ry="11" fill="#be123c"/><rect x="46" y="20" width="8" height="7" rx="3" fill="#881337"/>` +
    eyes(57) + blush + `<path d="M43 68q7 6 14 0" stroke="#be123c" stroke-width="3.4" fill="none" stroke-linecap="round"/>` +
    `<path d="M34 80q16 9 32 0l-3 11q-13 6-26 0z" fill="#fda4af"/>`),
];
const MOVIE_AVATARS = [
  // Hollywood star, male (sunglasses, bow tie, gold stars)
  presetAvatar("#fef9c3", star(16,18,7,"#f59e0b") + star(84,24,6,"#f59e0b") + star(78,10,5,"#fbbf24") +
    body("#111827", `<path d="M42 78l8 12 8-12v22H42z" fill="#fff"/><path d="M50 84l-11-6v12zM50 84l11-6v12z" fill="#dc2626"/>`) +
    head("#f1c27d") + shortHair("#292524") +
    `<rect x="29" y="49" width="18" height="11" rx="5" fill="#111827"/><rect x="53" y="49" width="18" height="11" rx="5" fill="#111827"/><path d="M47 53h6" stroke="#111827" stroke-width="3"/>` +
    `<path d="M40 69q10 8 20 0" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round"/>`),
  // Hollywood star, female (blonde waves, red lips, earrings)
  presetAvatar("#ffe4e6", star(15,20,6,"#f59e0b") + star(86,16,7,"#f59e0b") +
    longHair("#f59e0b") + body("#be123c", star(50,88,7,"#fde68a")) + head("#ffe0bd") +
    `<path d="M25 50a25 25 0 0 1 50 0l-4-12a25 18 0 0 0-42 0z" fill="#fbbf24"/>` +
    eyes(57) + blush + `<ellipse cx="50" cy="69" rx="7" ry="4" fill="#dc2626"/>` +
    `<circle cx="25" cy="68" r="3.4" fill="#facc15"/><circle cx="75" cy="68" r="3.4" fill="#facc15"/>`),
  // Bollywood hero (colourful kurta, dance arms, sunglasses on head)
  presetAvatar("#ffedd5", `<path d="M22 92q-14-16-8-32l9 3q-3 12 6 22zM78 92q14-16 8-32l-9 3q3 12-6 22z" fill="#f1c27d"/>` +
    body("#ea580c", `<path d="M38 78h24l-3 22H41z" fill="#facc15"/><circle cx="50" cy="88" r="5" fill="#db2777"/>`) +
    head("#c68642") + shortHair("#111827") +
    `<rect x="32" y="30" width="15" height="8" rx="4" fill="#111827"/><rect x="53" y="30" width="15" height="8" rx="4" fill="#111827"/>` +
    eyes(57) + `<path d="M39 68q11 9 22 0" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round"/>`),
  // Bollywood dancer (sari colours, bindi, jewellery)
  presetAvatar("#fdf2f8", longHair("#111827") +
    body("#db2777", `<path d="M28 100L62 76l10 6-24 18z" fill="#f59e0b"/><circle cx="50" cy="90" r="5" fill="#fde68a"/>`) +
    head("#e8b88a") + `<path d="M25 50a25 25 0 0 1 50 0l-4-12a25 18 0 0 0-42 0z" fill="#111827"/>` +
    `<circle cx="50" cy="47" r="3" fill="#dc2626"/><path d="M50 30v12" stroke="#facc15" stroke-width="2.6"/><circle cx="50" cy="29" r="3.6" fill="#facc15"/>` +
    eyes(58) + blush + `<ellipse cx="50" cy="69" rx="6.4" ry="3.8" fill="#be123c"/>` +
    `<circle cx="25" cy="67" r="3.6" fill="#facc15"/><circle cx="75" cy="67" r="3.6" fill="#facc15"/>`),
];
const CHINESE_AVATARS = [
  // wuxia hero (topknot, sword, teal robe)
  presetAvatar("#ccfbf1", `<path d="M80 100L62 58l6-3 18 42z" fill="#cbd5e1"/><rect x="58" y="52" width="14" height="5" rx="2" fill="#92400e" transform="rotate(24 65 54)"/>` +
    body("#0f766e", `<path d="M40 76l10 14 10-14v24H40z" fill="#f0fdfa"/><rect x="32" y="92" width="36" height="6" fill="#134e4a"/>`) +
    head("#ffe0bd") + shortHair("#111827") +
    `<circle cx="50" cy="24" r="8" fill="#111827"/><path d="M42 22h16" stroke="#14b8a6" stroke-width="3.4" stroke-linecap="round"/>` +
    eyes(57) + smile(68)),
  // Chinese princess (hair buns, ornaments, fan)
  presetAvatar("#fce7f3", longHair("#292524") +
    body("#f472b6", `<path d="M40 76l10 13 10-13v24H40z" fill="#fdf2f8"/><circle cx="50" cy="92" r="4.6" fill="#facc15"/>`) +
    head("#fff1e6") + `<circle cx="30" cy="32" r="10" fill="#292524"/><circle cx="70" cy="32" r="10" fill="#292524"/>` +
    `<circle cx="30" cy="30" r="4" fill="#f472b6"/><circle cx="70" cy="30" r="4" fill="#f472b6"/>` +
    `<path d="M36 38q14-9 28 0" stroke="#facc15" stroke-width="3" fill="none"/>` +
    eyes(57) + blush + `<ellipse cx="50" cy="68" rx="5.6" ry="3.4" fill="#e11d48"/>` +
    `<path d="M72 100l4-24 18 8q-8 14-22 16z" fill="#fde68a"/><path d="M76 98l8-16M80 99l12-11" stroke="#d97706" stroke-width="2"/>`),
  // kung fu master (headband, orange robe, beard)
  presetAvatar("#fef3c7", body("#ea580c", `<path d="M40 76l10 14 10-14v24H40z" fill="#fff7ed"/><rect x="32" y="92" width="36" height="6" fill="#7c2d12"/>`) +
    head("#f1c27d") + `<rect x="25" y="36" width="50" height="11" rx="5" fill="#dc2626"/><circle cx="50" cy="41" r="4" fill="#fde68a"/>` +
    `<path d="M72 40l14 4-12 7z" fill="#dc2626"/>` +
    eyes(58) + `<path d="M36 70q14 16 28 0l-4 14q-10 6-20 0z" fill="#e7e5e4"/>` + smile(68)),
  // Chinese warrior heroine (ponytail, red armour, spear)
  presetAvatar("#fee2e2", `<path d="M84 100V34" stroke="#92400e" stroke-width="4"/><path d="M84 14l6 14H78z" fill="#cbd5e1"/>` +
    `<path d="M66 34q16 22 8 48l-9-3q5-24-6-40z" fill="#111827"/>` +
    body("#b91c1c", `<path d="M34 82h32l-4 18H38z" fill="#7f1d1d"/><circle cx="50" cy="89" r="6" fill="#facc15"/>`) +
    head("#ffe0bd") + shortHair("#111827") + `<circle cx="62" cy="30" r="6" fill="#111827"/>` +
    eyes(57) + blush + smile(68)),
];
const REAL_AVATARS = window.MYLINE_AVATARS || {};
const PRESET_GROUPS = [
  { key: "avatarGroupSuperhero", avatars: REAL_AVATARS.heroes2 || [] },
  { key: "avatarGroupCute", avatars: REAL_AVATARS.fantasy || [] },
  { key: "avatarGroupSuperhero", avatars: REAL_AVATARS.superhero || [] },
  { key: "avatarGroupKpop", avatars: REAL_AVATARS.kpop || [] },
  { key: "avatarGroupMovie", avatars: REAL_AVATARS.movie || [] },
  { key: "avatarGroupChinese", avatars: REAL_AVATARS.chinese || [] },
  { key: "avatarGroupSuperhero", avatars: SUPERHERO_AVATARS },
  { key: "avatarGroupKpop", avatars: KPOP_AVATARS },
  { key: "avatarGroupMovie", avatars: MOVIE_AVATARS },
  { key: "avatarGroupChinese", avatars: CHINESE_AVATARS },
  { key: "avatarGroupCute", avatars: CUTE_AVATARS },
];
const PRESET_AVATARS = PRESET_GROUPS.flatMap((g) => g.avatars);
const isPresetAvatar = (url) => String(url || "").startsWith("data:image/svg");
function avatarHtml(person, extraClass = "") {
  if (person?.photo_url)
    return `<img class="avatar avatar-photo ${extraClass}" src="${esc(person.photo_url)}" alt="">`;
  return `<span class="avatar ${extraClass}">${esc(initial(displayName(person)))}</span>`;
}
function renderAvatarPickers() {
  for (const id of ["profileAvatarPicker", "completeAvatarPicker"]) {
    const el = $(id); if (!el) continue;
    let idx = 0;
    el.innerHTML = PRESET_GROUPS.map((g) =>
      `<div class="avatar-group">` +
      g.avatars.map((url) => {
        const i = idx++;
        return `<button type="button" class="avatar-choice${state.me?.photo_url === url ? " selected" : ""}"
         data-avatar-choice="${i}" aria-label="${esc(t(g.key))} ${i + 1}">
         <img src="${url}" alt=""></button>`;
      }).join("") + `</div>`).join("");
    el.querySelectorAll("[data-avatar-choice]").forEach((btn) =>
      btn.addEventListener("click", () =>
        choosePresetAvatar(PRESET_AVATARS[Number(btn.dataset.avatarChoice)])));
  }
}
async function choosePresetAvatar(url) {
  if (!state.demo) {
    const { error } = await sb.from("profiles")
      .update({ photo_url: url }).eq("id", state.me.id);
    if (error) { toast(error.message); return; }
  }
  state.me.photo_url = url;
  if ($("profilePhoto")) $("profilePhoto").value = "";
  updateProfilePhotoPreview(url);
  renderAvatarPickers(); renderChats(); renderPeople();
  toast(t("avatarChosen") + (state.demo ? " (Demo)" : ""));
}

function myMemberRow(c) {
  return (c.memberRows || []).find((m) => m.user_id === state.me?.id) || null;
}
function convTitle(c) {
  const nick = myMemberRow(c)?.nickname;
  if (nick && nick.trim()) return nick.trim();
  if (c.is_group) return c.title || t("groupFallback");
  const other = c.memberIds.find((id) => id !== state.me.id);
  return displayName(personById(other));
}
function msgPreview(m) {
  if (!m) return "";
  if (m.unsent_at) return t("unsentMsg");
  if (m.kind === "image") return "🖼 " + t("photoMsg");
  if (m.kind === "video") return "🎬 " + t("videoMsg");
  if (m.kind === "file") return "📎 " + (m.attachment_name || t("fileMsg"));
  if (m.kind === "audio") return "🎤 " + t("voiceMsg");
  if (m.kind === "sticker") return t("stickerMsg");
  if (m.kind === "location") return "📍 " + t("locationMsg");
  if (m.kind === "contact") return "👤 " + t("contactMsg");
  if (m.kind === "system") return m.body || "";
  return m.body || "";
}
function convSub(c) {
  if (c.is_group) return t("members", { n: c.memberIds.length });
  const other = c.memberIds.find((id) => id !== state.me.id);
  return personById(other)?.factory || "";
}

/* ---------------- Demo data: clearly fake, no real people ---------------- */
function demoData() {
  const now = Date.now(), min = 60000;
  state.me = { id: "me", email: "demo@example.com", display_name: "မောင် (Demo)",
               factory: "Demo Factory", phone: "", role: "admin",
               area: "Rayong", lat: 12.68, lng: 101.28, share_location: true,
               gender: "male", age: 29, bio: "မင်္ဂလာပါ (Demo)", looking_for: "both", photo_url: "" };
  state.people = [
    { id: "p1", username: "aungaung", display_name: "အောင်အောင်", factory: "ESTIVAL", phone: "", role: "user",
      area: "Rayong", lat: 12.70, lng: 101.30, share_location: true, gender:"male",age:27,bio:"ESTIVAL မှာ လုပ်တယ်၊ ဘောလုံးကန်ရတာ ကြိုက်တယ်",looking_for:"both",photo_url:"" },
    { id: "p2", username: "maymay", display_name: "မေမေ", factory: "HAIER", phone: "", role: "user",
      area: "Rayong", lat: 12.75, lng: 101.20, share_location: true, gender:"female",age:24,bio:"သီချင်းဆိုရတာ ကြိုက်တယ်၊ Rayong မှာ နေတယ်",languages:["my","th"],looking_for:"partner",photo_url:PRESET_AVATARS[16] },
    { id: "p3", username: "koko", display_name: "ကိုကို", factory: "ESTIVAL", phone: "", role: "user",
      area: "Rayong", lat: null, lng: null, share_location: false, gender:"male",age:30,bio:"အလုပ်ကြိုးစားတယ်၊ သူငယ်ချင်းအသစ် လိုချင်တယ်",looking_for:"friends",photo_url:"" },
    { id: "p4", username: "thida", display_name: "သီတာ", factory: "Richmat", phone: "", role: "user",
      area: "Chonburi", lat: 13.36, lng: 100.98, share_location: true, gender:"female",age:25,bio:"Chonburi မှာ နေတယ်၊ ခရီးသွားရတာ ကြိုက်တယ်",looking_for:"both",photo_url:PRESET_AVATARS[25] },
    { id: "p5", username: "zawzaw", display_name: "ဇော်ဇော်", factory: "TMA (519)", phone: "", role: "user",
      area: "Bangkok", lat: 13.76, lng: 100.50, share_location: true, gender:"male",age:28,bio:"Bangkok မှာ နေတယ်၊ ဟင်းချက်ရတာ ကြိုက်တယ်",looking_for:"friends",photo_url:"" }
  ];
  state.friendships = [
    { requester_id: "me", addressee_id: "p2", status: "accepted",
      created_at: new Date(now - 7 * 24 * 60 * min).toISOString() },
    { requester_id: "p4", addressee_id: "me", status: "pending",
      created_at: new Date(now - 60 * min).toISOString() }
  ];
  state.likes = [
    // သီတာ already liked the demo user: like her back to see a match.
    { liker_id: "p4", liked_id: "me",
      created_at: new Date(now - 50 * min).toISOString() }
  ];
  state.blocks = [];
  state.myLikeEvents = [];
  state.likeQuotaServer = null;
  state.people[1].photos = [PRESET_AVATARS[16], PRESET_AVATARS[20], PRESET_AVATARS[24]];
  state.me.photos = [PRESET_AVATARS[18], PRESET_AVATARS[22], PRESET_AVATARS[26]];
  state.me.photo_url = state.me.photos[0];
  state.photoReactions = [
    { owner_id: "p2", photo_url: PRESET_AVATARS[16], reactor_id: "me", reaction: "❤️" },
    { owner_id: "p2", photo_url: PRESET_AVATARS[16], reactor_id: "p1", reaction: "❤️" },
    { owner_id: "p2", photo_url: PRESET_AVATARS[16], reactor_id: "p4", reaction: "😮" },
    { owner_id: "p2", photo_url: PRESET_AVATARS[20], reactor_id: "p3", reaction: "👍" },
    { owner_id: "me", photo_url: PRESET_AVATARS[18], reactor_id: "p2", reaction: "❤️" },
    { owner_id: "me", photo_url: PRESET_AVATARS[18], reactor_id: "p4", reaction: "😂" },
    { owner_id: "me", photo_url: PRESET_AVATARS[22], reactor_id: "p1", reaction: "👍" }
  ];
  state.jobs = [
    { id: "j1", poster_id: "p1", title: "ထုတ်လုပ်ရေး ဝန်ထမ်း (ကျား/မ)",
      company: "ESTIVAL (Demo)", area: "Rayong", salary: "တစ်ရက် ၄၀၀ ဘတ် + OT",
      phone: "08x-xxx-xxxx", description: "အသက် ၁၈–၄၀၊ စာရွက်စာတမ်း အပြည့်အစုံ ရှိရမည်။ (Demo)",
      created_at: new Date(now - 3 * 60 * min).toISOString() },
    { id: "j2", poster_id: "p5", title: "ဂိုဒေါင် ပစ္စည်းထုပ် ဝန်ထမ်း",
      company: "Demo Warehouse", area: "Chonburi", salary: "တစ်လ ၁၂,၀၀၀ ဘတ်",
      phone: "08x-xxx-xxxx", description: "နေ့ဆိုင်း / ညဆိုင်း ရွေးလို့ရသည်။ (Demo)",
      created_at: new Date(now - 26 * 60 * min).toISOString() },
    { id: "j3", poster_id: "p2", title: "အစားအသောက် စက်ရုံ ဝန်ထမ်း",
      company: "Demo Foods", area: "Rayong", salary: "တစ်ရက် ၃၈၀ ဘတ်",
      phone: "08x-xxx-xxxx", description: "အဆောင်နှင့် ကား စီစဉ်ပေးသည်။ (Demo)",
      created_at: new Date(now - 2 * 24 * 60 * min).toISOString() }
  ];
  state.conversations = [
    { id: "c1", is_group: false, title: "", memberIds: ["me", "p1"] },
    { id: "c2", is_group: true, title: "ESTIVAL အဖွဲ့", memberIds: ["me", "p1", "p3", "p5"] },
    { id: "c3", is_group: false, title: "", memberIds: ["me", "p2"] }
  ];
  state.messages = {
    c1: [
      { id: "m1", sender_id: "p1", body: "မင်္ဂလာပါ၊ ဒီနေ့ အလုပ်ဆင်းပြီလား", created_at: new Date(now - 42 * min).toISOString() },
      { id: "m2", sender_id: "me", body: "ဆင်းပြီ၊ အခန်းပြန်ရောက်နေပြီ", created_at: new Date(now - 40 * min).toISOString() },
      { id: "m3", sender_id: "p1", body: "မနက်ဖြန် OT ရှိတယ်လို့ ကြားတယ်", created_at: new Date(now - 38 * min).toISOString() }
    ],
    c2: [
      { id: "m4", sender_id: "p3", body: "အားလုံးပဲ မင်္ဂလာပါ", created_at: new Date(now - 180 * min).toISOString() },
      { id: "m5", sender_id: "p5", body: "လစာ ဒီလ ၂၅ ရက်နေ့ ထွက်မယ်တဲ့", created_at: new Date(now - 175 * min).toISOString() },
      { id: "m6", sender_id: "me", body: "ကျေးဇူးပါ၊ သိရတာ ကောင်းတယ်", created_at: new Date(now - 170 * min).toISOString() }
    ],
    c3: [
      { id: "m7", sender_id: "p2", body: "စာအုပ် သက်တမ်းတိုးဖို့ ဘာတွေ လိုလဲ သိလား", created_at: new Date(now - 26 * 60 * min).toISOString() }
    ]
  };
  for (const c of state.conversations)
    c.memberRows = c.memberIds.map((id) => ({
      conversation_id: c.id, user_id: id, nickname: "",
      hidden_at: null, restricted: false,
      last_read_at: id !== "me" ? new Date(now).toISOString() : null }));
  state.messages.c1[2].pinned = true;
  state.reactions = [{ message_id: "m2", user_id: "p1", reaction: "❤️" },
                     { message_id: "m3", user_id: "me", reaction: "👍" }];
  refreshLastMessages();
  // Demo unread: c3 (မေမေ) not yet opened, others read.
  state.lastRead = { c1: new Date(now).toISOString(),
                     c2: new Date(now).toISOString() };
}
function refreshLastMessages() {
  for (const c of state.conversations) {
    const msgs = state.messages[c.id] || [];
    const last = msgs[msgs.length - 1];
    c.lastMessage = last ? msgPreview(last) : "";
    c.lastAt = last ? last.created_at : null;
    c.lastSenderId = last ? last.sender_id : null;
  }
  state.conversations.sort((a, b) =>
    String(b.lastAt || "").localeCompare(String(a.lastAt || "")));
}

/* Unread = last message is from someone else and newer than when this
   chat was last opened (remembered on this device). */
function isUnread(c) {
  return !!c.lastAt && c.lastSenderId && c.lastSenderId !== state.me?.id &&
    state.openChatId !== c.id &&
    (!state.lastRead[c.id] || c.lastAt > state.lastRead[c.id]);
}
function loadLastRead() {
  try { state.lastRead = JSON.parse(localStorage.getItem("myline-last-read") || "{}"); }
  catch (e) { state.lastRead = {}; }
}
function markRead(convId) {
  state.lastRead[convId] = new Date().toISOString();
  try { localStorage.setItem("myline-last-read", JSON.stringify(state.lastRead)); }
  catch (e) { /* ignore */ }
}

/* ---------------- Data loading (live) ---------------- */
async function loadAll() {
  if (state.demo) { demoData(); return; }
  const prevMeId = state.me?.id || null;
  const { data: { user } } = await sb.auth.getUser();
  if (prevMeId && user && prevMeId !== user.id)
    state.prevAccountId = prevMeId;
  /* Scope chats to conversations I am a member of. Admin read
     policies (conversations/members/messages_read_admin) otherwise
     return EVERYONE's chats and they render in the admin's own list
     as foreign/duplicate boxes (2026-12-28: three LUFFY boxes).
     Admin moderation data is fetched separately in the Admin tab. */
  const myMembers = await sb.from("conversation_members").select("*")
    .eq("user_id", user.id);
  if (myMembers.error) throw myMembers.error;
  const myConvIds = [...new Set(myMembers.data.map((m) => m.conversation_id))];
  const emptyRes = Promise.resolve({ data: [], error: null });
  const [profiles, publicProfiles, convs, members, jobs, friendships, likes, blocks, reactions, photoReactions, likeStatus] = await Promise.all([
    // Own row (+ all rows for admins) incl. private phone/email.
    sb.from("profiles").select("*"),
    // Everyone else via the public view: NO phone/email columns.
    // Falls back to profiles if security-fix.sql not run yet.
    sb.from("public_profiles").select("*").order("display_name"),
    myConvIds.length
      ? sb.from("conversations").select("*").in("id", myConvIds) : emptyRes,
    myConvIds.length
      ? sb.from("conversation_members").select("*").in("conversation_id", myConvIds)
      : emptyRes,
    sb.from("jobs").select("*").order("created_at", { ascending: false }),
    sb.from("friendships").select("*"),
    // Privacy: fetch only likes I sent or received. RLS enforces the same
    // rule server-side, so nobody else can see who liked a person.
    sb.from("likes").select("*")
      .or(`liker_id.eq.${user.id},liked_id.eq.${user.id}`),
    sb.from("blocks").select("*"),
    sb.from("message_reactions").select("*"),
    // Tolerant: empty until supabase/photo-reactions.sql has been run.
    sb.from("photo_reactions").select("*"),
    // Daily-like quota (tolerant until supabase/like-limit.sql is run).
    sb.rpc("my_like_status")
  ]);
  for (const r of [profiles, convs, members, jobs, friendships, likes, blocks])
    if (r.error) throw r.error;
  state.jobs = jobs.data;
  state.friendships = friendships.data;
  state.likes = (likes.data || []).filter((l) =>
    l.liker_id === user.id || l.liked_id === user.id);
  state.blocks = blocks.data;
  state.reactions = reactions.error ? [] : reactions.data;
  state.photoReactions = photoReactions.error ? [] : (photoReactions.data || []);
  state.likeQuotaServer = (!likeStatus.error && likeStatus.data)
    ? (Array.isArray(likeStatus.data) ? likeStatus.data[0] : likeStatus.data) : null;
  const publicRows = publicProfiles.error ? profiles.data : publicProfiles.data;
  const fullById = new Map(profiles.data.map((p) => [p.id, p]));
  state.me = fullById.get(user.id) ||
    publicRows.find((p) => p.id === user.id) ||
    { id: user.id, email: user.email, display_name: user.email, factory: "", phone: "", role: "user" };
  if (!state.me.phone) {
    state.me.phone = user.user_metadata?.phone ||
      (String(user.email || "").endsWith("@phone.myline.app")
        ? user.email.split("@")[0] : "");
  }
  // Admins get full rows merged in (ban moderation); others public only.
  state.people = publicRows.filter((p) => p.id !== user.id)
    .map((p) => fullById.has(p.id) && state.me.role === "admin"
      ? { ...p, ...fullById.get(p.id) } : p);
  // Belt-and-braces: even if RLS returns more, keep only my chats.
  state.conversations = convs.data.map((c) => ({
    ...c,
    memberIds: members.data.filter((m) => m.conversation_id === c.id).map((m) => m.user_id),
    memberRows: members.data.filter((m) => m.conversation_id === c.id)
  })).filter((c) => c.memberIds.includes(user.id));
  // Latest message per conversation for the chat list. Optimistic
  // pending/failed bubbles are local-only: keep them across the reset
  // so a poll during sending never makes a just-sent bubble vanish.
  const localTemps = collectLocalTemps();
  state.messages = {};
  if (myConvIds.length) {
    const { data: msgs, error } = await sb.from("messages").select("*")
      .in("conversation_id", myConvIds)
      .order("created_at", { ascending: false }).limit(500);
    if (error) throw error;
    for (const m of [...msgs].reverse())
      (state.messages[m.conversation_id] ||= []).push(m);
  }
  restoreLocalTemps(localTemps);
  mergeDupMessages();
  refreshLastMessages();
  guardOpenChat(user.id);
}

/* A previous account's chat must never stay open after an account
   switch on the same phone: if the open conversation is not one the
   current user is a member of, close it and drop its cached server
   messages. Unsent optimistic bubbles are kept (only in their list,
   chat closed) so tap-to-retry can still move them into the correct
   conversation via insertMessageRow. */
function guardOpenChat(uid) {
  if (state.demo || !state.openChatId || state.openChatId === "ai-bot")
    return;
  const c = convById(state.openChatId);
  if (c && c.memberIds.includes(uid)) {
    // One box per person: an open duplicate converges on canonical.
    state.openChatId = canonicalConvId(state.openChatId);
    return;
  }
  const staleId = state.openChatId;
  const temps = (state.messages[staleId] || []).filter(isLocalTemp);
  if (temps.length) state.messages[staleId] = temps;
  else delete state.messages[staleId];
  state.openChatId = null;
  state.openChatOtherId = null;
  document.body.classList.remove("chat-open", "kb-open");
  $("chatView")?.classList.add("hidden");
}

async function loadMessages(convId) {
  if (state.demo) return;
  /* Load the merged history of all duplicate 1-1 conversations with
     this person into the canonical conversation, newest 300. */
  const ids = dupConvIds(convId);
  const canonId = ids[0] || convId;
  const { data, error } = await sb.from("messages").select("*")
    .in("conversation_id", ids)
    .order("created_at", { ascending: false }).limit(300);
  if (error) { toast(error.message); return; }
  const temps = ids.flatMap((id) =>
    (state.messages[id] || []).filter(isLocalTemp));
  const merged = [...data].reverse();
  for (const tmp of temps)
    if (!merged.some((m) => m.id === tmp.id)) merged.push(tmp);
  merged.sort((a, b) =>
    String(a.created_at || "").localeCompare(String(b.created_at || "")));
  state.messages[canonId] = merged;
  refreshLastMessages();
}

/* Reload conversations/members/messages from the server (e.g. a chat the
   other person just created) without disturbing the open chat: the message
   input is never re-rendered, so typed text and focus survive, and the
   message list only re-renders when its contents actually changed. */
let refreshing = false, refreshPending = false;
async function refreshFromServer() {
  if (state.demo) return;
  if (refreshing) { refreshPending = true; return; }
  refreshing = true;
  try {
    do {
      refreshPending = false;
      const openId = state.openChatId;
      const chatSig = () => state.conversations.map((c) =>
        c.id + ":" + c.memberIds.join(",") + ":" + (c.lastAt || "")).join("|");
      const msgSig = () => openId
        ? (state.messages[openId] || []).map((m) =>
            m.id + (m.unsent_at ? "u" : "") + (m.pinned ? "p" : "")).join(",") +
          "|" + state.reactions.length +
          "|" + (convById(openId)?.memberRows || [])
            .map((m) => (m.last_read_at || "") + (m.nickname || "")).join(",")
        : "";
      const beforeChats = chatSig(), beforeMsgs = msgSig();
      const beforeMatches = state.knownMatches;
      await loadAll();
      const nowMatches = new Set(state.people.filter((p) => isMatch(p.id)).map((p) => p.id));
      state.knownMatches = nowMatches;
      if (beforeMatches) {
        const fresh = [...nowMatches].filter((id) => !beforeMatches.has(id));
        if (fresh.length && $("modalBackdrop").classList.contains("hidden"))
          showMatch(fresh[0]);
        else if (fresh.length) renderPeople();
      }
      if (openId && state.openChatId === openId && convById(openId))
        await loadMessages(openId);
      if (chatSig() !== beforeChats || (openId && !state.openChatId))
        renderChats();
      if (openId && state.openChatId === openId && msgSig() !== beforeMsgs)
        renderMessages();
    } while (refreshPending);
  } catch (e) { /* polling/realtime refresh is best-effort; stay silent */ }
  finally { refreshing = false; }
}

/* Realtime when configured; polling fallback every 8s. Both reload
   conversations+members so a chat created by the other person appears
   in the list (and can be found by startDirectChat) without reopening. */
function subscribeRealtime() {
  if (state.demo || state.realtimeChannel) return;
  state.realtimeChannel = sb.channel("messages-all")
    .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "messages" },
        (payload) => {
          const m = payload.new;
          if (!convById(m.conversation_id)) { refreshFromServer(); return; }
          /* Route into the canonical box too, so a message landing in
             an old duplicate conversation still shows in the one
             merged chat (and never as a second box). */
          const canonId = canonicalConvId(m.conversation_id);
          for (const listId of new Set([m.conversation_id, canonId])) {
            const list = (state.messages[listId] ||= []);
            if (!list.some((x) => x.id === m.id)) {
              // Own message echoed by realtime before the insert returned:
              // drop the matching optimistic bubble so it never doubles.
              if (m.sender_id === state.me?.id) {
                const ti = list.findIndex((x) => x._pending &&
                  (x.body || "") === (m.body || "") &&
                  (x.kind || "text") === (m.kind || "text"));
                if (ti >= 0) list.splice(ti, 1);
              }
              list.push(m);
            }
          }
          refreshLastMessages();
          if (state.openChatId === canonId) {
            renderMessages(); markSeen(m.conversation_id);
          } else renderChats();
        })
    /* Own echoes are already rendered locally; a full loadAll() for
       each one (markSeen, pin, react) was a major typing stutter. */
    .on("postgres_changes",
        { event: "UPDATE", schema: "public", table: "messages" },
        (p) => { if (p.new?.sender_id !== state.me?.id) refreshFromServer(); })
    .on("postgres_changes",
        { event: "*", schema: "public", table: "message_reactions" },
        (p) => { if ((p.new?.user_id || p.old?.user_id) !== state.me?.id) refreshFromServer(); })
    .on("postgres_changes",
        { event: "*", schema: "public", table: "photo_reactions" },
        (p) => { if ((p.new?.user_id || p.old?.user_id) !== state.me?.id) refreshFromServer(); })
    .on("postgres_changes",
        { event: "UPDATE", schema: "public", table: "conversation_members" },
        (p) => { if (p.new?.user_id !== state.me?.id) refreshFromServer(); })
    .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "conversations" },
        () => refreshFromServer())
    .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "conversation_members" },
        () => refreshFromServer())
    .subscribe();
}
function startPolling() {
  stopPolling();
  if (state.demo) return;
  state.pollTimer = setInterval(() => {
    if (document.hidden) return;
    /* Realtime delivers new messages instantly; polling is only a
       safety net, and a full reload mid-typing can stutter the
       keyboard on iPhone, so skip a tick while actively typing. */
    if (Date.now() - (state.lastTypedAt || 0) < 4000) return;
    refreshFromServer();
  }, 30000);
}
function stopPolling() { if (state.pollTimer) clearInterval(state.pollTimer); state.pollTimer = null; }

/* ---------------- Rendering ---------------- */
function render() {
  $("demoBanner").classList.toggle("hidden", !state.demo);
  $("logoutBtn").classList.toggle("hidden", state.demo);
  $("meLine").textContent = state.me
    ? displayName(state.me) + (state.me.factory ? " · " + state.me.factory : "") : "";
  document.querySelectorAll(".tabbar .tab").forEach((el) =>
    el.classList.toggle("active", el.dataset.tab === state.tab));
  for (const t of ["chats", "people", "jobs", "profile"])
    $("tab-" + t).classList.toggle("hidden", state.tab !== t);
  renderChats(); renderPeople(); renderJobs(); renderProfile();
}

const blockedIds = () => new Set(state.blocks
  .filter((b) => b.blocker_id === state.me.id).map((b) => b.blocked_id));
const isBlocked = (id) => blockedIds().has(id);
const iLiked = (id) => state.likes.some((l) => l.liker_id === state.me.id && l.liked_id === id);
const likedMe = (id) => state.likes.some((l) => l.liker_id === id && l.liked_id === state.me.id);
const isMatch = (id) => iLiked(id) && likedMe(id);
/* Private to me: only likes addressed to my account (RLS also restricts
   likes rows to the two parties). Newest first, one row per person. */
function likedMeEntries() {
  const seen = new Set();
  return state.likes
    .filter((l) => l.liked_id === state.me.id && l.liker_id !== state.me.id)
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
    .filter((l) => !seen.has(l.liker_id) && seen.add(l.liker_id))
    .map((l) => ({ like: l, person: personById(l.liker_id) }))
    .filter((x) => x.person && !isBlocked(x.person.id) && !x.person.banned);
}
/* Unlimited likes for everyone: no daily limit, no blur, no quota bar.
   Server trigger enforcement disabled in supabase/like-limit.sql. */
const LIKE_DAILY_LIMIT = 10;
const isLikeUnlimited = () => true;
function likeQuota() {
  if (isLikeUnlimited()) return { used: 0, remaining: Infinity, resetAt: null, unlimited: true };
  const now = Date.now(), day = 24 * 60 * 60 * 1000;
  if (state.likeQuotaServer) {
    const used = Math.min(LIKE_DAILY_LIMIT, Number(state.likeQuotaServer.used) || 0);
    return { used, remaining: Math.max(0, LIKE_DAILY_LIMIT - used),
      resetAt: state.likeQuotaServer.reset_at
        ? new Date(state.likeQuotaServer.reset_at).getTime() : null };
  }
  const events = (state.myLikeEvents.length ? state.myLikeEvents
    : state.likes.filter((l) => l.liker_id === state.me.id)
        .map((l) => l.created_at))
    .map((x) => new Date(x).getTime()).filter((x) => x > now - day)
    .sort((a, b) => a - b);
  const used = Math.min(LIKE_DAILY_LIMIT, events.length);
  return { used, remaining: LIKE_DAILY_LIMIT - used,
    resetAt: used >= LIKE_DAILY_LIMIT && events.length ? events[0] + day : null };
}
/* After the 10-like limit is used up, people not yet known to me
   (not liked / not liked-me / not a friend / no existing chat) are
   blurred in Discover + list: only age stays clear, name + photos
   blurred, until the 24h quota resets. */
function isBlurredPerson(p) {
  if (isLikeUnlimited()) return false;
  if (!p || !state.me || p.id === state.me.id) return false;
  if (likeQuota().remaining > 0) return false;
  if (iLiked(p.id) || likedMe(p.id)) return false;
  if (friendshipWith(p.id)?.status === "accepted") return false;
  if (state.conversations.some((c) => !c.is_group &&
      (c.memberIds || []).includes(p.id))) return false;
  return true;
}
function blurredLockHtml(cls = "") {
  const q = likeQuota();
  return `<span class="blur-lock ${cls}">🔒 ${esc(t("likeBlurred"))} <span data-like-countdown>${q.resetAt ? esc(t("likeLimitWait", { time: fmtCountdown(q.resetAt - Date.now()) })) : ""}</span></span>`;
}
function fmtCountdown(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), ss = sec % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m ${String(ss).padStart(2, "0")}s`
    : `${m}m ${String(ss).padStart(2, "0")}s`;
}
function renderLikeQuota() {
  const el = $("likeQuotaBar"); if (!el || !state.me) return;
  if (isLikeUnlimited()) { el.style.display = "none"; el.innerHTML = ""; return; }
  el.style.display = "";
  const q = likeQuota();
  el.classList.toggle("exhausted", q.remaining <= 0);
  el.innerHTML = q.remaining > 0
    ? `<span class="like-quota-hearts">${"♥".repeat(q.remaining)}<span class="dim">${"♥".repeat(q.used)}</span></span> ${esc(t("likeQuota", { n: q.remaining }))}`
    : `${esc(t("likeLimitTitle"))} · <span data-like-countdown>${q.resetAt ? esc(t("likeLimitWait", { time: fmtCountdown(q.resetAt - Date.now()) })) : ""}</span>`;
}
function showLikeLimit() {
  const q = likeQuota();
  const wait = q.resetAt ? fmtCountdown(q.resetAt - Date.now()) : "24h";
  openModal(t("likeLimitTitle"), `
    <div class="match-box"><div class="match-heart">♥</div>
    <p>${esc(t("likeLimitBody", { time: wait }))}</p>
    <p class="like-quota big" data-like-countdown>${esc(t("likeLimitWait", { time: wait }))}</p></div>`);
  renderLikeQuota();
}
setInterval(() => {
  if (!state.me || isLikeUnlimited()) return;
  const q = likeQuota();
  document.querySelectorAll("[data-like-countdown]").forEach((el) => {
    if (q.resetAt) el.textContent = t("likeLimitWait", { time: fmtCountdown(q.resetAt - Date.now()) });
  });
  if (q.remaining <= 0 && q.resetAt && Date.now() >= q.resetAt) {
    state.likeQuotaServer = null;
    state.myLikeEvents = state.myLikeEvents.filter(
      (x) => new Date(x).getTime() > Date.now() - 24 * 60 * 60 * 1000);
    if (!state.demo) loadAll().then(() => renderPeople()).catch(() => {});
    renderPeople();
  }
}, 1000);
const LOOKING_FOR = () => ({ friends: t("lfFriends"), partner: t("lfPartner"), both: t("lfBoth") });


/* Chat-list actions: delete (hide for me), restrict, block. */
const isHiddenChat = (c) => { const r = myMemberRow(c);
  return !!(r?.hidden_at && (!c.lastAt || r.hidden_at >= c.lastAt)); };
const isRestrictedChat = (c) => !!myMemberRow(c)?.restricted;
async function updateMyMember(c, patch) {
  const row = myMemberRow(c);
  if (!state.demo) {
    const { error } = await sb.from("conversation_members").update(patch)
      .eq("conversation_id", c.id).eq("user_id", state.me.id);
    if (error) { toast(error.message); return false; }
  }
  if (row) Object.assign(row, patch);
  return true;
}
async function deleteChatAction(c) {
  closeModal();
  if (await updateMyMember(c, { hidden_at: new Date().toISOString() })) {
    if (state.openChatId === c.id) closeChat();
    renderChats(); toast(t("chatDeleted"));
  }
}
async function restrictChatAction(c) {
  const next = !isRestrictedChat(c);
  closeModal();
  if (await updateMyMember(c, { restricted: next })) {
    renderChats(); toast(t(next ? "chatRestricted" : "chatUnrestricted"));
  }
}
function openRowMenu(convId) {
  const c = convById(convId); if (!c) return;
  const other = c.is_group ? null
    : personById(c.memberIds.find((id) => id !== state.me.id));
  openModal(convTitle(c), `
    <div class="row-menu-actions">
      <button class="btn btn-big" id="rowRestrict">${isRestrictedChat(c)
        ? esc(t("unrestrict")) : esc(t("restrict"))}</button>
      ${other ? (isBlocked(other.id)
        ? `<button class="btn btn-big" id="rowUnblock">${esc(t("unblock"))}</button>`
        : `<button class="btn btn-big btn-danger" id="rowBlock">${esc(t("block"))}</button>`) : ""}
      <button class="btn btn-big btn-danger" id="rowDelete">${esc(t("deleteChat"))}</button>
    </div>`);
  $("rowRestrict").addEventListener("click", () => restrictChatAction(c));
  $("rowDelete").addEventListener("click", () => deleteChatAction(c));
  if (other) {
    $("rowBlock")?.addEventListener("click", () => blockAction(other.id));
    $("rowUnblock")?.addEventListener("click", async () => {
      closeModal();
      if (state.demo) state.blocks = state.blocks.filter((b) => b.blocked_id !== other.id);
      else {
        const { error } = await sb.from("blocks").delete()
          .eq("blocker_id", state.me.id).eq("blocked_id", other.id);
        if (error) { toast(error.message); return; }
        await loadAll();
      }
      render(); toast(t("unblockedToast", { name: displayName(other) }));
    });
  }
}
function renderChats() {
  const q = state.chatSearch.trim().toLowerCase();
  /* One box per person: deduped entries (canonical conversation,
     merged latest message). Hidden/restricted/nickname read from my
     member row on the canonical conversation; hidden compares
     against the merged latest message so a new message in any
     duplicate brings the box back. */
  const isHiddenEntry = (e) => { const r = myMemberRow(e.c);
    return !!(r?.hidden_at && (!e.lastAt || r.hidden_at >= e.lastAt)); };
  const isUnreadEntry = (e) => !!e.lastAt && e.lastSenderId &&
    e.lastSenderId !== state.me?.id && state.openChatId !== e.c.id &&
    e.lastAt > (e.dupIds.map((id) => state.lastRead[id] || "")
      .sort().pop() || "");
  const visible = dedupedChatEntries().filter((e) => !isHiddenEntry(e) &&
    !e.c.memberIds.some((id) => id !== state.me.id && isBlocked(id)))
    .filter((e) => !q ||
      [convTitle(e.c), e.lastMessage || "",
       ...e.c.memberIds.filter((id) => id !== state.me.id)
         .map((id) => displayName(personById(id)))]
        .join(" ").toLowerCase().includes(q));
  const rowHtml = (list) => list.map((e) => {
        const c = e.c;
        const other = c.is_group ? null
          : personById(c.memberIds.find((id) => id !== state.me.id));
        const avatar = c.is_group
          ? `<span class="avatar group">${esc(initial(convTitle(c)))}</span>`
          : avatarHtml(other);
        const personTap = other
          ? `data-profile-view="${other.id}" aria-label="${esc(t("viewProfile"))}: ${esc(displayName(other))}"`
          : `data-chat="${c.id}"`;
        const restricted = isRestrictedChat(c);
        const unread = !restricted && isUnreadEntry(e);
        const mine = e.lastSenderId === state.me.id;
        const seenTick = mine && e.lastAt && e.dupIds.some((id) =>
          (convById(id)?.memberRows || [])
            .some((m) => m.user_id !== state.me.id &&
              m.last_read_at && m.last_read_at >= e.lastAt));
        const hasPinned = (state.messages[c.id] || [])
          .some((m) => m.pinned && !m.unsent_at);
        const preview = restricted ? "🔕 " + t("restrictedPreview")
          : e.lastMessage
          ? (mine ? (seenTick ? "✓✓ " : "✓ ") : "") + e.lastMessage
          : convSub(c);
        return `
      <div class="row chat-row${unread ? " unread" : ""}${restricted ? " restricted" : ""}" data-row="${c.id}">
        <button class="chat-row-person" ${personTap}>
          <span class="chat-avatar-wrap">${avatar}${unread ? '<span class="unread-dot"></span>' : ""}</span>
        </button>
        <button class="chat-row-open" data-chat="${c.id}" aria-label="${esc(t("chatBtn"))}: ${esc(convTitle(c))}">
          <span class="row-main">
            <span class="row-name">${hasPinned ? "📌 " : ""}${esc(convTitle(c))}</span>
            <span class="row-sub">${esc(preview)}</span>
          </span>
          <span class="chat-row-meta">
            <span class="row-time${unread ? " unread-time" : ""}">${e.lastAt ? esc(fmtTime(e.lastAt)) : ""}</span>
            ${unread ? '<span class="unread-badge">1</span>' : ""}
          </span>
        </button>
        <button class="chat-row-menu" data-row-menu="${c.id}"
          aria-label="${esc(t("chatMenu"))}">⋮</button>
      </div>`;
      }).join("");
  const normal = visible.filter((e) => !isRestrictedChat(e.c));
  const restrictedList = visible.filter((e) => isRestrictedChat(e.c));
  $("chatList").innerHTML = visible.length
    ? rowHtml(normal) + (restrictedList.length
        ? `<div class="chat-section-label">🔕 ${esc(t("restrictedSection"))}</div>`
          + rowHtml(restrictedList) : "")
    : `<div class="empty">${t("chatsEmpty")}</div>`;
  document.querySelectorAll("[data-chat]").forEach((el) =>
    el.addEventListener("click", () => openChat(el.dataset.chat)));
  bindProfileViewTaps($("chatList"));
  document.querySelectorAll("[data-row-menu]").forEach((el) =>
    el.addEventListener("click", (e) => {
      e.stopPropagation(); openRowMenu(el.dataset.rowMenu); }));
  // Long-press a row opens the same menu.
  document.querySelectorAll("[data-row]").forEach((el) => {
    let timer = null, fired = false;
    el.addEventListener("pointerdown", () => {
      fired = false;
      timer = setTimeout(() => { fired = true; openRowMenu(el.dataset.row); }, 550);
    });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"])
      el.addEventListener(ev, () => clearTimeout(timer));
    el.addEventListener("click", (e) => {
      if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; }
    }, true);
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  });
}

function distanceKm(a, b) {
  if (!a?.share_location || !b?.share_location ||
      a.lat == null || a.lng == null || b.lat == null || b.lng == null) return null;
  const R = 6371, rad = (x) => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const sameArea = (a, b) => !!a?.area && !!b?.area &&
  a.area.trim().toLowerCase() === b.area.trim().toLowerCase();

function friendshipWith(personId) {
  return state.friendships.find((f) =>
    (f.requester_id === state.me.id && f.addressee_id === personId) ||
    (f.requester_id === personId && f.addressee_id === state.me.id)) || null;
}
const incomingRequests = () => state.friendships.filter((f) =>
  f.addressee_id === state.me.id && f.status === "pending");

function friendButtons(p, prefix = "friend") {
  const f = friendshipWith(p.id);
  if (!f) return `<button class="btn btn-small" data-${prefix}-add="${p.id}">${t("friendAdd")}</button>`;
  if (f.status === "accepted")
    return `<span class="friend-tag">${t("friendTag")}</span>
            <button class="btn btn-small btn-ghost" data-${prefix}-remove="${p.id}">${t("friendRemove")}</button>`;
  if (f.requester_id === state.me.id)
    return `<span class="friend-tag pending">${t("friendPending")}</span>
            <button class="btn btn-small btn-ghost" data-${prefix}-remove="${p.id}">${t("friendCancel")}</button>`;
  return `<button class="btn btn-small btn-primary" data-${prefix}-accept="${p.id}">${t("friendAccept")}</button>
          <button class="btn btn-small btn-ghost" data-${prefix}-remove="${p.id}">${t("friendDecline")}</button>`;
}
function likeButton(p, attr = "data-like", compact = false) {
  const heart = `<span class="heart-ico" aria-hidden="true">♥</span>`;
  if (isMatch(p.id))
    return `<span class="friend-tag match-tag">${heart}${t("matchTag")}</span>`;
  const label = (iLiked(p.id) ? t("liked") : t("like")).replace(/^[♥♡]\s*/, "");
  return `<button class="btn btn-small like-btn${iLiked(p.id) ? " liked" : ""}"
    ${attr}="${p.id}" aria-pressed="${iLiked(p.id)}" title="${esc(label)}" aria-label="${esc(label)}">${heart}${compact ? "" : `<span>${esc(label)}</span>`}</button>`;
}
function showMatch(personId) {
  const person = personById(personId);
  openModal(t("matchTitle"), `
    <div class="match-box">
      ${avatarHtml(person, "match-avatar")}
      <div class="match-heart">♥</div>
      <p>${t("matchBody", { name: esc(displayName(person)) })}</p>
      <button id="matchChat" class="btn btn-primary btn-big">${t("matchChat")}</button>
    </div>`);
  $("matchChat").addEventListener("click", () => {
    closeModal(); startDirectChat(personId);
  });
}
function bindProfileViewTaps(root) {
  root.querySelectorAll("[data-profile-view]").forEach((el) =>
    el.addEventListener("click", () => openPersonProfile(el.dataset.profileView)));
}

function personCard(p, likedAt = null) {
  const blurred = isBlurredPerson(p);
  if (blurred) {
    return `<div class="row person-row person-blurred">
    <span class="row-main">
      <button class="person-tap" data-profile-view="${p.id}"
        aria-label="${esc(t("likeBlurred"))}">
        <span class="blur-avatar" aria-hidden="true">${avatarHtml(p)}</span>
        <span class="row-main">
          <span class="row-name blur-text" aria-hidden="true">${esc(displayName(p))}</span>
          <span class="row-sub blur-age">${p.age ? esc(p.age) : ""}</span>
          ${blurredLockHtml("small")}
        </span>
      </button>
      <span class="person-actions">
        <span class="pc-spacer"></span>
        <button class="btn btn-small btn-ghost pc-icon" data-block="${p.id}" title="${esc(t("block"))}" aria-label="${esc(t("block"))}">🚫</button>
        <button class="btn btn-small btn-ghost pc-icon" data-report="${p.id}" title="${esc(t("report"))}" aria-label="${esc(t("report"))}">⚑</button>
      </span>
    </span>
  </div>`;
  }
  const km = distanceKm(state.me, p);
  const genderVal = p.gender === "female" ? t("filterFemale")
    : p.gender === "male" ? t("filterMale") : "";
  const sub = [p.age || "", genderVal, p.factory, p.area,
    km != null ? t("distance", { n: km < 1 ? km.toFixed(1) : Math.round(km) }) : ""]
    .filter(Boolean).join(" · ");
  const avatar = avatarHtml(p);
  const likeBtn = likeButton(p, "data-like", false);
  return `<div class="row person-row">
    <span class="row-main">
      <button class="person-tap" data-profile-view="${p.id}"
        aria-label="${esc(t("viewProfile"))}: ${esc(displayName(p))}">
        ${avatar}
        <span class="row-main">
          <span class="row-name">${esc(displayName(p))}${window.ML_ONLINE && window.ML_ONLINE(p) ? ' <span class="online-dot" title="online"></span>' : ""}</span>
          ${p.username ? `<span class="row-sub username-label">${esc(p.username)}</span>` : ""}
          <span class="row-sub">${esc(sub)}</span>
          ${likedAt ? `<span class="liked-you">${esc(t("likedYouAt", { time: fmtTime(likedAt) }))}</span>` : ""}
          ${p.looking_for ? `<span class="looking-for">${esc(LOOKING_FOR()[p.looking_for] || "")}</span>` : ""}
          ${p.bio ? `<span class="person-bio">${esc(p.bio)}</span>` : ""}
        </span>
      </button>
      <span class="person-actions">
        <button class="btn btn-small btn-primary pc-btn" data-person="${p.id}" title="${esc(t("chatBtn"))}" aria-label="${esc(t("chatBtn"))}">💬 <span>${esc(t("chatBtn"))}</span></button>
        ${likeBtn}
        ${friendButtons(p)}
        <span class="pc-spacer"></span>
        <button class="btn btn-small btn-ghost pc-icon" data-block="${p.id}" title="${esc(t("block"))}" aria-label="${esc(t("block"))}">🚫</button>
        <button class="btn btn-small btn-ghost pc-icon" data-report="${p.id}" title="${esc(t("report"))}" aria-label="${esc(t("report"))}">⚑</button>
      </span>
    </span>
  </div>`;
}

async function likeAction(personId, opts = {}) {
  const person = personById(personId);
  if (iLiked(personId)) { // tap again = unlike
    if (state.demo) {
      state.likes = state.likes.filter((l) =>
        !(l.liker_id === state.me.id && l.liked_id === personId));
      renderPeople(); refreshProfileView(); return;
    }
    const { error } = await sb.from("likes").delete()
      .eq("liker_id", state.me.id).eq("liked_id", personId);
    if (error) { toast(error.message); return; }
    await loadAll(); renderPeople(); refreshProfileView(); return;
  }
  if (likeQuota().remaining <= 0) { showLikeLimit(); return false; }
  if (state.demo) {
    const ts = new Date().toISOString();
    state.likes.push({ liker_id: state.me.id, liked_id: personId, created_at: ts });
    state.myLikeEvents.push(ts);
  } else {
    const { error } = await sb.from("likes")
      .insert({ liker_id: state.me.id, liked_id: personId });
    if (error) {
      if (/LIKE_LIMIT|daily like/i.test(error.message || "")) {
        await loadAll().catch(() => {}); renderPeople(); showLikeLimit();
      } else toast(error.message);
      return false;
    }
    await loadAll();
  }
  renderPeople();
  if (state.knownMatches) state.knownMatches.add(personId);
  if (isMatch(personId)) showMatch(personId);
  else { if (!opts.silent) toast(t("likeSent")); refreshProfileView(); }
  return true;
}

async function blockAction(personId) {
  const person = personById(personId);
  closeModal();
  if (state.demo) {
    state.blocks.push({ blocker_id: state.me.id, blocked_id: personId });
    render(); toast(t("blockedToast", { name: displayName(person) }) + " (Demo)"); return;
  }
  const { error } = await sb.from("blocks")
    .insert({ blocker_id: state.me.id, blocked_id: personId });
  if (error) { toast(error.message); return; }
  await loadAll(); render();
  toast(t("blockedToast", { name: displayName(person) }));
}

function reportAction(personId) {
  const person = personById(personId);
  openModal(t("reportTitle"), `
    <p class="meta">${esc(t("reportAbout", { name: displayName(person) }))}</p>
    <label>${t("reportReasonLabel")}
      <textarea id="reportReason" rows="4" placeholder="${esc(t("reportReasonPh"))}"></textarea>
    </label>
    <button id="reportSend" class="btn btn-primary btn-big">${t("reportSend")}</button>
    <p id="reportError" class="error"></p>`);
  $("reportSend").addEventListener("click", async () => {
    const reason = $("reportReason").value.trim();
    if (state.demo) { closeModal(); toast(t("reportDone") + " (Demo)"); return; }
    const { error } = await sb.from("reports").insert(
      { reporter_id: state.me.id, reported_id: personId, reason });
    if (error) { $("reportError").textContent = error.message; return; }
    closeModal(); toast(t("reportDone"));
  });
}


/* People search: name / factory / area / @username / ID.
   Phone numbers and emails are NEVER matched (privacy). A query that
   looks like a phone number matches nobody. Multi-word queries must
   match every word (e.g. "maymay rayong", "@maymay", "ESTIVAL"). */
function personMatchesSearch(p, qRaw) {
  const q = String(qRaw || "").trim().toLowerCase();
  if (!q) return true;
  const username = String(p.username || "").replace(/^@/, "").toLowerCase();
  const fields = [displayName(p), p.factory, p.area,
    username, username ? "@" + username : "", p.id]
    .filter(Boolean).join(" ").toLowerCase();
  return q.split(/\s+/).every((tok) => {
    if (/^\+?[\d\-()]+$/.test(tok) && tok.replace(/\D/g, "").length >= 7)
      return false; // phone-like: never search by phone
    return fields.includes(tok.replace(/^@/, ""));
  });
}

/* ---------------- Tinder-style Discover swipe deck ----------------
   Everyone (not blocked/banned) is shown, one big card at a time:
   swipe/button right = like, left = pass. People already liked are
   not shown again; passes are remembered on this device per account
   and can be reset. People who liked me come first (match chance),
   then nearby, then everyone else. */
function swipePassSet() {
  if (!state.swipePasses) {
    state.swipePasses = new Set();
    try {
      const raw = localStorage.getItem("myline-passes-" + (state.me?.id || ""));
      if (raw) state.swipePasses = new Set(JSON.parse(raw));
    } catch (e) { /* ignore */ }
  }
  return state.swipePasses;
}
function saveSwipePasses() {
  try {
    localStorage.setItem("myline-passes-" + (state.me?.id || ""),
      JSON.stringify([...swipePassSet()]));
  } catch (e) { /* ignore */ }
}
function swipeDeckPeople() {
  const passes = swipePassSet();
  return state.people
    .filter((p) => p.id !== "ai-helper" && !isBlocked(p.id) && !p.banned &&
      !iLiked(p.id) && !passes.has(p.id))
    .map((p) => ({ p, liked: likedMe(p.id) ? 0 : 1,
      same: sameArea(state.me, p) ? 0 : 1,
      km: distanceKm(state.me, p) ?? 1e9 }))
    .sort((a, b) => a.liked - b.liked || a.same - b.same || a.km - b.km)
    .map((x) => x.p);
}
function swipeCardHtml(p, depth) {
  const blurred = isBlurredPerson(p);
  const photos = Array.isArray(p.photos) ? p.photos.filter(Boolean) : [];
  const heroUrl = photos[0] || p.photo_url || "";
  const hero = heroUrl
    ? `<img class="swipe-img${isPresetAvatar(heroUrl) ? " preset" : ""}${blurred ? " blur-img" : ""}" src="${esc(heroUrl)}" alt="" draggable="false">`
    : `<span class="swipe-initial${blurred ? " blur-img" : ""}">${esc(initial(displayName(p)))}</span>`;
  const km = distanceKm(state.me, p);
  const meta = [p.area, p.factory,
    km != null ? t("distance", { n: km < 1 ? km.toFixed(1) : Math.round(km) }) : ""]
    .filter(Boolean).join(" · ");
  const looking = p.looking_for && LOOKING_FOR()[p.looking_for]
    ? `<span class="swipe-looking">💗 ${esc(LOOKING_FOR()[p.looking_for])}</span>` : "";
  return `<article class="swipe-card${depth === 0 ? " swipe-top" : ""}"
      data-swipe-card="${p.id}" style="--depth:${depth}" aria-hidden="${depth > 0}">
    ${hero}
    <div class="swipe-shade"></div>
    ${depth === 0 ? `<span class="swipe-stamp swipe-stamp-like">♥ ${esc(t("swipeLike"))}</span>
    <span class="swipe-stamp swipe-stamp-pass">✕ ${esc(t("swipePass"))}</span>` : ""}
    ${likedMe(p.id) ? `<span class="swipe-liked-you">♥ ${esc(t("likedYou"))}</span>` : ""}
    ${blurred ? blurredLockHtml("swipe-lock") : ""}
    <div class="swipe-info">
      <h3 class="swipe-name">${blurred ? `<span class="blur-text" aria-hidden="true">${esc(displayName(p))}</span>` : esc(displayName(p))}${p.age ? ` <span class="swipe-age">${esc(p.age)}</span>` : ""}${!blurred && window.ML_ONLINE && window.ML_ONLINE(p) ? ' <span class="online-dot" title="online"></span>' : ""}</h3>
      ${!blurred && p.username ? `<p class="swipe-username">@${esc(String(p.username).replace(/^@/, ""))}</p>` : ""}
      ${!blurred && meta ? `<p class="swipe-meta">📍 ${esc(meta)}</p>` : ""}
      ${blurred ? "" : looking}
      ${!blurred && p.bio ? `<p class="swipe-bio">${esc(p.bio)}</p>` : ""}
    </div>
  </article>`;
}
function renderSwipeDeck() {
  const deck = $("swipeDeck"); if (!deck) return;
  const people = swipeDeckPeople();
  if (!people.length) {
    deck.innerHTML = `<div class="swipe-empty">
      <div class="swipe-empty-heart" aria-hidden="true">♥</div>
      <p>${esc(t("swipeEmpty"))}</p>
      ${swipePassSet().size ? `<button type="button" class="btn btn-primary" id="swipeReset">${esc(t("swipeReset"))}</button>` : ""}
    </div>`;
    $("swipeReset")?.addEventListener("click", () => {
      swipePassSet().clear(); saveSwipePasses(); renderPeople();
    });
    return;
  }
  const top = people[0];
  deck.innerHTML = `
    <p class="swipe-hint">${esc(t("swipeHint"))}</p>
    <div class="swipe-stack">
      ${people.slice(0, 3).map((p, i) => swipeCardHtml(p, i)).reverse().join("")}
    </div>
    <div class="swipe-actions">
      <button type="button" class="swipe-btn swipe-btn-undo" id="swipeUndo"
        ${swipePassSet().size ? "" : "disabled"} title="${esc(t("swipeUndo"))}" aria-label="${esc(t("swipeUndo"))}">↩</button>
      <button type="button" class="swipe-btn swipe-btn-pass" id="swipePassBtn"
        title="${esc(t("swipePass"))}" aria-label="${esc(t("swipePass"))}">✕</button>
      <button type="button" class="swipe-btn swipe-btn-like" id="swipeLikeBtn" ${likeQuota().remaining <= 0 ? "disabled" : ""}
        title="${esc(t("swipeLike"))}" aria-label="${esc(t("swipeLike"))}">♥</button>
      <button type="button" class="swipe-btn swipe-btn-chat" id="swipeChatBtn" ${isBlurredPerson(top) ? "disabled" : ""}
        title="${esc(t("chatBtn"))}" aria-label="${esc(t("chatBtn"))}">💬</button>
    </div>
    <p class="swipe-count">${esc(t("swipeLeft", { n: people.length }))}</p>`;
  $("swipeLikeBtn").addEventListener("click", () => swipeDecide(top.id, true));
  $("swipePassBtn").addEventListener("click", () => swipeDecide(top.id, false));
  $("swipeChatBtn").addEventListener("click", () => startDirectChat(top.id));
  $("swipeUndo")?.addEventListener("click", () => {
    const passes = [...swipePassSet()];
    if (!passes.length) return;
    swipePassSet().delete(passes[passes.length - 1]);
    saveSwipePasses(); renderPeople();
  });
  bindSwipeDrag(deck.querySelector(".swipe-top"), top.id);
}
function bindSwipeDrag(card, personId) {
  if (!card) return;
  let startX = 0, startY = 0, dx = 0, dy = 0, dragging = false, moved = false;
  const likeStamp = card.querySelector(".swipe-stamp-like");
  const passStamp = card.querySelector(".swipe-stamp-pass");
  card.addEventListener("pointerdown", (e) => {
    if (state.swipeBusy) return;
    dragging = true; moved = false;
    startX = e.clientX; startY = e.clientY; dx = 0; dy = 0;
    card.setPointerCapture?.(e.pointerId);
    card.classList.add("swipe-dragging");
  });
  card.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    dx = e.clientX - startX; dy = e.clientY - startY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
    card.style.transform =
      `translate(${dx}px, ${dy * 0.35}px) rotate(${dx / 14}deg)`;
    if (likeStamp) likeStamp.style.opacity = Math.min(1, Math.max(0, dx / 90));
    if (passStamp) passStamp.style.opacity = Math.min(1, Math.max(0, -dx / 90));
  });
  const finish = () => {
    if (!dragging) return;
    dragging = false;
    card.classList.remove("swipe-dragging");
    if (Math.abs(dx) >= 90) {
      if (dx > 0 && likeQuota().remaining <= 0) {
        card.style.transform = "";
        if (likeStamp) likeStamp.style.opacity = 0;
        showLikeLimit(); return;
      }
      swipeDecide(personId, dx > 0, card); return;
    }
    card.style.transform = "";
    if (likeStamp) likeStamp.style.opacity = 0;
    if (passStamp) passStamp.style.opacity = 0;
    if (!moved) openPersonProfile(personId); // tap = profile
  };
  card.addEventListener("pointerup", finish);
  card.addEventListener("pointercancel", finish);
}
async function swipeDecide(personId, liked, cardEl = null) {
  if (state.swipeBusy) return;
  if (liked && likeQuota().remaining <= 0) { showLikeLimit(); return; }
  state.swipeBusy = true;
  const card = cardEl || document.querySelector(".swipe-top");
  if (card) {
    card.classList.add("swipe-fly");
    card.style.transform =
      `translate(${liked ? 130 : -130}vw, -4vh) rotate(${liked ? 18 : -18}deg)`;
    await new Promise((r) => setTimeout(r, 260));
  }
  try {
    if (liked) {
      await likeAction(personId, { silent: true }); // match modal if mutual
    } else {
      swipePassSet().add(personId); saveSwipePasses();
    }
  } finally {
    state.swipeBusy = false;
    renderPeople();
  }
}

function renderPeople() {
  renderLikeQuota();
  const q = ($("peopleSearch").value || "").trim().toLowerCase();
  // Discover (swipe) is the default view; searching switches to the list.
  if (q && state.peopleMode === "discover") state.peopleMode = "list";
  const discover = state.peopleMode === "discover";
  document.querySelectorAll("[data-people-mode]").forEach((el) =>
    el.classList.toggle("active", el.dataset.peopleMode === state.peopleMode));
  $("swipeDeck")?.classList.toggle("hidden", !discover);
  $("peopleFilter")?.classList.toggle("hidden", discover);
  $("peopleList")?.classList.toggle("hidden", discover);
  document.querySelectorAll("#peopleFilter .chip").forEach((el) =>
    el.classList.toggle("active", el.dataset.filter === state.peopleFilter));
  const badge = $("friendReqBadge");
  const incoming = incomingRequests().length;
  badge.textContent = incoming || "";
  badge.classList.toggle("hidden", !incoming);
  const likedEntries = likedMeEntries();
  for (const id of ["likedMeBadge", "likedMeTabBadge"]) {
    const el = $(id); if (!el) continue;
    el.textContent = likedEntries.length || "";
    el.classList.toggle("hidden", !likedEntries.length);
    el.setAttribute("aria-label", t("likedMeTitle", { n: likedEntries.length }));
  }

  if (discover) { renderSwipeDeck(); return; }
  let rows = state.people.filter((p) => p.id !== "ai-helper" && !isBlocked(p.id))
    .filter((p) => personMatchesSearch(p, q));
  if (state.peopleFilter === "female" || state.peopleFilter === "male")
    rows = rows.filter((p) => p.gender === state.peopleFilter);
  // Nearby first everywhere: same area, then distance, then the rest.
  if (state.peopleFilter !== "friends" && state.peopleFilter !== "likedMe")
    rows = rows.map((p) => ({ p, same: sameArea(state.me, p) ? 0 : 1,
        km: distanceKm(state.me, p) ?? 1e9 }))
      .sort((a, b) => a.same - b.same || a.km - b.km).map((x) => x.p);
  let head = "";
  if (state.peopleFilter === "nearby") {
    rows = rows
      .map((p) => ({ p, km: distanceKm(state.me, p), same: sameArea(state.me, p) }))
      .filter((x) => x.same || (x.km != null && x.km <= 50))
      .sort((a, b) => (b.same - a.same) ||
        ((a.km ?? 1e9) - (b.km ?? 1e9)))
      .map((x) => x.p);
    if (!state.me.area && !state.me.share_location)
      head = `<div class="empty">${t("nearbyHint")}</div>`;
  } else if (state.peopleFilter === "likedMe") {
    const byId = new Map(likedEntries.map((x) => [x.person.id, x]));
    rows = rows.filter((p) => byId.has(p.id))
      .sort((a, b) => String(byId.get(b.id).like.created_at || "")
        .localeCompare(String(byId.get(a.id).like.created_at || "")));
    head = `<h3 class="section-title">♥ ${esc(t("likedMeTitle", { n: likedEntries.length }))}</h3>`;
    $("peopleList").innerHTML = head + (rows.length
      ? rows.map((p) => personCard(p, byId.get(p.id).like.created_at || "")).join("")
      : `<div class="empty">${t("likedMeEmpty")}</div>`);
    bindPeopleActions();
    return;
  } else if (state.peopleFilter === "friends") {
    const reqs = incomingRequests()
      .map((f) => personById(f.requester_id)).filter(Boolean)
      .filter((p) => personMatchesSearch(p, q));
    if (reqs.length)
      head = `<h3 class="section-title">${t("friendRequests", { n: reqs.length })}</h3>` +
        reqs.map(personCard).join("") +
        `<h3 class="section-title">${t("friendsTitle")}</h3>`;
    rows = rows.filter((p) => friendshipWith(p.id)?.status === "accepted");
  }
  $("peopleList").innerHTML = head + (rows.length
    ? rows.map(personCard).join("")
    : `<div class="empty">${state.peopleFilter === "friends"
        ? t("friendsEmpty")
        : state.peopleFilter === "nearby"
        ? t("nearbyEmpty")
        : t("peopleEmpty")}</div>`);
  bindPeopleActions();
}

function bindPeopleActions() {
  const root = $("peopleList");
  bindProfileViewTaps(root);
  root.querySelectorAll("[data-person]").forEach((el) =>
    el.addEventListener("click", () => startDirectChat(el.dataset.person)));
  root.querySelectorAll("[data-friend-add]").forEach((el) =>
    el.addEventListener("click", () => friendAction("add", el.dataset.friendAdd)));
  root.querySelectorAll("[data-friend-accept]").forEach((el) =>
    el.addEventListener("click", () => friendAction("accept", el.dataset.friendAccept)));
  root.querySelectorAll("[data-friend-remove]").forEach((el) =>
    el.addEventListener("click", () => friendAction("remove", el.dataset.friendRemove)));
  root.querySelectorAll("[data-like]").forEach((el) =>
    el.addEventListener("click", () => likeAction(el.dataset.like)));
  root.querySelectorAll("[data-block]").forEach((el) =>
    el.addEventListener("click", () => blockAction(el.dataset.block)));
  root.querySelectorAll("[data-report]").forEach((el) =>
    el.addEventListener("click", () => reportAction(el.dataset.report)));
}

async function friendAction(action, personId) {
  const f = friendshipWith(personId);
  if (state.demo) {
    if (action === "add")
      state.friendships.push({ requester_id: state.me.id, addressee_id: personId,
        status: "pending", created_at: new Date().toISOString() });
    else if (action === "accept" && f) f.status = "accepted";
    else if (action === "remove" && f)
      state.friendships = state.friendships.filter((x) => x !== f);
    renderPeople(); refreshProfileView();
    toast((action === "add" ? t("friendReqSent")
      : action === "accept" ? t("friendNow") : t("removed")) + " (Demo)");
    return;
  }
  let error = null;
  if (action === "add")
    ({ error } = await sb.from("friendships")
      .insert({ requester_id: state.me.id, addressee_id: personId }));
  else if (action === "accept" && f)
    ({ error } = await sb.from("friendships").update({ status: "accepted" })
      .eq("requester_id", f.requester_id).eq("addressee_id", f.addressee_id));
  else if (action === "remove" && f)
    ({ error } = await sb.from("friendships").delete()
      .eq("requester_id", f.requester_id).eq("addressee_id", f.addressee_id));
  if (error) { toast(error.message); return; }
  await loadAll(); renderPeople(); refreshProfileView();
  toast(action === "add" ? t("friendReqSent")
    : action === "accept" ? t("friendNow") : t("removed"));
}

/* ---------------- Jobs ---------------- */
function renderJobs() {
  $("jobList").innerHTML = state.jobs.length
    ? state.jobs.map((j) => {
        const poster = personById(j.poster_id);
        const mine = j.poster_id === state.me.id;
        const canDelete = mine || state.me.role === "admin";
        return `<article class="job-card">
          <div class="job-head">
            <h3>${esc(j.title)}</h3>
            <span class="row-time">${esc(fmtTime(j.created_at))}</span>
          </div>
          <p class="job-meta">${esc([j.company, j.area].filter(Boolean).join(" · "))}</p>
          ${j.salary ? `<p class="job-salary">${esc(t("salaryLabel", { salary: j.salary }))}</p>` : ""}
          ${j.description ? `<p class="job-desc">${esc(j.description)}</p>` : ""}
          <p class="meta">${esc(t("postedBy", { name: displayName(poster) }))}</p>
          <div class="person-actions">
            ${!mine && poster ? `<button class="btn btn-small btn-primary" data-job-chat="${j.poster_id}">${t("jobChatAsk")}</button>` : ""}
            ${j.phone ? `<a class="btn btn-small" href="tel:${esc(j.phone.replace(/[^0-9+]/g, ""))}">${esc(t("jobPhone", { phone: j.phone }))}</a>` : ""}
            ${canDelete ? `<button class="btn btn-small btn-ghost danger" data-job-delete="${j.id}">${t("delete")}</button>` : ""}
          </div>
        </article>`;
      }).join("")
    : `<div class="empty">${t("jobsEmpty")}</div>`;
  document.querySelectorAll("[data-job-chat]").forEach((el) =>
    el.addEventListener("click", () => startDirectChat(el.dataset.jobChat)));
  document.querySelectorAll("[data-job-delete]").forEach((el) =>
    el.addEventListener("click", () => deleteJob(el.dataset.jobDelete)));
}

async function deleteJob(jobId) {
  if (state.demo) {
    state.jobs = state.jobs.filter((j) => j.id !== jobId);
    renderJobs(); toast(t("deleted") + " (Demo)"); return;
  }
  const { error } = await sb.from("jobs").delete().eq("id", jobId);
  if (error) { toast(error.message); return; }
  await loadAll(); renderJobs(); toast(t("deleted"));
}

function openJobForm() {
  openModal(t("jobFormTitle"), `
    <label>${t("jobTitleLabel")}
      <input type="text" id="jobTitle" placeholder="${esc(t("jobTitlePh"))}"></label>
    <label>${t("jobCompanyLabel")}
      <input type="text" id="jobCompany" placeholder="${esc(t("jobCompanyPh"))}"></label>
    <label>${t("jobAreaLabel")}
      <input type="text" id="jobArea" placeholder="${esc(t("jobAreaPh"))}"></label>
    <label>${t("jobSalaryLabel")}
      <input type="text" id="jobSalary" placeholder="${esc(t("jobSalaryPh"))}"></label>
    <label>${t("jobPhoneLabel")}
      <input type="tel" id="jobPhone" placeholder="08x-xxx-xxxx"></label>
    <label>${t("jobDescLabel")}
      <textarea id="jobDesc" rows="4" placeholder="${esc(t("jobDescPh"))}"></textarea></label>
    <button id="jobCreate" class="btn btn-primary btn-big">${t("jobPost")}</button>
    <p id="jobError" class="error"></p>`);
  $("jobCreate").addEventListener("click", async () => {
    const job = {
      title: $("jobTitle").value.trim(),
      company: $("jobCompany").value.trim(),
      area: $("jobArea").value.trim(),
      salary: $("jobSalary").value.trim(),
      phone: $("jobPhone").value.trim(),
      description: $("jobDesc").value.trim()
    };
    if (!job.title) { $("jobError").textContent = t("jobTitleRequired"); return; }
    if (state.demo) {
      state.jobs.unshift({ id: "j" + Date.now(), poster_id: state.me.id, ...job,
        created_at: new Date().toISOString() });
      closeModal(); renderJobs(); toast(t("jobPosted") + " (Demo)"); return;
    }
    const { error } = await sb.from("jobs")
      .insert({ poster_id: state.me.id, ...job });
    if (error) { $("jobError").textContent = error.message; return; }
    await loadAll(); closeModal(); renderJobs(); toast(t("jobPosted"));
  });
}

/* Profile completeness %: nudges photo/bio/area etc. */
function profileCompleteness() {
  const me = state.me || {};
  const items = [
    { ok: hasValidName(me), act: "edit" },
    { ok: !!me.photo_url, act: "photo", label: "pcAddPhoto" },
    { ok: Array.isArray(me.photos) && me.photos.length > 0, act: "photo", label: "pcAddPhoto" },
    { ok: !!me.age, act: "edit" },
    { ok: !!me.gender, act: "edit" },
    { ok: !!me.area, act: "edit", label: "pcAddArea" },
    { ok: !!me.factory, act: "edit" },
    { ok: !!(me.bio && me.bio.trim()), act: "edit", label: "pcAddBio" },
    { ok: !!me.looking_for, act: "edit" },
    { ok: Array.isArray(me.languages) && me.languages.length > 0, act: "edit" },
  ];
  const done = items.filter((i) => i.ok).length;
  return { pct: Math.round(done / items.length * 100),
           next: items.find((i) => !i.ok && i.label) || items.find((i) => !i.ok) };
}
function renderProfileComplete() {
  const box = $("profileComplete"); if (!box || !state.me) return;
  const { pct, next } = profileCompleteness();
  box.innerHTML = `
    <div class="pc-head"><span>${esc(t("profileComplete"))}</span><strong>${pct}%</strong></div>
    <div class="pc-bar"><span style="width:${pct}%"></span></div>
    ${pct >= 100
      ? `<p class="pc-tip">${esc(t("profileCompleteDone"))}</p>`
      : `<p class="pc-tip">${esc(t("pcTip"))}</p>
         <button type="button" class="btn btn-primary pc-next" id="pcNextBtn">${esc(t(next?.label || "pcAddMore"))}</button>`}`;
  $("pcNextBtn")?.addEventListener("click", () => {
    if (next?.act === "photo") $("profilePhotoFile")?.click();
    else openProfileSheet("edit");
  });
}
function renderProfile() {
  if (!state.me) return;
  $("profileNameHint").classList.toggle("hidden", hasValidName(state.me));
  if (document.activeElement?.closest("#profileForm")) return;
  $("profileName").value = hasValidName(state.me) ? state.me.display_name : "";
  $("profileFactory").value = state.me.factory || "";
  $("profilePhone").value = state.me.phone || "";
  $("profileArea").value = state.me.area || "";
  $("profileShareLocation").checked = !!state.me.share_location;
  $("locationStatus").textContent = state.me.share_location && state.me.lat != null
    ? t("locShared")
    : t("locNotShared");
  $("profileGender").value = state.me.gender || "";
  $("profileAge").value = state.me.age || "";
  $("profileLookingFor").value = state.me.looking_for || "friends";
  $("profileBio").value = state.me.bio || "";
  updateBioCount();
  renderLangChips();
  $("profilePhoto").value = /^https?:/.test(state.me.photo_url || "")
    ? state.me.photo_url : "";
  $("profileHeroName").textContent = displayName(state.me);
  renderProfileComplete();
  updateProfilePhotoPreview(state.me.photo_url || "");
  renderGallery();
  renderAvatarPickers();
  if ($("profileUsername")) $("profileUsername").value = state.me.username || "";
  if ($("privacyHideLastSeen")) $("privacyHideLastSeen").checked = !!state.me.hide_last_seen;
  if ($("privacyHideOnline")) $("privacyHideOnline").checked = !!state.me.hide_online;
  if ($("privacyDisableSeen")) $("privacyDisableSeen").checked = !!state.me.read_receipts_off;
  if ($("privacyNotifSound")) $("privacyNotifSound").checked = state.me.notif_sound !== false;
  $("profileRole").textContent =
    (state.me.email || "") + " · " + (state.me.role === "admin" ? "Admin" : "User");
}

/* ---------------- Profile photo upload ---------------- */
function updatePhotoPreview(url, imgId, initId) {
  const img = $(imgId), init = $(initId);
  if (!img || !init) return;
  if (url) { img.src = url; img.classList.remove("hidden"); init.classList.add("hidden"); }
  else {
    img.removeAttribute("src"); img.classList.add("hidden");
    init.classList.remove("hidden");
    init.textContent = hasValidName(state.me) ? initial(state.me.display_name) : "?";
  }
}
function updateProfilePhotoPreview(url) {
  updatePhotoPreview(url, "profilePhotoPreview", "profilePhotoInitial");
  updatePhotoPreview(url, "completePhotoPreview", "completePhotoInitial");
}
async function handlePhotoFile(file, msgId = "profilePhotoMsg") {
  const msg = $(msgId);
  if (!file) return;
  if (window.ML_PHOTO_EDIT && file.type.startsWith("image/")) {
    file = await window.ML_PHOTO_EDIT(file, { aspect: 1 });
    if (!file) return;
  }
  if (!file.type.startsWith("image/")) { msg.textContent = t("photoNotImage"); return; }
  if (file.size > 5 * 1024 * 1024) { msg.textContent = t("photoTooLarge"); return; }
  if (state.demo) {
    const reader = new FileReader();
    reader.onload = () => {
      state.me.photo_url = reader.result;
      $("profilePhoto").value = "";
      updateProfilePhotoPreview(reader.result);
      renderAvatarPickers();
      msg.textContent = t("photoUploaded") + " (Demo)"; renderProfileComplete();
      renderPeople(); renderChats();
    };
    reader.readAsDataURL(file);
    return;
  }
  msg.textContent = t("photoUploading");
  try {
    const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
                   "image/gif": "gif", "image/heic": "heic", "image/heif": "heif" }
                 [file.type]) || "jpg";
    const path = state.me.id + "/" + Date.now() + "." + ext;
    const { error: upErr } = await sb.storage.from("avatars")
      .upload(path, file, { upsert: true, contentType: file.type });
    if (upErr) throw upErr;
    const { data: pub } = sb.storage.from("avatars").getPublicUrl(path);
    const url = pub.publicUrl;
    const { error } = await sb.from("profiles")
      .update({ photo_url: url }).eq("id", state.me.id);
    if (error) throw error;
    state.me.photo_url = url;
    $("profilePhoto").value = url;
    updateProfilePhotoPreview(url);
    renderAvatarPickers();
    msg.textContent = t("photoUploaded"); renderProfileComplete();
    renderPeople(); renderChats();
  } catch (err) {
    msg.textContent = t("photoFailed", { error: err.message || err });
  }
}

const REACTION_CHOICES = ["❤️", "👍", "😂", "😮", "😢", "🙏"];
function linkify(text) {
  return esc(text).replace(/(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}

/* Chat attachments live in the PRIVATE chat-files bucket.
   messages.attachment_url stores the storage path (old rows: public URL).
   Rendered elements carry data-att-path; hydrate swaps in signed URLs. */
function attPath(url) {
  if (!url || typeof url !== "string") return null;
  const marker = "/chat-files/";
  const i = url.indexOf(marker);
  if (i >= 0) return decodeURIComponent(url.slice(i + marker.length).split("?")[0]);
  if (/^(https?:|data:|blob:)/.test(url)) return null;
  return url; // bare storage path
}
const signedCache = new Map();
async function hydrateAttachments(root) {
  if (state.demo || !sb) return;
  const els = [...(root || document).querySelectorAll("[data-att-path]")];
  const paths = [...new Set(els.map((e) => e.dataset.attPath).filter(Boolean))]
    .filter((path) => !signedCache.has(path));
  if (paths.length) {
    const { data } = await sb.storage.from("chat-files")
      .createSignedUrls(paths, 3600);
    (data || []).forEach((r) => { if (r.signedUrl) signedCache.set(r.path, r.signedUrl); });
  }
  els.forEach((el) => {
    const url = signedCache.get(el.dataset.attPath);
    if (!url) return;
    if (el.tagName === "A") el.href = url;
    else if (el.dataset.viewPhoto !== undefined && el.tagName === "BUTTON") {
      el.dataset.viewPhoto = url;
      const img = el.querySelector("img"); if (img) img.src = url;
    } else el.src = url;
  });
}
function msgContentHtml(m) {
  if (m.unsent_at) return `<span class="unsent">${esc(t("unsentMsg"))}</span>`;
  let html = "";
  const ap = attPath(m.attachment_url);
  const attAttr = ap ? ` data-att-path="${esc(ap)}"` : "";
  const attSrc = ap ? "" : esc(m.attachment_url || "");
  if (m.kind === "image" && m.attachment_url)
    html += `<button type="button" class="att-img-btn"${attAttr} data-view-photo="${attSrc}">` +
      `<img class="att-img" src="${attSrc}" alt="${esc(m.attachment_name || t("photoMsg"))}"></button>`;
  else if (m.kind === "video" && m.attachment_url)
    html += `<video class="att-video"${attAttr} src="${attSrc}" controls playsinline></video>`;
  else if (m.kind === "file" && m.attachment_url)
    html += `<a class="att-file"${attAttr} href="${attSrc || "#"}" target="_blank" rel="noopener noreferrer" download>` +
      `📎 ${esc(m.attachment_name || t("fileMsg"))}<span class="att-dl">${esc(t("download"))}</span></a>`;
  const body = (m.body || "").trim();
  const isFileName = m.attachment_url && body === (m.attachment_name || "");
  if (body && !isFileName) {
    const urlOnly = /^https?:\/\/\S+$/.test(body);
    if (urlOnly) {
      let host = body; try { host = new URL(body).hostname; } catch (e) {}
      html += `<a class="link-card" href="${esc(body)}" target="_blank" rel="noopener noreferrer">` +
        `<span class="link-host">🔗 ${esc(host)}</span>` +
        `<span class="link-url">${esc(body)}</span>` +
        `<span class="att-dl">${esc(t("openLink"))}</span></a>`;
    } else html += `<span class="msg-text">${linkify(body)}</span>`;
  }
  return html;
}
function reactionsHtml(m) {
  const rs = state.reactions.filter((r) => r.message_id === m.id);
  if (!rs.length) return "";
  const counts = {};
  for (const r of rs) counts[r.reaction] = (counts[r.reaction] || 0) + 1;
  return `<span class="msg-reactions">` + Object.entries(counts).map(([e, n]) =>
    `<span class="reaction-pill${rs.some((r) => r.reaction === e && r.user_id === state.me.id) ? " mine" : ""}">${e}${n > 1 ? " " + n : ""}</span>`
  ).join("") + `</span>`;
}
function seenLabel(c, msgs) {
  const mine = msgs.filter((m) => m.sender_id === state.me.id && !m.unsent_at && !isLocalTemp(m));
  if (!mine.length) return "";
  const last = mine[mine.length - 1];
  /* Seen state merges across duplicate conversations: the other
     person may have read in any of them. */
  const others = dupConvIds(c.id)
    .flatMap((id) => convById(id)?.memberRows || [])
    .filter((m) => m.user_id !== state.me.id);
  const seenCount = new Set(others.filter((m) =>
    m.last_read_at && m.last_read_at >= last.created_at)
    .map((m) => m.user_id)).size;
  if (!seenCount) return "";
  return `<div class="seen-label">${esc(c.is_group
    ? t("seenBy", { n: seenCount }) : t("seen"))}</div>`;
}
let lastMsgRenderSig = "";
function renderMessages() {
  const c = convById(state.openChatId); if (!c) return;
  /* Skip the full bubble rebuild when nothing visible changed
     (polling/realtime duplicates): rebuilding innerHTML replays
     animations, reloads avatars and can stutter typing/scrolling. */
  const _msgs = state.messages[c.id] || [];
  const _sig = c.id + "|" + (document.documentElement.lang || "") + "|" +
    _msgs.map((m) => m.id + (m._pending ? "p" : "") + (m._failed ? "f" : "") +
      (m.unsent_at ? "u" : "") + (m.pinned ? "n" : "") +
      (m.edited_at || "") + (m.body || "").length + ":" + (m.body || "")).join(",") + "|" +
    state.people.map((p) => p.id + (p.photo_url || "")).join(",") + "|" +
    state.reactions.filter((r) => _msgs.some((m) => m.id === r.message_id))
      .map((r) => r.message_id + r.user_id + r.reaction).join(",") + "|" +
    (c.memberRows || []).map((m) => (m.last_read_at || "") + (m.nickname || "")).join(",") +
    "|" + convTitle(c) + "|" + convSub(c);
  if (_sig === lastMsgRenderSig && $("messageList").children.length) return;
  lastMsgRenderSig = _sig;
  $("chatTitle").textContent = convTitle(c);
  $("chatSub").textContent = convSub(c);
  const other = c.is_group ? null
    : personById(c.memberIds.find((id) => id !== state.me.id));
  $("chatAvatar").innerHTML = c.is_group
    ? `<span class="avatar group">${esc(initial(convTitle(c)))}</span>`
    : avatarHtml(other);
  const personBtn = $("chatPersonBtn");
  personBtn.disabled = !other;
  personBtn.dataset.profileView = other ? other.id : "";
  personBtn.setAttribute("aria-label", other
    ? t("viewProfile") + ": " + displayName(other) : convTitle(c));
  const msgs = state.messages[c.id] || [];
  const pinned = msgs.filter((m) => m.pinned && !m.unsent_at);
  const banner = $("pinnedBanner");
  if (pinned.length) {
    const pm = pinned[pinned.length - 1];
    banner.innerHTML = `📌 <b>${esc(t("pinnedLabel"))}</b> · ${esc(msgPreview(pm))}`;
    banner.classList.remove("hidden");
    banner.onclick = () => document
      .querySelector(`[data-msg-row="${pm.id}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  } else banner.classList.add("hidden");
  const listEl = $("messageList");
  const wasNearBottom = listEl.scrollHeight - listEl.scrollTop -
    listEl.clientHeight < 140;
  const prevScrollTop = listEl.scrollTop;
  listEl.innerHTML = (msgs.length ? msgs.map((m) => {
    const mine = m.sender_id === state.me.id;
    const sender = mine ? state.me : personById(m.sender_id);
    const who = !mine && c.is_group
      ? `<span class="who">${esc(displayName(sender))}</span>` : "";
    /* Actions (react/pin/unsend/reply/…) live in the long-press sheet
       in features.js — nothing inline under the bubble. */
    const status = m._pending
      ? `<span class="msg-status" aria-label="sending">◌</span>`
      : m._failed
        ? `<button type="button" class="msg-retry" data-retry-msg="${m.id}" ` +
          `aria-label="retry">! ↻</button>` : "";
    return `<div class="msg-row${mine ? " mine" : ""}${m._pending ? " msg-pending" : ""}` +
      `${m._failed ? " msg-failed" : ""}" data-msg-row="${m.id}">` +
      `<span class="msg-avatar">${avatarHtml(sender)}</span>` +
      `<span class="msg-wrap"><span class="bubble ${mine ? "me" : "them"}">${who}${msgContentHtml(m)}` +
      `<span class="when">${esc(fmtTime(m.created_at))}${status}</span></span>` +
      reactionsHtml(m) + `</span></div>`;
  }).join("") : `<div class="empty">${t("messagesEmpty")}</div>`) + seenLabel(c, msgs);
  const list = $("messageList");
  list.querySelectorAll("[data-retry-msg]").forEach((el) =>
    el.addEventListener("click", () => retryOptimistic(el.dataset.retryMsg)));
  // Stay glued to the bottom only if the user already was (or just sent);
  // otherwise keep their reading position when polling adds messages.
  const lastMsg = msgs[msgs.length - 1];
  if (wasNearBottom || (lastMsg && lastMsg._pending))
    list.scrollTop = list.scrollHeight;
  else list.scrollTop = prevScrollTop;
  hydrateAttachments(list);
}

/* Seen receipts: stamp my member row; the other side sees "မြင်ပြီ". */
let lastSeenSent = 0;
async function markSeen(convId) {
  if (state.me?.read_receipts_off) return;
  const c = convById(convId); if (!c) return;
  const nowIso = new Date().toISOString();
  const row = myMemberRow(c); if (row) row.last_read_at = nowIso;
  if (state.demo || Date.now() - lastSeenSent < 3000) return;
  lastSeenSent = Date.now();
  await sb.from("conversation_members").update({ last_read_at: nowIso })
    .eq("conversation_id", convId).eq("user_id", state.me.id);
}
async function reactAction(messageId, emoji) {
  state.reactionFor = null;
  const existing = state.reactions.find((r) =>
    r.message_id === messageId && r.user_id === state.me.id);
  if (state.demo) {
    state.reactions = state.reactions.filter((r) => r !== existing);
    if (!existing || existing.reaction !== emoji)
      state.reactions.push({ message_id: messageId, user_id: state.me.id, reaction: emoji });
    renderMessages(); return;
  }
  if (existing && existing.reaction === emoji) {
    const { error } = await sb.from("message_reactions").delete()
      .eq("message_id", messageId).eq("user_id", state.me.id);
    if (error) { toast(error.message); return; }
  } else {
    const { error } = await sb.from("message_reactions")
      .upsert({ message_id: messageId, user_id: state.me.id, reaction: emoji });
    if (error) { toast(error.message); return; }
  }
  await refreshFromServer(); renderMessages();
}
async function pinAction(messageId) {
  const c = convById(state.openChatId);
  const m = (state.messages[c.id] || []).find((x) => x.id === messageId);
  if (!m) return;
  if (state.demo) { m.pinned = !m.pinned; renderMessages(); return; }
  const { error } = await sb.from("messages")
    .update({ pinned: !m.pinned }).eq("id", messageId);
  if (error) { toast(error.message); return; }
  m.pinned = !m.pinned; renderMessages();
}
async function unsendAction(messageId) {
  const c = convById(state.openChatId);
  const m = (state.messages[c.id] || []).find((x) => x.id === messageId);
  if (!m) return;
  if (state.demo) {
    m.unsent_at = new Date().toISOString(); m.pinned = false;
    refreshLastMessages(); renderMessages(); renderChats(); return;
  }
  const { error } = await sb.from("messages")
    .update({ unsent_at: new Date().toISOString(), body: "(unsent)",
              attachment_url: null, pinned: false })
    .eq("id", messageId).eq("sender_id", state.me.id);
  if (error) { toast(error.message); return; }
  await loadMessages(c.id); renderMessages(); renderChats();
}


/* ---------------- Optimistic sending ----------------
   A sent bubble appears instantly as a local temp message (_pending),
   then is replaced by the real server row, or marked _failed with a
   tap-to-retry button. Temp fields are local-only: the payload sent to
   Supabase is kept separately in _payload and never includes them.
   Polling/realtime reloads preserve temps (collect/restore below) and
   dedupe against the real row, so bubbles never vanish or double. */
const isLocalTemp = (m) => !!(m && (m._pending || m._failed));
function collectLocalTemps() {
  const out = {};
  for (const [convId, list] of Object.entries(state.messages || {})) {
    const temps = (list || []).filter(isLocalTemp);
    if (temps.length) out[convId] = temps;
  }
  return out;
}
function restoreLocalTemps(tempsByConv) {
  for (const [convId, temps] of Object.entries(tempsByConv || {})) {
    const list = (state.messages[convId] ||= []);
    for (const tmp of temps)
      if (!list.some((m) => m.id === tmp.id)) list.push(tmp);
  }
}
let tempSeq = 0;
function addOptimistic(payload) {
  const tmp = { ...payload,
    id: "tmp-" + Date.now() + "-" + (++tempSeq),
    created_at: new Date().toISOString(),
    _pending: true, _failed: false, _payload: { ...payload } };
  (state.messages[payload.conversation_id] ||= []).push(tmp);
  refreshLastMessages();
  if (state.openChatId === payload.conversation_id) renderMessages();
  renderChats();
  return tmp;
}
function removeTemp(tmp) {
  for (const list of Object.values(state.messages || {})) {
    const i = list.findIndex((m) => m.id === tmp.id);
    if (i >= 0) { list.splice(i, 1); return; }
  }
}
function settleOptimistic(tmp, data, usedConvId) {
  removeTemp(tmp);
  if (data) {
    const list = (state.messages[usedConvId || data.conversation_id] ||= []);
    if (!list.some((m) => m.id === data.id)) list.push(data);
  }
  refreshLastMessages();
  if (state.openChatId === (usedConvId || tmp.conversation_id)) renderMessages();
  renderChats();
}
function failOptimistic(tmp) {
  tmp._pending = false; tmp._failed = true;
  refreshLastMessages();
  if (state.openChatId === tmp.conversation_id) renderMessages();
  renderChats();
}
async function retryOptimistic(tempId) {
  let tmp = null;
  for (const list of Object.values(state.messages || {}))
    tmp = tmp || list.find((m) => m.id === tempId);
  if (!tmp || tmp._pending) return;
  tmp._pending = true; tmp._failed = false;
  if (state.openChatId === tmp.conversation_id) renderMessages();
  const { data, error, conversation_id: usedConvId } =
    await insertMessageRow({ ...tmp._payload });
  if (error) { failOptimistic(tmp); toast(error.message); return; }
  settleOptimistic(tmp, data, usedConvId);
}
window.ML_OPTIMISTIC = { add: addOptimistic, settle: settleOptimistic,
  fail: failOptimistic, retry: retryOptimistic, isTemp: isLocalTemp };

/* ---------------- Message insert with auth/RLS recovery ----------------
   messages_insert RLS requires sender_id = auth.uid() AND membership of
   the conversation. Root cause of the 2026-12-28 failure: the account
   was switched on the same phone (Su Thadar -> Harayo) while the
   Su Thadar + LUFFY chat stayed open in UI state. Admin read policy
   still showed those messages, but Harayo is not a member, so every
   send failed RLS — and merely re-finding a direct chat was not
   enough because no Harayo + LUFFY conversation existed yet.
   So: resolve the real auth uid, reload state if it disagrees, and if
   the target conversation is not one the current user belongs to,
   create-or-find the 1-1 conversation with the intended other person
   and insert there instead (moving any optimistic bubbles with it).
   Group chats are never auto-joined. One RLS recovery retry after a
   session refresh; a policy violation inserts no row, so the retry
   cannot duplicate the message. */
async function resolveAuthUid() {
  try {
    const { data: { user }, error } = await sb.auth.getUser();
    if (!error && user && user.id) return user.id;
  } catch (e) { /* fall through to state.me.id */ }
  return null;
}
function isRlsError(error) {
  return !!error && (error.code === "42501" ||
    /row-level security/i.test(error.message || ""));
}
/* Who was this 1-1 chat with, from the sender's point of view? When
   the current uid is not a member both members are candidates, so use
   hints captured before the account switch: the other person recorded
   when the chat was opened, the chat header title, the previous
   account on this phone, or a stale sender_id in the payload. */
function resolveOtherId(members, uid, payload, wasOpen, hintOtherId) {
  const cands = (members || []).filter((id) => id !== uid);
  /* Foreign/stale chat no longer in state (loadAll filters to my
     memberships): the other person recorded at open time is the
     intended recipient. */
  if (wasOpen && hintOtherId && hintOtherId !== uid &&
      !(members || []).includes(uid)) return hintOtherId;
  if (cands.length <= 1) return cands[0] || null;
  if (wasOpen && hintOtherId && cands.includes(hintOtherId))
    return hintOtherId;
  if (wasOpen) {
    const title = $("chatTitle")?.textContent?.trim();
    const byTitle = title &&
      cands.find((id) => displayName(personById(id)) === title);
    if (byTitle) return byTitle;
  }
  if (state.prevAccountId && cands.includes(state.prevAccountId)) {
    const other = cands.find((id) => id !== state.prevAccountId);
    if (other) return other;
  }
  if (payload.sender_id && cands.includes(payload.sender_id)) {
    const other = cands.find((id) => id !== payload.sender_id);
    if (other) return other;
  }
  return cands[0];
}
/* Fresh server check for an existing 1-1 conversation between uid
   and otherId (both member rows, exactly two members, not a group),
   earliest first. Local state can be stale — the other person may
   have created the chat seconds ago — so never create on local
   state alone. Returns the conversation id or null. */
async function findDirectChatOnServer(otherId, uid) {
  const mine = await sb.from("conversation_members")
    .select("conversation_id").eq("user_id", uid);
  if (mine.error || !mine.data.length) return null;
  const myIds = mine.data.map((r) => r.conversation_id);
  const theirs = await sb.from("conversation_members")
    .select("conversation_id").eq("user_id", otherId).in("conversation_id", myIds);
  if (theirs.error || !theirs.data.length) return null;
  const candIds = theirs.data.map((r) => r.conversation_id);
  const [convs, members] = await Promise.all([
    sb.from("conversations").select("id,created_at")
      .in("id", candIds).eq("is_group", false)
      .order("created_at", { ascending: true }),
    sb.from("conversation_members").select("conversation_id")
      .in("conversation_id", candIds)
  ]);
  if (convs.error || members.error) return null;
  const counts = {};
  for (const m of members.data)
    counts[m.conversation_id] = (counts[m.conversation_id] || 0) + 1;
  const hit = convs.data.find((c) => counts[c.id] === 2);
  return hit ? hit.id : null;
}
/* Create-or-find the direct conversation between uid and otherId,
   following the startDirectChat pattern (creator inserts the
   conversation, then both member rows; members_insert allows the
   creator to add members). In-flight creations are shared so two
   near-simultaneous sends cannot create duplicates. */
const ensureDirectInFlight = new Map();
function ensureDirectChat(otherId, uid) {
  const existing = findDirectChat(otherId, uid);
  if (existing) return Promise.resolve({ convId: existing.id });
  const key = uid + ":" + otherId;
  if (ensureDirectInFlight.has(key)) return ensureDirectInFlight.get(key);
  const work = (async () => {
    const onServer = await findDirectChatOnServer(otherId, uid)
      .catch(() => null);
    if (onServer) {
      try { await loadAll(); } catch (e) { /* id is still valid */ }
      const found = findDirectChat(otherId, uid);
      return { convId: found ? found.id : onServer };
    }
    const { data: conv, error } = await sb.from("conversations")
      .insert({ is_group: false, created_by: uid }).select().single();
    if (error) return { error };
    const { error: mErr } = await sb.from("conversation_members").insert([
      { conversation_id: conv.id, user_id: uid },
      { conversation_id: conv.id, user_id: otherId }
    ]);
    if (mErr) return { error: mErr };
    try { await loadAll(); } catch (e) { /* conv id is still valid */ }
    const found = findDirectChat(otherId, uid);
    return { convId: found ? found.id : conv.id };
  })();
  ensureDirectInFlight.set(key, work);
  work.finally(() => ensureDirectInFlight.delete(key));
  return work;
}
/* Move unsent optimistic bubbles from a stale conversation list into
   the correct one, updating their payload so settle/fail/retry all
   operate on the right conversation and sender. */
function moveLocalTemps(fromConvId, toConvId, uid) {
  if (fromConvId === toConvId) return;
  const from = state.messages[fromConvId] || [];
  const temps = from.filter(isLocalTemp);
  if (!temps.length) return;
  state.messages[fromConvId] = from.filter((m) => !isLocalTemp(m));
  const to = (state.messages[toConvId] ||= []);
  for (const tmp of temps) {
    tmp.conversation_id = toConvId;
    tmp.sender_id = uid;
    if (tmp._payload) {
      tmp._payload.conversation_id = toConvId;
      tmp._payload.sender_id = uid;
      delete tmp._payload.reply_to_id;
    }
    if (!to.some((m) => m.id === tmp.id)) to.push(tmp);
  }
  refreshLastMessages();
}
async function insertMessageRow(payload) {
  const origConvId = payload.conversation_id;
  const wasOpen = state.openChatId === origConvId;
  const hintOtherId = wasOpen ? state.openChatOtherId : null;
  const snapshot = convById(origConvId);
  const snapMembers = snapshot ? [...snapshot.memberIds] : [];
  const snapGroup = !!snapshot?.is_group;
  let uid = (await resolveAuthUid()) || state.me.id;
  const attempt = (convId) => {
    const row = { ...payload, conversation_id: convId, sender_id: uid };
    if (convId !== origConvId) delete row.reply_to_id;
    return sb.from("messages").insert(row).select().single();
  };
  /* Resolve a conversation the current uid may actually insert into,
     creating the direct chat when the target belongs to a previous
     account. Returns {convId} or {error}. */
  const resolveTarget = async () => {
    const cur = convById(origConvId);
    if (cur && cur.memberIds.includes(uid)) {
      /* Sending always goes to the canonical (earliest) conversation
         so duplicates never grow new history. */
      const canonId = canonicalConvId(origConvId);
      if (canonId !== origConvId) moveLocalTemps(origConvId, canonId, uid);
      return { convId: canonId };
    }
    const members = cur ? cur.memberIds : snapMembers;
    const isGroup = cur ? cur.is_group : snapGroup;
    if (isGroup) {
      // Never auto-join a group the current account is not in.
      if (wasOpen) closeChat();
      const msg = t("chatNoLongerMember");
      toast(msg);
      return { error: { message: msg } };
    }
    const otherId = resolveOtherId(members, uid, payload, wasOpen,
      hintOtherId);
    if (!otherId) return { error: { message: t("chatNoLongerMember") } };
    const ensured = await ensureDirectChat(otherId, uid);
    if (ensured.error) return ensured;
    moveLocalTemps(origConvId, ensured.convId, uid);
    if (wasOpen) {
      state.openChatId = ensured.convId;
      state.openChatOtherId = otherId;
      $("chatView")?.classList.remove("hidden");
      try { await loadMessages(ensured.convId); } catch (e) { /* ok */ }
      renderMessages(); renderChats();
    }
    return { convId: ensured.convId };
  };
  const cur0 = convById(origConvId);
  if (uid !== state.me.id || !cur0 || !cur0.memberIds.includes(uid)) {
    try { await loadAll(); } catch (e) { /* resolveTarget still tries */ }
    uid = (await resolveAuthUid()) || uid;
  }
  let target = await resolveTarget();
  if (target.error)
    return { data: null, error: target.error, conversation_id: origConvId };
  let res = await attempt(target.convId);
  if (!res.error || !isRlsError(res.error))
    return { data: res.data, error: res.error,
             conversation_id: target.convId };
  // One recovery retry: fresh session, fresh state, re-resolved chat.
  try { await sb.auth.refreshSession(); } catch (e) { /* best effort */ }
  uid = (await resolveAuthUid()) || uid;
  try { await loadAll(); } catch (e) { /* best effort */ }
  target = await resolveTarget();
  if (target.error)
    return { data: null, error: target.error, conversation_id: origConvId };
  res = await attempt(target.convId);
  if (!res.error && wasOpen && state.openChatId === target.convId) {
    try { await loadMessages(target.convId); } catch (e) { /* ok */ }
    renderMessages(); renderChats();
  }
  return { data: res.data, error: res.error,
           conversation_id: target.convId };
}
window.ML_INSERT_MESSAGE = insertMessageRow;

async function sendAttachment(file) {
  const convId = state.openChatId; if (!convId || !file) return;
  if (file.size > 25 * 1024 * 1024) { toast(t("fileTooLarge")); return; }
  if (file.type.startsWith("image/") && window.ML_PHOTO_EDIT) {
    file = await window.ML_PHOTO_EDIT(file, {});
    if (!file) return;
  }
  const kind = file.type.startsWith("image/") ? "image"
    : file.type.startsWith("video/") ? "video"
    : file.type.startsWith("audio/") ? "audio" : "file";
  if (state.demo) {
    const url = await new Promise((res) => {
      const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file);
    });
    (state.messages[convId] ||= []).push({
      ...(window.ML_EXTRA ? window.ML_EXTRA() : {}),
      id: "m" + Date.now(), sender_id: state.me.id, body: file.name, kind,
      attachment_url: url, attachment_name: file.name,
      created_at: new Date().toISOString() });
    refreshLastMessages(); renderMessages(); renderChats(); return;
  }
  toast(t("uploading"));
  const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80);
  const rand = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2));
  const path = ((await resolveAuthUid()) || state.me.id) + "/" + rand + "-" + safe;
  const up = await sb.storage.from("chat-files").upload(path, file);
  if (up.error) { toast(up.error.message); return; }
  const url = path; // private bucket: signed URL minted at render time
  const { data, error, conversation_id: usedConvId } = await insertMessageRow({
    ...(window.ML_EXTRA ? window.ML_EXTRA() : {}),
    conversation_id: convId, sender_id: state.me.id, body: file.name, kind,
    attachment_url: url, attachment_name: file.name, attachment_size: file.size
  });
  if (error) { toast(error.message); return; }
  const list = (state.messages[usedConvId] ||= []);
  if (!list.some((x) => x.id === data.id)) list.push(data);
  refreshLastMessages(); renderMessages(); renderChats();
}
function openChatMenu() {
  const c = convById(state.openChatId); if (!c) return;
  const other = c.is_group ? null
    : personById(c.memberIds.find((id) => id !== state.me.id));
  const nick = myMemberRow(c)?.nickname || "";
  openModal(t("chatMenu"), `
    <div class="nickname-row">
      <label><span>${esc(t("nicknameLabel"))}</span>
        <input type="text" id="nicknameInput" maxlength="40"
          placeholder="${esc(t("nicknamePh"))}" value="${esc(nick)}"></label>
      <button class="btn btn-primary" id="nicknameSave">${esc(t("nicknameSave"))}</button>
    </div>
    ${other ? `<div class="card-actions">
      <button class="btn" id="menuProfile">${esc(t("viewProfile"))}</button>
      ${isBlocked(other.id)
        ? `<button class="btn" id="menuUnblock">${esc(t("unblock"))}</button>`
        : `<button class="btn btn-danger" id="menuBlock">${esc(t("block"))}</button>`}
    </div>` : ""}`);
  $("nicknameSave").addEventListener("click", async () => {
    const value = $("nicknameInput").value.trim();
    if (state.demo) {
      const row = myMemberRow(c); if (row) row.nickname = value;
    } else {
      const { error } = await sb.from("conversation_members")
        .update({ nickname: value })
        .eq("conversation_id", c.id).eq("user_id", state.me.id);
      if (error) { toast(error.message); return; }
      const row = myMemberRow(c); if (row) row.nickname = value;
    }
    closeModal(); renderMessages(); renderChats(); toast(t("nicknameSaved"));
  });
  if (other) {
    $("menuProfile").addEventListener("click", () => openPersonProfile(other.id));
    $("menuBlock")?.addEventListener("click", () => blockAction(other.id));
    $("menuUnblock")?.addEventListener("click", async () => {
      if (state.demo) {
        state.blocks = state.blocks.filter((b) => b.blocked_id !== other.id);
      } else {
        const { error } = await sb.from("blocks").delete()
          .eq("blocker_id", state.me.id).eq("blocked_id", other.id);
        if (error) { toast(error.message); return; }
        await loadAll();
      }
      closeModal(); render();
      toast(t("unblockedToast", { name: displayName(other) }));
    });
  }
}

/* ---------------- Chat actions ---------------- */
/* iOS Safari: size the fixed chat view to the *visual* viewport so
   the send bar rides directly above the keyboard without jumping,
   and the page behind never scrolls. rAF-throttled. */
let _vvRaf = 0;
function syncChatViewport() {
  const vv = window.visualViewport;
  const view = $("chatView");
  if (!vv || !view || view.classList.contains("hidden")) return;
  /* Keyboard open = visual viewport much shorter than the layout
     viewport. While it is open, body.kb-open removes the send bar's
     safe-area bottom padding (styles-clean.css): vv.height already
     ends at the keyboard top, so keeping env(safe-area-inset-bottom)
     left a ~34px gap that lifted the input above the keyboard. */
  const kbOpen = vv.height < document.documentElement.clientHeight - 80;
  document.body.classList.toggle("kb-open", kbOpen);
  if (!kbOpen) {
    /* Keyboard closed: hand sizing back to CSS (100dvh + safe-area)
       so no stale inline height/transform leaves an offset. */
    view.style.height = "";
    view.style.transform = "";
    return;
  }
  /* iOS may scroll the page behind to reveal the input; undo that so
     only the visual-viewport offset below positions the chat view. */
  if (window.scrollY) window.scrollTo(0, 0);
  view.style.height = Math.round(vv.height) + "px";
  view.style.transform = vv.offsetTop
    ? `translateY(${Math.round(vv.offsetTop)}px)` : "";
}
if (window.visualViewport) {
  const _onVv = () => {
    if (_vvRaf) return;
    _vvRaf = requestAnimationFrame(() => { _vvRaf = 0; syncChatViewport(); });
  };
  window.visualViewport.addEventListener("resize", _onVv);
  window.visualViewport.addEventListener("scroll", _onVv);
}
async function openChat(convId) {
  /* One box per person: always open the canonical conversation;
     loadMessages merges the duplicates' history into it and sending
     goes there. */
  convId = canonicalConvId(convId);
  state.openChatId = convId;
  const _oc = convById(convId);
  state.openChatOtherId = _oc && !_oc.is_group
    ? _oc.memberIds.find((id) => id !== state.me.id) || null : null;
  /* Unhide + focus FIRST, before any rendering: iOS Safari only opens
     the keyboard when focus() happens immediately in the tap gesture
     on a visible input. */
  $("chatView").classList.remove("hidden");
  document.body.classList.add("chat-open");
  syncChatViewport();
  const _inp = $("messageInput");
  try { _inp.focus({ preventScroll: true }); } catch (e) { _inp.focus(); }
  try { _inp.click(); } catch (e) {}
  for (const id of dupConvIds(convId)) markRead(id);
  markSeen(convId);
  renderMessages();
  /* Focus synchronously, still inside the tap/click gesture and before
     any await — iOS Safari only opens the keyboard for focus() calls
     made during a user gesture, so focusing after loadMessages()
     would leave the keyboard closed. */
  await loadMessages(convId);
  if (state.openChatId !== convId) return;
  renderMessages(); renderChats();
  /* Re-assert focus only if a re-render dropped it (no-op on iOS if the
     keyboard is already up; harmless elsewhere). */
  if (document.activeElement !== $("messageInput"))
    $("messageInput").focus({ preventScroll: true });
}
function closeChat() {
  state.openChatId = null;
  state.openChatOtherId = null;
  document.body.classList.remove("chat-open", "kb-open");
  $("chatView").style.height = "";
  $("chatView").style.transform = "";
  $("chatView").classList.add("hidden");
  /* Polling keeps running so new chats from other people still appear. */
  renderChats();
}

/* The one shared 1-1 conversation with this person, if it exists.
   If duplicates were created before this check existed, both sides
   converge on the earliest-created one. */
function findDirectChat(personId, uid = state.me.id) {
  return state.conversations
    .filter((c) => !c.is_group && c.memberIds.length === 2 &&
      c.memberIds.includes(uid) && c.memberIds.includes(personId))
    .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")))[0]
    || null;
}

const startDirectInFlight = new Set();
async function startDirectChat(personId) {
  /* Double-taps / parallel entry points (People, Jobs, match modal,
     swipe, profile) share one attempt so they cannot each create a
     conversation with the same person. */
  if (startDirectInFlight.has(personId)) return;
  startDirectInFlight.add(personId);
  try {
    /* Refresh first: loadAll re-queries the server (scoped to my
       memberships), so a chat the other person just created is
       found instead of duplicated. */
    if (!state.demo) {
      try { await loadAll(); }
      catch (e) { toast(e.message || String(e)); return; }
    }
    const existing = findDirectChat(personId);
    if (existing) { state.tab = "chats"; render(); openChat(existing.id); return; }
    if (state.demo) {
      const c = { id: "c" + Date.now(), is_group: false, title: "",
                  memberIds: [state.me.id, personId] };
      state.conversations.unshift(c); state.messages[c.id] = [];
      refreshLastMessages(); state.tab = "chats"; render(); openChat(c.id); return;
    }
    /* Belt-and-braces fresh check right before creating. */
    const onServer = await findDirectChatOnServer(personId, state.me.id)
      .catch(() => null);
    if (onServer) {
      await loadAll(); state.tab = "chats"; render();
      openChat(findDirectChat(personId)?.id || onServer); return;
    }
    const { data: conv, error } = await sb.from("conversations")
      .insert({ is_group: false, created_by: state.me.id }).select().single();
    if (error) { toast(error.message); return; }
    const { error: mErr } = await sb.from("conversation_members").insert([
      { conversation_id: conv.id, user_id: state.me.id },
      { conversation_id: conv.id, user_id: personId }
    ]);
    if (mErr) { toast(mErr.message); return; }
    await loadAll(); state.tab = "chats"; render();
    /* If the other side created one at the same moment, both converge
       on the earliest (canonical) conversation. */
    openChat(findDirectChat(personId)?.id || conv.id);
  } finally {
    startDirectInFlight.delete(personId);
  }
}

async function sendMessage(body) {
  const convId = state.openChatId; if (!convId || !body.trim()) return;
  if (convId === "ai-bot" && window.ML_AI) { window.ML_AI(body.trim()); return; }
  const extra = window.ML_EXTRA ? window.ML_EXTRA() : {};
  if (state.demo) {
    const list = (state.messages[convId] ||= []);
    list.push({ ...extra, id: "m" + Date.now(), sender_id: state.me.id, body: body.trim(),
                created_at: new Date().toISOString() });
    refreshLastMessages(); renderMessages(); renderChats();
    // Fake auto-reply so the demo feels alive.
    const c = convById(convId);
    const other = c.memberIds.find((id) => id !== state.me.id);
    setTimeout(() => {
      list.push({ id: "m" + Date.now() + "r", sender_id: other,
                  body: "ဟုတ်ကဲ့၊ ရပါတယ် (Demo အလိုအလျောက် ပြန်စာ)",
                  created_at: new Date().toISOString() });
      refreshLastMessages();
      if (state.openChatId === convId) renderMessages();
      renderChats();
    }, 1000);
    return;
  }
  const payload = { ...extra, conversation_id: convId,
    sender_id: state.me.id, body: body.trim() };
  const tmp = addOptimistic(payload);
  const { data, error, conversation_id: usedConvId } =
    await insertMessageRow(payload);
  if (error) { failOptimistic(tmp); toast(error.message); return; }
  settleOptimistic(tmp, data, usedConvId);
}

/* ---------------- Modal helpers ---------------- */
function openModal(title, bodyHtml) {
  state.profileViewId = null;
  $("modalBackdrop").classList.remove("pv-backdrop");
  $("modalTitle").textContent = title;
  $("modalBody").innerHTML = bodyHtml;
  $("modalBackdrop").classList.remove("hidden");
}
function closeModal() {
  state.profileViewId = null;
  $("modalBackdrop").classList.remove("pv-backdrop");
  $("modalBackdrop").classList.add("hidden");
}


/* ---------------- Photo reactions ----------------
   Others react to profile/gallery photos; counts are public to signed-in
   users, one reaction per person per photo (tap again to remove, tap a
   different one to switch). Owner sees counts only on their own photos. */
const PHOTO_REACTION_LIST = ["❤️", "👍", "😂", "😮", "😢", "🙏"];
const photoReactionsFor = (ownerId, url) => (state.photoReactions || [])
  .filter((r) => r.owner_id === ownerId && r.photo_url === url);
function photoReactionSummary(ownerId, url) {
  const counts = {};
  for (const r of photoReactionsFor(ownerId, url))
    counts[r.reaction] = (counts[r.reaction] || 0) + 1;
  return PHOTO_REACTION_LIST.filter((e) => counts[e])
    .map((e) => [e, counts[e]]);
}
const myPhotoReaction = (ownerId, url) => photoReactionsFor(ownerId, url)
  .find((r) => r.reactor_id === state.me?.id)?.reaction || "";
/* Small count pill overlaid on a gallery tile (only when someone reacted). */
function photoCountPill(ownerId, url) {
  const s = photoReactionSummary(ownerId, url);
  if (!s.length) return "";
  return `<span class="photo-count-pill">${s.slice(0, 3)
    .map(([e, n]) => `${e} ${n}`).join(" · ")}</span>`;
}
/* Reaction bar: buttons for other people's photos, counts-only for mine. */
function photoReactionBarHtml(ownerId, url) {
  if (!ownerId || !url) return "";
  const mine = ownerId === state.me?.id;
  const my = myPhotoReaction(ownerId, url);
  const counts = Object.fromEntries(photoReactionSummary(ownerId, url));
  if (mine && !Object.keys(counts).length) return "";
  return `<div class="photo-react-bar" data-photo-react-bar>
    ${PHOTO_REACTION_LIST.map((e) => {
      const n = counts[e] || 0;
      if (mine && !n) return "";
      return `<button type="button" class="photo-react-btn${my === e ? " active" : ""}"
        data-photo-react="${e}" ${mine ? "disabled" : ""}
        aria-label="${esc(t("photoReact"))} ${e}">${e}${n ? `<span>${n}</span>` : ""}</button>`;
    }).join("")}
  </div>`;
}
async function togglePhotoReaction(ownerId, url, reaction) {
  if (!ownerId || !url || ownerId === state.me.id) return;
  const existing = myPhotoReaction(ownerId, url);
  const next = existing === reaction ? "" : reaction;
  // Optimistic local update, then persist (demo stays local).
  state.photoReactions = (state.photoReactions || []).filter((r) =>
    !(r.owner_id === ownerId && r.photo_url === url && r.reactor_id === state.me.id));
  if (next) state.photoReactions.push(
    { owner_id: ownerId, photo_url: url, reactor_id: state.me.id, reaction: next });
  if (!state.demo) {
    const q = sb.from("photo_reactions");
    const { error } = next
      ? await q.upsert({ owner_id: ownerId, photo_url: url,
                         reactor_id: state.me.id, reaction: next },
                       { onConflict: "owner_id,photo_url,reactor_id" })
      : await q.delete().eq("owner_id", ownerId).eq("photo_url", url)
          .eq("reactor_id", state.me.id);
    if (error) { toast(error.message); await loadAll(); }
  }
  renderGallery();
  if (state.profileViewId) refreshProfileView();
}
/* Used by the large viewer in photo.js. */
window.ML_PHOTO_REACTION_BAR = (ownerId, url) => photoReactionBarHtml(ownerId, url);
window.ML_PHOTO_REACT = (ownerId, url, reaction) =>
  togglePhotoReaction(ownerId, url, reaction);
function bindPhotoReactionBar(rootEl, ownerId, url) {
  rootEl?.querySelectorAll("[data-photo-react]").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePhotoReaction(ownerId, url, b.dataset.photoReact);
    }));
}

/* Tap-a-person profile view: large photo, details, Chat / Like / Friend.
   Phone numbers are never shown here (displayName also hides phone-like
   names). Buttons use profile-* data attrs so renderPeople()'s document
   bindings never double-bind them. */
const LANG_CODES = ["en","my","th"];
function LANG_NAMES() { return { en: "ENGLISH", my: "မြန်မာ", th: "ထိုင်း" }; }
function openPersonProfile(personId) {
  const p = personById(personId);
  if (!p || p.id === state.me.id) return;
  if (isBlurredPerson(p)) { showLikeLimit(); return; }
  const gender = p.gender === "female" ? t("filterFemale")
    : p.gender === "male" ? t("filterMale") : "";
  const photos = Array.isArray(p.photos) ? p.photos.filter(Boolean) : [];
  const heroUrl = photos[0] || p.photo_url || "";
  const hero = heroUrl
    ? `<img class="pv-hero-img${isPresetAvatar(heroUrl) ? " preset" : ""}" src="${esc(heroUrl)}" alt="">`
    : `<span class="pv-hero-initial">${esc(initial(displayName(p)))}</span>`;
  const km = distanceKm(state.me, p);
  const info = [
    p.area ? ["📍", t("pvArea"), p.area] : null,
    km != null ? ["🧭", t("pvDistance"), `~${km < 1 ? km.toFixed(1) : Math.round(km)} km`] : null,
    p.looking_for && LOOKING_FOR()[p.looking_for]
      ? ["💗", t("pvLooking"), LOOKING_FOR()[p.looking_for]] : null,
    (Array.isArray(p.languages) && p.languages.length)
      ? ["🗣️", t("pvLanguages"), p.languages.map((c) => LANG_NAMES()[c] || c).join(" · ")] : null,
    p.factory ? ["💼", t("pvWork"), p.factory] : null
  ].filter(Boolean);
  const online = window.ML_ONLINE && window.ML_ONLINE(p);
  openModal("", `
  <div class="pv">
    <div class="pv-hero">
      ${hero}
      <div class="pv-hero-shade"></div>
      ${online ? `<span class="pv-online"><span class="pv-online-dot"></span>Online</span>` : ""}
      <div class="pv-hero-text">
        <h3 class="pv-name">${esc(displayName(p))}</h3>
        ${(p.age || gender) ? `<p class="pv-agegender">${esc([p.age || "", gender].filter(Boolean).join(" · "))}</p>` : ""}
        ${p.username ? `<p class="pv-username">@${esc(String(p.username).replace(/^@/, ""))}</p>` : ""}
      </div>
    </div>
    <div class="pv-body">
      ${heroUrl ? photoReactionBarHtml(p.id, heroUrl) : ""}
      ${info.length ? `<div class="pv-info">${info.map(([ico, label, value]) => `
        <div class="pv-info-card">
          <span class="pv-info-ico">${ico}</span>
          <span class="pv-info-text">
            <span class="pv-info-label">${esc(label)}</span>
            <span class="pv-info-value">${esc(value)}</span>
          </span>
        </div>`).join("")}</div>` : ""}
      ${p.bio ? `<div class="pv-bio"><span class="pv-section-label">✦ ${t("pvAbout")}</span><p>${esc(p.bio)}</p></div>` : ""}
      ${photos.length ? `
      <div class="pv-section-label pv-gallery-label">✦ ${t("pvPhotos")} · ${photos.length}</div>
      <div class="pv-gallery">${photos.map((u, i) => `
        <button type="button" class="pv-gallery-item" data-pv-photo="${i}">
          <img src="${esc(u)}" alt="" loading="lazy">${photoCountPill(p.id, u)}</button>`).join("")}</div>` : ""}
      <div class="pv-actions">
        <button class="pv-btn pv-btn-chat" data-profile-chat="${p.id}">
          <span class="pv-btn-ico">💬</span><span>Chat</span></button>
        ${likeButton(p, "data-profile-like")}
        ${friendButtons(p, "profile-friend")}
      </div>
      <div class="pv-safety">
        <button class="pv-safety-btn" data-profile-block="${p.id}">${t("block")}</button>
        <span class="pv-safety-sep">·</span>
        <button class="pv-safety-btn" data-profile-report="${p.id}">${t("report")}</button>
      </div>
    </div>
  </div>`);
  $("modalBackdrop").classList.add("pv-backdrop");
  state.profileViewId = p.id;
  const body = $("modalBody");
  const viewUrls = photos.length ? photos : (heroUrl ? [heroUrl] : []);
  bindPhotoReactionBar(body, p.id, heroUrl);
  body.querySelector(".pv-hero")?.addEventListener("click", () =>
    window.ML_PHOTO_VIEW && window.ML_PHOTO_VIEW(viewUrls, 0, { ownerId: p.id }));
  body.querySelectorAll("[data-pv-photo]").forEach((el) =>
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      window.ML_PHOTO_VIEW &&
        window.ML_PHOTO_VIEW(photos, Number(el.dataset.pvPhoto), { ownerId: p.id });
    }));
  body.querySelector("[data-profile-chat]").addEventListener("click", () => {
    closeModal(); startDirectChat(p.id);
  });
  body.querySelector("[data-profile-like]")?.addEventListener("click",
    () => likeAction(p.id));
  body.querySelector("[data-profile-friend-add]")?.addEventListener("click",
    () => friendAction("add", p.id));
  body.querySelector("[data-profile-friend-accept]")?.addEventListener("click",
    () => friendAction("accept", p.id));
  body.querySelector("[data-profile-friend-remove]")?.addEventListener("click",
    () => friendAction("remove", p.id));
  body.querySelector("[data-profile-block]").addEventListener("click",
    () => blockAction(p.id));
  body.querySelector("[data-profile-report]").addEventListener("click",
    () => reportAction(p.id));
}
/* Re-render the open profile view after Like/Friend changes its buttons. */
function refreshProfileView() {
  if (state.profileViewId) openPersonProfile(state.profileViewId);
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-view-photo]");
  if (b && window.ML_PHOTO_VIEW) window.ML_PHOTO_VIEW([b.dataset.viewPhoto], 0);
});
$("modalClose").addEventListener("click", closeModal);
$("modalBackdrop").addEventListener("click", (e) => {
  if (e.target === $("modalBackdrop")) closeModal();
});

function openGroupForm() {
  openModal(t("groupFormTitle"), `
    <label>${t("groupNameLabel")}
      <input type="text" id="groupTitle" placeholder="${esc(t("groupNamePh"))}">
    </label>
    <p class="meta">${t("groupPick")}</p>
    <div class="pick-list">
      ${state.people.map((p) => `
        <label class="pick"><input type="checkbox" value="${p.id}">
          <span>${esc(displayName(p))}${p.factory ? " · " + esc(p.factory) : ""}</span>
        </label>`).join("") || `<p class="meta">${t("groupNoPeople")}</p>`}
    </div>
    <button id="groupCreate" class="btn btn-primary btn-big">${t("groupCreate")}</button>
    <p id="groupError" class="error"></p>`);
  $("groupCreate").addEventListener("click", async () => {
    const title = $("groupTitle").value.trim();
    const memberIds = [...document.querySelectorAll(".pick input:checked")].map((el) => el.value);
    if (!title) { $("groupError").textContent = t("groupNameRequired"); return; }
    if (!memberIds.length) { $("groupError").textContent = t("groupPickRequired"); return; }
    if (state.demo) {
      const c = { id: "c" + Date.now(), is_group: true, title,
                  memberIds: [state.me.id, ...memberIds] };
      state.conversations.unshift(c); state.messages[c.id] = [];
      refreshLastMessages(); closeModal(); render(); openChat(c.id); return;
    }
    const { data: conv, error } = await sb.from("conversations")
      .insert({ is_group: true, title, created_by: state.me.id }).select().single();
    if (error) { $("groupError").textContent = error.message; return; }
    const { error: mErr } = await sb.from("conversation_members").insert(
      [state.me.id, ...memberIds].map((uid) => ({ conversation_id: conv.id, user_id: uid })));
    if (mErr) { $("groupError").textContent = mErr.message; return; }
    await loadAll(); closeModal(); render(); openChat(conv.id);
  });
}

/* ---------------- Auth ---------------- */
let authMode = "signup"; // quick entry first: phone + name/age only
let authTab = "phone";  // phone | email
function setAuthTab(tab) {
  authTab = tab;
  document.querySelectorAll("#authTabs .chip").forEach((el) =>
    el.classList.toggle("active", el.dataset.authTab === tab));
  $("phoneField").classList.toggle("hidden", tab !== "phone");
  $("emailField").classList.toggle("hidden", tab !== "email");
  $("authError").textContent = "";
}
document.querySelectorAll("#authTabs .chip").forEach((el) =>
  el.addEventListener("click", () => setAuthTab(el.dataset.authTab)));

/* Phone login without SMS: the number maps to a synthetic email for
   Supabase Auth. The number is NOT verified yet — SMS OTP is a later,
   paid step. Thai numbers: strip spaces/dashes; +66… and 0… both map
   to the same digits (66… / 0… normalised to 0…). */
function normalizePhone(raw) {
  let d = String(raw || "").replace(/[^0-9+]/g, "");
  if (d.startsWith("+66")) d = "0" + d.slice(3);
  else if (d.startsWith("66") && d.length >= 11) d = "0" + d.slice(2);
  d = d.replace(/\D/g, "");
  return d;
}
const phoneToEmail = (digits) => digits + "@phone.myline.app";
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  $("authTitle").textContent = signup ? t("signupTitle") : t("login");
  $("authBtn").textContent = signup ? t("signup") : t("login");
  $("nameField").classList.toggle("hidden", !signup);
  $("ageField").classList.toggle("hidden", !signup);
  $("authToggle").textContent = signup ? t("toLogin") : t("toSignup");
  const qh = $("authQuickHint");
  if (qh) qh.textContent = signup ? t("quickEntry") : t("quickLogin");
  $("authError").textContent = "";
}
$("authToggle").addEventListener("click", () =>
  setAuthMode(authMode === "login" ? "signup" : "login"));
$("showPassword").addEventListener("change", (e) => {
  $("authPassword").type = e.target.checked ? "text" : "password";
});

$("googleBtn").addEventListener("click", async () => {
  if (state.demo) { toast(t("googleDemo")); return; }
  const { error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: window.location.origin + window.location.pathname }
  });
  if (error) $("authError").textContent =
    t("googleError", { error: error.message });
});

$("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const phoneDigits = normalizePhone($("authPhone").value);
  const email = authTab === "phone"
    ? phoneToEmail(phoneDigits) : $("authEmail").value.trim();
  const password = $("authPassword").value;
  if (authTab === "phone" && phoneDigits.length < 9) {
    $("authError").textContent = t("phoneInvalid"); return;
  }
  if (authTab === "email" && !email.includes("@")) {
    $("authError").textContent = t("emailInvalid"); return;
  }
  const btn = $("authBtn");
  $("authError").textContent = "";
  btn.disabled = true; btn.textContent = t("wait");
  try {
    if (authMode === "signup") {
      const signupName = $("authName").value.trim();
      const age = parseInt($("authAge").value, 10);
      if (!signupName) throw new Error(t("nameRequired"));
      if (looksLikePhone(signupName)) throw new Error(t("nameNotPhone"));
      if (!age || age < 18 || age > 100)
        throw new Error(t("ageGate"));
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { display_name: signupName,
          phone: authTab === "phone" ? phoneDigits : "", age } }
      });
      if (error) throw error;
      if (!data.session) {
        $("authError").textContent = authTab === "email"
          ? t("confirmEmail")
          : t("confirmPhone");
        setAuthMode("login"); return;
      }
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
    await enterApp();
  } catch (err) {
    $("authError").textContent =
      t("authFailed", { error: err.message || err });
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === "signup" ? t("signup") : t("login");
  }
});

$("logoutBtn").addEventListener("click", async () => {
  if (state.me?.id) state.prevAccountId = state.me.id;
  if (!state.demo) await sb.auth.signOut();
  closeChat(); closeModal(); stopPolling();
  state.messages = {}; state.conversations = []; state.people = [];
  state.knownMatches = null; state.profileViewId = null;
  $("completeProfileBackdrop").classList.add("hidden");
  $("locPromptBackdrop").classList.add("hidden");
  if (state.realtimeChannel) { sb.removeChannel(state.realtimeChannel); state.realtimeChannel = null; }
  $("appView").classList.add("hidden");
  $("authView").classList.remove("hidden");
});


/* ---------------- Profile gallery (up to 10 photos) ---------------- */
const myPhotos = () => Array.isArray(state.me?.photos) ? state.me.photos : [];
async function saveMyPhotos(photos) {
  if (!state.demo) {
    const { error } = await sb.from("profiles")
      .update({ photos }).eq("id", state.me.id);
    if (error) { toast(error.message); return false; }
  }
  state.me.photos = photos;
  renderGallery();
  return true;
}
/* Clean gallery tiles: no big ★/✕ overlays. Set-main / delete live in a
   small ⋯ menu (also long-press the photo). Reaction counts show as a
   small pill only when someone has reacted. */
function openGalleryMenu(index) {
  const url = myPhotos()[index]; if (!url) return;
  document.getElementById("galleryMenu")?.remove();
  const el = document.createElement("div");
  el.id = "galleryMenu"; el.className = "gallery-menu-backdrop";
  el.innerHTML = `<div class="gallery-menu" role="menu">
      <img class="gallery-menu-img" src="${esc(url)}" alt="">
      ${photoReactionBarHtml(state.me.id, url)}
      <button type="button" data-gm="main">★ ${esc(t("gallerySetMain"))}</button>
      <button type="button" data-gm="delete" class="danger">🗑 ${esc(t("galleryDelete"))}</button>
      <button type="button" data-gm="cancel">${esc(t("cancel"))}</button>
    </div>`;
  document.body.appendChild(el);
  const close = () => el.remove();
  el.addEventListener("click", (e) => { if (e.target === el) close(); });
  el.querySelector('[data-gm="cancel"]').addEventListener("click", close);
  el.querySelector('[data-gm="delete"]').addEventListener("click", async () => {
    close();
    await saveMyPhotos(myPhotos().filter((_, i) => i !== index));
    toast(t("deleted"));
  });
  el.querySelector('[data-gm="main"]').addEventListener("click", async () => {
    close();
    if (!state.demo) {
      const { error } = await sb.from("profiles")
        .update({ photo_url: url }).eq("id", state.me.id);
      if (error) { toast(error.message); return; }
    }
    state.me.photo_url = url;
    updateProfilePhotoPreview(url); renderGallery(); renderChats(); renderPeople();
    toast(t("photoUploaded"));
  });
}
function renderGallery() {
  const grid = $("galleryGrid"); if (!grid || !state.me) return;
  const photos = myPhotos();
  grid.innerHTML = photos.map((u, i) => `
    <span class="gallery-item${state.me.photo_url === u ? " is-main" : ""}" data-gallery-item="${i}">
      <img src="${esc(u)}" alt="" data-gallery-view="${i}" loading="lazy" draggable="false">
      ${photoCountPill(state.me.id, u)}
      <button type="button" class="gallery-menu-btn" data-gallery-menu="${i}"
        aria-label="${esc(t("galleryMenu"))}">⋯</button>
    </span>`).join("") +
    (photos.length < 10
      ? `<label class="gallery-add" for="galleryFile">${esc(t("galleryAdd"))}</label>`
      : "");
  grid.querySelectorAll("[data-gallery-menu]").forEach((el) =>
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      openGalleryMenu(Number(el.dataset.galleryMenu));
    }));
  grid.querySelectorAll("[data-gallery-item]").forEach((item) => {
    const i = Number(item.dataset.galleryItem);
    let timer = null, longPressed = false;
    item.addEventListener("pointerdown", () => {
      longPressed = false;
      timer = setTimeout(() => { longPressed = true; openGalleryMenu(i); }, 500);
    });
    const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
    item.addEventListener("pointerup", cancel);
    item.addEventListener("pointerleave", cancel);
    item.addEventListener("pointercancel", cancel);
    item.addEventListener("contextmenu", (e) => e.preventDefault());
    item.addEventListener("click", (e) => {
      if (longPressed) { longPressed = false; e.preventDefault(); return; }
      if (e.target.closest("[data-gallery-menu]")) return;
      window.ML_PHOTO_VIEW &&
        window.ML_PHOTO_VIEW(myPhotos(), i, { ownerId: state.me.id });
    });
  });
}
async function handleGalleryFiles(files) {
  const room = 10 - myPhotos().length;
  if (room <= 0) { toast(t("galleryFull")); return; }
  const chosen = [...files].slice(0, room);
  const urls = [];
  for (let file of chosen) {
    if (!file.type.startsWith("image/")) continue;
    if (window.ML_PHOTO_EDIT) {
      file = await window.ML_PHOTO_EDIT(file, { aspect: 0.8 });
      if (!file) continue;
    }
    if (file.size > 5 * 1024 * 1024) { toast(t("photoTooLarge")); continue; }
    if (state.demo) {
      urls.push(await new Promise((res) => {
        const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file);
      }));
    } else {
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
      const path = state.me.id + "/gallery-" + Date.now() + "-" +
        Math.random().toString(36).slice(2, 8) + "." + ext;
      const up = await sb.storage.from("avatars").upload(path, file);
      if (up.error) { toast(up.error.message); continue; }
      urls.push(sb.storage.from("avatars").getPublicUrl(path).data.publicUrl);
    }
  }
  if (urls.length) await saveMyPhotos([...myPhotos(), ...urls].slice(0, 10));
}


/* ---------------- Voice / video calls (WebRTC, 1-to-1) ----------------
   Signaling over a Supabase Realtime broadcast channel; media is
   peer-to-peer with public STUN. No TURN server yet, so calls may fail
   on some strict NAT/mobile networks. */
const callState = { pc: null, stream: null, peerId: null, video: false,
                    channel: null, pendingOffer: null, iceQueue: [] };
function callSignal(type, payload) {
  callState.channel?.send({ type: "broadcast", event: "call",
    payload: { type, from: state.me.id, to: callState.peerId, ...payload } });
}
function showCallUi(person, status, incoming = false) {
  $("callOverlay").classList.remove("hidden");
  $("callAvatar").innerHTML = avatarHtml(person, "call-avatar-img");
  $("callName").textContent = displayName(person);
  $("callStatus").textContent = status;
  $("callAccept").classList.toggle("hidden", !incoming);
  $("callMute").classList.toggle("hidden", incoming);
  $("remoteVideo").classList.toggle("hidden", !callState.video);
  $("localVideo").classList.toggle("hidden", !callState.video);
}
function endCall(notify = true) {
  if (notify && callState.peerId) callSignal("hangup", {});
  callState.pc?.close(); callState.pc = null;
  callState.stream?.getTracks().forEach((tr) => tr.stop());
  callState.stream = null; callState.peerId = null;
  callState.pendingOffer = null; callState.iceQueue = [];
  $("remoteVideo").srcObject = null; $("localVideo").srcObject = null;
  $("callOverlay").classList.add("hidden");
}
async function makePeer() {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  callState.pc = pc;
  pc.onicecandidate = (e) => {
    if (e.candidate) callSignal("ice", { candidate: e.candidate.toJSON() });
  };
  pc.ontrack = (e) => { $("remoteVideo").srcObject = e.streams[0]; };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected")
      $("callStatus").textContent = t("callConnected");
    if (["failed", "disconnected", "closed"].includes(pc.connectionState)
        && callState.pc === pc) { toast(t("callEnded")); endCall(false); }
  };
  callState.stream = await navigator.mediaDevices.getUserMedia({
    audio: true, video: callState.video });
  callState.stream.getTracks().forEach((tr) => pc.addTrack(tr, callState.stream));
  if (callState.video) $("localVideo").srcObject = callState.stream;
  return pc;
}
async function startCall(video) {
  const c = convById(state.openChatId); if (!c) return;
  if (c.is_group) { toast(t("callGroupOnly")); return; }
  if (state.demo) { toast(t("callDemo")); return; }
  const otherId = c.memberIds.find((id) => id !== state.me.id);
  callState.peerId = otherId; callState.video = video;
  showCallUi(personById(otherId),
    (video ? t("callVideo") : t("callVoice")) + " · " + t("calling"));
  try {
    const pc = await makePeer();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    callSignal("offer", { sdp: pc.localDescription.toJSON(), video });
  } catch (e) { toast(t("callFailed")); endCall(false); }
}
async function acceptCall() {
  const offer = callState.pendingOffer; if (!offer) return;
  callState.pendingOffer = null;
  $("callAccept").classList.add("hidden");
  $("callMute").classList.remove("hidden");
  try {
    const pc = await makePeer();
    await pc.setRemoteDescription(offer.sdp);
    for (const cand of callState.iceQueue)
      await pc.addIceCandidate(cand).catch(() => {});
    callState.iceQueue = [];
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    callSignal("answer", { sdp: pc.localDescription.toJSON() });
  } catch (e) { toast(t("callFailed")); endCall(); }
}
function subscribeCalls() {
  if (state.demo || callState.channel) return;
  callState.channel = sb.channel("myline-calls")
    .on("broadcast", { event: "call" }, async ({ payload }) => {
      if (!payload || payload.to !== state.me.id) return;
      if (payload.type === "offer") {
        if (callState.pc) { // busy
          const keep = callState.peerId;
          callState.peerId = payload.from; callSignal("hangup", {});
          callState.peerId = keep; return;
        }
        callState.peerId = payload.from;
        callState.video = !!payload.video;
        callState.pendingOffer = payload;
        showCallUi(personById(payload.from),
          (callState.video ? t("callVideo") : t("callVoice")) +
          " · " + t("callIncoming"), true);
      } else if (payload.type === "answer" && callState.pc) {
        await callState.pc.setRemoteDescription(payload.sdp).catch(() => {});
        for (const cand of callState.iceQueue)
          await callState.pc.addIceCandidate(cand).catch(() => {});
        callState.iceQueue = [];
      } else if (payload.type === "ice") {
        if (callState.pc?.remoteDescription)
          await callState.pc.addIceCandidate(payload.candidate).catch(() => {});
        else callState.iceQueue.push(payload.candidate);
      } else if (payload.type === "hangup") {
        toast(t("callEnded")); endCall(false);
      }
    })
    .subscribe();
}

/* ---------------- Wiring ---------------- */
document.querySelectorAll(".tabbar .tab").forEach((el) =>
  el.addEventListener("click", () => { state.tab = el.dataset.tab; render(); }));
$("peopleSearch").addEventListener("input", renderPeople);
$("chatSearch").addEventListener("input", (e) => {
  state.chatSearch = e.target.value; renderChats();
});
document.querySelectorAll("#peopleFilter .chip").forEach((el) =>
  el.addEventListener("click", () => {
    state.peopleFilter = el.dataset.filter;
    state.peopleMode = "list"; renderPeople();
  }));
document.querySelectorAll("[data-people-mode]").forEach((el) =>
  el.addEventListener("click", () => {
    state.peopleMode = el.dataset.peopleMode; renderPeople();
  }));
$("newJobBtn").addEventListener("click", openJobForm);
$("newGroupBtn").addEventListener("click", openGroupForm);
/* Profile panels open as a bottom-sheet overlay in place (no page scroll) */
function closeProfileSheet() {
  document.querySelectorAll(".profile-panel").forEach((x) => {
    x.classList.add("hidden"); x.classList.remove("sheet-open");
    const home = $("profileForm");
    if (home && x.parentElement !== home) home.appendChild(x);
  });
  $("profileSheetBackdrop")?.classList.add("hidden");
  document.body.classList.remove("sheet-locked");
}
function openProfileSheet(name) {
  closeProfileSheet();
  const panel = $("panel-" + name); if (!panel) return;
  if (!panel.querySelector(".sheet-close")) {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "sheet-close"; btn.textContent = "✕";
    btn.setAttribute("aria-label", t("modalClose"));
    btn.addEventListener("click", closeProfileSheet);
    panel.prepend(btn);
  }
  panel.querySelectorAll("input,select,textarea,button[type=submit]")
    .forEach((c) => c.setAttribute("form", "profileForm"));
  document.body.appendChild(panel);
  panel.classList.remove("hidden"); panel.classList.add("sheet-open");
  panel.scrollTop = 0;
  $("profileSheetBackdrop")?.classList.remove("hidden");
  document.body.classList.add("sheet-locked");
  if (name === "photos") renderGallery();
}
document.querySelectorAll("[data-profile-panel]").forEach((el) =>
  el.addEventListener("click", () => openProfileSheet(el.dataset.profilePanel)));
$("profileSheetBackdrop")?.addEventListener("click", closeProfileSheet);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeProfileSheet();
});
$("profileHeroPhotoBtn")?.addEventListener("click", () => {
  const urls = [...new Set([state.me?.photo_url, ...(state.me?.photos || [])].filter(Boolean))];
  if (urls.length && window.ML_PHOTO_VIEW)
    window.ML_PHOTO_VIEW(urls, 0, { ownerId: state.me.id });
});
$("galleryFile").addEventListener("change", (e) => {
  handleGalleryFiles(e.target.files); e.target.value = "";
});
$("chatBack").addEventListener("click", closeChat);
$("chatMenuBtn").addEventListener("click", openChatMenu);
$("voiceCallBtn").addEventListener("click", () => startCall(false));
$("videoCallBtn").addEventListener("click", () => startCall(true));
$("callAccept").addEventListener("click", acceptCall);
$("callHangup").addEventListener("click", () => endCall(true));
$("callMute").addEventListener("click", () => {
  callState.stream?.getAudioTracks().forEach((tr) => { tr.enabled = !tr.enabled; });
});
$("attachFile").addEventListener("change", (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (f) sendAttachment(f);
});
$("chatPersonBtn").addEventListener("click", (e) => {
  const id = e.currentTarget.dataset.profileView;
  if (id) openPersonProfile(id);
});
$("sendForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("messageInput");
  const body = input.value; input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  /* Keep the keyboard open after sending, like Viber/Messenger. */
  try { input.focus({ preventScroll: true }); } catch (err) {}
  sendMessage(body);
});
/* Cheap timestamp only — used to defer polling while typing. */
$("messageInput").addEventListener("input", () => {
  state.lastTypedAt = Date.now();
}, { passive: true });
$("profilePhotoFile").addEventListener("change", (e) => {
  handlePhotoFile(e.target.files[0]);
  e.target.value = ""; // allow picking the same file again
});
$("profilePhoto").addEventListener("input", (e) =>
  updateProfilePhotoPreview(e.target.value.trim()));
function updateBioCount() {
  const el = $("bioCount"); if (!el) return;
  const n = $("profileBio").value.length;
  el.textContent = n + " / 300";
  el.classList.toggle("near-limit", n >= 270);
}
$("profileBio").addEventListener("input", updateBioCount);
let selectedLangs = null;
function renderLangChips() {
  const box = $("profileLanguages"); if (!box) return;
  if (selectedLangs === null)
    selectedLangs = new Set(Array.isArray(state.me?.languages) ? state.me.languages : []);
  box.innerHTML = LANG_CODES.map((c) =>
    `<button type="button" class="lang-chip${selectedLangs.has(c) ? " on" : ""}"
       data-lang-chip="${c}" aria-pressed="${selectedLangs.has(c)}">${esc(LANG_NAMES()[c])}</button>`).join("");
  box.querySelectorAll("[data-lang-chip]").forEach((b) =>
    b.addEventListener("click", () => {
      const c = b.dataset.langChip;
      selectedLangs.has(c) ? selectedLangs.delete(c) : selectedLangs.add(c);
      renderLangChips();
    }));
}
$("profileForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const patch = {
    display_name: $("profileName").value.trim(),
    factory: $("profileFactory").value.trim(),
    phone: $("profilePhone").value.trim(),
    area: $("profileArea").value.trim(),
    share_location: $("profileShareLocation").checked,
    gender: $("profileGender").value,
    age: $("profileAge").value ? parseInt($("profileAge").value, 10) : null,
    looking_for: $("profileLookingFor").value,
    bio: $("profileBio").value.trim(),
    languages: selectedLangs ? [...selectedLangs] : (state.me.languages || []),
    photo_url: $("profilePhoto").value.trim()
  };
  if ($("profileUsername")) {
    const un = $("profileUsername").value.trim().toLowerCase().replace(/^@/, "");
    if (un && !/^[a-z0-9_]{3,20}$/.test(un)) { $("profileMsg").textContent = t("usernameInvalid"); return; }
    if (un && state.people.some((p) => p.username === un)) { $("profileMsg").textContent = t("usernameTaken"); return; }
    patch.username = un || null;
  }
  if ($("privacyHideLastSeen")) {
    patch.hide_last_seen = $("privacyHideLastSeen").checked;
    patch.hide_online = $("privacyHideOnline").checked;
    patch.read_receipts_off = $("privacyDisableSeen").checked;
    patch.notif_sound = $("privacyNotifSound").checked;
  }
  if (patch.age != null && (patch.age < 18 || patch.age > 100)) {
    $("profileMsg").textContent = t("ageGateProfile"); return;
  }
  if (!patch.display_name) { $("profileMsg").textContent = t("nameRequired"); return; }
  if (looksLikePhone(patch.display_name)) {
    $("profileMsg").textContent = t("nameNotPhone"); return;
  }
  if (!patch.photo_url && state.me.photo_url)
    patch.photo_url = state.me.photo_url;
  if (patch.share_location) {
    // Store rounded coordinates only (~2 decimals ≈ 1 km) for privacy.
    const coords = await new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: Math.round(pos.coords.latitude * 100) / 100,
                           lng: Math.round(pos.coords.longitude * 100) / 100 }),
        () => resolve(null), { timeout: 8000 });
    });
    if (coords) { patch.lat = coords.lat; patch.lng = coords.lng; }
    else if (state.demo && state.me.lat != null) {
      patch.lat = state.me.lat; patch.lng = state.me.lng;
    } else {
      $("profileMsg").textContent = t("locDenied");
      return;
    }
  } else { patch.lat = null; patch.lng = null; }
  if (state.demo) {
    Object.assign(state.me, patch);
    $("profileMsg").textContent = t("saved") + " (Demo)"; render(); return;
  }
  const { error } = await sb.from("profiles").update(patch).eq("id", state.me.id);
  if (error) { $("profileMsg").textContent = error.message; return; }
  Object.assign(state.me, patch);
  $("profileMsg").textContent = t("saved"); render();
});

/* ---------------- Complete your profile (required name) ----------------
   Self-service for Play Store users: after login/signup, an account with
   no usable name (empty / phone-like / email) must add one here before
   using the app. The modal has no close button and backdrop taps do
   nothing; only saving a valid name dismisses it. Photo is optional and
   reuses the profile upload (which saves photo_url immediately). */
function maybeShowCompleteProfile() {
  if (!state.me || hasValidName(state.me)) return;
  $("completeName").value = "";
  $("completeProfileError").textContent = "";
  $("completePhotoMsg").textContent = "";
  updatePhotoPreview(state.me.photo_url || "",
    "completePhotoPreview", "completePhotoInitial");
  renderAvatarPickers();
  $("completeProfileBackdrop").classList.remove("hidden");
  setTimeout(() => $("completeName").focus(), 60);
}
$("completePhotoFile").addEventListener("change", (e) => {
  handlePhotoFile(e.target.files[0], "completePhotoMsg");
  e.target.value = ""; // allow picking the same file again
});
$("completeProfileForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("completeName").value.trim();
  const err = $("completeProfileError");
  if (!name) { err.textContent = t("nameRequired"); $("completeName").focus(); return; }
  if (looksLikePhone(name) || name.includes("@")) {
    err.textContent = t("nameNotPhone"); $("completeName").focus(); return;
  }
  const btn = $("completeProfileSave");
  btn.disabled = true;
  try {
    if (!state.demo) {
      const { error } = await sb.from("profiles")
        .update({ display_name: name }).eq("id", state.me.id);
      if (error) throw error;
    }
    state.me.display_name = name;
    $("completeProfileBackdrop").classList.add("hidden");
    render();
    maybeShowLocationPrompt();
    toast(t("saved") + (state.demo ? " (Demo)" : ""));
  } catch (ex) {
    err.textContent = ex.message || String(ex);
  } finally {
    btn.disabled = false;
  }
});

/* Location prompt: ask every user once on entering; Later snoozes 7 days.
   Profile toggle remains the permanent control. */
const LOC_SNOOZE_KEY = "myline-loc-prompt-until";
function maybeShowLocationPrompt() {
  if (!state.me || state.me.share_location) return;
  if (!$("completeProfileBackdrop").classList.contains("hidden")) return;
  try {
    if (Number(localStorage.getItem(LOC_SNOOZE_KEY) || 0) > Date.now()) return;
  } catch (e) { /* ignore */ }
  $("locPromptBackdrop").classList.remove("hidden");
}
function snoozeLocationPrompt() {
  try {
    localStorage.setItem(LOC_SNOOZE_KEY, String(Date.now() + 7 * 24 * 3600 * 1000));
  } catch (e) { /* ignore */ }
  $("locPromptBackdrop").classList.add("hidden");
}
$("locLaterBtn").addEventListener("click", snoozeLocationPrompt);
$("locPromptBackdrop").addEventListener("click", (e) => {
  if (e.target === $("locPromptBackdrop")) snoozeLocationPrompt();
});
$("locAllowBtn").addEventListener("click", async () => {
  const btn = $("locAllowBtn");
  btn.disabled = true; btn.textContent = t("wait");
  const coords = await new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: Math.round(pos.coords.latitude * 100) / 100,
                         lng: Math.round(pos.coords.longitude * 100) / 100 }),
      () => resolve(null), { timeout: 10000 });
  });
  btn.disabled = false; btn.textContent = t("locAllow");
  if (!coords) { toast(t("locDenied")); snoozeLocationPrompt(); return; }
  const patch = { share_location: true, lat: coords.lat, lng: coords.lng };
  if (!state.demo) {
    const { error } = await sb.from("profiles").update(patch).eq("id", state.me.id);
    if (error) { toast(error.message); return; }
  }
  Object.assign(state.me, patch);
  $("locPromptBackdrop").classList.add("hidden");
  render(); toast(t("locOn") + (state.demo ? " (Demo)" : ""));
});

async function enterApp() {
  $("authView").classList.add("hidden");
  $("loading").classList.remove("hidden");
  try {
    await loadAll();
  } finally {
    $("loading").classList.add("hidden");
  }
  $("appView").classList.remove("hidden");
  if (!state.demo) loadLastRead();
  subscribeRealtime();
  subscribeCalls();
  startPolling();
  state.knownMatches = new Set(
    state.people.filter((p) => isMatch(p.id)).map((p) => p.id));
  render();
  maybeShowCompleteProfile();
  maybeShowLocationPrompt();
}

async function init() {
  if (state.demo) { await enterApp(); return; }
  /* Account switch (another tab, or sign-out) must not leave the
     previous account's chat open: clear per-account UI state at once;
     loadAll's guard + polling/enterApp reload under the new account. */
  sb.auth.onAuthStateChange((event, session) => {
    const newId = session?.user?.id || null;
    if (event !== "SIGNED_OUT" &&
        !(state.me && newId && newId !== state.me.id)) return;
    if (state.me?.id && newId !== state.me.id)
      state.prevAccountId = state.me.id;
    state.openChatId = null; state.openChatOtherId = null;
    state.messages = {}; state.conversations = [];
    state.knownMatches = null; state.profileViewId = null;
    document.body.classList.remove("chat-open", "kb-open");
  $("chatView")?.classList.add("hidden");
    if (newId && !$("appView").classList.contains("hidden"))
      setTimeout(() => refreshFromServer(), 0);
  });
  const { data: { session } } = await sb.auth.getSession();
  if (session) await enterApp();
  else $("authView").classList.remove("hidden");
}

/* Themes: pink/blue/green/dark + movie styles superhero/kpop/hollywood/bollywood/wuxia */
const THEMES = ["pink", "blue", "green", "dark", "superhero", "kpop", "hollywood", "bollywood", "wuxia", "spring", "summer", "autumn", "winter", "forest", "ocean", "mountain", "theater", "galaxy", "bigcity", "skyscraper"];
try { const _st = localStorage.getItem("myline-theme");
  if (_st === "green" || _st === "forest") localStorage.setItem("myline-theme", "pink"); } catch (e) { /* ignore */ }
let currentTheme = document.documentElement.dataset.theme;
if (currentTheme === "green" || currentTheme === "forest") currentTheme = "pink";
if (!THEMES.includes(currentTheme)) currentTheme = "pink";
function setTheme(theme) {
  if (!THEMES.includes(theme)) return;
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("myline-theme", theme); } catch (e) { /* ignore */ }
  document.querySelectorAll("[data-theme-pick]").forEach((el) => {
    el.classList.toggle("active", el.dataset.themePick === theme);
    el.setAttribute("aria-pressed", el.dataset.themePick === theme ? "true" : "false");
  });
  const dot = $("themeCycleDot");
  if (dot) dot.className = "theme-dot dot-" + theme;
}
document.querySelectorAll("[data-theme-pick]").forEach((el) =>
  el.addEventListener("click", () => setTheme(el.dataset.themePick)));
$("themeCycleBtn")?.addEventListener("click", () =>
  setTheme(THEMES[(THEMES.indexOf(currentTheme) + 1) % THEMES.length]));
setTheme(currentTheme);

/* Customize: own accent colour + light/dark base, on top of chosen theme */
const ACCENT_PRESETS = ["#e11d48", "#dc2626", "#ea580c", "#d97706", "#db2777", "#9333ea", "#0284c7", "#7c3aed", "#2563eb", "#111827"];
let customAccent = "";
let customBase = "theme";
try {
  customAccent = localStorage.getItem("myline-accent") || "";
  customBase = localStorage.getItem("myline-base") || "theme";
} catch (e) { /* ignore */ }
function isGreenHue(hex) {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex || "")) return false;
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d || d / Math.max(mx, 0.0001) < 0.12) return false;
  let hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue *= 60; if (hue < 0) hue += 360;
  return hue >= 60 && hue <= 185;
}
if (!/^#[0-9a-fA-F]{6}$/.test(customAccent) || isGreenHue(customAccent)) {
  customAccent = "";
  try { localStorage.removeItem("myline-accent"); } catch (e) { /* ignore */ }
}
if (!["theme", "light", "dark"].includes(customBase)) customBase = "theme";
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));
  return "#" + [f(n >> 16), f((n >> 8) & 255), f(n & 255)].map((v) => v.toString(16).padStart(2, "0")).join("");
}
function applyCustomize() {
  if (isGreenHue(customAccent)) customAccent = "";
  const root = document.documentElement;
  if (customBase === "theme") delete root.dataset.base; else root.dataset.base = customBase;
  const vars = ["--primary-a", "--primary-b", "--accent-a", "--accent-b", "--blue", "--unread", "--ring"];
  if (customAccent) {
    root.style.setProperty("--primary-a", customAccent);
    root.style.setProperty("--primary-b", shade(customAccent, -0.28));
    root.style.setProperty("--accent-a", customAccent);
    root.style.setProperty("--accent-b", shade(customAccent, 0.22));
    root.style.setProperty("--blue", customAccent);
    root.style.setProperty("--unread", customAccent);
    root.style.setProperty("--ring", customAccent);
  } else vars.forEach((v) => root.style.removeProperty(v));
  document.querySelectorAll("[data-base-pick]").forEach((el) => {
    el.classList.toggle("active", el.dataset.basePick === customBase);
    el.setAttribute("aria-pressed", el.dataset.basePick === customBase ? "true" : "false");
  });
  document.querySelectorAll("[data-accent-pick]").forEach((el) =>
    el.classList.toggle("active", el.dataset.accentPick.toLowerCase() === customAccent.toLowerCase()));
  const input = $("accentColorInput");
  if (input && customAccent) input.value = customAccent;
  try {
    if (customAccent) localStorage.setItem("myline-accent", customAccent);
    else localStorage.removeItem("myline-accent");
    if (customBase === "theme") localStorage.removeItem("myline-base");
    else localStorage.setItem("myline-base", customBase);
  } catch (e) { /* ignore */ }
}
(function buildAccentRow() {
  const row = $("accentRow");
  if (!row) return;
  ACCENT_PRESETS.forEach((c) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "accent-swatch"; b.dataset.accentPick = c;
    b.style.background = c; b.setAttribute("aria-label", c);
    b.addEventListener("click", () => { customAccent = c; applyCustomize(); });
    row.appendChild(b);
  });
  const input = document.createElement("input");
  input.type = "color"; input.id = "accentColorInput"; input.className = "accent-color-input";
  input.value = customAccent || "#e11d48"; input.setAttribute("aria-label", "Custom colour");
  input.addEventListener("input", () => { customAccent = input.value; applyCustomize(); });
  row.appendChild(input);
})();
document.querySelectorAll("[data-base-pick]").forEach((el) =>
  el.addEventListener("click", () => { customBase = el.dataset.basePick; applyCustomize(); }));
$("accentReset")?.addEventListener("click", () => { customAccent = ""; applyCustomize(); });
applyCustomize();

/* Language switching: re-render current view, keep open chat/state. */
function applyLanguage() {
  window.I18N.applyStatic();
  setAuthMode(authMode);
  if (state.me && !$("appView").classList.contains("hidden")) {
    render();
    renderAvatarPickers();
    if (state.openChatId) renderMessages();
    refreshProfileView();
  }
}
document.querySelectorAll("[data-lang]").forEach((el) =>
  el.addEventListener("click", () => {
    window.I18N.setLang(el.dataset.lang);
    applyLanguage();
  }));
window.I18N.applyStatic();
setAuthMode(authMode);

if (new URLSearchParams(location.search).has("nosplash")) $("splash")?.remove();
$("splashEnter")?.addEventListener("click", () => {
  const sp = $("splash");
  sp.classList.add("splash-hide");
  setTimeout(() => sp.remove(), 550);
});

init().catch((err) => {
  $("loading").classList.add("hidden");
  $("authView").classList.remove("hidden");
  $("authError").textContent = t("openFailed", { error: err.message || err });
});
