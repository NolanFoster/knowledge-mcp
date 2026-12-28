/** The /bundles page: one self-contained document, no external assets. */

const STYLE = String.raw`
@font-face { font-family:Geist; src:url(/bundles/geist-1.woff2) format("woff2"); font-weight:100 900; font-display:swap; }
:root { color-scheme:light dark; --bg:#e3f0ef; --a:#b4e0db; --b:#c5daf6; --c:#f5e3c8; --ink:#101719; --muted:#435054; --line:rgb(255 255 255 / .75); --rule:rgb(20 60 56 / .16); --edge:#667673;
  --paper:rgb(255 255 255 / .66); --clear:rgb(255 255 255 / .42); --hover:rgb(255 255 255 / .72); --well:rgb(255 255 255 / .6); --track:rgb(20 70 65 / .1); --code:rgb(20 70 65 / .07); --drop:rgb(15 60 56 / .14); --sink:rgb(15 60 56 / .2);
  --band:rgb(8 84 78 / .84); --band-solid:#0b5a54; --band-edge:rgb(255 255 255 / .35); --go:rgb(12 104 97 / .9); --go-on:rgb(9 88 82 / .94); --go-edge:rgb(9 80 74 / .6); --glow:rgb(8 84 78 / .28); --accent:#08544e; --danger:#a51f14; --stop:rgb(184 40 28 / .92); --stop-on:rgb(168 32 22 / .96); --stop-edge:#a3221a; --mark:#ffe58a;
  --add:rgb(40 160 80 / .17); --cut:rgb(210 60 40 / .15); --warn:#784000; --float:rgb(255 255 255 / .8);
  --rim:inset 0 1px 1px rgb(255 255 255 / .95),inset 1px 0 1px rgb(255 255 255 / .55),inset -1px -1px 1px rgb(255 255 255 / .45),inset 0 -8px 14px -10px rgb(255 255 255 / .8);
  --tint-rim:inset 0 1px 1px rgb(255 255 255 / .65),inset 1px 0 1px rgb(255 255 255 / .22),inset -1px -1px 1px rgb(255 255 255 / .28),inset 0 -10px 16px -12px rgb(255 255 255 / .7); }
@media (prefers-color-scheme:dark) { :root { --bg:#081112; --a:#0d3a37; --b:#142a4a; --c:#33240f; --ink:#e9f0f0; --muted:#b3c1c2; --line:rgb(255 255 255 / .14); --rule:rgb(255 255 255 / .12); --edge:#869799;
  --paper:rgb(20 32 34 / .66); --clear:rgb(255 255 255 / .09); --hover:rgb(255 255 255 / .15); --well:rgb(0 0 0 / .3); --track:rgb(0 0 0 / .3); --code:rgb(255 255 255 / .08); --drop:rgb(0 0 0 / .35); --sink:rgb(0 0 0 / .5);
  --band:rgb(10 74 69 / .84); --band-solid:#0b4a45; --band-edge:rgb(255 255 255 / .2); --go-edge:rgb(120 225 214 / .5); --glow:rgb(0 0 0 / .4); --accent:#7ce0d4; --danger:#ffa198; --stop:rgb(184 40 28 / .92); --stop-on:rgb(168 32 22 / .96); --stop-edge:#e8604f; --mark:#665200;
  --add:rgb(60 190 100 / .2); --cut:rgb(230 90 70 / .22); --warn:#f5c27c; --float:rgb(20 32 34 / .85);
  --rim:inset 0 1px 1px rgb(255 255 255 / .28),inset 1px 0 1px rgb(255 255 255 / .1),inset -1px -1px 1px rgb(255 255 255 / .1),inset 0 -8px 14px -10px rgb(255 255 255 / .16); } }
@media (prefers-reduced-transparency:reduce) { :root { --paper:#fcfefe; --clear:#fff; --well:#fff; --hover:#eef5f4; --track:#d3e1df; --band:#0b5a54; --go:#0c6861; --stop:#b8281c; --float:#fff; } }
@media (prefers-reduced-transparency:reduce) and (prefers-color-scheme:dark) { :root { --paper:#172426; --clear:#263538; --well:#0b1314; --hover:#304144; --track:#060b0c; --band:#0b4a45; --float:#172426; } }
@media (prefers-contrast:more) { :root { --edge:var(--ink); --line:var(--ink); --muted:var(--ink); } }
* { box-sizing:border-box; min-width:0; }
[hidden] { display:none !important; }
html { background:var(--bg); scroll-padding-top:96px; }
body { margin:0; min-height:100vh; color:var(--ink); font:16px/1.55 Geist,system-ui,-apple-system,"Segoe UI",sans-serif; -webkit-tap-highlight-color:transparent; }
/* Glass needs something to look through: a soft wash of colour behind everything.
   A fixed layer, because iOS ignores background-attachment. */
body::before { content:""; position:fixed; inset:0; z-index:-1; background:radial-gradient(60vmax 50vmax at 8% 0%,var(--a),transparent),radial-gradient(55vmax 50vmax at 100% 25%,var(--b),transparent),radial-gradient(50vmax 45vmax at 30% 100%,var(--c),transparent); }
.wrap { max-width:820px; margin:0 auto; padding-inline:max(20px,env(safe-area-inset-left)) max(20px,env(safe-area-inset-right)); }
a { color:var(--accent); }
:focus-visible { outline:3px solid var(--accent); outline-offset:2px; }

/* Three kinds of glass. Floating bars blur what scrolls beneath them. Controls are
   clear or tinted, with a bright rim. Sheets that hold text are frosted. Only the
   bars use backdrop-filter: the wash behind the rest is already smooth. */
button,input,textarea,select,.button { font:inherit; color:inherit; }
button,.button,select { border:1px solid var(--line); border-radius:24px; background:var(--clear); box-shadow:var(--rim),0 3px 10px var(--drop); cursor:pointer; transition:box-shadow .18s ease,transform .18s ease,background-color .18s ease; }
button,.button { display:inline-flex; align-items:center; justify-content:center; min-height:44px; padding:8px 18px; font-weight:600; text-decoration:none; }
.primary { background:var(--go); border-color:var(--go-edge); color:#fff; box-shadow:var(--tint-rim),0 4px 14px var(--glow); }
.destroy { background:var(--stop); border-color:var(--stop-edge); color:#fff; box-shadow:var(--tint-rim),0 4px 14px rgb(170 30 20 / .3); }
@media (hover:hover) { button:not(:disabled):hover,.button:hover,select:hover { background-color:var(--hover); } .primary:not(:disabled):hover { background-color:var(--go-on); } .destroy:not(:disabled):hover { background-color:var(--stop-on); } }
button:not(:disabled):active,.button:active { transform:scale(.97); box-shadow:var(--rim),0 1px 3px var(--drop); }
.primary:not(:disabled):active,.destroy:not(:disabled):active { box-shadow:var(--tint-rim),0 1px 3px var(--drop); }
button:disabled { opacity:.55; cursor:default; }
.quiet,.link,button.quiet:not(:disabled):active,button.link:not(:disabled):active { background:none; border-color:transparent; box-shadow:none; }
.quiet:not(:disabled):hover { background:var(--hover); }
input,textarea { width:100%; min-height:48px; padding:10px 18px; border:1px solid var(--edge); border-radius:24px; background:var(--well); box-shadow:inset 0 1px 4px var(--sink); }
textarea { border-radius:20px; }
input::placeholder { color:var(--muted); opacity:1; }
.top { background:var(--band); color:#fff; border:1px solid var(--band-edge); box-shadow:var(--tint-rim),0 8px 24px var(--glow); -webkit-backdrop-filter:blur(18px) saturate(1.8); backdrop-filter:blur(18px) saturate(1.8); }
.top :focus-visible { outline-color:#fff; }
.top button { background:rgb(255 255 255 / .1); border-color:rgb(255 255 255 / .3); box-shadow:inset 0 1px 1px rgb(255 255 255 / .5); padding-inline:16px; }
.top button:not(:disabled):hover { background:rgb(255 255 255 / .04); }
select { appearance:none; width:100%; min-height:48px; padding:10px 40px 10px 18px; border-color:var(--edge); background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(-45deg,transparent 50%,currentColor 50%); background-position:calc(100% - 23px) 55%,calc(100% - 17px) 55%; background-size:6px 6px; background-repeat:no-repeat; }
option { background:var(--bg); color:var(--ink); }
header.band { position:sticky; top:0; z-index:1; padding:max(10px,env(safe-area-inset-top)) 12px 0; }
.top { display:flex; gap:16px; align-items:center; justify-content:space-between; min-height:58px; max-width:796px; padding:6px 7px 6px 22px; border-radius:30px; }
.home { color:inherit; text-decoration:none; font-weight:700; font-size:1.125rem; display:inline-flex; align-items:center; min-height:44px; }
h1:focus,h2:focus { outline:none; }
.quiet { color:var(--danger); padding-inline:10px; }
main { padding-block:28px 96px; }
h1 { font-size:clamp(1.625rem,5vw,2.125rem); line-height:1.15; letter-spacing:-.02em; margin:0; overflow-wrap:anywhere; text-wrap:balance; }
h2 { font-size:1.25rem; line-height:1.3; margin:36px 0 4px; }
.head { display:flex; flex-wrap:wrap; gap:12px 20px; align-items:center; justify-content:space-between; }
.lede { margin:8px 0 0; max-width:62ch; overflow-wrap:anywhere; }
.muted { color:var(--muted); font-size:.875rem; margin:0; overflow-wrap:anywhere; }
.warn { color:var(--warn); }
.back { display:inline-flex; align-items:center; min-height:44px; margin-top:-12px; text-decoration:none; font-weight:600; }

/* Tabs: a clear drop of glass marks the current one. */
nav.tabs { display:flex; flex-wrap:wrap; gap:4px; width:fit-content; max-width:100%; margin-block:20px; padding:4px; border:1px solid var(--line); border-radius:28px; background:var(--track); box-shadow:inset 0 1px 4px var(--sink); }
nav.tabs a { flex:1 1 auto; display:inline-flex; align-items:center; justify-content:center; min-height:44px; padding:6px 16px; border:1px solid transparent; border-radius:23px; color:var(--ink); text-decoration:none; font-weight:600; }
nav.tabs a:hover { text-decoration:underline; text-underline-offset:3px; }
nav.tabs a[aria-current] { background:var(--float); border-color:var(--line); box-shadow:var(--rim),0 3px 10px var(--drop); text-decoration:none; }

/* Lists, forms and entries: frosted sheets. */
ul.rows,form,.box,.panel,.doc { background:var(--paper); border:1px solid var(--line); border-radius:24px; box-shadow:var(--rim),0 6px 22px var(--drop); }
ul.rows { list-style:none; margin:12px 0 0; padding:0; overflow:clip; }
ul.rows > li + li { border-top:1px solid var(--rule); }
a.row { display:block; position:relative; padding:14px 18px; color:inherit; text-decoration:none; }
a.row:hover { background:var(--hover); }
a.row:focus-visible { outline-offset:-5px; border-radius:24px; }
a.row strong { font-weight:650; color:var(--accent); overflow-wrap:anywhere; }
a.row:hover strong { text-decoration:underline; }
a.row span { display:block; overflow-wrap:anywhere; }

/* A bundle is a small glass book: teal for private ones, amber for the catalog. */
.books a.row { padding-inline-start:82px; min-height:92px; }
.books a.row::before,.panel::before { content:""; position:absolute; inset:18px auto auto 20px; width:40px; height:52px; border-radius:6px 11px 11px 6px; --cover:rgb(18 140 131 / .82); --deep:rgb(6 78 72 / .75);
  background:linear-gradient(rgb(255 255 255 / .85),rgb(255 255 255 / .6)) 17px 12px/15px 5px no-repeat,linear-gradient(90deg,var(--deep) 0 7px,rgb(255 255 255 / .5) 7px 8px,transparent 8px),var(--cover);
  box-shadow:inset 0 1px 1px rgb(255 255 255 / .8),inset -1px -1px 1px rgb(255 255 255 / .4),inset 0 -12px 14px -12px rgb(255 255 255 / .8),4px 4px 0 -1px rgb(255 255 255 / .35),0 6px 12px var(--drop); }
.books.catalog a.row::before { --cover:rgb(222 140 36 / .85); --deep:rgb(140 78 8 / .75); }

.item { padding:14px 18px; }
.item p { margin:0; overflow-wrap:anywhere; white-space:pre-wrap; }
.split { display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; justify-content:space-between; }
.split > :first-child { flex:1 1 220px; }
.member select { width:auto; min-height:44px; padding-block:8px; }
.member .split > :first-child { flex:0 1 auto; }
mark { background:var(--mark); color:inherit; border-radius:3px; }
textarea { min-height:88px; resize:vertical; }
label { display:block; font-weight:600; margin:16px 0 6px; }
label.check { display:flex; gap:12px; align-items:center; font-weight:400; min-height:44px; margin-top:16px; cursor:pointer; }
label.check input { appearance:none; flex:none; position:relative; width:52px; height:30px; min-height:30px; margin:0; padding:0; border-radius:15px; background:var(--track); cursor:pointer; }
label.check input::before { content:""; position:absolute; top:2px; left:2px; width:24px; height:24px; border-radius:50%; background:#fff; box-shadow:0 0 0 1px rgb(0 0 0 / .3),0 2px 5px rgb(0 0 0 / .3); transition:transform .15s ease; }
label.check input:checked { background:var(--go); }
label.check input:checked::before { transform:translateX(22px); }
form { max-width:600px; margin-top:28px; padding:20px clamp(16px,4vw,24px) 24px; }
form h2,form > label:first-child { margin-top:0; }
.acts { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin-top:16px; }
.note { color:var(--danger); overflow-wrap:anywhere; margin:12px 0 0; }
.note:empty { display:none; }
.box { padding:14px 18px; margin:20px 0 0; }
.box p { margin:0; }
input + .muted { margin-top:8px; }
details { margin-top:20px; } summary { cursor:pointer; min-height:44px; display:list-item; align-content:center; font-weight:600; }
code,pre { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:.875em; }

/* Reading comes first: long text gets the frostiest sheet. */
.doc { background:var(--float); }
.doc { margin-top:24px; padding:clamp(20px,4vw,36px); overflow-wrap:anywhere; }
.doc > * { max-width:68ch; }
.doc > :first-child { margin-top:0; } .doc > :last-child { margin-bottom:0; }
.doc h2,.doc h3,.doc h4 { line-height:1.3; margin:28px 0 8px; }
.doc h2 { font-size:1.25rem; } .doc h3 { font-size:1.0625rem; } .doc h4 { font-size:1rem; }
.doc p,.doc ul,.doc ol,.doc blockquote { margin:0 0 14px; }
.doc ul,.doc ol { padding-inline-start:24px; }
.doc li > ul,.doc li > ol { margin:0; }
.doc blockquote { border-inline-start:3px solid var(--rule); padding-inline-start:14px; color:var(--muted); }
.doc :not(pre) > code { background:var(--code); border-radius:6px; padding:.05em .3em; }
.doc hr { border:0; border-top:1px solid var(--rule); margin:24px 0; }
pre { background:var(--code); border:1px solid var(--rule); border-radius:16px; padding:14px 16px; overflow-x:auto; margin:0 0 14px; line-height:1.5; max-width:none; }
.scroll { overflow-x:auto; max-width:none !important; margin-bottom:14px; }
table { border-collapse:collapse; }
th,td { text-align:start; vertical-align:top; padding:8px 16px 8px 0; border-bottom:1px solid var(--rule); min-width:110px; }
.diff { background:var(--float); padding-inline:0; margin-top:8px; }
.diff span { display:block; padding-inline:16px; white-space:pre-wrap; overflow-wrap:anywhere; }
.diff .add { background:var(--add); } .diff .cut { background:var(--cut); } .diff .at { color:var(--muted); }
.panel { position:relative; max-width:600px; margin-top:12px; padding:28px clamp(18px,5vw,32px) 32px 100px; }
.panel::before { inset:32px auto auto 32px; }
.panel h1,.panel h2 { margin-top:0; }
.panel p { margin:8px 0 20px; }
@media (max-width:480px) { .panel { padding:112px 20px 28px; } .panel::before { inset:32px auto auto 20px; } }
.address { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
.address code { flex:1 1 240px; overflow-wrap:anywhere; background:var(--code); border-radius:22px; padding:10px 18px; }
#toast { position:fixed; z-index:2; inset-inline:0; bottom:max(20px,env(safe-area-inset-bottom)); display:flex; justify-content:center; pointer-events:none; padding-inline:20px; }
#toast span { background:rgb(14 20 24 / .8); color:#fff; border:1px solid rgb(255 255 255 / .25); border-radius:24px; padding:12px 20px; font-weight:600; box-shadow:inset 0 1px 1px rgb(255 255 255 / .45),0 8px 24px rgb(0 0 0 / .3); -webkit-backdrop-filter:blur(18px) saturate(1.8); backdrop-filter:blur(18px) saturate(1.8); }
#toast:empty { display:none; }
@media (prefers-reduced-motion:reduce) { *,::before { transition:none !important; } }
@media (forced-colors:active) { nav.tabs a[aria-current] { forced-color-adjust:none; background:Highlight; color:HighlightText; } label.check input { appearance:auto; } label.check input::before { display:none; } }
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))) { :root { --band:var(--band-solid); --float:var(--bg); } }
`;

const SCRIPT = String.raw`
(function () {
  var ROLES = { reader: "Can read", contributor: "Can suggest changes", editor: "Can edit and publish", owner: "Owner" };
  var KINDS = { stale: "Out of date", inaccurate: "Wrong", missing: "Something is missing", contradiction: "Contradicts another entry", other: "Other" };
  var TRUST = { "human-reviewed": "Reviewed by a person", "machine-confirmed": "Checked automatically", unverified: "Not reviewed yet" };
  var SIGNIN = {
    denied: ["Sign-in was cancelled", "Nothing was shared. You can try again whenever you like."],
    expired: ["That sign-in expired", "Sign in again to continue."],
    unavailable: ["Sign-in isn't available right now", "Please try again in a minute."]
  };
  var MESSAGES = {
    quota_exceeded: "You've reached the number of bundles one account can have. Delete one you no longer need first.",
    bundle_exists: "That catalog ID is already taken. Choose another.",
    member_limit_reached: "This bundle has as many people as it can hold. Remove someone first.",
    is_owner: "That's the owner of this bundle, who already has full access.",
    invalid_account: "That isn't a valid email address or account ID.",
    email_not_supported: "This server needs an account ID instead of an email address. Ask the person who runs it.",
    conflict: "The live entry changed after this draft was made, so it wasn't published. Ask your app to redo the change on the latest version, then discard this draft.",
    insufficient_scope: "Your account isn't allowed to do that. If you unticked Write when you signed in, sign out and sign in again.",
    not_found: "This no longer exists. Someone may have removed it.",
    invalid: "Check what you entered and try again."
  };
  var TICK = "\x60";
  var $ = function (id) { return document.getElementById(id); };
  var account = null, bundle = null, visit = 0, toastTimer, queue = Promise.resolve(), firstView = true;

  // --- small helpers ---
  function h(tag, attrs) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === "on") Object.keys(v).forEach(function (e) { n.addEventListener(e, v[e]); });
      else if (k === "class") n.className = v;
      else n.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      [].concat(arguments[i]).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.append(c); });
    }
    return n;
  }
  function button(text, cls, click, label) { return h("button", { type: "button", class: cls, "aria-label": label, on: { click: click } }, text); }
  function alertNote() { return h("p", { class: "note", role: "alert" }); }
  function toast(text) {
    clearTimeout(toastTimer);
    $("toast").replaceChildren(h("span", {}, text));
    toastTimer = setTimeout(function () { $("toast").replaceChildren(); }, 5000);
  }
  function day(value) { return new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" }); }
  function dots(parts) { return parts.filter(Boolean).join(" · "); }
  function path() { return "#/" + Array.prototype.map.call(arguments, encodeURIComponent).join("/"); }
  function name(b) { return b.title || b.id; }
  function message(r) { return MESSAGES[r.data.error] || "That didn't work. Check your connection and try again."; }

  // One request at a time, so an expired sign-in is renewed once.
  function api(method, parts, body, query) {
    var run = function () {
      return fetch("/bundles/api/bundles" + parts.map(function (p) { return "/" + encodeURIComponent(p); }).join("") + (query || ""), {
        method: method,
        headers: body ? { "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
      }, function () { return { ok: false, status: 0, data: {} }; });
    };
    return (queue = queue.then(run));
  }

  function show(title, nodes) {
    document.title = title + " · Knowledge bundles";
    $("view").replaceChildren.apply($("view"), [].concat(nodes).filter(Boolean));
    var top = $("view").querySelector("h1");
    if (!firstView && top) { top.tabIndex = -1; top.focus({ preventScroll: true }); scrollTo(0, 0); }
    firstView = false;
  }
  function panel(title, text, action) {
    show(title, h("section", { class: "panel" }, h("h1", {}, title), h("p", {}, text), action));
  }
  function signIn(text) {
    $("signout").hidden = true; account = null; bundle = null;
    panel(text[0], text[1], h("a", { class: "button primary", href: "/bundles/login" }, "Sign in with email"));
  }
  /** Shows what went wrong with loading a view. */
  function failed(r) {
    if (r.data.error === "signed_out") {
      return signIn(account ? ["Your session ended", "Sign in to continue."]
        : SIGNIN[new URLSearchParams(location.search).get("error")]
        || ["See what your AI apps know", "Browse your knowledge bundles, publish drafts and choose who has access. Use the same email you used when connecting your apps."]);
    }
    if (r.data.error === "not_allowed") {
      $("signout").hidden = false;
      return panel("This account doesn't have access", "This server is limited to certain accounts. Sign out to use another email, or ask the person who runs it to add you.");
    }
    if (r.status === 403) return panel("You can't open this", message(r), h("a", { class: "button outline", href: "#/" }, "All bundles"));
    if (r.status === 404) return panel("Not found", "It may have been removed, or you may not have access to it.", h("a", { class: "button outline", href: "#/" }, "All bundles"));
    panel("This couldn't be loaded", "Check your connection and try again.", button("Try again", "primary", go));
  }
  /** Shows an error from an action next to the control that caused it. */
  function refused(r, note) {
    if (r.data.error === "signed_out") return signIn(["Your session ended", "Sign in to continue."]);
    note.textContent = message(r);
  }
  /** A destructive button that asks once, in place. */
  function confirming(text, question, act, label) {
    var slot = h("span", { class: "split" });
    var start = button(text, "quiet", function () {
      var keep = button("Cancel", "outline", function () { slot.replaceChildren(start); start.focus(); });
      slot.replaceChildren(h("span", {}, question), h("span", { class: "acts" }, keep, button(text, "destroy", function (e) { act(e.currentTarget); })));
      keep.focus();
    }, label);
    slot.append(start);
    return slot;
  }

  // --- Markdown, built as DOM nodes so entry text can never become markup ---
  function target(link, from) {
    if (/^(https?:|mailto:)/i.test(link)) return { href: link, rel: "noopener noreferrer", target: "_blank" };
    if (/^[a-z][a-z0-9+.-]*:|^#|^\/\//i.test(link)) return null;
    var file = link.split("#")[0], parts = file[0] === "/" ? [] : from.split("/").slice(0, -1);
    try { file = decodeURIComponent(file); } catch (e) { return null; }
    file.split("/").forEach(function (p) { if (p === "..") parts.pop(); else if (p && p !== ".") parts.push(p); });
    if (!/\.md$/.test(file) || /(^|\/)(index|log)\.md$/.test(file)) return null;
    return { href: path("b", bundle.id, "e", parts.join("/").replace(/\.md$/, "")) };
  }
  var INLINE = new RegExp(TICK + "([^" + TICK + "]+)" + TICK + "|!?\\[([^\\]]*)\\]\\(([^()\\s]+)(?:\\s+\"[^\"]*\")?\\)|\\*\\*(.+?)\\*\\*|\\*([^*\\s][^*]*)\\*|\\[\\^([^\\]]+)\\]|<?(https?:\\/\\/[^\\s<>)]+)>?");
  function inline(text, ctx) {
    var out = [], m;
    while ((m = INLINE.exec(text))) {
      out.push(text.slice(0, m.index));
      if (m[1] !== undefined) out.push(h("code", {}, m[1]));
      else if (m[3] !== undefined) {
        var to = target(m[3], ctx.path);
        out.push(to ? h("a", to, m[2] || m[3]) : m[2] || m[3]);
      } else if (m[4] !== undefined) out.push(h("strong", {}, inline(m[4], ctx)));
      else if (m[5] !== undefined) out.push(h("em", {}, inline(m[5], ctx)));
      else if (m[6] !== undefined) {
        if (ctx.notes.indexOf(m[6]) === -1) ctx.notes.push(m[6]);
        out.push(h("sup", {}, "[" + (ctx.notes.indexOf(m[6]) + 1) + "]"));
      } else out.push(h("a", target(m[7], ""), m[7]));
      text = text.slice(m.index + m[0].length);
    }
    return out.concat(text);
  }
  function cells(line) {
    return line.trim().replace(/^\||\|$/g, "").split("|").map(function (c) { return c.trim(); });
  }
  var ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
  function list(lines, ctx) {
    var first = ITEM.exec(lines[0]), root = h(first[2] ? "ol" : "ul", {}), item = null, own = [], sub = [];
    if (first[2] && first[2] !== "1") root.setAttribute("start", first[2]);
    function flush() {
      if (!item) return;
      item.append.apply(item, inline(own.join(" "), ctx));
      if (sub.length) item.append(list(sub, ctx));
      root.append(item); own = []; sub = [];
    }
    lines.forEach(function (line) {
      var m = ITEM.exec(line);
      if (m && m[1].length <= first[1].length) { flush(); item = h("li", {}); own.push(m[3]); }
      else if (m || sub.length) sub.push(line);
      else own.push(line.trim());
    });
    flush();
    return root;
  }
  function markdown(text, ctx) {
    var lines = text.replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "").split("\n"), out = [], i = 0, m;
    var fence = new RegExp("^\\s*(" + TICK + "{3,}|~~~+)");
    var special = function (l) { return !l.trim() || fence.test(l) || /^#{1,6}\s/.test(l) || ITEM.test(l) || /^\s*>/.test(l) || /^\s*\|/.test(l) || /^\[\^[^\]]+\]:/.test(l); };
    while (i < lines.length) {
      var line = lines[i], take = [];
      if (!line.trim()) { i++; continue; }
      if ((m = fence.exec(line))) {
        for (i++; i < lines.length && lines[i].trim().indexOf(m[1]) !== 0; i++) take.push(lines[i]);
        i++; out.push(h("pre", { tabindex: "0" }, h("code", {}, take.join("\n")))); continue;
      }
      if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line))) { out.push(h("h" + Math.min(m[1].length + 1, 4), {}, inline(m[2], ctx))); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(h("hr")); i++; continue; }
      if ((m = /^\[\^([^\]]+)\]:\s*(.*)$/.exec(line))) { ctx.defs[m[1]] = m[2]; i++; continue; }
      if (/^\s*>/.test(line)) {
        for (; i < lines.length && /^\s*>/.test(lines[i]); i++) take.push(lines[i].replace(/^\s*>\s?/, ""));
        out.push(h("blockquote", {}, markdown(take.join("\n"), ctx))); continue;
      }
      if (/^\s*\|/.test(line) && /^\s*\|?[\s:|-]+$/.test(lines[i + 1] || "")) {
        var head = cells(line), body = h("tbody");
        for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) body.append(h("tr", {}, cells(lines[i]).map(function (c) { return h("td", {}, inline(c, ctx)); })));
        out.push(h("div", { class: "scroll", tabindex: "0" }, h("table", {}, h("thead", {}, h("tr", {}, head.map(function (c) { return h("th", { scope: "col" }, inline(c, ctx)); }))), body)));
        continue;
      }
      if (ITEM.test(line)) {
        for (; i < lines.length && (ITEM.test(lines[i]) || (/^\s+\S/.test(lines[i]) && !fence.test(lines[i]))); i++) take.push(lines[i]);
        out.push(list(take, ctx)); continue;
      }
      do take.push(lines[i++].trim()); while (i < lines.length && !special(lines[i]));
      out.push(h("p", {}, inline(take.join(" "), ctx)));
    }
    return out;
  }

  // --- views ---
  function access(b) {
    if (b.visibility !== "private") return b.role ? "Catalog · " + ROLES[b.role] : "Catalog · Everyone here can read it";
    return b.role === "owner" ? "Private to you and people you add" : "Shared with you · " + (ROLES[b.role] || "Can read");
  }

  function home(mine) {
    var found = [];
    (function next(cursor) {
      api("GET", [], null, cursor ? "?cursor=" + encodeURIComponent(cursor) : "").then(function (r) {
        if (mine !== visit) return;
        if (!r.ok) return failed(r);
        found = found.concat(r.data.bundles);
        if (r.data.next_cursor) return next(r.data.next_cursor);
        account = r.data.account;
        $("signout").hidden = false;
        if (location.search) history.replaceState(null, "", "/bundles" + location.hash);
        var own = found.filter(function (b) { return b.visibility === "private"; });
        var catalog = found.filter(function (b) { return b.visibility !== "private"; });
        var rows = function (bs, kind) {
          return h("ul", { class: "rows books " + kind }, bs.map(function (b) {
            return h("li", {}, h("a", { class: "row", href: path("b", b.id) }, h("strong", {}, name(b)), b.description && h("span", {}, b.description), h("span", { class: "muted" }, access(b))));
          }));
        };
        show("All bundles", [
          h("div", { class: "head" }, h("h1", {}, "Knowledge bundles"), account.canWrite && h("a", { class: "button primary", href: "#/new" }, "New bundle")),
          h("h2", {}, "Yours and shared with you"),
          own.length ? rows(own, "own") : h("div", { class: "box" },
            h("p", {}, "Nothing here yet. Connect an AI app to this address and ask it to save something, or create a bundle first."), connect()),
          catalog.length > 0 && h("h2", {}, "Catalog"), catalog.length > 0 && rows(catalog, "catalog")
        ]);
      });
    })();
  }
  function connect() {
    var address = location.origin + "/mcp";
    return h("div", { class: "address acts" }, h("code", {}, address), button("Copy", "outline", function () {
      navigator.clipboard.writeText(address).then(function () { toast("Address copied"); }, function () { toast("Copy failed. Select the address instead."); });
    }));
  }

  function field(id, text, value, max, area) {
    var input = h(area ? "textarea" : "input", { id: id, name: id, maxlength: max, autocomplete: "off" });
    input.value = value || "";
    return { input: input, nodes: [h("label", { for: id }, text), input] };
  }
  function create() {
    if (!account) return api("GET", []).then(function (r) { if (!r.ok) return failed(r); account = r.data.account; $("signout").hidden = false; create(); });
    if (!account.canWrite) return panel("You can't create bundles", "Write was unticked when you signed in. Sign out, then sign in again with it ticked.");
    var title = field("title", "Name", "", 120), about = field("about", "What's in it? Apps use this to decide when to look here.", "", 500, true);
    var id = field("catalog-id", "Catalog ID: lowercase letters, numbers and dashes. It can't be changed later.", "", 63);
    var both = h("div", { hidden: true }, id.nodes), open = h("input", { type: "checkbox", role: "switch", on: { change: function () { both.hidden = !open.checked; } } });
    var note = alertNote(), save = h("button", { class: "primary" }, "Create bundle");
    title.input.required = true;
    show("New bundle", [
      h("a", { class: "back", href: "#/" }, "‹ All bundles"), h("h1", {}, "New bundle"),
      h("p", { class: "lede" }, account.admin ? "Private to you, unless you add it to the catalog." : "It starts private to you. You can add people afterwards."),
      h("form", { on: { submit: function (e) {
        e.preventDefault();
        if (open.checked && (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(id.input.value) || id.input.value.indexOf("pb-") === 0)) {
          note.textContent = "Enter a catalog ID using lowercase letters, numbers and dashes. It can't start with pb-."; id.input.focus(); return;
        }
        save.disabled = true; note.textContent = "";
        api("POST", [], { title: title.input.value, description: about.input.value, catalogId: open.checked ? id.input.value : undefined }).then(function (r) {
          if (!r.ok) { save.disabled = false; return refused(r, note); }
          toast("Bundle created"); location.hash = path("b", r.data.id);
        });
      } } }, title.nodes, about.nodes,
        account.admin && h("label", { class: "check" }, open, "Add to the catalog, where everyone who can sign in can read it"), account.admin && both,
        note, h("div", { class: "acts" }, save, h("a", { class: "button outline", href: "#/" }, "Cancel")))
    ]);
    title.input.focus();
  }

  /** Loads the bundle once per visit to it, then draws one of its tabs. */
  function inBundle(id, mine, then, tries) {
    if (bundle && bundle.id === id && bundle.index_status !== "indexing") return then();
    api("GET", [id]).then(function (r) {
      if (mine !== visit) return;
      if (!r.ok) return failed(r);
      bundle = r.data; $("signout").hidden = false;
      if (bundle.index_status === "indexing" && (tries || 0) < 15) {
        if (!tries) show(name(bundle), [h("h1", {}, name(bundle)), h("p", { class: "lede", role: "status" }, "Getting this bundle ready…")]);
        setTimeout(function () { if (mine === visit) inBundle(id, mine, then, (tries || 0) + 1); }, 1500);
        return;
      }
      then();
    });
  }
  function frame(tab) {
    var b = bundle, tabs = [["", "Entries"], b.can.drafts && ["drafts", "Drafts"], b.can.feedback && ["feedback", "Feedback"], b.can.members && ["access", b.can.manage ? "Access and settings" : "People"]].filter(Boolean);
    return [
      h("a", { class: "back", href: "#/" }, "‹ All bundles"),
      h("h1", {}, name(b)), b.description && h("p", { class: "lede" }, b.description),
      h("p", { class: "muted" }, access(b)),
      tabs.length > 1 ? h("nav", { class: "tabs", "aria-label": "Bundle" }, tabs.map(function (t) {
        return h("a", { href: t[0] ? path("b", b.id, t[0]) : path("b", b.id), "aria-current": t[0] === tab ? "page" : undefined }, t[1]);
      })) : h("nav", { class: "tabs", hidden: true })
    ];
  }

  function flags(e) {
    var out = [];
    if (e.status === "draft") out.push("Unfinished");
    else if (e.status === "deprecated") out.push("Retired");
    else if (e.status && e.status !== "stable") out.push("Unknown status “" + e.status + "”");
    if (e.freshness === "stale") out.push("Due for a check");
    return out;
  }
  function entryRow(e, snippet) {
    var warn = flags(e), about = h("span", {});
    if (snippet) snippet.split(/[«»]/).forEach(function (s, i) { about.append(i % 2 ? h("mark", {}, s) : s.replace(/\s+/g, " ")); });
    else about.textContent = e.description || "";
    return h("li", {}, h("a", { class: "row", href: path("b", bundle.id, "e", e.id) }, h("strong", {}, e.title || e.id), about,
      h("span", { class: "muted" }, dots([e.type, e.trust_tier === "unverified" ? "" : TRUST[e.trust_tier]]), warn.length > 0 && h("b", { class: "warn" }, " · " + warn.join(" · ")))));
  }
  function entries() {
    var all = bundle.entries, results = h("div", { "aria-live": "polite" }), timer, asked = 0;
    function toc() {
      var groups = new Map();
      all.forEach(function (e) {
        var cut = e.path.lastIndexOf("/"), key = cut === -1 ? "" : e.path.slice(0, cut);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(e);
      });
      results.replaceChildren.apply(results, Array.from(groups.keys()).sort().map(function (k) {
        return h("section", {}, k && h("h2", {}, k.split("/").join(" / ")), h("ul", { class: "rows" }, groups.get(k).map(function (e) { return entryRow(e); })));
      }));
    }
    var search = h("input", { type: "search", placeholder: "Search this bundle", "aria-label": "Search this bundle", autocomplete: "off", on: { input: function () {
      clearTimeout(timer);
      var q = search.value.trim(), n = ++asked;
      if (!q) return toc();
      timer = setTimeout(function () {
        api("GET", [bundle.id, "search"], null, "?q=" + encodeURIComponent(q)).then(function (r) {
          if (n !== asked) return;
          if (r.data.error === "signed_out") return signIn(["Your session ended", "Sign in to continue."]);
          if (!r.ok) return results.replaceChildren(h("p", { class: "note" }, message(r)));
          var hits = r.data.results, loose = r.data.warnings.some(function (w) { return /matches every word/.test(w); });
          results.replaceChildren(h("p", { class: "muted lede" }, !hits.length ? "No matches. Try fewer or different words."
            : loose ? "Nothing matches every word. These match some of them." : hits.length + (hits.length === 1 ? " match" : " matches")),
            h("ul", { class: "rows" }, hits.map(function (e) { return entryRow(e, e.snippet); })));
        });
      }, 250);
    } } });
    toc();
    show(name(bundle), frame("").concat(all.length ? [search, results] : h("div", { class: "box" },
      h("p", {}, bundle.can.write ? "No entries yet. Ask a connected AI app to save something here. New entries wait under Drafts until you publish them." : "No entries yet."), bundle.can.write && connect())));
  }

  function source(s) {
    var text = typeof s === "string" ? s : s.title || s.resource || s.id || "", link = String(typeof s === "string" ? s : s.resource || "");
    return h("li", {}, /^https?:/i.test(link) ? h("a", target(link, ""), text) : text, text !== link && link && !/^https?:/i.test(link) ? " (" + link + ")" : "");
  }
  function article(content, title, ctx) {
    var body = markdown(content.replace(/^\s*#\s+(.*)\n/, function (all, t) { return t.trim() === title ? "" : all; }), ctx);
    return h("article", { class: "doc" }, body,
      ctx.notes.length > 0 && h("ol", { class: "muted" }, ctx.notes.map(function (n) { return h("li", {}, inline(ctx.defs[n] || n, ctx)); })));
  }
  function entry(id, mine) {
    api("GET", [bundle.id, "entry"], null, "?id=" + encodeURIComponent(id)).then(function (r) {
      if (mine !== visit) return;
      if (!r.ok) return failed(r);
      var e = r.data, ctx = { path: e.path, notes: [], defs: {} }, warn = flags(e), made = e.frontmatter.generated || {};
      var next = e.status === "deprecated" && e.frontmatter.superseded_by && target(String(e.frontmatter.superseded_by), e.path);
      var linked = new Map();
      e.incoming_links.forEach(function (l) { if (l.from_id !== e.id) linked.set(String(l.from_id), 1); });
      var titles = new Map(bundle.entries.map(function (x) { return [x.id, x.title]; }));
      show(e.title || e.id, [
        h("a", { class: "back", href: path("b", bundle.id) }, "‹ " + name(bundle)),
        h("h1", {}, e.title || e.id), e.description && h("p", { class: "lede" }, e.description),
        h("p", { class: "muted lede" }, dots([e.type, TRUST[e.trust_tier], made.at && !isNaN(Date.parse(made.at)) && "Written " + day(made.at)])),
        warn.length > 0 && h("div", { class: "box" }, h("p", {}, h("b", { class: "warn" }, warn.join(" · ")), next ? " Replaced by " : "", next && h("a", next, titles.get(String(e.frontmatter.superseded_by).replace(/^\//, "").replace(/\.md$/, "")) || "another entry"))),
        article(e.content, e.title, ctx),
        e.sources.length > 0 && h("h2", {}, "Sources"), e.sources.length > 0 && h("ul", {}, e.sources.map(source)),
        linked.size > 0 && h("h2", {}, "Linked from"), linked.size > 0 && h("ul", {}, Array.from(linked.keys()).map(function (k) { return h("li", {}, h("a", { href: path("b", bundle.id, "e", k) }, titles.get(k) || k)); }))
      ]);
    });
  }

  function drafts(mine) {
    api("GET", [bundle.id, "drafts"]).then(function (r) {
      if (mine !== visit) return;
      if (!r.ok) return failed(r);
      var known = new Map(bundle.entries.map(function (e) { return [e.path, e]; }));
      show("Drafts", frame("drafts").concat(r.data.drafts.length ? h("ul", { class: "rows" }, r.data.drafts.map(function (d) {
        return h("li", {}, h("a", { class: "row", href: path("b", bundle.id, "drafts", d.proposal_id) },
          h("strong", {}, d.paths.map(function (p) { return (known.get(p) || {}).title || p; }).join(", ")),
          h("span", { class: "muted" }, dots([d.paths.every(function (p) { return known.has(p); }) ? "Change to an entry" : "New entry", d.updated_at && day(d.updated_at)]))));
      })) : h("p", {}, "No drafts waiting. When an app suggests a new entry or a change, it shows up here first.")));
    });
  }
  function diff(text) {
    return h("pre", { class: "diff", tabindex: "0" }, text.replace(/\n$/, "").split("\n").filter(function (l, i) { return !(i < 2 && /^(---|\+\+\+)/.test(l)); }).map(function (l) {
      return h("span", { class: l[0] === "+" ? "add" : l[0] === "-" ? "cut" : l.slice(0, 2) === "@@" ? "at" : undefined }, l.slice(0, 2) === "@@" ? "…" : l || " ");
    }));
  }
  /** A new entry reads as it will look; a change shows what differs. */
  function preview(f) {
    var e = f.entry;
    if (!e) return [h("h2", {}, (bundle.entries.find(function (x) { return x.path === f.path; }) || {}).title || f.path), diff(f.diff)];
    return [
      h("h2", {}, e.title || f.path), e.description && h("p", { class: "lede" }, e.description),
      h("p", { class: "muted" }, dots([e.type, f.path])),
      article(e.content, e.title, { path: f.path, notes: [], defs: {} }),
      e.sources.length > 0 && h("h3", {}, "Sources"), e.sources.length > 0 && h("ul", {}, e.sources.map(source)),
      h("details", {}, h("summary", {}, "Show the file"), diff(f.diff))
    ];
  }
  function draft(id, mine) {
    api("GET", [bundle.id, "drafts", id]).then(function (r) {
      if (mine !== visit) return;
      if (!r.ok) return failed(r);
      var note = alertNote(), b = bundle;
      function done(text) { bundle = null; toast(text); location.hash = path("b", b.id, "drafts"); }
      function run(method, text) {
        return function (btn) {
          btn.disabled = true; note.textContent = "";
          api(method, [b.id, "drafts", id]).then(function (x) {
            if (!x.ok) { btn.disabled = false; return refused(x, note); }
            done(text);
          });
        };
      }
      var publish = run("POST", "Published");
      show("Draft", [
        h("a", { class: "back", href: path("b", b.id, "drafts") }, "‹ Drafts"), h("h1", {}, "Review draft"),
        h("p", { class: "lede" }, b.can.write ? r.data.files.every(function (f) { return f.entry; }) ? "This would be added as a new entry. Nothing changes until you publish." : "Added lines start with +, removed lines with −. Nothing changes until you publish." : "An editor of this bundle has to publish it."),
        r.data.files.map(preview).reduce(function (a, c) { return a.concat(c); }, [])
      ].reduce(function (a, c) { return a.concat(c); }, []).concat(note, b.can.write
        ? h("div", { class: "acts" }, button("Publish", "primary", function (e) { publish(e.currentTarget); }), confirming("Discard draft", "Delete this draft?", run("DELETE", "Draft discarded"))) : []));
    });
  }

  function feedback(mine) {
    api("GET", [bundle.id, "feedback"]).then(function (r) {
      if (mine !== visit) return;
      if (!r.ok) return failed(r);
      var b = bundle, titles = new Map(b.entries.map(function (e) { return [e.id, e.title]; }));
      show("Feedback", frame("feedback").concat(r.data.items.length ? h("ul", { class: "rows" }, r.data.items.map(function (f) {
        var note = alertNote(), li = h("li", { class: "item" });
        var text = h("input", { "aria-label": "What was done? (optional)", placeholder: "What was done? (optional)", maxlength: 1000 });
        var done = button("Mark as done", "outline", function () {
          done.disabled = true; note.textContent = "";
          api("POST", [b.id, "feedback", f.id], { note: text.value }).then(function (x) {
            if (!x.ok) { done.disabled = false; return refused(x, note); }
            toast("Marked as done"); go();
          });
        }, "Mark as done: " + f.summary.slice(0, 60));
        li.append(h("p", {}, h("b", {}, f.summary)), h("p", { class: "muted" }, dots([KINDS[f.kind], day(f.created_at)])));
        if (f.details) li.append(h("p", {}, f.details));
        if (f.concept_id) li.append(titles.has(f.concept_id) ? h("a", { href: path("b", b.id, "e", f.concept_id) }, titles.get(f.concept_id) || f.concept_id) : h("p", { class: "muted" }, f.concept_id));
        if (b.can.write) li.append(h("div", { class: "split acts" }, text, done), note);
        return li;
      })) : h("p", {}, "No open feedback. Reports about wrong or outdated entries show up here."),
        r.data.next_cursor && h("p", { class: "muted lede" }, "Showing the first 200. Mark some as done to see more.")));
    });
  }

  function people(mine) {
    api("GET", [bundle.id, "members"]).then(function (r) {
      if (mine !== visit) return;
      if (!r.ok) return failed(r);
      var b = bundle, note = alertNote(), rows = [];
      function change(sub, role, after) {
        note.textContent = "";
        return api("PUT", [b.id, "members"], { account: sub, role: role }).then(function (x) { if (!x.ok) refused(x, note); after(x); });
      }
      var ul = h("ul", { class: "rows" }, r.data.members.map(function (m) {
        var me = account && m.sub === account.id, label = h("span", {}, me ? "You" : "Account " + (m.sub.length > 16 ? m.sub.slice(0, 12) + "…" : m.sub));
        label.title = m.sub;
        rows.push({ sub: m.sub, label: label, text: label.textContent });
        var control = h("span", { class: "muted" }, ROLES[m.role]);
        if (b.can.manage && m.role !== "owner") {
          var pick = h("select", { "aria-label": "Access for account " + m.sub.slice(0, 12), on: { change: function () {
            pick.disabled = true;
            change(m.sub, pick.value, function (x) { pick.disabled = false; if (x.ok) { m.role = pick.value; toast("Access changed"); } else pick.value = m.role; });
          } } }, ["reader", "contributor", "editor"].map(function (k) { return h("option", { value: k, selected: k === m.role }, ROLES[k]); }));
          control = h("span", { class: "split" }, pick, confirming("Remove", "Remove access?", function (btn) {
            btn.disabled = true; note.textContent = "";
            api("DELETE", [b.id, "members", m.sub]).then(function (x) {
              if (!x.ok) { btn.disabled = false; return refused(x, note); }
              toast("Access removed"); go();
            });
          }, "Remove account " + m.sub.slice(0, 12)));
        }
        return h("li", { class: "item member split" }, label, control);
      }));
      var view = frame("access").concat(h("h2", {}, "People"),
        b.visibility !== "private" && h("p", { class: "muted" }, "Everyone who can sign in can read this bundle. Add people here to let them do more."),
        r.data.members.length ? ul : h("p", {}, "Nobody has extra access."), note);
      if (b.can.manage) view.push(adder(b, rows, change), settings(b));
      show(b.can.manage ? "Access and settings" : "People", view);
    });
  }
  function adder(b, rows, change) {
    var email = account && account.emailIds;
    var who = field("who", email ? "Email address or account ID" : "Account ID", "", 255);
    var role = h("select", { id: "role" }, ["reader", "contributor", "editor"].map(function (k) { return h("option", { value: k }, ROLES[k]); }));
    var hint = h("p", { class: "muted", role: "status" }), add = h("button", { class: "primary" }, "Give access");
    who.input.required = true;
    if (email) {
      who.input.setAttribute("autocapitalize", "none"); who.input.setAttribute("inputmode", "email");
      // Only ids are stored, so typing an email also shows which row it belongs to.
      who.input.addEventListener("input", function () {
        var typed = who.input.value.trim().toLowerCase();
        crypto.subtle.digest("SHA-256", new TextEncoder().encode(typed)).then(function (d) {
          if (typed !== who.input.value.trim().toLowerCase()) return;
          var sub = Array.from(new Uint8Array(d)).map(function (x) { return x.toString(16).padStart(2, "0"); }).join(""), hit = false;
          rows.forEach(function (row) {
            var match = row.sub === sub; hit = hit || match;
            row.label.replaceChildren(match ? h("mark", {}, typed) : row.text);
          });
          hint.textContent = hit ? "Already has access. Their row is highlighted above." : "";
        });
      });
    }
    return h("form", { on: { submit: function (e) {
      e.preventDefault(); add.disabled = true;
      change(who.input.value, role.value, function (x) {
        add.disabled = false;
        if (!x.ok) return who.input.focus();
        toast(x.data.canSignIn ? "Access given" : "Access given, but this account can't sign in to this server yet. The person who runs it has to allow it.");
        go();
      });
    } } }, h("h2", {}, "Give someone access"), h("p", { class: "muted" }, "They'll be able to read every entry in this bundle." + (email ? " People are listed by account ID. Type an email here to find their row." : "")),
      who.nodes, hint, h("label", { for: "role" }, "What they can do"), role, h("div", { class: "acts" }, add));
  }
  function settings(b) {
    var title = field("title", "Name", b.title, 120), about = field("about", "What's in it? Apps use this to decide when to look here.", b.description, 500, true);
    var note = alertNote(), save = h("button", { class: "primary" }, "Save");
    title.input.required = true;
    var typed = field("confirm", "To delete it, type its name: " + name(b), "", 200), gone = h("button", { class: "destroy", disabled: true }, "Delete bundle"), bad = alertNote();
    typed.input.addEventListener("input", function () { gone.disabled = typed.input.value.trim() !== name(b).trim(); });
    return h("div", {},
      h("form", { on: { submit: function (e) {
        e.preventDefault(); save.disabled = true; note.textContent = "";
        api("PATCH", [b.id], { title: title.input.value, description: about.input.value }).then(function (x) {
          save.disabled = false;
          if (!x.ok) return refused(x, note);
          bundle = null; toast("Saved"); go();
        });
      } } }, h("h2", {}, "Name and description"), title.nodes, about.nodes, note, h("div", { class: "acts" }, save)),
      b.can.delete && h("form", { on: { submit: function (e) {
        e.preventDefault(); if (gone.disabled) return;
        gone.disabled = true; bad.textContent = "";
        api("DELETE", [b.id], { confirm: b.id }).then(function (x) {
          if (!x.ok) { gone.disabled = false; return refused(x, bad); }
          bundle = null; toast("Bundle deleted"); location.hash = "#/";
        });
      } } }, h("h2", {}, "Delete this bundle"), h("p", { class: "muted" }, "This removes every entry and draft for everyone. It can't be undone."), typed.nodes, bad, h("div", { class: "acts" }, gone)));
  }

  // --- routing ---
  function go() {
    var mine = ++visit, p;
    try { p = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent); } catch (e) { p = [""]; }
    if (p[0] === "new") return create();
    if (p[0] !== "b" || !p[1]) { bundle = null; return home(mine); }
    inBundle(p[1], mine, function () {
      if (p[2] === "e" && p[3]) return entry(p[3], mine);
      if (p[2] === "drafts") return p[3] ? draft(p[3], mine) : drafts(mine);
      if (p[2] === "feedback") return feedback(mine);
      if (p[2] === "access") return account ? people(mine) : api("GET", []).then(function (r) { if (r.ok) account = r.data.account; if (mine === visit) people(mine); });
      entries();
    });
  }
  addEventListener("hashchange", go);
  $("signout").addEventListener("click", function () {
    $("signout").disabled = true;
    fetch("/bundles/logout", { method: "POST" }).then(function (res) {
      if (!res.ok) throw new Error();
      visit++; signIn(["You're signed out", "Sign in to see your bundles again."]);
    }).catch(function () { toast("Sign-out failed. Check your connection and try again."); }).then(function () { $("signout").disabled = false; });
  });
  go();
})();
`;

export function bundlesPage(nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>Knowledge bundles</title>
<link rel="preload" href="/bundles/geist-1.woff2" as="font" type="font/woff2" crossorigin>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<header class="band">
<div class="wrap top">
<a class="home" href="#/">Knowledge MCP</a>
<button type="button" id="signout" hidden>Sign out</button>
</div>
</header>
<main class="wrap" id="view"><p class="muted">Loading…</p></main>
<div id="toast" role="status"></div>
<noscript><p class="wrap">This page needs JavaScript.</p></noscript>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}
