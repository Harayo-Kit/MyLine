"use strict";
/* MyLine News + Q&A: two sections for Myanmar workers in Thailand —
   📄 Documents (passport / visa / work permit) and 💼 Jobs.
   Lives inside the Jobs tab as segmented sections:
   [💼 အလုပ်များ listings] [📰 သတင်း news] [❓ Q&A].
   News: admin posts, everyone reads / reacts ❤️ / comments.
   Q&A: anyone asks, anyone answers, asker/admin marks best answer.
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
        created_at: new Date(now - 3 * h).toISOString() }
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
          ${answers.length ? answers.map((a) => `<div class="qa-answer${a.is_best ? " qa-best" : ""}">
              ${a.is_best ? `<p class="qa-best-tag">${t("qaBest")}</p>` : ""}
              <p class="qa-answer-body">${esc(a.body)}</p>
              <p class="meta">${esc(displayName(personById(a.user_id)))} · ${esc(fmtTime(a.created_at))}
              ${canBest && !a.is_best ? ` · <button type="button" class="link-btn" data-qa-best="${a.id}">${t("qaMarkBest")}</button>` : ""}
              ${(isAdmin() || a.user_id === state.me.id) ? ` · <button type="button" class="link-btn danger" data-answer-delete="${a.id}">${t("delete")}</button>` : ""}</p>
            </div>`).join("") : `<p class="meta">${t("qaNoAnswers")}</p>`}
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
        N.questions.unshift({ id: "q" + Date.now(), ...row, created_at: new Date().toISOString() });
        syncState(); closeModal(); renderQa(); toast(t("qaAsked") + " (Demo)"); return;
      }
      const { error } = await sb.from("qa_questions").insert(row);
      if (error) { $("qaError").textContent = error.message; return; }
      await reload(); closeModal(); toast(t("qaAsked"));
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
    if (N.section === "listings") { btn.classList.remove("hidden"); btn.textContent = t("newJob"); }
    else if (N.section === "news") {
      btn.classList.toggle("hidden", !isAdmin());
      btn.textContent = t("newsPostBtn");
    } else { btn.classList.remove("hidden"); btn.textContent = t("qaAskBtn"); }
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
