"use strict";
/* MyLine News + Q&A: two sections for Myanmar workers in Thailand —
   📄 Documents (passport / visa / work permit) and 💼 Jobs.
   Lives inside the Jobs tab as segmented sections:
   [💼 အလုပ်များ listings] [📰 သတင်း news] [❓ Q&A].
   News: admin posts (button always visible; non-admins get a clear
   explanation), everyone reads / reacts ❤️ / comments.
   Q&A: anyone asks; Harayo AI auto-answers first (rule-based Burmese
   knowledge base below, is_ai=true), people can also answer,
   asker/admin marks best answer. If the AI is unsure it asks a
   clarifying question instead of guessing.
   Tables: news_posts, news_reactions, news_comments,
           qa_questions, qa_answers (supabase/news-qa.sql).
   Tolerant until the SQL is run: sections show empty, no crash. */
(function () {
  const N = {
    section: "listings",      // listings | news | qa
    newsCat: "all",           // all | documents | jobs
    qaCat: "all",
    posts: [], reactions: [], comments: [],
    questions: [], answers: [],
    openComments: new Set(), openQa: new Set(),
    loadedFor: null, loading: false
  };
  state.newsPosts = N.posts; state.qaQuestions = N.questions;
  const isAdmin = () => state.me && state.me.role === "admin";
  const catLabel = (c) => c === "documents" ? t("catDocuments") : t("catJobs");
  const catClass = (c) => c === "documents" ? "cat-doc" : "cat-job";

  /* ---------------- demo seed ---------------- */
  function seedDemo() {
    const now = Date.now(), h = 3600000;
    N.posts = [
      { id: "n1", author_id: "me", category: "documents", pinned: true,
        title: "ပတ်စ်ပို့ / CI စာအုပ် သက်တမ်းတိုးနည်း (Demo)",
        body: "စာအုပ် သက်တမ်းမကုန်ခင် အနည်းဆုံး ၆ လ ကြိုပြီး သက်တမ်းတိုးပါ။\nလိုအပ်တာတွေ — စာအုပ်အဟောင်း၊ work permit၊ ဓာတ်ပုံ၊ အလုပ်ရှင် စာရွက်စာတမ်း။\nအသေးစိတ်ကို Q&A မှာ မေးလို့ရပါတယ်။ (Demo သတင်း)",
        image_url: "", link_url: "", created_at: new Date(now - 2 * h).toISOString() },
      { id: "n2", author_id: "me", category: "documents", pinned: false,
        title: "ဗီဇာ + Work Permit သက်တမ်းတိုး သတိပေးချက် (Demo)",
        body: "ဗီဇာနဲ့ work permit သက်တမ်း ကုန်ခါနီးရင် ရက်လွန်ဒဏ်ကြေး မကျအောင် ကြိုတင် ဆောင်ရွက်ပါ။ သက်တမ်းကုန်ရက်ကို စာအုပ်ထဲမှာ စစ်ကြည့်ပါ။ (Demo သတင်း)",
        image_url: "", link_url: "", created_at: new Date(now - 9 * h).toISOString() },
      { id: "n3", author_id: "me", category: "jobs", pinned: false,
        title: "Rayong စက်ရုံတွေ လူသစ် ခေါ်နေပါတယ် (Demo)",
        body: "ထုတ်လုပ်ရေး ဝန်ထမ်း ကျား/မ အများအပြား လိုနေပါတယ်။ စာရွက်စာတမ်း အပြည့်အစုံ ရှိရမည်။ အသေးစိတ်ကို အလုပ်များ အပိုင်းမှာ ကြည့်ပါ။ (Demo သတင်း)",
        image_url: "", link_url: "", created_at: new Date(now - 26 * h).toISOString() }
    ];
    N.reactions = [
      { post_id: "n1", user_id: "p2", reaction: "❤️" },
      { post_id: "n1", user_id: "p4", reaction: "❤️" },
      { post_id: "n3", user_id: "p1", reaction: "❤️" }
    ];
    N.comments = [
      { id: "nc1", post_id: "n1", user_id: "p2", body: "ကျေးဇူးပါ၊ အသုံးဝင်တယ်",
        created_at: new Date(now - 1 * h).toISOString() }
    ];
    N.questions = [
      { id: "q1", asker_id: "p2", category: "documents",
        title: "ဗီဇာ သက်တမ်းတိုးဖို့ ဘာတွေ လိုလဲ",
        body: "ဒီလကုန် သက်တမ်းကုန်တော့မယ်၊ ဘာတွေ ပြင်ထားရမလဲ။",
        created_at: new Date(now - 5 * h).toISOString() },
      { id: "q2", asker_id: "p1", category: "jobs",
        title: "Chonburi မှာ အဆောင်ပါတဲ့ အလုပ် ရှိလား",
        body: "", created_at: new Date(now - 30 * h).toISOString() }
    ];
    N.answers = [
      { id: "a1", question_id: "q1", user_id: "p5", is_best: true,
        body: "ပတ်စ်ပို့/CI စာအုပ်၊ work permit၊ ဓာတ်ပုံနဲ့ အလုပ်ရှင်ဘက်က စာရွက်တွေ လိုပါတယ်။ သက်တမ်းမကုန်ခင် ကြိုလုပ်ပါ။",
        created_at: new Date(now - 4 * h).toISOString() },
      { id: "a2", question_id: "q1", user_id: "me", is_best: false,
        body: "မသေချာရင် ကိုယ့်အလုပ်ရုံ HR ကို အရင်မေးကြည့်ပါ။",
        created_at: new Date(now - 3 * h).toISOString() },
      { id: "a3", question_id: "q2", user_id: "me", is_best: false, is_ai: true,
        body: "🤖 Harayo AI: Chonburi အဆောင်ပါတဲ့ အလုပ်တွေကို အလုပ်များ အပိုင်းမှာ ကြည့်ပါ။ အလုပ်မလျှောက်ခင် လစာ၊ OT၊ အဆောင်ခ၊ စာရွက်စာတမ်း လိုအပ်ချက်ကို သေချာမေးပါ။ ပွဲစားကို ပိုက်ဆံ အများကြီး ကြိုမပေးပါနဲ့။",
        created_at: new Date(now - 29 * h).toISOString() }
    ];
    syncState();
  }
  function syncState() {
    state.newsPosts = N.posts; state.qaQuestions = N.questions;
  }

  /* ---------------- data ---------------- */
  async function loadNewsQa() {
    if (!state.me || N.loading || N.loadedFor === state.me.id) return;
    if (state.demo) { seedDemo(); N.loadedFor = state.me.id; renderNewsQa(); return; }
    N.loading = true;
    try {
      const [posts, reactions, comments, questions, answers] = await Promise.all([
        sb.from("news_posts").select("*")
          .order("pinned", { ascending: false })
          .order("created_at", { ascending: false }).limit(100),
        sb.from("news_reactions").select("*"),
        sb.from("news_comments").select("*")
          .order("created_at", { ascending: true }).limit(500),
        sb.from("qa_questions").select("*")
          .order("created_at", { ascending: false }).limit(100),
        sb.from("qa_answers").select("*")
          .order("created_at", { ascending: true }).limit(500)
      ]);
      // Tolerant: empty until supabase/news-qa.sql has been run.
      N.posts = posts.error ? [] : posts.data;
      N.reactions = reactions.error ? [] : reactions.data;
      N.comments = comments.error ? [] : comments.data;
      N.questions = questions.error ? [] : questions.data;
      N.answers = answers.error ? [] : answers.data;
      N.loadedFor = state.me.id;
      syncState(); renderNewsQa();
    } catch (e) { /* best-effort */ }
    finally { N.loading = false; }
  }
  async function reload() { N.loadedFor = null; await loadNewsQa(); }

  /* ---------------- UI shell (injected into Jobs tab) ---------------- */
  function ensureShell() {
    const tab = $("tab-jobs");
    if (!tab || $("jobsSeg")) return;
    const head = tab.querySelector(".panel-head");
    const seg = document.createElement("div");
    seg.className = "jobs-seg"; seg.id = "jobsSeg"; seg.setAttribute("role", "tablist");
    seg.innerHTML = ["listings", "news", "qa"].map((s) =>
      `<button type="button" class="jobs-seg-btn" data-jobs-seg="${s}"></button>`).join("");
    head.after(seg);
    const hint = document.createElement("div");
    hint.id = "jobsHint"; hint.className = "section-hint hidden";
    seg.after(hint);
    const list = $("jobList");
    const wrap = document.createElement("div"); wrap.id = "jobsSection";
    list.before(wrap); wrap.appendChild(list);
    const news = document.createElement("div");
    news.id = "newsSection"; news.className = "hidden";
    news.innerHTML = `<div class="chips" id="newsCatChips"></div><div id="newsList" class="list"></div>`;
    wrap.after(news);
    const qa = document.createElement("div");
    qa.id = "qaSection"; qa.className = "hidden";
    qa.innerHTML = `<div class="chips" id="qaCatChips"></div><div id="qaList" class="list"></div>`;
    news.after(qa);
    seg.querySelectorAll("[data-jobs-seg]").forEach((el) =>
      el.addEventListener("click", () => { N.section = el.dataset.jobsSeg; renderNewsQa(); }));
    // Header action button follows the section.
    $("newJobBtn").addEventListener("click", (e) => {
      if (N.section === "listings") return; // app.js openJobForm
      e.stopImmediatePropagation(); e.preventDefault();
      if (N.section === "news") openNewsForm(); else openQaForm();
    }, true);
  }
  function catChips(elId, current, onPick) {
    const el = $(elId); if (!el) return;
    el.innerHTML = ["all", "documents", "jobs"].map((c) =>
      `<button type="button" class="chip${c === current ? " active" : ""}" data-cat="${c}">${
        c === "all" ? t("catAll") : catLabel(c)}</button>`).join("");
    el.querySelectorAll("[data-cat]").forEach((b) =>
      b.addEventListener("click", () => onPick(b.dataset.cat)));
  }

  /* ---------------- news ---------------- */
  const postReactions = (id) => N.reactions.filter((r) => r.post_id === id);
  const postComments = (id) => N.comments.filter((c) => c.post_id === id);
  function renderNews() {
    catChips("newsCatChips", N.newsCat, (c) => { N.newsCat = c; renderNews(); });
    const posts = N.posts.filter((p) => N.newsCat === "all" || p.category === N.newsCat);
    $("newsList").innerHTML = posts.length ? posts.map((p) => {
      const author = personById(p.author_id);
      const reacts = postReactions(p.id);
      const mine = reacts.some((r) => r.user_id === state.me.id);
      const comments = postComments(p.id);
      const open = N.openComments.has(p.id);
      const canDelete = isAdmin() || p.author_id === state.me.id;
      return `<article class="news-card">
        <div class="news-top">
          <span class="cat-badge ${catClass(p.category)}">${catLabel(p.category)}</span>
          ${p.pinned ? `<span class="pin-tag">${t("pinnedTag")}</span>` : ""}
          <span class="row-time">${esc(fmtTime(p.created_at))}</span>
        </div>
        <h3 class="news-title">${esc(p.title)}</h3>
        ${p.image_url ? `<img class="news-img" src="${esc(p.image_url)}" alt="" loading="lazy">` : ""}
        <p class="news-body">${esc(p.body)}</p>
        ${p.link_url ? `<a class="news-source" href="${esc(p.link_url)}" target="_blank" rel="noopener">${t("newsSource")}</a>` : ""}
        <p class="meta">${esc(displayName(author))}</p>
        <div class="news-actions">
          <button type="button" class="btn btn-small${mine ? " btn-primary" : ""}" data-news-react="${p.id}">❤️ ${reacts.length || ""} ${t("reactLove")}</button>
          <button type="button" class="btn btn-small" data-news-comments="${p.id}">💬 ${comments.length || ""} ${t("commentsBtn")}</button>
          ${canDelete ? `<button type="button" class="btn btn-small btn-ghost danger" data-news-delete="${p.id}">${t("delete")}</button>` : ""}
        </div>
        ${open ? `<div class="news-comments">
          ${comments.length ? comments.map((c) => `<div class="qa-answer">
              <p class="qa-answer-body">${esc(c.body)}</p>
              <p class="meta">${esc(displayName(personById(c.user_id)))} · ${esc(fmtTime(c.created_at))}
              ${(isAdmin() || c.user_id === state.me.id) ? ` · <button type="button" class="link-btn danger" data-comment-delete="${c.id}">${t("delete")}</button>` : ""}</p>
            </div>`).join("") : `<p class="meta">${t("noComments")}</p>`}
          <form class="qa-answer-form" data-comment-form="${p.id}">
            <input type="text" maxlength="500" placeholder="${esc(t("commentPh"))}">
            <button class="btn btn-small btn-primary" type="submit">${t("commentSend")}</button>
          </form>
        </div>` : ""}
      </article>`;
    }).join("") : `<div class="empty">${t("newsEmpty")}</div>`;
    const on = (sel, fn) => document.querySelectorAll(sel).forEach((el) =>
      el.addEventListener("click", () => fn(el)));
    on("[data-news-react]", (el) => toggleReact(el.dataset.newsReact));
    on("[data-news-comments]", (el) => {
      const id = el.dataset.newsComments;
      N.openComments.has(id) ? N.openComments.delete(id) : N.openComments.add(id);
      renderNews();
    });
    on("[data-news-delete]", (el) => deletePost(el.dataset.newsDelete));
    on("[data-comment-delete]", (el) => deleteComment(el.dataset.commentDelete));
    document.querySelectorAll("[data-comment-form]").forEach((form) =>
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        addComment(form.dataset.commentForm, form.querySelector("input").value.trim());
      }));
  }
  async function toggleReact(postId) {
    const mine = N.reactions.find((r) => r.post_id === postId && r.user_id === state.me.id);
    if (state.demo) {
      N.reactions = mine ? N.reactions.filter((r) => r !== mine)
        : [...N.reactions, { post_id: postId, user_id: state.me.id, reaction: "❤️" }];
      renderNews(); return;
    }
    const { error } = mine
      ? await sb.from("news_reactions").delete()
          .eq("post_id", postId).eq("user_id", state.me.id)
      : await sb.from("news_reactions")
          .insert({ post_id: postId, user_id: state.me.id, reaction: "❤️" });
    if (error) { toast(error.message); return; }
    await reload();
  }
  async function addComment(postId, body) {
    if (!body) return;
    if (state.demo) {
      N.comments.push({ id: "nc" + Date.now(), post_id: postId, user_id: state.me.id,
        body, created_at: new Date().toISOString() });
      renderNews(); return;
    }
    const { error } = await sb.from("news_comments")
      .insert({ post_id: postId, user_id: state.me.id, body });
    if (error) { toast(error.message); return; }
    await reload();
  }
  async function deleteComment(id) {
    if (state.demo) { N.comments = N.comments.filter((c) => c.id !== id); renderNews(); return; }
    const { error } = await sb.from("news_comments").delete().eq("id", id);
    if (error) { toast(error.message); return; }
    await reload();
  }
  async function deletePost(id) {
    if (state.demo) { N.posts = N.posts.filter((p) => p.id !== id); syncState(); renderNews(); toast(t("deleted") + " (Demo)"); return; }
    const { error } = await sb.from("news_posts").delete().eq("id", id);
    if (error) { toast(error.message); return; }
    await reload(); toast(t("deleted"));
  }
  function openNewsForm() {
    if (!isAdmin()) { toast(t("newsAdminOnly")); return; }
    openModal(t("newsFormTitle"), `
      <label>${t("newsCatLabel")}
        <select id="newsCat">
          <option value="documents">${t("catDocuments")}</option>
          <option value="jobs">${t("catJobs")}</option>
        </select></label>
      <label>${t("newsTitleLabel")}
        <input type="text" id="newsTitle" maxlength="200" placeholder="${esc(t("newsTitlePh"))}"></label>
      <label>${t("newsBodyLabel")}
        <textarea id="newsBody" rows="6" maxlength="5000" placeholder="${esc(t("newsBodyPh"))}"></textarea></label>
      <label>${t("newsImageLabel")}<input type="url" id="newsImage" placeholder="https://…"></label>
      <label>${t("newsLinkLabel")}<input type="url" id="newsLink" placeholder="https://…"></label>
      <label class="show-password"><input type="checkbox" id="newsPinned"> ${t("newsPinnedLabel")}</label>
      <button id="newsCreate" class="btn btn-primary btn-big">${t("newsPublish")}</button>
      <p id="newsError" class="error"></p>`);
    $("newsCat").value = N.newsCat === "jobs" ? "jobs" : "documents";
    $("newsCreate").addEventListener("click", async () => {
      const row = {
        author_id: state.me.id, category: $("newsCat").value,
        title: $("newsTitle").value.trim(), body: $("newsBody").value.trim(),
        image_url: $("newsImage").value.trim(), link_url: $("newsLink").value.trim(),
        pinned: $("newsPinned").checked
      };
      if (!row.title || !row.body) { $("newsError").textContent = t("newsTitleRequired"); return; }
      if (state.demo) {
        N.posts.unshift({ id: "n" + Date.now(), ...row, created_at: new Date().toISOString() });
        N.posts.sort((a, b) => (b.pinned - a.pinned) ||
          String(b.created_at).localeCompare(String(a.created_at)));
        syncState(); closeModal(); renderNews(); toast(t("newsPosted") + " (Demo)"); return;
      }
      const { error } = await sb.from("news_posts").insert(row);
      if (error) { $("newsError").textContent = error.message; return; }
      await reload(); closeModal(); toast(t("newsPosted"));
    });
  }


  /* ---------------- Harayo AI auto-answer (rule-based) ----------------
     Burmese-first answers about documents / jobs for Myanmar workers
     in Thailand. No external API, no cost. If no topic matches well,
     it asks a clarifying question rather than guessing. Answers stay
     under the qa_answers 1000-char limit. General information only —
     every answer ends with a check-with-HR/immigration note. */
  const AI_NOTE = "\n\n⚠️ အထွေထွေ အချက်အလက်သာဖြစ်လို့ နောက်ဆုံးစည်းမျဉ်းကို ကိုယ့်အလုပ်ရုံ HR / Immigration မှာ စစ်ဆေးပါ။";
  const AI_TOPICS = [
    { keys: ["ci စာအုပ်","ci book","certificate of identity","စီအိုင်"," ci ","ciသက်တမ်း","ci သက်တမ်း"],
      a: "CI (Certificate of Identity) စာအုပ် သက်တမ်းတိုးဖို့ လိုတာတွေ —\n၁) စာအုပ်အဟောင်း / permit စာရွက် / ငွေချေပြေစာ\n၂) permit အသစ် စာရွက်\n၃) မှတ်ပုံတင်\n၄) အိမ်ထောင်စုစာရင်း\n၅) UID / smart card ရှိရင် (မရှိလည်း ရပါတယ်)\n၆) ကိုယ်တစ်ဝက် ဓာတ်ပုံ\nQR code ဖတ်လို့ရတဲ့ စာရွက်တွေ ဖြစ်ရမယ်။ သက်တမ်းမကုန်ခင် ကြိုလုပ်ပါ။" },
    { keys: ["ပတ်စ်ပို့ ပျောက်","passport ပျောက်","passport lost","စာအုပ်ပျောက်","ပျောက်သွား"],
      a: "စာအုပ် ပျောက်ရင် —\n၁) ရဲစခန်းမှာ ပျောက်ဆုံးကြောင်း အရင် တိုင်ချက်ဖွင့်ပါ (ပြေစာ သိမ်းထားပါ)\n၂) အလုပ်ရုံ HR ကို ချက်ချင်း အကြောင်းကြားပါ\n၃) မြန်မာသံရုံး / CI စင်တာမှာ စာအုပ်အသစ် လျှောက်ပါ\n၄) visa + work permit ကို စာအုပ်အသစ်ထဲ ပြန်ထည့်ဖို့ Immigration သွားရပါမယ်\nစာအုပ်မိတ္တူ / ဓာတ်ပုံ ရှိရင် ယူသွားပါ၊ ပိုမြန်ပါတယ်။" },
    { keys: ["ပတ်စ်ပို့","passport","စာအုပ် သက်တမ်း","သက်တမ်းတိုး"],
      a: "ပတ်စ်ပို့ / စာအုပ် သက်တမ်းတိုးတာ သက်တမ်းမကုန်ခင် အနည်းဆုံး ၆ လ ကြိုလုပ်တာ အကောင်းဆုံးပါ။\nလိုတာတွေ — စာအုပ်အဟောင်း၊ work permit၊ မှတ်ပုံတင်၊ အိမ်ထောင်စုစာရင်း၊ ဓာတ်ပုံ၊ အလုပ်ရှင် စာရွက်စာတမ်း။\nသက်တမ်းကုန်ရက်ကို စာအုပ်ထဲမှာ အရင် စစ်ကြည့်ပါ။ အလုပ်ရုံက လုပ်ပေးလား HR ကို မေးပါ။" },
    { keys: ["ရက်လွန်","overstay","ဗီဇာ ကုန်","visa ကုန်","သက်တမ်းလွန်"],
      a: "ဗီဇာ ရက်လွန်နေရင် မစောင့်ပါနဲ့ — Immigration ကို အမြန်သွားပြီး ရှင်းပါ။\nရက်လွန်ဒဏ်ကြေးက တစ်ရက် ၅၀၀ ဘတ်၊ အများဆုံး ၂၀,၀၀၀ ဘတ်အထိ ရှိတတ်ပါတယ်။\nကြာလေ အန္တရာယ်များလေပါ — အဖမ်းခံရရင် ပြည်နှင်ဒဏ် + ပြန်ဝင်ခွင့် ပိတ်တာ ဖြစ်နိုင်ပါတယ်။ အလုပ်ရုံ HR ကို အရင် အကြောင်းကြားပါ။" },
    { keys: ["ဗီဇာ","visa","non-la","non la"],
      a: "ဗီဇာ သက်တမ်းတိုးဖို့ လိုတာတွေ —\n၁) ပတ်စ်ပို့ / CI စာအုပ် (သက်တမ်း ကျန်ရမယ်)\n၂) work permit\n၃) ဓာတ်ပုံ\n၄) အလုပ်ရှင် စာရွက်စာတမ်း (ကုမ္ပဏီ စာရွက်၊ အလုပ်ခန့်စာ)\nဗီဇာနဲ့ work permit သက်တမ်း နှစ်ခုလုံး စစ်ပါ။ သက်တမ်းမကုန်ခင် ကြိုလုပ်ရင် ရက်လွန်ဒဏ် မကျပါဘူး။" },
    { keys: ["work permit","ပါမစ်","အလုပ်လုပ်ခွင့်","wp "],
      a: "Work permit သက်တမ်းတိုးတာ အလုပ်ရှင်ဘက်က စာရွက်တွေ အဓိက လိုပါတယ် — ကုမ္ပဏီ မှတ်ပုံတင်၊ အလုပ်ခန့်စာ၊ ကိုယ့်စာအုပ် + ဗီဇာ၊ ဓာတ်ပုံ၊ ဆေးစစ်လက်မှတ် (လိုအပ်ရင်)။\nအလုပ်ပြောင်းရင် permit အသစ် / အလုပ်ရှင် ပြောင်းတာ တရားဝင် လုပ်ရပါမယ် — မလုပ်ဘဲ အလုပ်အသစ် ဝင်ရင် ဒဏ်ကြေး ကျတတ်ပါတယ်။ HR ကို အရင် မေးပါ။" },
    { keys: ["90 ရက်","90-day","90 day","tm47","ရက် ၉၀"],
      a: "90 ရက် အကြောင်းကြားတာ (TM.47) က ကိုယ့်ဗီဇာ အမျိုးအစားပေါ် မူတည်ပါတယ်။ လိုအပ်တဲ့သူတွေက ၉၀ ရက်ပြည့်တိုင်း Immigration ကို လိပ်စာ အကြောင်းကြားရပါတယ်။\nကိုယ် လိုမလို မသေချာရင် HR ကို မေးပါ — အလုပ်ရုံက လုပ်ပေးတာ များပါတယ်။" },
    { keys: ["ပန်းရောင်ကတ်","pink card","smart card","uid"],
      a: "ပန်းရောင်ကတ် / smart card (UID) က အလုပ်သမား မှတ်ပုံတင် ကတ်ပါ။ စာအုပ်အသစ် လုပ်တဲ့အခါ ရှိရင် ယူသွားပါ၊ မရှိလည်း CI လုပ်လို့ရပါတယ်။\nကတ်ပျောက်ရင် HR ကို အကြောင်းကြားပြီး ပြန်လျှောက်ခိုင်းပါ။" },
    { keys: ["ပွဲစား","broker","ပိုက်ဆံ ကြိုပေး","အလုပ်ရှာ","အလုပ်လျှောက်","အလုပ်လို","အလုပ်ရှိ"],
      a: "အလုပ်ရှာရင် MyLine ရဲ့ အလုပ်များ အပိုင်းမှာ ကြည့်ပြီး Chat ဖြင့် တိုက်ရိုက် မေးနိုင်ပါတယ်။\n⚠️ သတိထားရန် — ပွဲစားကို ပိုက်ဆံ အများကြီး ကြိုမပေးပါနဲ့၊ စာအုပ်အစစ်ကို သူစိမ်း လက်ထဲ မအပ်ပါနဲ့။\nအလုပ်မဝင်ခင် လစာ၊ OT၊ အဆောင်ခ၊ စာရွက်စာတမ်း အခြေအနေကို သေချာ မေးပါ။" },
    { keys: ["အဆောင်","dorm","နေစရာ"],
      a: "အဆောင်ပါတဲ့ အလုပ်တွေကို အလုပ်များ အပိုင်းမှာ ရှာပြီး အဆောင်ခ ဖြတ်မဖြတ်၊ ရေခ/မီးခ ဘယ်လောက်လဲ အရင် မေးပါ။\nအဆောင်ပြောင်းရင် လိပ်စာ အပြောင်းအလဲကို HR ကို အကြောင်းကြားထားပါ။" },
    { keys: ["လစာ","salary","ပိုက်ဆံမရ","လစာမရ","ot ","အိုတီ"],
      a: "လစာ မရတာ / ဖြတ်တာ များရင် —\n၁) payslip နဲ့ အလုပ်ချိန် မှတ်တမ်း သိမ်းထားပါ\n၂) HR ကို စာနဲ့ အရင် မေးပါ\n၃) မရှင်းရင် ပြည်နယ် အလုပ်သမားရုံး (Labour Office) မှာ တိုင်ကြားနိုင်ပါတယ်\nအလုပ်ထွက်မယ်ဆိုရင် စာရွက်စာတမ်း အခြေအနေ အရင် စစ်ပါ။" },
    { keys: ["ဆေးရုံ","hospital","အာမခံ","social security","ပကန်စခွန်","ဖျား","နာ"],
      a: "အလုပ်ရုံမှာ social security (ပကန်စခွန်) ရှိရင် သတ်မှတ်ဆေးရုံမှာ ကုသလို့ရပါတယ် — ကတ် / စာအုပ် ယူသွားပါ။\nကိုယ့်ဆေးရုံ ဘယ်ဟာလဲ HR ကို မေးပါ။ အလုပ်မှာ ထိခိုက်ဒဏ်ရာ ရရင် ချက်ချင်း အကြောင်းကြားပြီး မှတ်တမ်း ထားပါ။" },
    { keys: ["အလုပ်ပြောင်း","အလုပ်ထွက်","change job","အလုပ်သစ်"],
      a: "အလုပ်ပြောင်းရင် —\n၁) အလုပ်ရှင်အဟောင်းဆီက ထွက်စာ / စာရွက် ရအောင် တောင်းပါ\n၂) work permit အလုပ်ရှင် ပြောင်းတာ တရားဝင် လုပ်ပါ\n၃) ဗီဇာ သက်တမ်း မကုန်အောင် စစ်ပါ\nစာရွက်မရှင်းဘဲ အလုပ်အသစ် ဝင်ရင် ကိုယ်ပဲ ဒုက္ခရောက်တတ်ပါတယ်။" },
    { keys: ["ဘာတွေ လို","ဘာလိုလဲ","စာရွက်စာတမ်း","document"],
      a: "စာရွက်စာတမ်း ကိစ္စ အများစုမှာ လိုတာတွေက — ပတ်စ်ပို့/CI စာအုပ်၊ work permit၊ မှတ်ပုံတင်၊ အိမ်ထောင်စုစာရင်း၊ ဓာတ်ပုံ၊ အလုပ်ရှင် စာရွက်တွေပါ။\nပိုတိတိကျကျ ဖြေပေးနိုင်အောင် ပြောပြပါ — ဘယ်စာရွက် (စာအုပ်/ဗီဇာ/permit) လဲ၊ သက်တမ်း ဘယ်တော့ ကုန်မှာလဲ။" }
  ];
  function harayoAiAnswer(question) {
    const text = (" " + (question.title || "") + " " + (question.body || "") + " ")
      .toLowerCase();
    let best = null, bestScore = 0;
    for (const topic of AI_TOPICS) {
      let score = 0;
      for (const k of topic.keys) if (text.includes(k)) score += k.length;
      if (score > bestScore) { bestScore = score; best = topic; }
    }
    if (best && bestScore >= 3)
      return "🤖 Harayo AI: " + best.a + AI_NOTE;
    return "🤖 Harayo AI: မေးခွန်းကို သေချာ နားမလည်သေးလို့ ထပ်ပြောပြပေးပါနော် 🙏\n" +
      "၁) ဘာအကြောင်းလဲ — စာအုပ် / ဗီဇာ / work permit / အလုပ်အကိုင်?\n" +
      "၂) သက်တမ်း ဘယ်တော့ ကုန်မှာလဲ?\n" +
      "၃) ဘယ်ပြည်နယ်မှာ နေတာလဲ၊ အလုပ်ရုံ HR ရှိလား?\n" +
      "အသေးစိတ် ရေးလိုက်ရင် Harayo AI နဲ့ လူတွေက ဖြေပေးပါမယ်။" + AI_NOTE;
  }
  async function postAiAnswer(question) {
    const body = harayoAiAnswer(question).slice(0, 1000);
    if (state.demo) {
      N.answers.push({ id: "a" + Date.now(), question_id: question.id,
        user_id: state.me.id, body, is_best: false, is_ai: true,
        created_at: new Date().toISOString() });
      return true;
    }
    const { error } = await sb.from("qa_answers").insert({
      question_id: question.id, user_id: state.me.id, body, is_ai: true });
    return !error;
  }

  /* ---------------- Q&A ---------------- */
  const qAnswers = (id) => N.answers.filter((a) => a.question_id === id)
    .sort((a, b) => (b.is_best - a.is_best) ||
      String(a.created_at).localeCompare(String(b.created_at)));
  function renderQa() {
    catChips("qaCatChips", N.qaCat, (c) => { N.qaCat = c; renderQa(); });
    const qs = N.questions.filter((q) => N.qaCat === "all" || q.category === N.qaCat);
    $("qaList").innerHTML = qs.length ? qs.map((q) => {
      const answers = qAnswers(q.id);
      const open = N.openQa.has(q.id);
      const canDelete = isAdmin() || q.asker_id === state.me.id;
      const canBest = isAdmin() || q.asker_id === state.me.id;
      return `<article class="news-card qa-card">
        <div class="news-top">
          <span class="cat-badge ${catClass(q.category)}">${catLabel(q.category)}</span>
          ${answers.length ? `<span class="pin-tag">${t("qaAnswered")}</span>` : ""}
          <span class="row-time">${esc(fmtTime(q.created_at))}</span>
        </div>
        <button type="button" class="qa-q" data-qa-toggle="${q.id}">
          <span class="qa-q-title">❓ ${esc(q.title)}</span>
          <span class="qa-q-meta">${esc(t("askedBy", { name: displayName(personById(q.asker_id)) }))} · ${esc(t("qaAnswers", { n: answers.length }))} ${open ? "▾" : "▸"}</span>
        </button>
        ${q.body ? `<p class="news-body">${esc(q.body)}</p>` : ""}
        ${canDelete ? `<div class="news-actions"><button type="button" class="btn btn-small btn-ghost danger" data-qa-delete="${q.id}">${t("delete")}</button></div>` : ""}
        ${open ? `<div class="news-comments">
          ${answers.length ? answers.map((a) => `<div class="qa-answer${a.is_best ? " qa-best" : ""}${a.is_ai ? " qa-ai" : ""}">
              ${a.is_ai ? `<p class="qa-ai-tag">${t("qaAiTag")}</p>` : ""}
              ${a.is_best ? `<p class="qa-best-tag">${t("qaBest")}</p>` : ""}
              <p class="qa-answer-body">${esc(a.body)}</p>
              <p class="meta">${esc(a.is_ai ? t("qaAiName") : displayName(personById(a.user_id)))} · ${esc(fmtTime(a.created_at))}
              ${canBest && !a.is_best ? ` · <button type="button" class="link-btn" data-qa-best="${a.id}">${t("qaMarkBest")}</button>` : ""}
              ${(isAdmin() || (!a.is_ai && a.user_id === state.me.id)) ? ` · <button type="button" class="link-btn danger" data-answer-delete="${a.id}">${t("delete")}</button>` : ""}</p>
            </div>`).join("") : `<p class="meta">${t("qaNoAnswers")}</p>`}
          ${answers.some((a) => a.is_ai) ? "" :
            `<button type="button" class="btn btn-small" data-qa-ai="${q.id}">${t("qaAiAsk")}</button>`}
          <form class="qa-answer-form" data-answer-form="${q.id}">
            <input type="text" maxlength="1000" placeholder="${esc(t("qaAnswerPh"))}">
            <button class="btn btn-small btn-primary" type="submit">${t("qaAnswerBtn")}</button>
          </form>
        </div>` : ""}
      </article>`;
    }).join("") : `<div class="empty">${t("qaEmpty")}</div>`;
    const on = (sel, fn) => document.querySelectorAll(sel).forEach((el) =>
      el.addEventListener("click", () => fn(el)));
    on("[data-qa-toggle]", (el) => {
      const id = el.dataset.qaToggle;
      N.openQa.has(id) ? N.openQa.delete(id) : N.openQa.add(id);
      renderQa();
    });
    on("[data-qa-delete]", (el) => deleteQuestion(el.dataset.qaDelete));
    on("[data-qa-ai]", async (el) => {
      const q = N.questions.find((x) => x.id === el.dataset.qaAi);
      if (!q) return;
      el.disabled = true;
      if (await postAiAnswer(q)) { toast(t("qaAiReplied")); }
      if (state.demo) renderQa(); else await reload();
    });
    on("[data-answer-delete]", (el) => deleteAnswer(el.dataset.answerDelete));
    on("[data-qa-best]", (el) => markBest(el.dataset.qaBest));
    document.querySelectorAll("[data-answer-form]").forEach((form) =>
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        addAnswer(form.dataset.answerForm, form.querySelector("input").value.trim());
      }));
  }
  function openQaForm() {
    openModal(t("qaFormTitle"), `
      <label>${t("newsCatLabel")}
        <select id="qaCat">
          <option value="documents">${t("catDocuments")}</option>
          <option value="jobs">${t("catJobs")}</option>
        </select></label>
      <label>${t("qaTitleLabel")}
        <input type="text" id="qaTitle" maxlength="200" placeholder="${esc(t("qaTitlePh"))}"></label>
      <label>${t("qaBodyLabel")}
        <textarea id="qaBody" rows="4" maxlength="2000" placeholder="${esc(t("qaBodyPh"))}"></textarea></label>
      <button id="qaCreate" class="btn btn-primary btn-big">${t("qaAsk")}</button>
      <p id="qaError" class="error"></p>`);
    $("qaCat").value = N.qaCat === "jobs" ? "jobs" : "documents";
    $("qaCreate").addEventListener("click", async () => {
      const row = { asker_id: state.me.id, category: $("qaCat").value,
        title: $("qaTitle").value.trim(), body: $("qaBody").value.trim() };
      if (!row.title) { $("qaError").textContent = t("qaTitleRequired"); return; }
      if (state.demo) {
        const q = { id: "q" + Date.now(), ...row, created_at: new Date().toISOString() };
        N.questions.unshift(q);
        await postAiAnswer(q);
        N.openQa.add(q.id);
        syncState(); closeModal(); renderQa();
        toast(t("qaAiReplied") + " (Demo)"); return;
      }
      const { data, error } = await sb.from("qa_questions")
        .insert(row).select().single();
      if (error) { $("qaError").textContent = error.message; return; }
      const aiOk = data ? await postAiAnswer(data) : false;
      if (data) N.openQa.add(data.id);
      await reload(); closeModal();
      toast(aiOk ? t("qaAiReplied") : t("qaAsked"));
    });
  }
  async function addAnswer(questionId, body) {
    if (!body) return;
    if (state.demo) {
      N.answers.push({ id: "a" + Date.now(), question_id: questionId,
        user_id: state.me.id, body, is_best: false, created_at: new Date().toISOString() });
      renderQa(); return;
    }
    const { error } = await sb.from("qa_answers")
      .insert({ question_id: questionId, user_id: state.me.id, body });
    if (error) { toast(error.message); return; }
    await reload();
  }
  async function markBest(answerId) {
    const ans = N.answers.find((a) => a.id === answerId);
    if (!ans) return;
    if (state.demo) {
      N.answers.forEach((a) => { if (a.question_id === ans.question_id) a.is_best = a.id === answerId; });
      renderQa(); return;
    }
    // Clear the previous best first (unique partial index allows one).
    await sb.from("qa_answers").update({ is_best: false })
      .eq("question_id", ans.question_id).eq("is_best", true);
    const { error } = await sb.from("qa_answers")
      .update({ is_best: true }).eq("id", answerId);
    if (error) { toast(error.message); return; }
    await reload();
  }
  async function deleteQuestion(id) {
    if (state.demo) {
      N.questions = N.questions.filter((q) => q.id !== id);
      N.answers = N.answers.filter((a) => a.question_id !== id);
      syncState(); renderQa(); toast(t("deleted") + " (Demo)"); return;
    }
    const { error } = await sb.from("qa_questions").delete().eq("id", id);
    if (error) { toast(error.message); return; }
    await reload(); toast(t("deleted"));
  }
  async function deleteAnswer(id) {
    if (state.demo) { N.answers = N.answers.filter((a) => a.id !== id); renderQa(); return; }
    const { error } = await sb.from("qa_answers").delete().eq("id", id);
    if (error) { toast(error.message); return; }
    await reload();
  }

  /* ---------------- section render + hooks ---------------- */
  function renderNewsQa() {
    ensureShell();
    if (!$("jobsSeg") || !state.me) return;
    const labels = { listings: t("segListings"), news: t("segNews"), qa: t("segQa") };
    document.querySelectorAll("[data-jobs-seg]").forEach((el) => {
      el.textContent = labels[el.dataset.jobsSeg];
      el.classList.toggle("active", el.dataset.jobsSeg === N.section);
    });
    $("jobsSection").classList.toggle("hidden", N.section !== "listings");
    $("newsSection").classList.toggle("hidden", N.section !== "news");
    $("qaSection").classList.toggle("hidden", N.section !== "qa");
    const btn = $("newJobBtn");
    btn.classList.remove("hidden");
    btn.textContent = N.section === "listings" ? t("newJob")
      : N.section === "news" ? t("newsPostBtn") : t("qaAskBtn");
    const hint = $("jobsHint");
    if (hint) {
      const hints = {
        listings: [t("jobsPostHint"), t("newJob"), "job"],
        news: [isAdmin() ? t("newsAdminHint") : t("newsUserHint"),
               t("newsPostBtn"), "news"],
        qa: [t("qaAiHint"), t("qaAskBtn"), "qa"]
      };
      const [text, label, action] = hints[N.section];
      hint.classList.remove("hidden");
      hint.innerHTML = `<span>${esc(text)}</span>` +
        `<button type="button" class="btn btn-small btn-primary" data-hint-action="${action}">${esc(label)}</button>`;
      hint.querySelector("[data-hint-action]").addEventListener("click", () => {
        if (action === "job") openJobForm();
        else if (action === "news") openNewsForm();
        else openQaForm();
      });
    }
    if (N.section === "news") renderNews();
    if (N.section === "qa") renderQa();
  }
  window.ML_NEWS_QA = { render: renderNewsQa, reload,
    open: (section) => { N.section = section; renderNewsQa(); } };

  const _render = render;
  render = function () {
    _render();
    if (!state.me) return;
    loadNewsQa();
    renderNewsQa();
  };
})();
