"use strict";
/* MyLine features upgrade: emoji/stickers/voice/reply/forward/edit/typing,
   location/contact sharing, online/last-seen, username/QR, privacy,
   stories, channels, AI helper, call history, admin panel.
   Loaded after app.js; wraps its render/action functions. */
(function () {
  const F = {
    replyTo: null, stories: [], channels: [], channelPosts: [],
    channelFollowers: [], calls: [], reports: [], typingChannel: null,
    typingUsers: {}, recorder: null, recordChunks: [], recordStart: 0,
    callLogId: null, callStartedAt: 0, callAnswered: false, callTimer: null,
    seenMsgIds: null, translations: {}, searchQuery: ""
  };
  state.stories = F.stories;

  const isOnline = (p) => !!p && !p.hide_online && p.last_seen_at &&
    (Date.now() - new Date(p.last_seen_at).getTime() < 150000);
  window.ML_ONLINE = isOnline;
  const lastSeenText = (p) => {
    if (!p || p.hide_last_seen || p.hide_online) return "";
    if (isOnline(p)) return t("online");
    if (!p.last_seen_at) return "";
    return t("lastSeenAt", { time: fmtTime(p.last_seen_at) });
  };

  /* Extra fields merged into outgoing messages (reply + disappearing). */
  window.ML_EXTRA = function () {
    const c = convById(state.openChatId);
    const extra = {};
    if (F.replyTo) extra.reply_to_id = F.replyTo.id;
    const secs = c && c.disappearing_seconds;
    if (secs) extra.expires_at = new Date(Date.now() + secs * 1000).toISOString();
    setTimeout(() => { F.replyTo = null; renderReplyBar(); }, 0);
    return extra;
  };

  function beep() {
    if (state.me && state.me.notif_sound === false) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.06;
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.18);
    } catch (e) { /* sound is best-effort */ }
  }

  /* ---------- demo seed extras ---------- */
  function seedDemo() {
    if (!state.demo || !state.me || state.me._featSeeded) return;
    state.me._featSeeded = true;
    state.me.username = "maung_demo";
    state.me.last_seen_at = new Date().toISOString();
    const names = ["aungaung", "maymay", "koko", "thida", "zawzaw"];
    state.people.forEach((p, i) => {
      p.username = names[i] || ("user" + i);
      p.last_seen_at = new Date(Date.now() - (i % 2 ? 35 : 1) * 60000).toISOString();
    });
    F.stories = [
      { id: "s1", user_id: "p2", photo_url: PRESET_AVATARS[20], caption: "ဒီနေ့ လှတယ် 💗",
        created_at: new Date(Date.now() - 3600000).toISOString(),
        expires_at: new Date(Date.now() + 20 * 3600000).toISOString() },
      { id: "s2", user_id: "p4", photo_url: PRESET_AVATARS[24], caption: "Chonburi",
        created_at: new Date(Date.now() - 7200000).toISOString(),
        expires_at: new Date(Date.now() + 18 * 3600000).toISOString() }
    ];
    F.channels = [{ id: "ch1", owner_id: "p1", name: "အလုပ်အကိုင် သတင်း",
      description: "အလုပ်အသစ်တွေ ဒီမှာ ကြေညာမယ် (Demo)",
      created_at: new Date().toISOString() }];
    F.channelPosts = [{ id: "cp1", channel_id: "ch1", author_id: "p1",
      body: "ESTIVAL မှာ လူအသစ် ခေါ်နေပါတယ် (Demo)",
      created_at: new Date(Date.now() - 3600000).toISOString() }];
    F.channelFollowers = [{ channel_id: "ch1", user_id: "me" }];
    F.calls = [{ id: "call1", caller_id: "p1", callee_id: "me", video: false,
      status: "missed", duration_seconds: 0,
      created_at: new Date(Date.now() - 86400000).toISOString() }];
    F.reports = [{ id: "r1", reporter_id: "p3", reported_id: "p5",
      reason: "Demo report", created_at: new Date().toISOString() }];
    ensureAiChat();
  }

  /* ---------- AI helper (rule-based, clearly labelled) ---------- */
  function ensureAiChat() {
    if (!state.me) return;
    if (!state.people.some((p) => p.id === "ai-helper"))
      state.people.push(AI_PERSON);
    if (!state.conversations.some((c) => c.id === "ai-bot")) {
      state.conversations.push({ id: "ai-bot", is_group: false, title: "",
        memberIds: [state.me.id, "ai-helper"],
        memberRows: [{ conversation_id: "ai-bot", user_id: state.me.id, nickname: "" },
                     { conversation_id: "ai-bot", user_id: "ai-helper", nickname: "" }] });
      state.messages["ai-bot"] = state.messages["ai-bot"] || [{
        id: "ai-welcome", sender_id: "ai-helper", kind: "text",
        body: (window.I18N && window.I18N.lang === "th") ? "สวัสดีค่ะ ฉันคือผู้ช่วย AI ของ MyLine 🤖 ถามวิธีใช้แอป งาน หรือการเปลี่ยนธีมได้เลยค่ะ" : (window.I18N && window.I18N.lang === "en") ? "Hello, I am the MyLine AI assistant 🤖 Ask me how to use the app, jobs, or changing themes." : "မင်္ဂလာပါ၊ ကျွန်မက MyLine AI အကူပါ 🤖 App သုံးနည်း၊ အလုပ်အကိုင်၊ Theme ပြောင်းနည်း စတာတွေ မေးလို့ရပါတယ်။",
        created_at: new Date().toISOString() }];
      refreshLastMessages();
      state.lastRead["ai-bot"] = new Date().toISOString();
    }
  }
  const AI_PERSON = { id: "ai-helper", display_name: "MyLine AI 🤖", username: "myline_ai",
    factory: "", area: "", photo_url: "", bio: "AI အကူ", last_seen_at: null };
  function aiReply(q) {
    const s = q.toLowerCase();
    const L = (window.I18N && window.I18N.lang) || "my";
    if (L === "th") {
      if (/ธีม|theme|สี|พื้นหลัง/.test(s)) return "เปลี่ยนธีม: ไปที่โปรไฟล์ → 🎨 เลือกธีม แล้วแตะรูปที่ชอบ คุณปรับสีเองได้ด้วยค่ะ";
      if (/งาน|job|โรงงาน/.test(s)) return "ดูงานได้ที่แท็บงานด้านล่าง หากต้องการโพสต์งาน ให้แตะปุ่ม + โพสต์งานค่ะ";
      if (/รูป|photo|โปรไฟล์|อวาตาร์/.test(s)) return "อัปโหลดรูปโปรไฟล์: ในแท็บโปรไฟล์ แตะรูปของคุณแล้วเลือกรูป คุณเพิ่มรูปได้และเลือกอวาตาร์ได้ด้วยค่ะ";
      if (/โทร|call|วิดีโอ/.test(s)) return "โทรได้โดยเข้าแชทแล้วแตะปุ่ม 📞 (เสียง) หรือ 🎥 (วิดีโอ) ด้านบน การโทรใช้สำหรับแชทตัวต่อตัวค่ะ";
      if (/รหัสผ่าน|password/.test(s)) return "เปลี่ยนรหัสผ่าน: โปรไฟล์ → 🔒 ความเป็นส่วนตัว ใส่รหัสผ่านใหม่แล้วบันทึกค่ะ";
      if (/บล็อก|block/.test(s)) return "บล็อกได้โดยกดค้างที่ชื่อในรายการแชท (หรือแตะ ⋮) แล้วเลือกบล็อกค่ะ";
      if (/สวัสดี|hello|hi/.test(s)) return "สวัสดีค่ะ 💗 ให้ช่วยอะไรดีคะ ถามเรื่องธีม งาน รูปโปรไฟล์ หรือการโทรได้เลยค่ะ";
      return "ฉันจะช่วยเท่าที่ทำได้ค่ะ 🤖 ลองถามวิธีเปลี่ยนธีม งาน รูปโปรไฟล์ การโทร หรือการเปลี่ยนรหัสผ่านดูค่ะ";
    }
    if (L === "en") {
      if (/theme|colour|color|background/.test(s)) return "To change theme: Profile → 🎨 Choose theme, then tap a picture you like. You can also customise colours.";
      if (/job|factory|work/.test(s)) return "See jobs in the Jobs tab below. To post a job, tap + Post a job.";
      if (/photo|profile|avatar/.test(s)) return "To upload a profile photo: in the Profile tab, tap your photo and choose one. You can also pick an avatar.";
      if (/call|video/.test(s)) return "To call, open a chat and tap 📞 (voice) or 🎥 (video) at the top. Calls are 1-to-1 only.";
      if (/password/.test(s)) return "To change password: Profile → 🔒 Privacy, enter a new password and save.";
      if (/block/.test(s)) return "To block: long-press a chat in the chat list (or tap ⋮) and choose Block.";
      if (/hello|hi/.test(s)) return "Hello 💗 How can I help? Ask about themes, jobs, profile photos or calls.";
      return "I will help as much as I can 🤖 Try asking about themes, jobs, profile photos, calls or changing your password.";
    }
    if (/theme|အရောင်|background/.test(s))
      return "Theme ပြောင်းရန်: Profile → 🎨 Theme ရွေးရန် ကို နှိပ်ပြီး ကြိုက်တဲ့ ပုံလေး ရွေးပါ။ အရောင် ကိုယ်တိုင်လည်း ပြင်လို့ရပါတယ်။";
    if (/အလုပ်|job|factory|စက်ရုံ/.test(s))
      return "အလုပ်အကိုင် ကြည့်ရန် အောက်က Jobs tab ကို နှိပ်ပါ။ အလုပ်တင်ချင်ရင် + အလုပ်တင်ရန် ခလုတ် ရှိပါတယ်။";
    if (/ပုံ|photo|profile|avatar/.test(s))
      return "Profile ပုံတင်ရန်: Profile tab မှာ ကိုယ့်ပုံကို နှိပ်ပြီး ပုံရွေးပါ။ ပုံ ၁၀ ပုံထိ တင်လို့ရပြီး Avatar ပုံစံတွေလည်း ရွေးလို့ရပါတယ်။";
    if (/call|ဖုန်း|video/.test(s))
      return "ဖုန်းခေါ်ရန် chat ထဲဝင်ပြီး အပေါ်က 📞 (အသံ) သို့မဟုတ် 🎥 (video) ခလုတ် နှိပ်ပါ။ နှစ်ယောက်ချင်း call ပဲ ရပါသေးတယ်။";
    if (/password|စကားဝှက်/.test(s))
      return "Password ပြောင်းရန်: Profile → 🔒 Privacy ထဲမှာ Password အသစ် ရိုက်ပြီး သိမ်းပါ။";
    if (/block|ပိတ်/.test(s))
      return "Block လုပ်ရန်: chat list မှာ လူကို ကြာကြာနှိပ် (သို့ ⋮ နှိပ်) ပြီး Block ရွေးပါ။";
    if (/မင်္ဂလာ|hello|hi/.test(s))
      return "မင်္ဂလာပါ 💗 ဘာကူညီပေးရမလဲ။ Theme၊ အလုပ်အကိုင်၊ Profile ပုံ၊ Call စတာတွေ မေးလို့ရပါတယ်။";
    return "ကျွန်မ နားလည်သလောက် ဖြေပေးပါမယ် 🤖 Theme ပြောင်းနည်း၊ အလုပ်အကိုင်၊ Profile ပုံ၊ Call ခေါ်နည်း၊ Password ပြောင်းနည်း စတာတွေ မေးကြည့်ပါ။";
  }
  window.ML_AI = function (body) {
    const list = (state.messages["ai-bot"] ||= []);
    list.push({ id: "m" + Date.now(), sender_id: state.me.id, body,
      created_at: new Date().toISOString() });
    refreshLastMessages(); renderMessages(); renderChats();
    setTimeout(() => {
      (state.messages["ai-bot"] ||= []).push({ id: "m" + Date.now() + "ai", sender_id: "ai-helper",
        body: aiReply(body), created_at: new Date().toISOString() });
      refreshLastMessages();
      if (state.openChatId === "ai-bot") renderMessages();
      renderChats(); beep();
    }, 700);
  };

  /* ---------- load extras / heartbeat / banned ---------- */
  const _loadAll = loadAll;
  loadAll = async function () {
    await _loadAll();
    seedDemo();
    ensureAiChat();
    if (state.demo) return;
    const now = new Date().toISOString();
    sb.from("profiles").update({ last_seen_at: now }).eq("id", state.me.id)
      .then(() => {}, () => {});
    const [stories, channels, posts, followers, calls] = await Promise.all([
      sb.from("stories").select("*").gt("expires_at", now)
        .order("created_at", { ascending: false }),
      sb.from("channels").select("*").order("created_at", { ascending: false }),
      sb.from("channel_posts").select("*").order("created_at", { ascending: false }).limit(200),
      sb.from("channel_followers").select("*"),
      sb.from("calls").select("*").order("created_at", { ascending: false }).limit(50)
    ]);
    if (!stories.error) F.stories = stories.data;
    if (!channels.error) F.channels = channels.data;
    if (!posts.error) F.channelPosts = posts.data;
    if (!followers.error) F.channelFollowers = followers.data;
    if (!calls.error) F.calls = calls.data;
    if (state.me.role === "admin") {
      const r = await sb.from("reports").select("*")
        .order("created_at", { ascending: false }).limit(100);
      if (!r.error) F.reports = r.data;
    }
    checkBanned();
    handleQrParam();
  };
  function checkBanned() {
    if (!state.me?.banned || document.getElementById("bannedOverlay")) return;
    const div = document.createElement("div");
    div.id = "bannedOverlay"; div.className = "banned-overlay";
    div.innerHTML = `<div class="card"><h3>${esc(t("bannedTitle"))}</h3>` +
      `<p>${esc(t("bannedBody"))}</p></div>`;
    document.body.appendChild(div);
  }
  setInterval(() => {
    if (state.demo || !state.me || document.hidden) return;
    sb.from("profiles").update({ last_seen_at: new Date().toISOString() })
      .eq("id", state.me.id).then(() => {}, () => {});
  }, 60000);
  function handleQrParam() {
    const u = new URLSearchParams(location.search).get("u");
    if (!u) return;
    const p = state.people.find((x) => x.username === u.toLowerCase());
    if (p) setTimeout(() => openPersonProfile(p.id), 400);
  }

  /* ---------- message content: audio/sticker/location/contact/system ---------- */
  const _msgContentHtml = msgContentHtml;
  msgContentHtml = function (m) {
    if (m.unsent_at) return _msgContentHtml(m);
    const msgs = state.messages[state.openChatId] || [];
    const quoted = m.reply_to_id
      ? msgs.find((x) => x.id === m.reply_to_id) : null;
    let html = quoted
      ? `<span class="msg-quote">${esc(displayName(personById(quoted.sender_id)))}: ` +
        `${esc(msgPreview(quoted).slice(0, 80))}</span>` : "";
    if (m.kind === "audio" && m.attachment_url)
      html += `<span class="att-audio">🎤 <audio controls${attPath(m.attachment_url) ? ` data-att-path="${esc(attPath(m.attachment_url))}"` : ` src="${esc(m.attachment_url)}"`}></audio></span>`;
    else if (m.kind === "sticker")
      html += `<span class="att-sticker">${esc(m.body || "💗")}</span>`;
    else if (m.kind === "location") {
      const [lat, lng] = String(m.body || "").split(",");
      const url = `https://www.google.com/maps?q=${encodeURIComponent(lat)},${encodeURIComponent(lng)}`;
      html += `<a class="att-location" href="${url}" target="_blank" rel="noopener noreferrer">` +
        `📍 ${esc(t("locationMsg"))}<span class="att-dl">${esc(t("openLink"))}</span></a>`;
    } else if (m.kind === "contact") {
      const p = personById(m.body);
      html += `<span class="att-contact">${p ? avatarHtml(p) : ""}` +
        `<b>${esc(p ? displayName(p) : m.body)}</b>` +
        `${p?.username ? `<span class="username-label">${esc(p.username)}</span>` : ""}` +
        `${p && p.id !== state.me.id
          ? `<button type="button" class="btn btn-small" data-contact-chat="${p.id}">${esc(t("chatBtn"))}</button>` : ""}</span>`;
    } else if (m.kind === "system")
      html += `<span class="system-msg">${esc(m.body || "")}</span>`;
    else html += _msgContentHtml(m);
    if (m.edited_at) html += `<span class="msg-edited">(${esc(t("edited"))})</span>`;
    if (F.translations[m.id])
      html += `<span class="msg-translation">${esc(F.translations[m.id])}</span>`;
    return html;
  };

  /* Filter expired (disappearing) messages + add per-message actions. */
  const _renderMessages = renderMessages;
  renderMessages = function () {
    const c = convById(state.openChatId);
    if (c && state.messages[c.id]) {
      const now = Date.now();
      state.messages[c.id] = state.messages[c.id].filter((m) =>
        !m.expires_at || new Date(m.expires_at).getTime() > now);
    }
    _renderMessages();
    if (!c) return;
    const other = c.is_group ? null
      : personById(c.memberIds.find((id) => id !== state.me.id));
    if (other) {
      const ls = lastSeenText(other);
      if (ls) $("chatSub").textContent =
        [ls, other.username ? "@" + other.username : ""].filter(Boolean).join(" · ");
    }
    const list = $("messageList");
    list.querySelectorAll("[data-msg-row]").forEach((row) => {
      const m = (state.messages[c.id] || []).find((x) => x.id === row.dataset.msgRow);
      if (!m || m.unsent_at || m.kind === "system" || m._pending || m._failed) return;
      row.classList.toggle("search-hit",
        !!(F.searchQuery && (m.body || "").toLowerCase().includes(F.searchQuery)));
      if (row.dataset.lpBound) return; // rows survive skipped renders
      row.dataset.lpBound = "1";
      attachLongPress(row, m);
    });
    list.querySelectorAll("[data-contact-chat]").forEach((el) => {
      if (el.dataset.bound) return;
      el.dataset.bound = "1";
      el.addEventListener("click", () => startDirectChat(el.dataset.contactChat));
    });
  };

  /* Long-press (or right-click) a bubble -> action sheet. Nothing is
     shown inline under messages any more. */
  function attachLongPress(row, m) {
    const bubble = row.querySelector(".bubble");
    if (!bubble) return;
    bubble.classList.add("msg-pressable");
    let timer = null, startX = 0, startY = 0, fired = false;
    const cancel = () => { clearTimeout(timer); timer = null; };
    bubble.addEventListener("pointerdown", (e) => {
      if (e.target.closest("a,button,audio,video,input,textarea,select")) return;
      fired = false; startX = e.clientX; startY = e.clientY;
      cancel();
      timer = setTimeout(() => {
        fired = true;
        if (navigator.vibrate) navigator.vibrate(12);
        bubble.classList.add("msg-pressed");
        setTimeout(() => bubble.classList.remove("msg-pressed"), 220);
        openMsgActions(m);
      }, 450);
    });
    bubble.addEventListener("pointermove", (e) => {
      if (Math.abs(e.clientX - startX) > 10 ||
          Math.abs(e.clientY - startY) > 10) cancel();
    });
    ["pointerup", "pointercancel", "pointerleave"].forEach((ev) =>
      bubble.addEventListener(ev, cancel));
    bubble.addEventListener("contextmenu", (e) => {
      if (e.target.closest("a,audio,video")) return;
      e.preventDefault(); cancel(); openMsgActions(m);
    });
    /* Swallow the click that follows a long-press so links don't fire. */
    bubble.addEventListener("click", (e) => {
      if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; }
    }, true);
  }
  function openMsgActions(m) {
    const mine = m.sender_id === state.me.id;
    const isText = !m.kind || m.kind === "text";
    const item = (key, icon, label, danger) =>
      `<button type="button" class="msg-act-item${danger ? " danger" : ""}" data-msg-act="${key}">` +
      `<span class="msg-act-icon">${icon}</span><span>${esc(label)}</span></button>`;
    openModal(t("msgActions"),
      `<div class="msg-act-preview">${esc(msgPreview(m).slice(0, 140))}</div>` +
      `<div class="msg-act-reactions">` + REACTION_CHOICES.map((e) =>
        `<button type="button" class="msg-act-react" data-msg-react="${e}" aria-label="${esc(t("react"))} ${e}">${e}</button>`
      ).join("") + `</div>` +
      `<div class="msg-act-grid">` +
      item("reply", "↩️", t("reply")) +
      item("forward", "➡️", t("forward")) +
      item("pin", "📌", m.pinned ? t("unpin") : t("pin")) +
      (isText && m.body ? item("copy", "📋", t("copyMsg")) : "") +
      (mine && isText ? item("edit", "✏️", t("editMsg")) : "") +
      (isText && m.body ? item("translate", "🌐", t("translate")) : "") +
      (mine ? item("unsend", "🗑️", t("unsend"), true) : "") +
      `</div>`);
    document.querySelectorAll("[data-msg-react]").forEach((el) =>
      el.addEventListener("click", () => {
        closeModal(); reactAction(m.id, el.dataset.msgReact);
      }));
    document.querySelectorAll("[data-msg-act]").forEach((el) =>
      el.addEventListener("click", async () => {
        const act = el.dataset.msgAct;
        if (act === "reply") {
          closeModal(); F.replyTo = m;
          renderReplyBar(); $("messageInput").focus();
        } else if (act === "forward") forwardModal(m.id);
        else if (act === "edit") editModal(m.id);
        else if (act === "pin") { closeModal(); pinAction(m.id); }
        else if (act === "unsend") { closeModal(); unsendAction(m.id); }
        else if (act === "translate") { closeModal(); translateMsg(m.id); }
        else if (act === "copy") {
          closeModal();
          try { await navigator.clipboard.writeText(m.body || ""); toast(t("copied")); }
          catch (e) { toast(m.body || ""); }
        }
      }));
  }
  function renderReplyBar() {
    const bar = $("replyBar"); if (!bar) return;
    if (!F.replyTo) { bar.classList.add("hidden"); bar.innerHTML = ""; return; }
    bar.classList.remove("hidden");
    bar.innerHTML = `<span>${esc(t("replyingTo", {
      name: displayName(personById(F.replyTo.sender_id)) }))}: ` +
      `${esc(msgPreview(F.replyTo).slice(0, 60))}</span>` +
      `<button type="button" id="replyCancel" class="btn btn-small btn-ghost">✕</button>`;
    $("replyCancel").addEventListener("click", () => { F.replyTo = null; renderReplyBar(); });
  }
  async function insertCopy(convId, m) {
    const payload = { conversation_id: convId, sender_id: state.me.id,
      body: m.body || "", kind: m.kind || "text",
      attachment_url: m.attachment_url || null,
      attachment_name: m.attachment_name || null,
      attachment_size: m.attachment_size || null };
    if (state.demo) {
      (state.messages[convId] ||= []).push({ ...payload,
        id: "m" + Date.now(), created_at: new Date().toISOString() });
      refreshLastMessages(); renderChats(); return true;
    }
    const { data, error, conversation_id: usedConvId } =
      await window.ML_INSERT_MESSAGE(payload);
    if (error) { toast(error.message); return false; }
    const list = (state.messages[usedConvId] ||= []);
    if (!list.some((x) => x.id === data.id)) list.push(data);
    refreshLastMessages(); renderChats(); return true;
  }
  function forwardModal(messageId) {
    const c = convById(state.openChatId);
    const m = (state.messages[c.id] || []).find((x) => x.id === messageId);
    if (!m) return;
    /* One forward target per person (canonical conversation only). */
    const targets = dedupedChatEntries().map((e) => e.c)
      .filter((x) => x.id !== "ai-bot");
    openModal(t("forwardTo"), `<div class="pick-list">` + targets.map((x) =>
      `<button type="button" class="btn btn-big" data-forward-to="${x.id}">${esc(convTitle(x))}</button>`
    ).join("") + `</div>`);
    document.querySelectorAll("[data-forward-to]").forEach((el) =>
      el.addEventListener("click", async () => {
        if (await insertCopy(el.dataset.forwardTo, m)) {
          closeModal(); toast(t("forwarded"));
        }
      }));
  }
  function editModal(messageId) {
    const c = convById(state.openChatId);
    const m = (state.messages[c.id] || []).find((x) => x.id === messageId);
    if (!m) return;
    openModal(t("editMsg"),
      `<label><textarea id="editBody" rows="3">${esc(m.body || "")}</textarea></label>` +
      `<button class="btn btn-primary btn-big" id="editSave">${esc(t("save"))}</button>`);
    $("editSave").addEventListener("click", async () => {
      const body = $("editBody").value.trim(); if (!body) return;
      const patch = { body, edited_at: new Date().toISOString() };
      if (!state.demo) {
        const { error } = await sb.from("messages").update(patch)
          .eq("id", m.id).eq("sender_id", state.me.id);
        if (error) { toast(error.message); return; }
      }
      Object.assign(m, patch);
      closeModal(); refreshLastMessages(); renderMessages(); renderChats();
    });
  }
  async function translateMsg(messageId) {
    const c = convById(state.openChatId);
    const m = (state.messages[c.id] || []).find((x) => x.id === messageId);
    if (!m?.body) return;
    toast(t("translating"));
    const isMy = /[\u1000-\u109F]/.test(m.body);
    const pair = isMy ? "my|en" : "en|my";
    try {
      const res = await fetch("https://api.mymemory.translated.net/get?q=" +
        encodeURIComponent(m.body.slice(0, 450)) + "&langpair=" + pair);
      const data = await res.json();
      const out = data?.responseData?.translatedText;
      if (!out) throw new Error("empty");
      F.translations[m.id] = out;
      renderMessages();
    } catch (e) { toast(t("translateFailed")); }
  }

  /* ---------- send-bar extras: emoji, stickers, voice, location, contact ---------- */
  /* Gboard-style emoji categories: native emoji (realistic rendering
     by the phone), tabbed, scrollable grid. */
  const EMOJI_CATS = [
    ["smileys", "😊", "😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🥸 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 🤑 🤠 😈 👿 👹 👺 🤡 💩 👻 💀 ☠️ 👽 👾 🤖 🎃 😺 😸 😹 😻 😼 😽 🙀 😿 😾"],
    ["hearts", "💗", "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ♥️ 💌 💋 💍 💎 ✨ ⭐ 🌟 💫 🔥 💯 💢 💥 💦 💨 🕳️ 💣 💬 👁️‍🗨️ 🗨️ 🗯️ 💭 💤"],
    ["people", "👍", "👍 👎 👊 ✊ 🤛 🤜 🤞 ✌️ 🤟 🤘 👌 🤏 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤙 💪 🖕 ✍️ 🙏 👏 🙌 👐 🤲 🤝 👂 👃 🧠 🦷 🦴 👀 👁️ 👅 👄 💋 🩸"],
    ["animals", "🐱", "🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐒 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🐛 🦋 🐌 🐞 🐜 🦟 🦗 🕷️ 🦂 🐢 🐍 🦎 🐙 🦑 🦐 🦞 🦀 🐡 🐠 🐟 🐬 🐳 🐋 🦈 🐊 🐅 🐆 🦓 🦍 🐘 🦛 🦏 🐪 🐫 🦒 🦘 🐃 🐂 🐄 🐎 🐖 🐏 🐑 🦙 🐐 🦌 🐕 🐩 🐈 🐓 🦃 🦚 🦜 🦢 🦩 🕊️ 🐇 🦝 🦨 🦡 🦦 🦥 🐁 🐀 🐿️ 🦔 🐾 🐉 🐲 🌵"],
    ["nature", "🌸", "🌸 💮 🏵️ 🌹 🥀 🌺 🌻 🌼 🌷 🌱 🌲 🌳 🌴 🌵 🌾 🌿 ☘️ 🍀 🍃 🍂 🍁 🍄 🌰 🦀 🌍 🌎 🌏 🌐 🗺️ 🧭 🏔️ ⛰️ 🌋 🗻 🏕️ 🏖️ 🏜️ 🏝️ 🌅 🌄 🌠 🎇 🎆 🌇 🌆 🏙️ 🌃 🌌 🌉 🌁 ⭐ 🌟 🌠 ☁️ ⛅ ⛈️ 🌤️ 🌦️ 🌧️ 🌨️ 🌩️ 🌪️ 🌫️ 🌬️ 🌀 🌈 🌂 ☂️ ☔ ⛱️ ⚡ ❄️ ☃️ ⛄ ☄️ 🔥 💧 🌊"],
    ["food", "🍜", "🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🥬 🥒 🌶️ 🫑 🌽 🥕 🫒 🧄 🧅 🥔 🍠 🥐 🥯 🍞 🥖 🥨 🧀 🥚 🍳 🧈 🥞 🧇 🥓 🥩 🍗 🍖 🦴 🌭 🍔 🍟 🍕 🫓 🥪 🥙 🧆 🌮 🌯 🫔 🥗 🥘 🫕 🥫 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🦪 🍤 🍙 🍚 🍘 🍥 🥠 🥮 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🌰 🥜 🍯 🥛 🍼 🫖 ☕ 🍵 🧃 🥤 🧋 🍶 🍺 🍻 🥂 🍷 🥃 🍸 🍹 🧉 🍾 🧊 🥄 🍴 🍽️ 🥣 🥡 🥢 🧂"],
    ["activity", "⚽", "⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🪀 🏓 🏸 🏒 🏑 🥍 🏏 🪃 🥅 ⛳ 🪁 🏹 🎣 🤿 🥊 🥋 🎽 🛹 🛼 🛷 ⛸️ 🥌 🎿 ⛷️ 🏂 🪂 🏋️ 🤼 🤸 ⛹️ 🤺 🤾 🏌️ 🏇 🧘 🏄 🏊 🤽 🚣 🧗 🚵 🚴 🏆 🥇 🥈 🥉 🏅 🎖️ 🏵️ 🎗️ 🎫 🎟️ 🎪 🤹 🎭 🩰 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🪘 🎷 🎺 🪗 🎸 🪕 🎻 🎲 ♟️ 🎯 🎳 🎮 🎰 🧩"],
    ["objects", "💡", "⌚ 📱 📲 💻 ⌨️ 🖥️ 🖨️ 🖱️ 🖲️ 🕹️ 🗜️ 💽 💾 💿 📀 📼 📷 📸 📹 🎥 📽️ 🎞️ 📞 ☎️ 📟 📠 📺 📻 🎙️ 🎚️ 🎛️ 🧭 ⏱️ ⏲️ ⏰ 🕰️ ⌛ ⏳ 📡 🔋 🔌 💡 🔦 🕯️ 🪔 🧯 🛢️ 💸 💵 💴 💶 💷 🪙 💰 💳 💎 ⚖️ 🪜 🧰 🔧 🔨 ⚒️ 🛠️ ⛏️ 🪚 🔩 ⚙️ 🪤 🧱 ⛓️ 🧲 🔫 💣 🧨 🪓 🔪 🗡️ ⚔️ 🛡️ 🚬 ⚰️ 🪦 ⚱️ 🏺 🔮 📿 🧿 💈 ⚗️ 🔭 🔬 🕳️ 🩹 🩺 💊 💉 🩸 🧬 🦠 🧫 🧪 🌡️ 🧹 🪠 🧺 🧻 🚽 🚰 🚿 🛁 🛀 🧼 🪥 🪒 🧽 🪣 🧴 🛎️ 🔑 🗝️ 🚪 🪑 🛋️ 🛏️ 🛌 🧸 🪆 🖼️ 🪞 🪟 🛍️ 🛒 🎁 🎈 🎏 🎀 🪄 🪅 🎊 🎉 🎎 🏮 🎐 🧧 ✉️ 📩 📨 📧 💌 📥 📤 📦 🏷️ 🪧 📪 📫 📬 📭 📮 📯 📜 📃 📄 📑 🧾 📊 📈 📉 🗒️ 🗓️ 📆 📅 🗑️ 📇 🗃️ 🗳️ 🗄️ 📋 📁 📂 🗂️ 🗞️ 📰 📓 📔 📒 📕 📗 📘 📙 📚 📖 🔖 🧷 🔗 📎 🖇️ 📐 📏 🧮 📌 📍 ✂️ 🖊️ 🖋️ ✒️ 🖌️ 🖍️ 📝 ✏️ 🔍 🔎 🔏 🔐 🔒 🔓"]
  ].map(([id, icon, list]) => ({ id, icon, emojis: list.split(" ") }));
  let emojiCat = "smileys";
  let emojiQuery = "";
  const EMOJI_KEYWORDS = {
    "❤️":"heart love အသည်း ချစ်","💗":"heart love pink အသည်း","💖":"heart love sparkle အသည်း",
    "🥰":"love happy ချစ် ပျော်","😍":"love eyes ချစ်","😘":"kiss love နမ်း","😂":"laugh funny ရယ်",
    "😊":"smile happy ပြုံး ပျော်","😢":"cry sad ငို ဝမ်းနည်း","😭":"cry sad ငို","😡":"angry စိတ်ဆိုး",
    "🙏":"pray thanks please ကျေးဇူး ဆုတောင်း","👍":"good ok like ကောင်း","👎":"bad no မကောင်း",
    "🎉":"party celebrate ပွဲ","🔥":"fire hot မီး","⭐":"star ကြယ်","🌸":"flower cherry ပန်း",
    "🌹":"rose flower နှင်းဆီ ပန်း","🌻":"sunflower flower နေကြာ ပန်း","🌷":"tulip flower ပန်း",
    "🐱":"cat ကြောင်","🐶":"dog ခွေး","🐼":"panda ပန်ဒါ","🦋":"butterfly လိပ်ပြာ",
    "🐰":"rabbit ယုန်","🐻":"bear ဝက်ဝံ","🐷":"pig ဝက်","🐸":"frog ဖား",
    "🍜":"noodle food ခေါက်ဆွဲ","🍚":"rice food ထမင်း","☕":"coffee ကော်ဖီ","🍺":"beer ဘီယာ",
    "🎂":"cake birthday ကိတ် မွေးနေ့","💰":"money ပိုက်ဆံ ငွေ","📱":"phone ဖုန်း",
    "🚗":"car ကား","🏠":"home house အိမ်","💊":"medicine ဆေး","⚽":"football soccer ဘောလုံး"
  };
  function recentEmojis() {
    try { return JSON.parse(localStorage.getItem("myline-emoji-recent") || "[]"); }
    catch (e) { return []; }
  }
  function rememberEmoji(e) {
    const list = [e, ...recentEmojis().filter((x) => x !== e)].slice(0, 16);
    try { localStorage.setItem("myline-emoji-recent", JSON.stringify(list)); } catch (err) {}
  }
  function insertEmoji(e) {
    const input = $("messageInput");
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = input.value.slice(0, start) + e + input.value.slice(end);
    const pos = start + e.length;
    rememberEmoji(e);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    /* Keep the panel open for picking more; restore caret without
       forcing the keyboard back over the panel on phones. */
    try { input.setSelectionRange(pos, pos); } catch (err) {}
    refreshRecentRow();
  }
  function refreshRecentRow() {
    const row = document.querySelector(".emoji-recent-grid");
    if (!row) return;
    row.innerHTML = recentEmojis().map((e) =>
      `<button type="button" class="emoji-btn" data-emoji-pick="${e}" aria-label="${e}">${e}</button>`).join("");
    bindEmojiPicks(row);
    const wrap = document.querySelector(".emoji-recent");
    if (wrap) wrap.classList.toggle("hidden", !recentEmojis().length);
  }
  function bindEmojiPicks(scope) {
    scope.querySelectorAll("[data-emoji-pick]").forEach((el) =>
      el.addEventListener("click", () => insertEmoji(el.dataset.emojiPick)));
  }
  function emojiSearchResults(q) {
    q = q.trim().toLowerCase();
    if (!q) return null;
    const all = [...new Set(EMOJI_CATS.flatMap((c) => c.emojis))];
    return all.filter((e) => {
      if (e.includes(q)) return true;
      const kw = EMOJI_KEYWORDS[e] || "";
      if (kw.toLowerCase().includes(q)) return true;
      const cat = EMOJI_CATS.find((c) => c.emojis.includes(e));
      return cat && (t("emojiCat_" + cat.id).toLowerCase().includes(q) || cat.id.includes(q));
    }).slice(0, 96);
  }
  const STICKERS = ["💗","🥰","😂","😍","🙏","🎉","🌸","🐱","🐶","🐼","🦋","⭐","🔥","💯","👍","😘"];
  function buildSendExtras() {
    const form = $("sendForm");
    if (!form || form.dataset.feat) return;
    form.dataset.feat = "1";
    const mk = (label, title, fn) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "send-extra-btn"; b.textContent = label;
      b.title = title; b.setAttribute("aria-label", title);
      b.addEventListener("click", fn);
      form.insertBefore(b, $("messageInput"));
      return b;
    };
    /* Slim send bar: only + , emoji, mic/send stay visible so the
       text input keeps most of the width. Sticker/location/contact
       live inside the + menu. */
    const emojiBtn = mk("😊", t("emoji"), () => togglePanel("emoji"));
    emojiBtn.classList.add("send-emoji-btn");
    const voiceBtn = document.createElement("button");
    voiceBtn.type = "button"; voiceBtn.className = "send-extra-btn send-mic-btn";
    voiceBtn.textContent = "🎤"; voiceBtn.title = t("voiceMsg");
    voiceBtn.setAttribute("aria-label", t("voiceMsg"));
    voiceBtn.addEventListener("click", () => toggleRecord(voiceBtn));
    form.appendChild(voiceBtn);
    const input = $("messageInput");
    const sendBtn = form.querySelector(".send-btn");
    let _micSendState = null;
    const syncMicSend = () => {
      const hasText = !!input.value.trim();
      if (hasText === _micSendState) return; // no DOM work per keystroke
      _micSendState = hasText;
      form.classList.toggle("has-text", hasText);
      voiceBtn.classList.toggle("hidden", hasText);
      if (sendBtn) sendBtn.classList.toggle("hidden", !hasText);
    };
    /* Tapping Send must not blur the input (keyboard stays open). */
    if (sendBtn) sendBtn.addEventListener("pointerdown",
      (e) => e.preventDefault());
    input.addEventListener("input", syncMicSend);
    form.addEventListener("submit", () => setTimeout(syncMicSend, 0));
    syncMicSend();
    const plus = form.querySelector(".attach-btn");
    if (plus) {
      plus.removeAttribute("for");
      plus.setAttribute("role", "button");
      plus.setAttribute("tabindex", "0");
      const openPlus = (e) => { e.preventDefault(); openPlusMenu(); };
      plus.addEventListener("click", openPlus);
      plus.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") openPlus(e);
      });
    }
  }
  function renderEmojiPanel() {
    const panel = $("emojiPanel");
    const cat = EMOJI_CATS.find((c) => c.id === emojiCat) || EMOJI_CATS[0];
    const results = emojiSearchResults(emojiQuery);
    const shown = results || cat.emojis;
    const recent = recentEmojis();
    panel.innerHTML =
      `<div class="emoji-search-row">` +
        `<input type="search" class="emoji-search" value="${esc(emojiQuery)}" ` +
        `placeholder="${esc(t("emojiSearchPh"))}" aria-label="${esc(t("emojiSearchPh"))}">` +
        `<button type="button" class="emoji-backspace" aria-label="${esc(t("emojiBackspace"))}">⌫</button>` +
      `</div>` +
      `<div class="emoji-recent${recent.length && !results ? "" : " hidden"}">` +
        `<div class="emoji-section-label">${esc(t("emojiRecent"))}</div>` +
        `<div class="emoji-grid emoji-recent-grid">` + recent.map((e) =>
          `<button type="button" class="emoji-btn" data-emoji-pick="${e}" aria-label="${e}">${e}</button>`).join("") +
        `</div></div>` +
      `<div class="emoji-cats" role="tablist">` + EMOJI_CATS.map((c) =>
        `<button type="button" role="tab" aria-selected="${c.id === cat.id && !results}" ` +
        `class="emoji-cat${c.id === cat.id && !results ? " active" : ""}" data-emoji-cat="${c.id}" ` +
        `aria-label="${esc(t("emojiCat_" + c.id))}" title="${esc(t("emojiCat_" + c.id))}">` +
        `<span class="emoji-cat-ico">${c.icon}</span><span class="emoji-cat-label">${esc(t("emojiCat_" + c.id))}</span></button>`
      ).join("") + `</div>` +
      (shown.length
        ? `<div class="emoji-grid">` + shown.map((e) =>
            `<button type="button" class="emoji-btn" data-emoji-pick="${e}" aria-label="${e}">${e}</button>`).join("") + `</div>`
        : `<p class="emoji-empty">${esc(t("emojiNoResults"))}</p>`);
    const search = panel.querySelector(".emoji-search");
    let _emojiSearchTimer = 0;
    search.addEventListener("input", () => {
      emojiQuery = search.value;
      clearTimeout(_emojiSearchTimer);
      _emojiSearchTimer = setTimeout(() => {
        const pos = search.selectionStart;
        renderEmojiPanel();
        const s2 = panel.querySelector(".emoji-search");
        if (s2) { s2.focus(); try { s2.setSelectionRange(pos, pos); } catch (e) {} }
      }, 140);
    });
    panel.querySelector(".emoji-backspace").addEventListener("click", () => {
      const input = $("messageInput");
      const chars = [...input.value];
      chars.pop();
      input.value = chars.join("");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    panel.querySelectorAll("[data-emoji-cat]").forEach((el) =>
      el.addEventListener("click", () => {
        emojiCat = el.dataset.emojiCat; emojiQuery = ""; renderEmojiPanel();
        panel.scrollTop = 0;
      }));
    bindEmojiPicks(panel);
  }
  function openPlusMenu() {
    const item = (act, ico, label) =>
      `<button type="button" class="plus-menu-item" data-plus="${act}">` +
      `<span class="plus-menu-ico">${ico}</span><span>${esc(label)}</span></button>`;
    openModal(t("send"), `<div class="plus-menu">` +
      item("file", "🖼️", t("photoMsg") + " / " + t("fileMsg")) +
      item("sticker", "💗", t("stickers")) +
      item("location", "📍", t("locationShare")) +
      item("contact", "👤", t("contactShare")) +
      `</div>`);
    document.querySelectorAll("[data-plus]").forEach((el) =>
      el.addEventListener("click", () => {
        const act = el.dataset.plus;
        closeModal();
        if (act === "file") $("attachFile").click();
        else if (act === "sticker") togglePanel("sticker");
        else if (act === "location") shareLocation();
        else if (act === "contact") shareContact();
      }));
  }
  function togglePanel(kind) {
    const panel = $("emojiPanel");
    if (!panel.classList.contains("hidden") && panel.dataset.kind === kind) {
      panel.classList.add("hidden"); return;
    }
    panel.dataset.kind = kind;
    panel.classList.remove("hidden");
    if (kind === "emoji") {
      renderEmojiPanel();
    } else {
      panel.innerHTML = `<div class="sticker-grid">` + STICKERS.map((e) =>
        `<button type="button" class="sticker-btn" data-sticker-pick="${e}">${e}</button>`).join("") + `</div>`;
      panel.querySelectorAll("[data-sticker-pick]").forEach((el) =>
        el.addEventListener("click", async () => {
          panel.classList.add("hidden");
          await sendSpecial("sticker", el.dataset.stickerPick);
        }));
    }
  }
  async function sendSpecial(kind, body, attachment) {
    const convId = state.openChatId; if (!convId) return;
    if (convId === "ai-bot") { toast(t("aiHint")); return; }
    const payload = { conversation_id: convId, sender_id: state.me.id,
      body, kind, ...(attachment || {}),
      ...(window.ML_EXTRA ? window.ML_EXTRA() : {}) };
    if (state.demo) {
      (state.messages[convId] ||= []).push({ ...payload,
        id: "m" + Date.now(), created_at: new Date().toISOString() });
      refreshLastMessages(); renderMessages(); renderChats(); return;
    }
    const tmp = window.ML_OPTIMISTIC.add(payload);
    const { data, error, conversation_id: usedConvId } =
      await window.ML_INSERT_MESSAGE(payload);
    if (error) { window.ML_OPTIMISTIC.fail(tmp); toast(error.message); return; }
    window.ML_OPTIMISTIC.settle(tmp, data, usedConvId);
  }
  async function toggleRecord(btn) {
    if (F.recorder && F.recorder.state === "recording") { F.recorder.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast(t("micDenied")); return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      F.recordChunks = []; F.recordStart = Date.now();
      F.recorder = new MediaRecorder(stream);
      F.recorder.ondataavailable = (e) => { if (e.data.size) F.recordChunks.push(e.data); };
      F.recorder.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        btn.classList.remove("voice-recording"); btn.textContent = "🎤";
        const secs = (Date.now() - F.recordStart) / 1000;
        if (secs < 1) { toast(t("voiceTooShort")); return; }
        const blob = new Blob(F.recordChunks,
          { type: F.recorder.mimeType || "audio/webm" });
        const ext = blob.type.includes("mp4") ? "m4a" : "webm";
        await sendAttachment(new File([blob], "voice-" + Date.now() + "." + ext,
          { type: blob.type }));
      };
      F.recorder.start();
      btn.classList.add("voice-recording"); btn.textContent = "⏹";
      toast(t("recording") + " · " + t("tapToStop"));
    } catch (e) { toast(t("micDenied")); }
  }
  function shareLocation() {
    if (!navigator.geolocation) { toast(t("locDenied")); return; }
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const body = pos.coords.latitude.toFixed(6) + "," + pos.coords.longitude.toFixed(6);
      await sendSpecial("location", body);
    }, () => toast(t("locDenied")), { timeout: 10000 });
  }
  function shareContact() {
    const people = [state.me, ...state.people];
    openModal(t("chooseContact"), `<div class="pick-list">` + people.map((p) =>
      `<button type="button" class="btn btn-big" data-share-contact="${p.id}">` +
      `${esc(displayName(p))}${p.username ? " @" + esc(p.username) : ""}</button>`).join("") + `</div>`);
    document.querySelectorAll("[data-share-contact]").forEach((el) =>
      el.addEventListener("click", async () => {
        closeModal();
        await sendSpecial("contact", el.dataset.shareContact);
      }));
  }

  /* ---------- typing indicator (realtime broadcast) ---------- */
  let typingSendAt = 0;
  function ensureTypingChannel() {
    if (state.demo || F.typingChannel || !state.me) return;
    F.typingChannel = sb.channel("myline-typing")
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        if (!payload || payload.from === state.me.id) return;
        F.typingUsers[payload.conv] = { from: payload.from, at: Date.now() };
        showTyping();
      }).subscribe();
  }
  let _typingShown = "";
  function showTyping() {
    const el = $("typingIndicator"); if (!el) return;
    const cur = F.typingUsers[state.openChatId];
    const label = (cur && Date.now() - cur.at < 3500)
      ? t("typing", { name: displayName(personById(cur.from)) }) : "";
    if (label === _typingShown) return;
    _typingShown = label;
    el.textContent = label;
    el.classList.toggle("hidden", !label);
  }
  setInterval(showTyping, 1500);
  document.addEventListener("input", (e) => {
    if (e.target.id !== "messageInput" || state.demo || !state.openChatId) return;
    ensureTypingChannel();
    if (Date.now() - typingSendAt < 2000) return;
    typingSendAt = Date.now();
    F.typingChannel?.send({ type: "broadcast", event: "typing",
      payload: { from: state.me.id, conv: state.openChatId } });
  });

  /* ---------- chat menu extras ---------- */
  const _openChatMenu = openChatMenu;
  openChatMenu = function () {
    _openChatMenu();
    const c = convById(state.openChatId); if (!c) return;
    const body = $("modalBody");
    const secs = c.disappearing_seconds || 0;
    body.insertAdjacentHTML("beforeend", `
      <div class="card-actions">
        <button class="btn" id="menuSearch">${esc(t("searchInChat"))}</button>
        <button class="btn" id="menuBackup">${esc(t("chatBackup"))}</button>
        <button class="btn" id="menuCalls">${esc(t("callHistory"))}</button>
      </div>
      <label><span>${esc(t("disappearing"))}</span>
        <select id="disappearingSel">
          <option value="0"${secs === 0 ? " selected" : ""}>${esc(t("disappearingOff"))}</option>
          <option value="3600"${secs === 3600 ? " selected" : ""}>${esc(t("disappearing1h"))}</option>
          <option value="86400"${secs === 86400 ? " selected" : ""}>${esc(t("disappearing1d"))}</option>
          <option value="604800"${secs === 604800 ? " selected" : ""}>${esc(t("disappearing7d"))}</option>
        </select></label>`);
    $("menuSearch").addEventListener("click", () => {
      closeModal();
      const bar = $("chatSearchBar");
      bar.classList.remove("hidden");
      bar.innerHTML = `<input type="search" id="chatMsgSearch" placeholder="${esc(t("messageSearchPh"))}">` +
        `<button type="button" class="btn btn-small" id="chatMsgSearchClose">✕</button>`;
      $("chatMsgSearch").addEventListener("input", (e) => {
        F.searchQuery = e.target.value.trim().toLowerCase();
        renderMessages();
        const hit = document.querySelector(".search-hit");
        if (hit) hit.scrollIntoView({ block: "center" });
      });
      $("chatMsgSearchClose").addEventListener("click", () => {
        F.searchQuery = ""; bar.classList.add("hidden"); renderMessages();
      });
      $("chatMsgSearch").focus();
    });
    $("menuBackup").addEventListener("click", () => {
      const msgs = state.messages[c.id] || [];
      const lines = msgs.map((m) =>
        `[${fmtTime(m.created_at)}] ${displayName(personById(m.sender_id))}: ${msgPreview(m)}`);
      const blob = new Blob([convTitle(c) + "\n\n" + lines.join("\n")],
        { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "myline-chat-backup.txt"; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast(t("backupDone"));
    });
    $("menuCalls").addEventListener("click", () => callHistoryModal(c));
    $("disappearingSel").addEventListener("change", async (e) => {
      const val = Number(e.target.value) || null;
      if (!state.demo) {
        const { error } = await sb.from("conversations")
          .update({ disappearing_seconds: val }).eq("id", c.id);
        if (error) { toast(error.message); return; }
      }
      c.disappearing_seconds = val;
      toast(t("saved"));
    });
  };
  function callHistoryModal(c) {
    const otherId = c.is_group ? null
      : c.memberIds.find((id) => id !== state.me.id);
    const rows = F.calls.filter((x) => !otherId ||
      x.caller_id === otherId || x.callee_id === otherId);
    openModal(t("callHistory"), rows.length ? `<div class="admin-list">` + rows.map((x) => {
      const peer = personById(x.caller_id === state.me.id ? x.callee_id : x.caller_id);
      const label = x.status === "missed" ? "📵 " + t("missedCall")
        : (x.video ? "🎥 " : "📞 ") + t("callDuration", {
            time: Math.floor((x.duration_seconds || 0) / 60) + ":" +
              String((x.duration_seconds || 0) % 60).padStart(2, "0") });
      return `<div class="admin-row"><span>${esc(displayName(peer))}</span>` +
        `<span>${label}</span><span class="meta">${esc(fmtTime(x.created_at))}</span></div>`;
    }).join("") + `</div>` : `<div class="empty">${esc(t("noResults"))}</div>`);
  }

  /* ---------- stories ---------- */
  function renderStoriesBar() {
    const panel = $("tab-chats"); if (!panel || !state.me) return;
    let bar = $("storiesBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "storiesBar"; bar.className = "stories-bar";
      panel.insertBefore(bar, $("chatSearch"));
    }
    const now = Date.now();
    const live = F.stories.filter((s) =>
      !s.expires_at || new Date(s.expires_at).getTime() > now);
    const byUser = {};
    for (const s of live) (byUser[s.user_id] ||= []).push(s);
    bar.innerHTML =
      `<button type="button" class="story-ring story-add" id="storyAddBtn">` +
      `${avatarHtml(state.me)}<span class="story-name">＋ ${esc(t("addStory"))}</span></button>` +
      Object.entries(byUser).map(([uid]) => {
        const p = personById(uid);
        return `<button type="button" class="story-ring" data-story-user="${uid}">` +
          `${avatarHtml(p)}<span class="story-name">${esc(displayName(p))}</span></button>`;
      }).join("");
    $("storyAddBtn").addEventListener("click", addStoryModal);
    bar.querySelectorAll("[data-story-user]").forEach((el) =>
      el.addEventListener("click", () => viewStory(el.dataset.storyUser)));
  }
  function addStoryModal() {
    openModal(t("addStory"),
      `<label><span>${esc(t("storyCaptionPh"))}</span>` +
      `<input type="text" id="storyCaption" maxlength="120"></label>` +
      `<label class="btn btn-primary btn-big" for="storyFile">${esc(t("photoChoose"))}</label>` +
      `<input type="file" id="storyFile" accept="image/*" class="hidden">`);
    $("storyFile").addEventListener("change", async (e) => {
      const file = e.target.files[0]; if (!file) return;
      const caption = $("storyCaption").value.trim();
      let url;
      if (state.demo) {
        url = await new Promise((res) => {
          const r = new FileReader(); r.onload = () => res(r.result);
          r.readAsDataURL(file);
        });
      } else {
        const path = state.me.id + "/story-" + Date.now() + ".jpg";
        const up = await sb.storage.from("avatars").upload(path, file);
        if (up.error) { toast(up.error.message); return; }
        url = sb.storage.from("avatars").getPublicUrl(path).data.publicUrl;
      }
      const row = { user_id: state.me.id, photo_url: url, caption,
        expires_at: new Date(Date.now() + 24 * 3600000).toISOString() };
      if (state.demo) {
        F.stories.unshift({ ...row, id: "s" + Date.now(),
          created_at: new Date().toISOString() });
      } else {
        const { data, error } = await sb.from("stories").insert(row).select().single();
        if (error) { toast(error.message); return; }
        F.stories.unshift(data);
      }
      closeModal(); renderStoriesBar(); toast(t("storyPosted"));
    });
  }
  function viewStory(uid) {
    const items = F.stories.filter((s) => s.user_id === uid);
    if (!items.length) return;
    const p = personById(uid);
    openModal(displayName(p), `<div class="story-viewer">` + items.map((s) =>
      `<img src="${esc(s.photo_url)}" alt="">` +
      (s.caption ? `<p>${esc(s.caption)}</p>` : "") +
      `<p class="meta">${esc(fmtTime(s.created_at))}</p>` +
      (uid === state.me.id
        ? `<button type="button" class="btn btn-small btn-danger" data-del-story="${s.id}">${esc(t("deleteStory"))}</button>` : "")
    ).join("") + `</div>`);
    document.querySelectorAll("[data-del-story]").forEach((el) =>
      el.addEventListener("click", async () => {
        if (!state.demo) await sb.from("stories").delete().eq("id", el.dataset.delStory);
        F.stories = F.stories.filter((s) => s.id !== el.dataset.delStory);
        closeModal(); renderStoriesBar();
      }));
  }

  /* ---------- channels ---------- */
  function channelsModal() {
    const following = new Set(F.channelFollowers
      .filter((f) => f.user_id === state.me.id).map((f) => f.channel_id));
    openModal(t("channels"),
      `<button class="btn btn-primary btn-big" id="channelCreateBtn">＋ ${esc(t("createChannel"))}</button>` +
      (F.channels.length ? F.channels.map((ch) => {
        const posts = F.channelPosts.filter((p) => p.channel_id === ch.id).slice(0, 5);
        const mine = ch.owner_id === state.me.id;
        return `<div class="channel-card"><b>📢 ${esc(ch.name)}</b>` +
          `<p class="meta">${esc(ch.description || "")}</p>` +
          posts.map((p) => `<div class="channel-post">${esc(p.body)}` +
            `<span class="meta"> ${esc(fmtTime(p.created_at))}</span></div>`).join("") +
          (mine
            ? `<div class="nickname-row"><input type="text" id="post-${ch.id}" placeholder="${esc(t("channelPostPh"))}">` +
              `<button type="button" class="btn btn-primary" data-channel-post="${ch.id}">${esc(t("postToChannel"))}</button></div>`
            : `<button type="button" class="btn btn-small" data-channel-follow="${ch.id}">` +
              `${esc(following.has(ch.id) ? t("following") : t("follow"))}</button>`) +
          `</div>`;
      }).join("") : `<div class="empty">${esc(t("noResults"))}</div>`));
    $("channelCreateBtn").addEventListener("click", () => {
      openModal(t("createChannel"),
        `<label><input type="text" id="channelName" placeholder="${esc(t("channelNamePh"))}"></label>` +
        `<label><input type="text" id="channelDesc" placeholder="${esc(t("channelDescPh"))}"></label>` +
        `<button class="btn btn-primary btn-big" id="channelSave">${esc(t("save"))}</button>`);
      $("channelSave").addEventListener("click", async () => {
        const name = $("channelName").value.trim(); if (!name) return;
        const row = { owner_id: state.me.id, name,
          description: $("channelDesc").value.trim() };
        if (state.demo) {
          F.channels.unshift({ ...row, id: "ch" + Date.now(),
            created_at: new Date().toISOString() });
        } else {
          const { data, error } = await sb.from("channels").insert(row).select().single();
          if (error) { toast(error.message); return; }
          F.channels.unshift(data);
        }
        toast(t("channelCreated")); channelsModal();
      });
    });
    document.querySelectorAll("[data-channel-post]").forEach((el) =>
      el.addEventListener("click", async () => {
        const input = $("post-" + el.dataset.channelPost);
        const body = input.value.trim(); if (!body) return;
        const row = { channel_id: el.dataset.channelPost,
          author_id: state.me.id, body };
        if (state.demo) {
          F.channelPosts.unshift({ ...row, id: "cp" + Date.now(),
            created_at: new Date().toISOString() });
        } else {
          const { data, error } = await sb.from("channel_posts").insert(row).select().single();
          if (error) { toast(error.message); return; }
          F.channelPosts.unshift(data);
        }
        channelsModal();
      }));
    document.querySelectorAll("[data-channel-follow]").forEach((el) =>
      el.addEventListener("click", async () => {
        const cid = el.dataset.channelFollow;
        const isFollowing = F.channelFollowers.some((f) =>
          f.channel_id === cid && f.user_id === state.me.id);
        if (!state.demo) {
          const q = isFollowing
            ? sb.from("channel_followers").delete()
                .eq("channel_id", cid).eq("user_id", state.me.id)
            : sb.from("channel_followers").insert({ channel_id: cid, user_id: state.me.id });
          const { error } = await q;
          if (error) { toast(error.message); return; }
        }
        F.channelFollowers = isFollowing
          ? F.channelFollowers.filter((f) => !(f.channel_id === cid && f.user_id === state.me.id))
          : [...F.channelFollowers, { channel_id: cid, user_id: state.me.id }];
        toast(t(isFollowing ? "channelUnfollowed" : "channelFollowed"));
        channelsModal();
      }));
  }

  /* ---------- profile extras: username, privacy, QR, password ---------- */
  function injectProfileExtras() {
    const menu = document.querySelector(".profile-menu");
    if (!menu || menu.dataset.feat) return;
    menu.dataset.feat = "1";
    menu.insertAdjacentHTML("beforeend",
      `<button type="button" class="profile-menu-btn" data-profile-panel="privacy">` +
      `<span>🔒 ${esc(t("privacy"))}</span><span>›</span></button>` +
      `<button type="button" class="profile-menu-btn" id="myQrBtn">` +
      `<span>🔳 ${esc(t("myQr"))}</span><span>›</span></button>` +
      `<button type="button" class="profile-menu-btn" id="channelsBtn">` +
      `<span>📢 ${esc(t("channels"))}</span><span>›</span></button>` +
      `<button type="button" class="profile-menu-btn" id="callHistoryBtn">` +
      `<span>📞 ${esc(t("callHistory"))}</span><span>›</span></button>`);
    const form = $("profileForm");
    form.insertAdjacentHTML("beforeend", `
      <div class="profile-panel hidden" id="panel-privacy">
        <label><span>${esc(t("usernameLabel"))}</span>
          <input type="text" id="profileUsername" placeholder="${esc(t("usernamePh"))}"></label>
        <label class="privacy-row"><input type="checkbox" id="privacyHideLastSeen">
          <span>${esc(t("hideLastSeen"))}</span></label>
        <label class="privacy-row"><input type="checkbox" id="privacyHideOnline">
          <span>${esc(t("hideOnline"))}</span></label>
        <label class="privacy-row"><input type="checkbox" id="privacyDisableSeen">
          <span>${esc(t("disableSeen"))}</span></label>
        <label class="privacy-row"><input type="checkbox" id="privacyNotifSound">
          <span>${esc(t("notifSound"))}</span></label>
        <button class="btn btn-primary btn-big" type="submit">${esc(t("save"))}</button>
        <hr>
        <label><span>${esc(t("newPassword"))}</span>
          <input type="password" id="newPasswordInput" minlength="6" autocomplete="new-password"></label>
        <button type="button" class="btn btn-big" id="changePasswordBtn">${esc(t("changePassword"))}</button>
      </div>`);
    menu.querySelector('[data-profile-panel="privacy"]')
      .addEventListener("click", () => openProfileSheet("privacy"));
    $("myQrBtn").addEventListener("click", qrModal);
    $("channelsBtn").addEventListener("click", channelsModal);
    $("callHistoryBtn").addEventListener("click", () => callHistoryModal({ is_group: true, memberIds: [] }));
    $("changePasswordBtn").addEventListener("click", async () => {
      const pw = $("newPasswordInput").value;
      if (pw.length < 6) { toast(t("newPassword")); return; }
      if (state.demo) { toast(t("passwordChanged") + " (Demo)"); return; }
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) { toast(error.message); return; }
      $("newPasswordInput").value = "";
      toast(t("passwordChanged"));
    });
  }
  function qrModal() {
    const un = state.me.username || "";
    const link = location.origin + location.pathname +
      (un ? "?u=" + encodeURIComponent(un) : "");
    const qr = "https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=" +
      encodeURIComponent(link);
    openModal(t("myQr"),
      `<div class="qr-box"><img src="${qr}" alt="QR">` +
      `<p><b>${esc(displayName(state.me))}</b>` +
      `${un ? ` <span class="username-label">${esc(un)}</span>` : ""}</p>` +
      `<p class="meta">${esc(t("qrHint"))}</p>` +
      `<label><span>${esc(t("addByUsername"))}</span>` +
      `<input type="text" id="addUsernameInput" placeholder="@username"></label>` +
      `<button class="btn btn-primary btn-big" id="addUsernameBtn">${esc(t("chatBtn"))}</button></div>`);
    $("addUsernameBtn").addEventListener("click", () => {
      const q = $("addUsernameInput").value.trim().toLowerCase().replace(/^@/, "");
      const p = state.people.find((x) => x.username === q);
      if (!p) { toast(t("noResults")); return; }
      closeModal(); openPersonProfile(p.id);
    });
  }

  /* ---------- admin panel ---------- */
  function injectAdmin() {
    if (state.me?.role !== "admin") return;
    if ($("tab-admin")) { renderAdmin(); return; }
    const section = document.createElement("section");
    section.id = "tab-admin"; section.className = "tab-panel hidden";
    section.innerHTML = `<div class="panel-head"><h2>🛡 ${esc(t("admin"))}</h2></div>` +
      `<div id="adminBody"></div>`;
    $("appView").insertBefore(section, document.querySelector(".tabbar"));
    const btn = document.createElement("button");
    btn.className = "tab"; btn.dataset.tab = "admin";
    btn.innerHTML = `<span class="tab-ico">🛡</span><span>${esc(t("admin"))}</span>`;
    btn.addEventListener("click", () => { state.tab = "admin"; render(); });
    document.querySelector(".tabbar").appendChild(btn);
    renderAdmin();
  }
  async function renderAdmin() {
    const body = $("adminBody"); if (!body || state.me?.role !== "admin") return;
    const all = [state.me, ...state.people];
    const weekAgo = Date.now() - 7 * 86400000;
    const active = all.filter((p) => p.last_seen_at &&
      new Date(p.last_seen_at).getTime() > weekAgo).length;
    const online = all.filter((p) => isOnline(p)).length;
    let msgCount = Object.values(state.messages).flat().length;
    let storageBytes = 0;
    if (!state.demo) {
      const mc = await sb.from("messages").select("id", { count: "exact", head: true });
      if (!mc.error && mc.count != null) msgCount = mc.count;
      const sz = await sb.from("messages").select("attachment_size")
        .not("attachment_size", "is", null).limit(1000);
      if (!sz.error) storageBytes = sz.data.reduce((a, r) => a + (r.attachment_size || 0), 0);
    }
    /* state.conversations now holds only my own chats; admin group
       moderation data is fetched here, in the Admin tab only, so
       other people's chats never appear in the admin's chat list. */
    let groups = state.conversations.filter((c) => c.is_group);
    if (!state.demo && state.me.role === "admin") {
      const gq = await sb.from("conversations")
        .select("id,title,is_group,created_at").eq("is_group", true);
      if (!gq.error && gq.data.length) {
        const mq = await sb.from("conversation_members")
          .select("conversation_id")
          .in("conversation_id", gq.data.map((g) => g.id));
        const counts = {};
        if (!mq.error) for (const m of mq.data)
          counts[m.conversation_id] = (counts[m.conversation_id] || 0) + 1;
        groups = gq.data.map((g) => ({
          ...g, memberIds: Array(counts[g.id] || 0).fill(null) }));
      } else if (!gq.error) groups = [];
    }
    body.innerHTML = `
      <div class="admin-grid">
        <div class="admin-stat"><b>${all.length}</b><span>${esc(t("adminUsers"))}</span></div>
        <div class="admin-stat"><b>${active}</b><span>${esc(t("adminActive7d"))}</span></div>
        <div class="admin-stat"><b>${online}</b><span>${esc(t("adminOnline"))}</span></div>
        <div class="admin-stat"><b>${msgCount}</b><span>${esc(t("adminMessages"))}</span></div>
        <div class="admin-stat"><b>${(storageBytes / 1048576).toFixed(1)} MB</b><span>${esc(t("adminStorage"))}</span></div>
        <div class="admin-stat"><b>${groups.length}</b><span>${esc(t("adminGroups"))}</span></div>
      </div>
      <h3>${esc(t("adminReports"))}</h3>
      <div class="admin-list">${F.reports.length ? F.reports.map((r) =>
        `<div class="admin-row"><span>${esc(displayName(personById(r.reported_id)))}</span>` +
        `<span class="meta">${esc(r.reason || "")}</span>` +
        `<span class="meta">${esc(fmtTime(r.created_at))}</span></div>`).join("")
        : `<div class="empty">${esc(t("noResults"))}</div>`}</div>
      <h3>${esc(t("adminUsers"))}</h3>
      <div class="admin-list">${all.map((p) =>
        `<div class="admin-row">${avatarHtml(p)}<span>${esc(displayName(p))}` +
        `${p.username ? ` <span class="username-label">${esc(p.username)}</span>` : ""}` +
        `${p.banned ? ` <b>${esc(t("banned"))}</b>` : ""}</span>` +
        (p.id === state.me.id ? "" :
          `<button type="button" class="btn btn-small ${p.banned ? "" : "btn-danger"}" ` +
          `data-ban="${p.id}">${esc(t(p.banned ? "unban" : "ban"))}</button>`) +
        `</div>`).join("")}</div>
      <h3>${esc(t("adminGroups"))}</h3>
      <div class="admin-list">${groups.length ? groups.map((g) =>
        `<div class="admin-row"><span>${esc(g.title || convTitle(g))}</span>` +
        `<span class="meta">${g.memberIds.length}</span></div>`).join("")
        : `<div class="empty">${esc(t("noResults"))}</div>`}</div>`;
    body.querySelectorAll("[data-ban]").forEach((el) =>
      el.addEventListener("click", async () => {
        const p = personById(el.dataset.ban);
        const next = !p.banned;
        if (!state.demo) {
          const { error } = await sb.from("profiles")
            .update({ banned: next }).eq("id", p.id);
          if (error) { toast(error.message); return; }
        }
        p.banned = next; renderAdmin();
        toast(t(next ? "banned" : "unban") + ": " + displayName(p));
      }));
  }

  /* ---------- render wrap: stories, admin, extras, notifications ---------- */
  const _render = render;
  render = function () {
    _render();
    if (!state.me) return;
    buildSendExtras();
    injectProfileExtras();
    renderStoriesBar();
    injectAdmin();
    if (state.tab === "admin") {
      for (const name of ["chats", "people", "jobs", "profile"])
        $("tab-" + name).classList.add("hidden");
      $("tab-admin")?.classList.remove("hidden");
      document.querySelectorAll(".tabbar .tab").forEach((el) =>
        el.classList.toggle("active", el.dataset.tab === "admin"));
      renderAdmin();
    }
    notifyNewMessages();
  };
  function notifyNewMessages() {
    const ids = new Set();
    let fresh = null;
    for (const [cid, msgs] of Object.entries(state.messages)) {
      for (const m of msgs) {
        ids.add(m.id);
        if (F.seenMsgIds && !F.seenMsgIds.has(m.id) &&
            m.sender_id !== state.me.id && state.openChatId !== cid)
          fresh = m;
      }
    }
    if (F.seenMsgIds && fresh) {
      beep();
      toast(t("newMessageNotif") + ": " +
        displayName(personById(fresh.sender_id)));
    }
    F.seenMsgIds = ids;
  }
  const _renderPeople = renderPeople;
  renderPeople = function () {
    _renderPeople();
    document.querySelectorAll('[data-person="ai-helper"]').forEach((el) =>
      el.closest(".person-row")?.remove());
  };
  const _renderChats = renderChats;
  renderChats = function () { _renderChats(); renderStoriesBar(); notifyNewMessages(); };

  /* ---------- calls: history, duration, missed, camera/speaker ---------- */
  async function logCall(peerId, video, status) {
    const row = { caller_id: state.me.id, callee_id: peerId, video, status,
      conversation_id: state.openChatId && state.openChatId !== "ai-bot"
        ? state.openChatId : null,
      created_at: new Date().toISOString() };
    if (state.demo) {
      F.calls.unshift({ ...row, id: "call" + Date.now(), duration_seconds: 0 });
      return F.calls[0].id;
    }
    const { data, error } = await sb.from("calls").insert(row).select().single();
    if (error) return null;
    F.calls.unshift(data);
    return data.id;
  }
  async function finishCallLog(status) {
    if (!F.callLogId) return;
    const duration = F.callAnswered
      ? Math.round((Date.now() - F.callStartedAt) / 1000) : 0;
    const patch = { status, duration_seconds: duration,
      ended_at: new Date().toISOString() };
    const row = F.calls.find((x) => x.id === F.callLogId);
    if (row) Object.assign(row, patch);
    if (!state.demo)
      await sb.from("calls").update(patch).eq("id", F.callLogId);
    F.callLogId = null; F.callAnswered = false;
    clearInterval(F.callTimer);
    const timer = $("callTimer"); if (timer) timer.textContent = "";
  }
  const _startCall = startCall;
  startCall = async function (video) {
    const c = convById(state.openChatId);
    await _startCall(video);
    if (c && !c.is_group && !state.demo && callState.peerId) {
      F.callStartedAt = Date.now(); F.callAnswered = false;
      F.callLogId = await logCall(callState.peerId, video, "ringing");
      buildCallExtras();
    }
  };
  const _acceptCall = acceptCall;
  acceptCall = async function () {
    F.callAnswered = true; F.callStartedAt = Date.now();
    await _acceptCall();
    buildCallExtras(); startCallTimer();
  };
  const _endCall = endCall;
  endCall = function (notify = true) {
    const wasAnswered = F.callAnswered;
    finishCallLog(wasAnswered ? "ended" : "missed");
    _endCall(notify);
  };
  function startCallTimer() {
    clearInterval(F.callTimer);
    F.callTimer = setInterval(() => {
      const el = $("callTimer"); if (!el) return;
      const s = Math.round((Date.now() - F.callStartedAt) / 1000);
      el.textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
    }, 1000);
  }
  function buildCallExtras() {
    const box = $("callExtraActions");
    if (!box || box.dataset.feat) return;
    box.dataset.feat = "1";
    box.innerHTML =
      `<button type="button" class="btn" id="callCameraBtn">🎥 ${esc(t("cameraOff"))}</button>` +
      `<button type="button" class="btn" id="callSpeakerBtn">🔊 ${esc(t("speaker"))}</button>`;
    $("callCameraBtn").addEventListener("click", (e) => {
      let on = true;
      callState.stream?.getVideoTracks().forEach((tr) => { tr.enabled = !tr.enabled; on = tr.enabled; });
      e.currentTarget.textContent = "🎥 " + t(on ? "cameraOff" : "cameraOn");
    });
    $("callSpeakerBtn").addEventListener("click", async () => {
      const v = $("remoteVideo");
      try {
        if (v.setSinkId) await v.setSinkId("");
        v.muted = false; v.volume = 1;
        toast(t("speaker"));
      } catch (e) { toast(t("speaker")); }
    });
  }
  /* Incoming call: sound + missed entry if never answered. */
  const _showCallUi = showCallUi;
  showCallUi = function (person, status, incoming = false) {
    _showCallUi(person, status, incoming);
    buildCallExtras();
    if (incoming) {
      beep();
      toast(t("incomingCallNotif") + ": " + displayName(person));
      F.callStartedAt = Date.now(); F.callAnswered = false;
      const peerId = person?.id;
      setTimeout(async () => {
        if (!F.callAnswered && callState.pendingOffer) {
          await logCall(peerId, callState.video, "missed");
        }
      }, 45000);
    }
  };
  /* Connected = answered (outgoing). */
  setInterval(() => {
    if (callState.pc?.connectionState === "connected" && !F.callAnswered) {
      F.callAnswered = true; F.callStartedAt = Date.now(); startCallTimer();
      if (F.callLogId && !state.demo)
        sb.from("calls").update({ status: "answered" }).eq("id", F.callLogId)
          .then(() => {}, () => {});
    }
  }, 1000);

  /* app.js bound some buttons to the original function references;
     rebind them to the wrapped versions. */
  const rebind = (id, fn) => {
    const el = $(id); if (!el) return;
    const clone = el.cloneNode(true);
    el.replaceWith(clone);
    clone.addEventListener("click", fn);
  };
  rebind("chatMenuBtn", () => openChatMenu());
  rebind("voiceCallBtn", () => startCall(false));
  rebind("videoCallBtn", () => startCall(true));
  rebind("callAccept", () => acceptCall());
  rebind("callHangup", () => endCall(true));
  buildSendExtras();
  injectProfileExtras();
  /* app.js init() may finish before this file loads (demo), so re-run
     seeding + render once here if already signed in. */
  if (state.me) { seedDemo(); ensureAiChat(); checkBanned(); render(); }
  else {
    const bootTimer = setInterval(() => {
      if (state.me) {
        clearInterval(bootTimer);
        seedDemo(); ensureAiChat(); checkBanned(); render();
      }
    }, 800);
    setTimeout(() => clearInterval(bootTimer), 60000);
  }
})();
