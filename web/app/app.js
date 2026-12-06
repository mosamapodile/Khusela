/* Khusela super-app: one hub, many mini-apps.
 * No framework: fast on cheap phones, works offline, a single file to cache.
 */
(() => {
  "use strict";

  // ================================================================== storage & state
  const store = {
    get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };
  const DEFAULT_SETTINGS = { lang: "en", easy: false, readAuto: false, size: "normal", hc: false, video: false, oneTap: false,
    lite: false, dialMode: "demo", dialAs: "" };
  const S = {
    token: store.get("kh_token"), phone: store.get("kh_phone"), profile: store.get("kh_profile"), verifier: store.get("kh_verifier"),
    settings: Object.assign({}, DEFAULT_SETTINGS, store.get("kh_settings", {})),
    config: store.get("kh_config", { ussd_code: "*135#", areas: ["Soweto", "Alexandra", "Tembisa", "Other"] }),
    unlocked: false, lastEmergency: null, hiddenAt: null,
  };
  const AREAS = () => S.config.areas || ["Soweto", "Alexandra", "Tembisa", "Other"];
  const USSD = () => S.config.ussd_code || "*135#";

  // ================================================================== i18n
  function t(key, vars) {
    const table = window.KH_STRINGS[S.settings.lang] || window.KH_STRINGS.en;
    let s = table[key] ?? window.KH_STRINGS.en[key] ?? key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.split("{" + k + "}").join(String(v));
    return s;
  }
  const langInfo = () => window.KH_LANGS.find((l) => l.code === S.settings.lang) || window.KH_LANGS[0];

  // ================================================================== DOM helpers
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "html") el.innerHTML = v; // trusted icon markup only
      else if (k === "class") el.className = v;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const P = {
    siren: '<path d="M7 18v-6a5 5 0 0110 0v6"/><path d="M5 21h14M12 3v2M4.2 7.2l1.4 1.4M19.8 7.2l-1.4 1.4M10 13a2 2 0 012-2"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M8 15h3"/>',
    folder: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><path d="M8 13h8"/>',
    pin: '<path d="M12 21s-7-6.2-7-12a7 7 0 0114 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
    phone: '<path d="M5 3h4l2 5-2.5 1.5a11 11 0 006 6L16 13l5 2v4a2 2 0 01-2 2A16 16 0 013 5a2 2 0 012-2z"/>',
    keypad: '<circle cx="6" cy="5" r="1.4"/><circle cx="12" cy="5" r="1.4"/><circle cx="18" cy="5" r="1.4"/><circle cx="6" cy="11" r="1.4"/><circle cx="12" cy="11" r="1.4"/><circle cx="18" cy="11" r="1.4"/><circle cx="6" cy="17" r="1.4"/><circle cx="12" cy="17" r="1.4"/><circle cx="18" cy="17" r="1.4"/><circle cx="12" cy="22" r="1"/>',
    book: '<path d="M4 4h6a3 3 0 013 3v13a2 2 0 00-2-2H4zM20 4h-6a3 3 0 00-3 3v13a2 2 0 012-2h7z"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
    child: '<circle cx="12" cy="5" r="2.5"/><path d="M12 8v7M8 11h8M10 21l2-6 2 6"/>',
    heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.4 8.6-8 9.9C7.4 20.6 4 17 4 12V6z"/>',
    chat: '<path d="M4 5h16v11H8l-4 4z"/>',
    user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0114 0"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>',
    share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>',
    check: '<path d="M5 12l5 5 9-10"/>',
    hash: '<path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3"/>',
    eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6h-6v6H4a1 1 0 01-1-1z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    del: '<path d="M21 5H9l-6 7 6 7h12a1 1 0 001-1V6a1 1 0 00-1-1z"/><path d="M12 9l6 6M18 9l-6 6"/>',
    ambulance: '<rect x="2" y="7" width="13" height="10" rx="1"/><path d="M15 10h4l3 3v4h-7M8 9v6M5 12h6"/><circle cx="6" cy="18" r="1.8"/><circle cx="18" cy="18" r="1.8"/>',
    sms: '<path d="M4 5h16v11H8l-4 4z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/>',
  };
  const svg = (name, cls) => `<svg viewBox="0 0 24 24"${cls ? ` class="${cls}"` : ""}>${P[name] || ""}</svg>`;
  const icon = (name) => h("span", { "aria-hidden": "true", html: svg(name), style: "display:inline-flex" });
  const cic = (name, color) => h("span", { class: "cic " + color, "aria-hidden": "true", html: svg(name) });
  const ringSvg = () => '<svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle class="track" cx="18" cy="18" r="16.5"/><circle class="prog" cx="18" cy="18" r="16.5" pathLength="100"/></svg>';

  // ================================================================== toast, speech, exit
  let toastTimer;
  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
  }
  function speak(text) {
    if (!("speechSynthesis" in window) || !text) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const want = langInfo().speech;
    const voices = window.speechSynthesis.getVoices();
    const voice = voices.find((v) => v.lang === want) || voices.find((v) => v.lang && v.lang.startsWith(want.slice(0, 2))) || voices.find((v) => v.lang === "en-ZA") || null;
    if (voice) u.voice = voice;
    u.lang = voice ? voice.lang : want; u.rate = 0.92;
    const btn = document.getElementById("speak");
    u.onend = () => btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-pressed", "true");
    window.speechSynthesis.speak(u);
  }
  function readScreen() {
    const clone = document.getElementById("main").cloneNode(true);
    clone.querySelectorAll("[data-noread], .hash").forEach((n) => n.remove());
    speak(clone.innerText.replace(/\s+\n/g, "\n"));
  }
  document.getElementById("speak").addEventListener("click", () => {
    if ("speechSynthesis" in window && window.speechSynthesis.speaking) { window.speechSynthesis.cancel(); document.getElementById("speak").setAttribute("aria-pressed", "false"); }
    else readScreen();
  });
  function quickExit() {
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch { /* ignore */ }
    Witness.abortSilently();
    document.getElementById("main").innerHTML = "";
    try { sessionStorage.clear(); } catch { /* ignore */ }
    S.unlocked = false;
    window.location.replace("https://www.google.com/search?q=weather+today");
  }
  document.getElementById("exit").addEventListener("click", quickExit);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.getElementById("modal").hidden) quickExit(); });

  // ================================================================== network & offline queue
  class ApiError extends Error { constructor(m, status, code) { super(m); this.status = status; this.code = code; } }
  async function api(method, path, body, opts = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 15000);
    let res;
    try {
      res = await fetch(path, { method, signal: ctrl.signal, cache: "no-store",
        headers: Object.assign({ "Content-Type": "application/json" }, S.token ? { Authorization: "Bearer " + S.token } : {}),
        body: body ? JSON.stringify(body) : undefined });
    } catch {
      clearTimeout(timer);
      if (opts.queue) { enqueue(path, body); return { queued: true }; }
      throw new ApiError(t("offline_banner"), 0, "offline");
    }
    clearTimeout(timer);
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && data.code === "auth") { lockOut(); throw new ApiError(data.error, 401, "auth"); }
    if (!res.ok) throw new ApiError(data.error || t("error_generic"), res.status, data.code);
    return data;
  }
  function enqueue(path, body) { const q = store.get("kh_queue", []); q.push({ path, body, at: Date.now() }); store.set("kh_queue", q); }
  let flushing = false;
  async function flushQueue() {
    if (flushing || !S.token) return;
    const q = store.get("kh_queue", []);
    if (!q.length) return;
    flushing = true;
    const left = [];
    for (const item of q) { try { await api("POST", item.path, item.body); } catch (err) { if (err.code === "offline") left.push(item); } }
    store.set("kh_queue", left);
    flushing = false;
    if (q.length > left.length) toast(t("saved"));
  }
  function setOnline(on) {
    const bar = document.getElementById("offline");
    bar.textContent = t("offline_banner"); bar.hidden = on;
    if (on) { flushQueue(); Witness.pump(); }
  }
  window.addEventListener("online", () => setOnline(true));
  window.addEventListener("offline", () => setOnline(false));
  setInterval(() => { if (navigator.onLine) flushQueue(); }, 15000);

  // ================================================================== crypto
  const enc = new TextEncoder();
  function b64(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  async function pinVerifier(pin, saltHex) {
    const salt = saltHex ? new Uint8Array(saltHex.match(/../g).map((x) => parseInt(x, 16))) : crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 150000 }, key, 256);
    return { salt: hex(salt), hash: hex(bits) };
  }
  async function checkLocalPin(pin) {
    if (!S.verifier) return null;
    return (await pinVerifier(pin, S.verifier.salt)).hash === S.verifier.hash;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ================================================================== Witness (Ufakazi)
  const Witness = {
    active: false, stream: null, rec: null, aesKey: null, sessionId: null, meta: null, idx: 0, queue: [], uploading: false, wakeLock: null,
    async ensureVault() {
      let jwk = store.get("kh_vault");
      if (!jwk && navigator.onLine) { try { jwk = (await api("GET", "/api/vault/public-key")).jwk; store.set("kh_vault", jwk); } catch { /* offline */ } }
      return jwk;
    },
    pickMime(video) {
      const opts = video ? ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"] : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
      return opts.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
    },
    async start(emergencyId) {
      if (this.active) return true;
      const jwk = await this.ensureVault();
      if (!jwk || !navigator.mediaDevices || !window.MediaRecorder) return false;
      const video = !!S.settings.video;
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false },
          video: video ? { facingMode: "environment", width: { ideal: 640 }, frameRate: { ideal: 15 } } : false });
      } catch { return false; }
      const mime = this.pickMime(video);
      this.aesKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
      const raw = await crypto.subtle.exportKey("raw", this.aesKey);
      const rsa = await crypto.subtle.importKey("jwk", Object.assign({}, jwk, { key_ops: ["encrypt"] }), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
      const wrapped = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, rsa, raw);
      this.meta = { kind: video ? "video" : "audio", mime, wrapped_key: b64(wrapped), emergency_id: emergencyId || null };
      this.sessionId = null; this.idx = 0; this.queue = []; this.active = true;
      this.rec = new MediaRecorder(this.stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000, videoBitsPerSecond: 300000 } : undefined);
      this.rec.ondataavailable = (e) => { if (e.data && e.data.size) this.enqueue(e.data); };
      this.rec.start(5000);
      try { this.wakeLock = await navigator.wakeLock.request("screen"); } catch { /* unsupported */ }
      this.pump();
      return true;
    },
    async enqueue(blob) {
      const idx = this.idx++;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.aesKey, await blob.arrayBuffer());
      this.queue.push({ idx, iv: b64(iv), data: b64(ct), sha256: hex(await crypto.subtle.digest("SHA-256", ct)) });
      this.pump();
    },
    async pump() {
      if (this.uploading || !this.meta) return;
      this.uploading = true;
      try {
        while (this.queue.length || (!this.sessionId && this.active)) {
          if (!navigator.onLine) break;
          if (!this.sessionId) { try { this.sessionId = (await api("POST", "/api/witness/start", this.meta)).session_id; } catch { await sleep(3000); continue; } }
          if (!this.queue.length) break;
          try { await api("POST", `/api/witness/${this.sessionId}/chunk`, this.queue[0], { timeout: 30000 }); this.queue.shift(); }
          catch (err) { if (err.status === 400 || err.status === 404) this.queue.shift(); else await sleep(3000); }
        }
      } finally { this.uploading = false; }
    },
    async stop() {
      if (!this.active) return;
      await new Promise((resolve) => {
        if (!this.rec || this.rec.state === "inactive") return resolve();
        this.rec.addEventListener("stop", resolve, { once: true }); this.rec.stop();
      });
      this.stream.getTracks().forEach((tr) => tr.stop());
      this.active = false;
      try { this.wakeLock && this.wakeLock.release(); } catch { /* ignore */ }
      await sleep(300);
      const deadline = Date.now() + 15000;
      while ((this.queue.length || this.uploading) && Date.now() < deadline) { this.pump(); await sleep(500); }
      if (this.sessionId) { try { await api("POST", `/api/witness/${this.sessionId}/stop`, {}); } catch { /* sealed later by server */ } }
    },
    abortSilently() {
      try { if (this.rec && this.rec.state !== "inactive") this.rec.stop(); } catch { /* ignore */ }
      try { this.stream && this.stream.getTracks().forEach((tr) => tr.stop()); } catch { /* ignore */ }
      this.active = false;
    },
  };

  // ================================================================== session & settings
  async function saveLogin(data, pin) {
    S.token = data.token; S.profile = data.profile; S.phone = data.profile.phone;
    S.verifier = await pinVerifier(pin);
    store.set("kh_token", S.token); store.set("kh_profile", S.profile); store.set("kh_phone", S.phone); store.set("kh_verifier", S.verifier);
    if (data.profile.language && data.profile.language !== S.settings.lang) setSetting("lang", data.profile.language);
    S.unlocked = true;
    Witness.ensureVault(); flushQueue();
  }
  function lockOut() { S.unlocked = false; if (location.hash !== "#/lock") location.hash = "#/lock"; }
  function forgetDevice() {
    ["kh_token", "kh_profile", "kh_phone", "kh_verifier", "kh_queue", "kh_vault"].forEach(store.del);
    S.token = S.profile = S.phone = S.verifier = null; S.unlocked = false;
  }
  function setSetting(k, v) { S.settings[k] = v; store.set("kh_settings", S.settings); applySettings(); }
  function applySettings() {
    const html = document.documentElement;
    html.lang = S.settings.lang;
    html.classList.toggle("size-large", S.settings.size === "large");
    html.classList.toggle("size-largest", S.settings.size === "largest");
    document.body.classList.toggle("easy", !!S.settings.easy);
    document.body.classList.toggle("hc", !!S.settings.hc);
    document.body.classList.toggle("lite", !!S.settings.lite);
    document.getElementById("exit-label").textContent = t("exit");
    document.getElementById("exit").setAttribute("aria-label", t("exit_hint"));
    document.getElementById("speak-label").textContent = t("listen");
    document.getElementById("back").setAttribute("aria-label", t("back"));
    document.getElementById("offline").textContent = t("offline_banner");
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) S.hiddenAt = Date.now();
    else if (S.hiddenAt && Date.now() - S.hiddenAt > 120000 && S.unlocked && !Witness.active) lockOut();
  });

  // ================================================================== formatting
  const fmtTime = (iso) => { try { return new Date(iso).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false }); } catch { return ""; } };
  function fmtDate(iso, withTime) {
    try {
      const opts = { day: "numeric", month: "short" };
      if (withTime) Object.assign(opts, { hour: "2-digit", minute: "2-digit", hour12: false });
      return new Date(iso).toLocaleString(S.settings.lang === "af" ? "af-ZA" : "en-ZA", opts);
    } catch { return iso; }
  }
  const ago = (m) => m < 60 ? t("min_ago", { n: Math.max(1, m) }) : m < 2880 ? t("hours_ago", { n: Math.round(m / 60) }) : t("days_ago", { n: Math.round(m / 1440) });
  const greeting = () => { const hr = new Date().getHours(); return t(hr < 12 ? "greet_morning" : hr < 17 ? "greet_afternoon" : "greet_evening"); };
  const telHref = (num) => "tel:" + num.replace(/\s/g, "").replace(/#/g, "%23");
  const prettyNum = (n) => /[*#]/.test(n) ? n : n.replace(/^(\d{4})(\d{3})(\d{3})$/, "$1 $2 $3").replace(/^\+27(\d{2})(\d{3})(\d{4})$/, "0$1 $2 $3");
  async function copyText(text) { try { await navigator.clipboard.writeText(text); toast(t("copied")); } catch { toast(text); } }

  // ================================================================== press-and-hold helper
  function attachHold(el, onFire, { tapFires = false } = {}) {
    let timer = null;
    const cancel = () => { clearTimeout(timer); timer = null; el.classList.remove("holding"); };
    const start = (e) => {
      if (tapFires || S.settings.oneTap) return;
      if (e && e.cancelable) e.preventDefault();
      if (timer) return;
      el.classList.add("holding");
      timer = setTimeout(() => { cancel(); onFire(); }, 2000);
    };
    el.addEventListener("pointerdown", start);
    ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => el.addEventListener(ev, cancel));
    el.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) { e.preventDefault(); start(); } });
    el.addEventListener("keyup", (e) => { if (e.key === "Enter" || e.key === " ") cancel(); });
    el.addEventListener("click", () => { if (tapFires || S.settings.oneTap) onFire(); });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  // ================================================================== icons & building blocks
  const APP_BUILD = "6";
  Object.assign(P, {
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    scale: '<path d="M12 3v18M7 21h10M5 7h14M5 7l-3 6a3 3 0 006 0zM19 7l-3 6a3 3 0 006 0z"/>',
    sprout: '<path d="M12 21v-9M12 12c0-4 3-7 8-7 0 5-3 8-8 7zM12 14c0-3-2.5-5-7-5 0 4 2.5 6 7 5z"/>',
    house: '<path d="M3 11l9-7 9 7v9a1 1 0 01-1 1H4a1 1 0 01-1-1z"/><path d="M12 17s-3-1.8-3-3.6a1.6 1.6 0 013-.8 1.6 1.6 0 013 .8C15 15.2 12 17 12 17z"/>',
    pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>',
    hand: '<path d="M8 13V5a1.5 1.5 0 013 0v6M11 11V4a1.5 1.5 0 013 0v7M14 11V6a1.5 1.5 0 013 0v8a7 7 0 01-7 7h-.5A5.5 5.5 0 014 15.5V12a1.5 1.5 0 013 0v2"/>',
    people: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.4"/><path d="M3 20a6 6 0 0112 0M14 20a5 5 0 018-4"/>',
    alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5v.5"/>',
    idcard: '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="11" r="2.2"/><path d="M4.8 16a3.4 3.4 0 016.4 0M14 10h5M14 14h4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/>',
    arrow: '<path d="M9 5l7 7-7 7"/>',
    speaker: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 8.5a5 5 0 010 7M18.5 6a8.5 8.5 0 010 12"/>',
    wait: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    dot: '<circle cx="12" cy="12" r="4"/>',
  });
  const ic = (name, tone) => h("span", { class: "ic c-" + tone, "aria-hidden": "true", html: svg(name) });
  const STAGE_ICON = { help: "hand", place: "house", story: "pen", police: "shield", court: "scale", forward: "sprout" };
  const STATE_ICON = { done: "check", active: "arrow", attention: "alert", todo: "dot" };
  const statePill = (st) => h("span", { class: "pill " + st }, h("span", { html: svg(STATE_ICON[st]), "aria-hidden": "true", style: "display:flex" }), t("state_" + st));
  const listenBtn = (target) => h("button", { class: "listen", type: "button", onclick: (e) => { e.preventDefault(); e.stopPropagation(); const n = typeof target === "function" ? target() : target; speak(n.innerText.replace(/\s+/g, " ")); } },
    h("span", { html: svg("speaker"), "aria-hidden": "true", style: "display:flex" }), t("listen"));
  function card(title, iconName, tone, ...body) {
    const el = h("section", { class: "card" });
    el.append(h("div", { class: "card-head" }, h("h3", null, iconName ? ic(iconName, tone || "info") : null, title), listenBtn(el)), ...body.flat().filter(Boolean));
    return el;
  }

  // ================================================================== router + tab bar
  const routes = {};
  const PRIVATE = new Set(["home", "sos", "emergency", "express", "standard", "place", "file", "settings", "id"]);
  function route(name, opts, fn) { routes[name] = Object.assign({ render: fn }, opts); }
  function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
  function render() {
    const raw = (location.hash || "#/").slice(2);
    const [name, ...rest] = raw.split("/");
    let key = name || (S.unlocked ? "home" : "welcome");
    if (key === "welcome" && S.unlocked) key = "home";
    if (!routes[key]) key = S.unlocked ? "home" : "welcome";
    if (PRIVATE.has(key) && !S.unlocked) key = S.token ? "lock" : "welcome";
    const r = routes[key];
    const main = document.getElementById("main");
    main.innerHTML = ""; main.className = "";
    const nativeAppend = Element.prototype.append;
    main.append = (...kids) => nativeAppend.apply(main, kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
    document.getElementById("title").textContent = r.title ? t(r.title) : "";
    const isRoot = key === "home" || key === "welcome";
    document.getElementById("back").hidden = isRoot;
    document.getElementById("brand").hidden = !isRoot;
    renderTabs(r.tab || key, !r.noTabs);
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch { /* ignore */ }
    Promise.resolve(r.render(main, rest)).then(() => {
      main.focus({ preventScroll: true }); window.scrollTo(0, 0);
      if (S.settings.readAuto || r.autoRead) setTimeout(readScreen, 250);
    });
  }
  window.addEventListener("hashchange", render);
  document.getElementById("back").addEventListener("click", () => { if (history.length > 1) history.back(); else go("#/"); });

  function renderTabs(active, show) {
    const nav = document.getElementById("tabs");
    nav.hidden = !show; nav.innerHTML = "";
    if (!show) return;
    const tab = (id, href, icn, label) => h("a", { class: "tab", href, "aria-current": active === id ? "page" : null }, h("span", { html: svg(icn), "aria-hidden": "true" }), label);
    if (S.unlocked) {
      const fab = h("button", { class: "fab", type: "button", "aria-label": `${t("in_danger")}. ${S.settings.oneTap ? t("tap_once") : t("hold_2s")}`, html: svg("siren", "ic") + ringSvg() });
      attachHold(fab, triggerEmergency);
      nav.append(tab("home", "#/home", "home", t("home")), tab("file", "#/file", "flag", t("journey_tab")),
        h("div", { class: "fab-slot" }, fab, h("span", { class: "fab-label", "aria-hidden": "true" }, "SOS")),
        tab("call", "#/call", "phone", t("call")), tab("settings", "#/settings", "user", t("me")));
    } else {
      const fab = h("a", { class: "fab public", href: "#/call", "aria-label": t("call_help"), html: svg("phone", "ic") });
      nav.append(tab("welcome", "#/", "home", t("home")), tab("help", "#/help", "pin", t("find_help")),
        h("div", { class: "fab-slot" }, fab, h("span", { class: "fab-label public", "aria-hidden": "true" }, t("call"))),
        tab("dial", "#/dial", "keypad", t("fast_dial")), tab("learn", "#/learn", "book", t("learn")));
    }
  }

  // ================================================================== shared
  function langChips(onChange) {
    return h("div", { class: "chips", role: "group", "aria-label": "Language" },
      window.KH_LANGS.map((l) => h("button", { class: "chip", type: "button", lang: l.code, "aria-pressed": String(S.settings.lang === l.code),
        onclick: () => { setSetting("lang", l.code); if (onChange) onChange(l.code); render(); } }, l.name)));
  }
  const saveLang = (code) => { if (S.unlocked && navigator.onLine) api("POST", "/api/settings", { language: code }).then((d) => { S.profile = d.profile; store.set("kh_profile", d.profile); }).catch(() => {}); };
  const errorBox = () => h("p", { class: "error", role: "alert" });
  const tileLink = (href, icn, tone, label, cls) => h("a", { class: "tile " + (cls || ""), href }, ic(icn, tone), h("strong", null, label));
  function statusText(req) {
    if (!req) return t("status_none");
    const map = { booked: t("status_booked", { date: req.leave_date ? fmtDate(req.leave_date) : "" }), searching: t("status_searching", { deps: req.dependents }),
      pending_ngo: t("status_pending_ngo"), approved: `${t("status_approved")}: ${req.ngo_name || ""}`, confirmed: `${t("status_confirmed")}: ${req.ngo_name || ""}`,
      arrived: t("status_arrived"), needs_placement: t("status_needs_placement") };
    return map[req.status] || t("status_none");
  }
  const TONES = ["info", "safe", "warn", "info", "danger", "safe"];
  let learnCache = null;
  async function loadLearn() {
    if (learnCache) return learnCache;
    try { learnCache = await (await fetch("learn.json")).json(); } catch { learnCache = { articles: [] }; }
    return learnCache;
  }
  const loc = (obj) => (obj && (obj[S.settings.lang] || obj.en)) || "";

  function colourLegend() {
    const row = (bg, icn, text) => h("li", null, h("span", { class: "sw", style: `background:${bg}`, html: svg(icn), "aria-hidden": "true" }), text);
    return card(t("colours_title"), "eye", "info", h("ul", { class: "legend" },
      row("var(--danger)", "siren", t("red_means")), row("var(--safe)", "check", t("green_means")), row("var(--warn)", "alert", t("orange_means")),
      row("var(--info)", "arrow", t("blue_means")), row("var(--grey)", "dot", t("grey_means"))));
  }

  // ================================================================== WELCOME
  route("welcome", { tab: "welcome" }, (main) => {
    main.append(
      h("div", { class: "greet" }, h("p", { class: "hi" }, t("tagline")), h("h2", null, t("welcome_title"))),
      card("Language / Ulimi", "globe", "info", langChips()),
      S.token
        ? h("a", { class: "act info", href: "#/lock" }, h("span", { class: "ic", html: svg("lock"), "aria-hidden": "true" }), h("span", { class: "txt" }, h("strong", null, t("unlock"))), h("span", { class: "go", html: svg("arrow"), "aria-hidden": "true" }))
        : [h("a", { class: "act info", href: "#/register" }, h("span", { class: "ic", html: svg("user"), "aria-hidden": "true" }), h("span", { class: "txt" }, h("strong", null, t("create_account")), h("span", { class: "sub" }, t("consent")))),
          h("a", { class: "btn btn-plain btn-block", href: "#/signin" }, t("sign_in"))],
      S.token ? h("button", { class: "link-btn", type: "button", onclick: () => { forgetDevice(); go("#/signin"); } }, t("use_other_account")) : null,
      h("div", { class: "section-head" }, h("h3", null, t("public_help"))),
      h("a", { class: "act safe", href: "#/call" }, h("span", { class: "ic", html: svg("phone"), "aria-hidden": "true" }), h("span", { class: "txt" }, h("strong", null, t("call_help")), h("span", { class: "sub" }, t("fast_call_sub")))),
      h("div", { class: "tiles" }, tileLink("#/kids", "child", "info", t("children")), tileLink("#/help", "pin", "safe", t("find_help")),
        tileLink("#/dial", "keypad", "info", t("fast_dial")), tileLink("#/learn", "book", "info", t("learn"))));
  });

  // ================================================================== HOME
  async function loadQr(el) {
    try { const res = await fetch("/api/id/qr", { headers: { Authorization: "Bearer " + S.token }, cache: "no-store" }); if (res.ok) el.innerHTML = await res.text(); } catch { el.hidden = true; }
  }
  route("home", { tab: "home" }, async (main) => {
    const homeQr = h("span", { class: "qr qr-sm", role: "img", "aria-label": t("scan_hint") });
    loadQr(homeQr);
    const danger = h("button", { class: "act danger big", type: "button" }, h("span", { class: "fill", "aria-hidden": "true" }),
      h("span", { class: "ic", html: svg("siren"), "aria-hidden": "true" }),
      h("span", { class: "txt" }, h("strong", null, t("in_danger")), h("span", { class: "sub" }, S.settings.oneTap ? t("tap_once") : t("hold_2s"))));
    attachHold(danger, triggerEmergency);
    const jSub = h("span", { class: "sub" }, "…");
    const jSteps = h("div", { class: "steps-mini", "aria-hidden": "true" });
    main.append(
      h("div", { class: "greet" }, h("p", { class: "hi" }, greeting()), h("h2", null, t("home_question"))),
      h("a", { class: "id-strip", href: "#/id" }, h("span", { html: svg("idcard"), "aria-hidden": "true", style: "display:flex" }),
        h("span", { class: "grow" }, t("my_id_number"), h("br"), h("span", { class: "num", "data-noread": true }, S.profile ? S.profile.file_no : ""),
          h("span", { class: "small", style: "display:block;font-weight:650" }, t("scan_hint"))), homeQr),
      danger,
      h("a", { class: "act safe", href: "#/place" }, h("span", { class: "ic", html: svg("house"), "aria-hidden": "true" }),
        h("span", { class: "txt" }, h("strong", null, t("safe_place")), h("span", { class: "sub" }, t("safe_place_sub"))), h("span", { class: "go", html: svg("arrow"), "aria-hidden": "true" })),
      h("a", { class: "act info", href: "#/file" }, h("span", { class: "ic", html: svg("flag"), "aria-hidden": "true" }),
        h("span", { class: "txt" }, h("strong", null, t("journey")), jSub, jSteps), h("span", { class: "go", html: svg("arrow"), "aria-hidden": "true" })),
      h("div", { class: "tiles hide-easy", style: "margin-top:6px" },
        tileLink("#/call", "phone", "safe", t("call_help")), tileLink("#/help", "pin", "safe", t("find_help")),
        tileLink("#/kids", "child", "info", t("children")), tileLink("#/learn", "book", "info", t("learn"))));
    if (!navigator.onLine) { jSub.textContent = t("offline_banner"); return; }
    try {
      const f = await api("GET", "/api/file");
      const j = f.journey; const cur = j.stages.find((s) => s.key === j.current);
      jSub.textContent = `${t("step_of", { n: j.stages.indexOf(cur) + 1, total: j.total })}: ${t("st_" + cur.key)}`;
      j.stages.forEach((s) => jSteps.append(h("i", { class: s.status })));
    } catch { jSub.textContent = ""; }
  });

  // ================================================================== I NEED A SAFE PLACE (choice)
  route("place", { title: "safe_place", tab: "home" }, (main) => {
    main.append(h("h2", null, t("safe_choice_q")),
      h("a", { class: "act safe big", href: "#/express" }, h("span", { class: "ic", html: svg("bolt"), "aria-hidden": "true" }),
        h("span", { class: "txt" }, h("strong", null, t("leave_now")), h("span", { class: "sub" }, t("leave_now_sub"))), h("span", { class: "go", html: svg("arrow"), "aria-hidden": "true" })),
      h("a", { class: "act info big", href: "#/standard" }, h("span", { class: "ic", html: svg("calendar"), "aria-hidden": "true" }),
        h("span", { class: "txt" }, h("strong", null, t("plan_day")), h("span", { class: "sub" }, t("plan_day_sub"))), h("span", { class: "go", html: svg("arrow"), "aria-hidden": "true" })),
      card(t("shelter_privacy").split(".")[0] + ".", "lock", "info", h("p", { class: "muted", style: "margin:0" }, t("shelter_privacy"))));
  });

  // ================================================================== KIDS
  route("kids", { title: "children", autoRead: true }, (main) => {
    const kid = (href, icn, cls, title, sub, num) => h("a", { class: "kid-btn " + cls, href },
      h("span", { class: "ic", html: svg(icn), "aria-hidden": "true" }), h("span", null, h("strong", null, title), h("span", null, sub), h("span", { class: "num", "data-noread": true }, num)));
    const sun = '<svg viewBox="0 0 96 96" class="sunface"><g stroke="#f5b700" stroke-width="5" stroke-linecap="round">' +
      [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<line x1="48" y1="8" x2="48" y2="18" transform="rotate(${a} 48 48)"/>`).join("") +
      '</g><circle cx="48" cy="48" r="24" fill="#f5b700" stroke="none"/><circle cx="40" cy="45" r="3" fill="#101828" stroke="none"/><circle cx="56" cy="45" r="3" fill="#101828" stroke="none"/><path d="M38 55q10 9 20 0" stroke="#101828" stroke-width="3.5" fill="none" stroke-linecap="round"/></svg>';
    main.append(h("div", { class: "kids-hero" }, h("div", { html: sun, "aria-hidden": "true" }), h("h2", null, t("kids_title")), h("p", { class: "muted" }, t("kids_tip"))),
      kid("tel:10111", "shield", "k-danger", t("kids_police"), t("kids_police_sub"), "10111"),
      kid("tel:0800055555", "chat", "k-safe", t("kids_childline"), t("kids_childline_sub"), "0800 055 555"),
      kid("tel:0800428428", "heart", "k-info", t("kids_helper"), t("kids_helper_sub"), "0800 428 428"));
  });

  // ================================================================== LOCK / SIGN IN / REGISTER
  function pinPad(onDigit) {
    const keys = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"], ["", ""], ["0", "+"], ["del", ""]];
    return h("div", { class: "pad" }, keys.map(([k, sub]) => k === "" ? h("span", { class: "pad-blank" })
      : h("button", { class: "key" + (k === "del" ? " ghost" : ""), type: "button", "aria-label": k === "del" ? "Delete" : k, onclick: (e) => { e.stopPropagation(); onDigit(k); } },
        k === "del" ? h("span", { html: svg("del"), "aria-hidden": "true" }) : [k, h("small", null, sub)])));
  }
  route("lock", { title: "unlock", noTabs: true }, (main) => {
    if (!S.token) { go("#/signin"); return; }
    let pin = ""; let busy = false;
    const dots = h("div", { class: "dots", "aria-hidden": "true" }, [0, 1, 2, 3, 4].map(() => h("i")));
    const live = h("p", { class: "sr", "aria-live": "polite" });
    const err = errorBox();
    const paint = () => { [...dots.children].forEach((d, i) => d.classList.toggle("on", i < pin.length)); live.textContent = `${pin.length} / 5`; };
    async function submit() {
      busy = true;
      const f = store.get("kh_lockfails", { n: 0, until: 0 });
      if (f.until > Date.now()) { err.textContent = t("wrong_pin"); pin = ""; paint(); busy = false; return; }
      let ok = await checkLocalPin(pin);
      if (ok === null || (ok === false && navigator.onLine)) {
        try { await saveLogin(await api("POST", "/api/auth/login", { phone: S.phone, pin }), pin); ok = true; }
        catch (e) { ok = false; if (e.code === "locked") err.textContent = e.message; }
      } else if (ok && navigator.onLine) { api("POST", "/api/auth/login", { phone: S.phone, pin }).then((d) => saveLogin(d, pin)).catch(() => {}); }
      if (ok) { store.set("kh_lockfails", { n: 0, until: 0 }); S.unlocked = true; go("#/home"); return; }
      const n = f.n + 1;
      store.set("kh_lockfails", { n: n >= 5 ? 0 : n, until: n >= 5 ? Date.now() + 60000 : 0 });
      if (!err.textContent) err.textContent = t("wrong_pin");
      pin = ""; paint(); busy = false;
    }
    const press = (d) => { if (busy) return; err.textContent = ""; if (d === "del") pin = pin.slice(0, -1); else if (pin.length < 5) pin += d; paint(); if (pin.length === 5) submit(); };
    main.append(h("div", { class: "center", style: "margin-top:12px" }, h("span", { class: "brand-mark", style: "margin:0 auto;width:60px;height:60px;border-radius:18px", html: '<svg viewBox="0 0 32 32" style="width:34px;height:34px"><path d="M16 3l11 4v8c0 7-4.7 12.2-11 14-6.3-1.8-11-7-11-14V7z"/><path class="brand-in" d="M16 10l4 4-4 8-4-8z"/></svg>', "aria-hidden": "true" }),
      h("h2", { style: "margin-top:16px" }, t("enter_pin"))), dots, live, err, pinPad(press),
      h("p", { class: "faint small center", style: "margin-top:20px" }, t("forgot_pin")),
      h("p", { class: "center" }, h("button", { class: "link-btn", type: "button", onclick: () => { forgetDevice(); go("#/signin"); } }, t("use_other_account"))));
    const onKey = (e) => { if (/^[0-9]$/.test(e.key)) press(e.key); else if (e.key === "Backspace") press("del"); };
    document.addEventListener("keydown", onKey);
    window.addEventListener("hashchange", () => document.removeEventListener("keydown", onKey), { once: true });
  });
  const pinInput = (id, label) => h("label", { class: "field" }, h("span", null, label),
    h("input", { class: "input", id, type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "5", autocomplete: "off", required: true }));
  route("signin", { title: "sign_in", tab: "welcome" }, (main) => {
    const err = errorBox();
    const form = h("form", { class: "card", novalidate: true },
      h("label", { class: "field" }, h("span", null, t("phone")), h("input", { class: "input", id: "phone", type: "tel", inputmode: "tel", autocomplete: "tel", required: true, value: S.phone || "" })),
      pinInput("pin", t("pin")), err, h("button", { class: "btn btn-primary btn-block", type: "submit" }, t("sign_in")),
      h("p", { class: "center", style: "margin:14px 0 0" }, h("a", { href: "#/register" }, t("create_account"))));
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); err.textContent = "";
      const phone = form.querySelector("#phone").value, pin = form.querySelector("#pin").value;
      try { await saveLogin(await api("POST", "/api/auth/login", { phone, pin }), pin); go("#/home"); } catch (ex) { err.textContent = ex.message; }
    });
    main.append(h("h2", null, t("sign_in")), form, card(t("my_id_number"), "idcard", "info", h("p", { class: "muted", style: "margin:0" }, t("new_number_hint"))));
  });
  route("register", { title: "create_account", tab: "welcome" }, (main) => {
    const err = errorBox();
    const form = h("form", { class: "card", novalidate: true }, langChips(),
      h("label", { class: "field" }, h("span", null, t("phone")), h("input", { class: "input", id: "phone", type: "tel", inputmode: "tel", autocomplete: "tel", required: true })),
      pinInput("pin", t("pin")), pinInput("pin2", t("pin_again")),
      h("label", { class: "field" }, h("span", null, t("area")), h("select", { class: "input", id: "area" }, AREAS().map((a) => h("option", { value: a }, a)))),
      h("label", { class: "field" }, h("span", null, t("trusted_contact")), h("input", { class: "input", id: "contact", type: "tel", inputmode: "tel" }), h("small", null, t("trusted_hint"))),
      h("label", { class: "check" }, h("input", { type: "checkbox", id: "consent", required: true }), h("span", null, t("consent"))),
      err, h("button", { class: "btn btn-primary btn-block", type: "submit" }, t("create")));
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); err.textContent = "";
      const v = (id) => form.querySelector("#" + id).value.trim();
      if (!/^\d{5}$/.test(v("pin"))) { err.textContent = t("pin_rule"); return; }
      if (v("pin") !== v("pin2")) { err.textContent = t("pins_differ"); return; }
      if (!form.querySelector("#consent").checked) { form.querySelector("#consent").focus(); return; }
      try { await saveLogin(await api("POST", "/api/auth/register", { phone: v("phone"), pin: v("pin"), language: S.settings.lang, area: v("area"), trusted_contact: v("contact") || null }), v("pin")); go("#/home"); }
      catch (ex) { err.textContent = ex.message; }
    });
    main.append(h("h2", null, t("create_account")), form);
  });

  // ================================================================== EMERGENCY
  function getLocation() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve({});
      const done = setTimeout(() => resolve({}), 4000);
      navigator.geolocation.getCurrentPosition((p) => { clearTimeout(done); resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }); },
        () => { clearTimeout(done); resolve({}); }, { enableHighAccuracy: true, timeout: 3500, maximumAge: 60000 });
    });
  }
  async function triggerEmergency() {
    if (!S.unlocked) { go("#/call"); return; }
    S.lastEmergency = { status: "sending", witness: "starting" };
    const overlay = document.getElementById("witness");
    overlay.hidden = false; overlay.innerHTML = "";
    const where = await getLocation();
    let emergencyId = null;
    try {
      const res = await api("POST", "/api/emergency", Object.assign({}, where), { queue: true, timeout: 8000 });
      if (res.queued) { const q = store.get("kh_queue", []); if (q.length) { q[q.length - 1].body.queued = true; store.set("kh_queue", q); } S.lastEmergency.status = "queued"; }
      else { S.lastEmergency.status = "sent"; emergencyId = res.emergency_id; }
    } catch { S.lastEmergency.status = "queued"; }
    const started = await Witness.start(emergencyId);
    S.lastEmergency.witness = started ? "recording" : "unavailable";
    if (!started) { overlay.hidden = true; go("#/sos"); return; }
    blackScreen(overlay);
  }
  function blackScreen(overlay) {
    overlay.innerHTML = ""; overlay.setAttribute("aria-hidden", "true");
    overlay.append(h("p", { class: "whisper" }, t("tap_to_stop")));
    let taps = [];
    const onTap = () => { const now = Date.now(); taps = taps.filter((x) => now - x < 4000); taps.push(now); if (taps.length >= 5) { overlay.removeEventListener("click", onTap); pinSheet(overlay); } };
    overlay.addEventListener("click", onTap);
  }
  function pinSheet(overlay) {
    let pin = "";
    const dots = h("div", { class: "dots" }, [0, 1, 2, 3, 4].map(() => h("i")));
    const err = errorBox();
    const paint = () => [...dots.children].forEach((d, i) => d.classList.toggle("on", i < pin.length));
    const sheet = h("div", { class: "pin-sheet" });
    const press = async (d) => {
      if (d === "del") pin = pin.slice(0, -1); else if (pin.length < 5) pin += d;
      paint(); if (pin.length < 5) return;
      if (!(await checkLocalPin(pin))) { err.textContent = t("wrong_pin"); pin = ""; paint(); return; }
      sheet.innerHTML = ""; sheet.append(h("p", null, "…"));
      await Witness.stop();
      S.lastEmergency.witness = "saved"; overlay.hidden = true; overlay.innerHTML = ""; go("#/sos");
    };
    sheet.append(h("h2", { class: "center" }, t("enter_pin")), dots, err, pinPad(press),
      h("p", { class: "center" }, h("button", { class: "link-btn", type: "button", onclick: (e) => { e.stopPropagation(); blackScreen(overlay); } }, t("back"))));
    overlay.innerHTML = ""; overlay.removeAttribute("aria-hidden"); overlay.append(sheet);
  }
  route("emergency", { title: "emergency_title", tab: "home" }, (main) => {
    const btn = h("button", { class: "sos-big", type: "button", "aria-label": `${t("in_danger")}. ${S.settings.oneTap ? t("tap_once") : t("hold_2s")}`,
      html: svg("siren", "ic") + ringSvg() + `<span class="lbl">${S.settings.oneTap ? "SOS" : t("hold_sos")}</span>` });
    attachHold(btn, triggerEmergency);
    main.append(h("div", { class: "sos-big-wrap" }, btn), h("p", { class: "lead center", style: "font-weight:750;color:var(--ink)" }, S.settings.oneTap ? t("tap_once") : t("hold_2s")),
      card(t("emergency_title"), "siren", "danger", h("p", { style: "margin:0 0 8px" }, t("emergency_sub")), h("p", { class: "muted small", style: "margin:0" }, t("witness_note"))),
      h("div", { class: "btn-row" }, h("a", { class: "btn btn-danger", href: "tel:10111" }, icon("phone"), "10111"), h("a", { class: "btn btn-safe", href: "tel:0800428428" }, icon("phone"), "0800 428 428")));
  });
  route("sos", { title: "emergency_title", tab: "home" }, (main) => {
    const e = S.lastEmergency || { status: "sent", witness: "none" };
    main.append(
      h("div", { class: "card " + (e.status === "sent" ? "tone-good" : "tone-warn"), role: "status" },
        h("p", { class: "status-big" }, h("span", { html: svg(e.status === "sent" ? "check" : "wait"), "aria-hidden": "true", style: "display:flex" }), e.status === "sent" ? t("emergency_sent") : t("queued_title")),
        h("p", { style: "margin:0" }, e.status === "sent" ? t("emergency_sent_body") : t("emergency_queued"))),
      h("div", { class: "stack" }, h("a", { class: "btn btn-danger btn-block", href: "tel:10111" }, icon("phone"), t("call_police")),
        h("a", { class: "btn btn-safe btn-block", href: "tel:0800428428" }, icon("phone"), t("call_gbv"))),
      e.witness === "saved" ? h("div", { class: "card tone-info" }, h("p", { class: "status-big", style: "font-size:1.05rem;margin:0" }, icon("lock"), t("witness_saved"))) : null,
      e.witness === "unavailable" ? h("div", { class: "card tone-warn" }, t("witness_unavailable")) : null,
      h("a", { class: "act info", href: "#/file", style: "margin-top:14px" }, h("span", { class: "ic", html: svg("flag"), "aria-hidden": "true" }), h("span", { class: "txt" }, h("strong", null, t("journey")))));
  });

  // ================================================================== EXPRESS / STANDARD
  function dependentsStepper(state) {
    const out = h("output", { "aria-live": "polite" });
    const people = h("div", { class: "people", "aria-hidden": "true" });
    const minus = h("button", { type: "button", "aria-label": t("fewer") }, "−");
    const plus = h("button", { type: "button", "aria-label": t("more") }, "+");
    const paint = () => {
      out.innerHTML = ""; out.append(h("strong", null, String(state.deps)), h("span", null, state.deps === 0 ? t("just_me") : t("you_plus", { n: state.deps })));
      people.innerHTML = ""; people.append(h("span", { class: "you", html: svg("user") }));
      for (let i = 0; i < state.deps; i++) people.append(h("span", { html: svg("child") }));
      minus.disabled = state.deps <= 0; plus.disabled = state.deps >= 9;
    };
    minus.addEventListener("click", () => { state.deps = Math.max(0, state.deps - 1); paint(); });
    plus.addEventListener("click", () => { state.deps = Math.min(9, state.deps + 1); paint(); });
    paint();
    return card(t("deps_question"), "people", "info", h("p", { class: "muted small" }, t("deps_hint")), h("div", { class: "stepper" }, minus, out, plus), people);
  }
  function requestResult(main, kind, res, date) {
    main.innerHTML = "";
    let title, body;
    if (res.queued) { title = t("queued_title"); body = t("queued_body"); }
    else if (kind === "standard") { title = t("booked_title"); body = t("booked_body", { date }); }
    else { title = t("searching_title"); body = t("searching_body"); }
    main.append(h("div", { class: "card " + (res.queued ? "tone-warn" : "tone-good"), role: "status" },
      h("p", { class: "status-big" }, h("span", { html: svg(res.queued ? "wait" : "check"), "aria-hidden": "true", style: "display:flex" }), title), h("p", { style: "margin:0" }, body)),
      h("a", { class: "act info", href: "#/file" }, h("span", { class: "ic", html: svg("flag"), "aria-hidden": "true" }), h("span", { class: "txt" }, h("strong", null, t("see_journey")))),
      h("a", { class: "btn btn-plain btn-block", href: "#/home" }, t("home")));
    main.focus(); if (S.settings.readAuto) readScreen();
  }
  route("express", { title: "leave_now", tab: "home" }, (main) => {
    const state = { deps: 0 }; const err = errorBox();
    const btn = h("button", { class: "btn btn-safe btn-block", type: "button" }, icon("house"), t("find_place"));
    btn.addEventListener("click", async () => {
      btn.disabled = true; err.textContent = "";
      try { requestResult(main, "express", await api("POST", "/api/requests", { mode: "express", dependents: state.deps }, { queue: true })); }
      catch (e) { err.textContent = e.message; btn.disabled = false; if (e.code === "active_request") err.append(" ", h("a", { href: "#/file" }, t("see_journey"))); }
    });
    main.append(h("p", { class: "lead" }, t("leave_now_sub")), dependentsStepper(state), err, btn);
  });
  route("standard", { title: "plan_day", tab: "home" }, (main) => {
    const state = { deps: 0 }; const err = errorBox();
    const today = new Date(); const min = today.toISOString().slice(0, 10);
    const date = h("input", { class: "input", type: "date", id: "leave", min, value: new Date(today.getTime() + 5 * 864e5).toISOString().slice(0, 10), required: true });
    const btn = h("button", { class: "btn btn-primary btn-block", type: "button" }, icon("calendar"), t("book"));
    btn.addEventListener("click", async () => {
      err.textContent = "";
      if (!date.value || date.value < min) { err.textContent = t("leave_date_invalid"); return; }
      btn.disabled = true;
      try { requestResult(main, "standard", await api("POST", "/api/requests", { mode: "standard", dependents: state.deps, leave_date: date.value }, { queue: true }), fmtDate(date.value + "T08:00:00+02:00")); }
      catch (e) { err.textContent = e.message; btn.disabled = false; }
    });
    main.append(h("p", { class: "lead" }, t("plan_day_sub")), dependentsStepper(state), card(t("plan_date"), "calendar", "info", date), err, btn);
  });

  // ================================================================== MY JOURNEY
  route("file", { title: "journey", tab: "file" }, async (main, rest) => {
    if (!navigator.onLine) { main.append(h("div", { class: "card tone-warn" }, t("offline_banner"))); return; }
    main.append(h("p", { class: "faint" }, "…"));
    let f;
    try { f = await api("GET", "/api/file"); } catch (e) { main.innerHTML = ""; main.append(h("div", { class: "card tone-warn" }, e.message)); return; }
    main.innerHTML = "";
    const refresh = () => render();
    const j = f.journey; const r = f.request;
    const cur = j.stages.find((s) => s.key === j.current);
    async function action(a, value) { try { await api("POST", "/api/file/action", { action: a, value }); toast(t("done_noted")); refresh(); } catch (e) { toast(e.message); } }

    const head = h("section", { class: "jhead" },
      h("div", { class: "row", style: "justify-content:space-between" }, h("span", { class: "k" }, t("step_of", { n: j.stages.indexOf(cur) + 1, total: j.total })),
        h("a", { href: "#/id", style: "color:#fff;font-weight:750", "data-noread": true }, f.file_no)),
      h("div", { class: "now" }, h("span", { html: svg(STAGE_ICON[cur.key]), "aria-hidden": "true", style: "display:flex" }), t("st_" + cur.key)),
      h("div", { class: "steps-mini", role: "img", "aria-label": t("progress_label", { n: j.done, total: j.total }) }, j.stages.map((s) => h("i", { class: s.status }))),
      h("p", { style: "margin:8px 0 0;font-weight:650" }, t("progress_label", { n: j.done, total: j.total })),
      f.next_step || f.caseworker ? h("div", { class: "next" }, h("span", { html: svg("arrow"), "aria-hidden": "true", style: "display:flex" }),
        h("div", null, f.next_step ? h("strong", { style: "display:block" }, `${t("next_step")}: ${f.next_step}`) : null, f.caseworker ? h("span", null, `${t("caseworker")}: ${f.caseworker.name}`) : null)) : null);
    main.append(head);

    const pending = f.access_requests.filter((a) => a.status === "pending");
    async function decide(id, allow) { try { await api("POST", `/api/access-requests/${id}`, { allow }); toast(allow ? t("allowed") : t("refused")); refresh(); } catch (e) { toast(e.message); } }
    if (pending.length) main.append(h("div", { class: "card tone-warn" }, h("div", { class: "card-head" }, h("h3", null, icon("alert"), t("requests_waiting"))),
      pending.map((a) => h("div", { style: "margin-top:8px" }, h("p", { style: "margin:0 0 4px;font-weight:700" }, t("wants_to_see", { org: a.org_name, scopes: a.scopes.map((s) => t("scope_" + s)).join(", ") })),
        a.reason ? h("p", { class: "muted small" }, `“${a.reason}”`) : null,
        h("div", { class: "btn-row" }, h("button", { class: "btn btn-safe", type: "button", onclick: () => decide(a.id, true) }, icon("check"), t("allow")),
          h("button", { class: "btn btn-plain", type: "button", onclick: () => decide(a.id, false) }, t("refuse")))))));

    const extra = {
      help() { return null; },
      place(s) {
        if (r && (r.status === "approved" || r.status === "confirmed")) {
          return h("div", null, h("p", { style: "margin:0;font-weight:800;font-size:1.1rem" }, `${r.ngo_name}, ${r.ngo_area}`),
            h("dl", { class: "kv" }, h("dt", { html: svg("people") }), h("dd", null, t("beds_held", { n: r.dependents })), h("dt", { html: svg("clock") }), h("dd", null, t("go_by", { time: fmtTime(r.hold_until) }))),
            h("p", { class: "small muted", style: "margin:10px 0 0" }, t("arrival_code")), h("div", { class: "code-big", "aria-label": r.arrival_code.split("").join(" ") }, r.arrival_code),
            r.status === "approved" ? h("button", { class: "btn btn-safe btn-block", type: "button", style: "margin-top:10px", onclick: async () => {
              try { await api("POST", "/api/requests/confirm", {}); toast(t("saved")); refresh(); } catch (e) { toast(e.message); } } }, icon("check"), t("im_going")) : null);
        }
        if (s.status === "done") return h("p", { style: "margin:0;font-weight:700" }, `${s.data.ngo}, ${s.data.people} ${t("people_label")}`);
        if (r) return h("p", { style: "margin:0;font-weight:700" }, statusText(r));
        return h("a", { class: "btn btn-safe btn-block", href: "#/place" }, icon("house"), t("safe_place"));
      },
      story() { return f.statement ? h("p", { style: "margin:0" }, icon("lock"), " ", t("statement_saved", { date: fmtDate(f.statement.created_at), v: f.statement.version })) : null; },
      police(s) {
        const caseIn = h("input", { class: "input", placeholder: t("case_no_placeholder"), maxlength: "40" });
        const caseRow = h("div", { hidden: true, style: "margin-top:8px" }, caseIn, h("button", { class: "btn btn-primary btn-block", style: "margin-top:8px", type: "button", onclick: () => action("case_number", caseIn.value) }, t("save")));
        return h("div", null,
          s.data.reference ? h("p", { style: "margin:0;font-weight:800" }, icon("shield"), " ", t("case_ref", { ref: s.data.reference })) : null,
          s.data.turned_away ? h("p", { style: "margin:0 0 8px;font-weight:750;color:var(--warn)" }, icon("alert"), " ", t("turned_away_note")) : null,
          s.status !== "done" && s.status !== "todo" ? h("div", { class: "stack", style: "margin-top:8px" },
            h("button", { class: "btn btn-plain btn-block", type: "button", onclick: () => action("turned_away") }, icon("alert"), t("turned_away")),
            h("button", { class: "btn btn-plain btn-block", type: "button", onclick: () => { caseRow.hidden = false; caseIn.focus(); } }, icon("hash"), t("have_case_no")), caseRow) : null);
      },
      court(s) { return s.data.place ? h("p", { style: "margin:0" }, t("court_note", { place: s.data.place })) : null; },
      forward(s) { return s.status === "active" ? h("button", { class: "btn btn-plain btn-block", type: "button", onclick: () => action("callback") }, icon("phone"), t("call_me")) : null; },
    };
    main.append(h("ol", { class: "path", "aria-label": t("journey") }, j.stages.map((s, i) => {
      const ex = s.status !== "todo" ? extra[s.key](s) : null;
      const body = h("div", { class: "body" },
        h("div", { class: "head" }, h("h3", null, `${t("step_n", { n: i + 1 })}: ${t("st_" + s.key)}`), statePill(s.status)),
        h("p", { class: "desc" }, t("st_" + s.key + "_d")),
        s.date && s.status !== "todo" ? h("div", { class: "when" }, fmtDate(s.date, true)) : null,
        ex ? h("div", { class: "extra" }, ex) : null);
      return h("li", { class: "stage " + s.status }, h("span", { class: "node", html: s.status === "done" ? svg("check") : s.status === "attention" ? svg("alert") : svg(STAGE_ICON[s.key]), "aria-hidden": "true" }), body);
    })));

    // My papers
    const tabs = [["evidence", "lock", "danger", t("recordings")], ["sharing", "share", "info", t("people_access")], ["legal", "shield", "info", t("record_tab")], ["history", "clock", "grey", t("filter_history")]];
    let tab = ["evidence", "sharing", "legal", "history"].includes(rest[0]) ? rest[0] : "evidence";
    const grid = h("div", { class: "papers", role: "tablist" });
    const panel = h("div", { role: "tabpanel" });
    main.append(h("div", { class: "section-head", id: "records" }, h("h3", null, t("my_papers"))), grid, panel);
    function paintTab() {
      grid.innerHTML = "";
      tabs.forEach(([k, icn, tone, l]) => grid.append(h("button", { class: "paper", type: "button", role: "tab", "aria-selected": String(k === tab), "aria-pressed": String(k === tab), onclick: () => { tab = k; paintTab(); } }, ic(icn, tone), l)));
      panel.innerHTML = "";
      if (tab === "evidence") {
        panel.append(card(t("recordings"), "lock", "danger", h("p", { class: "muted" }, t("witness_note")),
          f.witness.length ? h("ul", { class: "list" }, f.witness.map((w) => h("li", { class: "row" }, ic(w.kind === "video" ? "eye" : "mic", "danger"),
            h("div", { class: "grow" }, h("strong", null, fmtDate(w.started_at, true)), h("div", { class: "small muted" }, w.status === "sealed" ? t("sealed") : t("recording"))), statePill(w.status === "sealed" ? "done" : "active"))))
            : h("p", { style: "margin:0" }, t("witness_none"))));
      } else if (tab === "sharing") {
        const label = h("input", { class: "input", placeholder: t("code_label"), maxlength: "60" });
        panel.append(card(t("sharing"), "share", "info", h("p", { class: "muted" }, t("sharing_body")), label,
          h("button", { class: "btn btn-primary btn-block", type: "button", style: "margin-top:10px", onclick: async () => {
            try { await api("POST", "/api/share-codes", { label: label.value || t("code_label") }); go("#/file/sharing"); render(); } catch (e) { toast(e.message); } } }, icon("share"), t("make_code")),
          f.share_codes.length ? h("ul", { class: "list", style: "margin-top:12px" }, f.share_codes.map((c) => h("li", null, h("div", { class: "row" },
            h("div", { class: "grow" }, h("strong", null, c.label), h("div", { style: "font-size:1.15rem;font-weight:850;letter-spacing:.04em" + (c.revoked ? ";text-decoration:line-through;opacity:.45" : "") }, c.code)),
            c.revoked ? statePill("todo") : h("button", { class: "btn btn-plain", type: "button", style: "min-height:48px;padding:6px 14px", onclick: async () => {
              try { await api("POST", `/api/share-codes/${encodeURIComponent(c.code)}/revoke`, {}); render(); } catch (e) { toast(e.message); } } }, t("cancel_code")))))) : null),
          card(t("who_viewed"), "eye", "info", f.access_log.length ? h("ul", { class: "list" }, f.access_log.map((a) => h("li", null, h("strong", null, a.who), h("div", { class: "small muted" }, fmtDate(a.created_at, true)))))
            : h("p", { style: "margin:0" }, t("nobody_viewed"))));
      } else if (tab === "legal") {
        const LBL = { police_visit: "Police station visit", case_opened: t("case_ref", { ref: "" }).trim(), turned_away: t("turned_away"), protection_order_applied: "Protection order applied for",
          protection_order_granted: "Protection order granted", protection_order_served: "Protection order served", court_date: "Court date", other: "Other" };
        panel.append(card(t("record_tab"), "shield", "info", f.legal.length ? h("ul", { class: "list" }, f.legal.map((c) => h("li", { class: "row" }, ic(c.type === "turned_away" ? "alert" : "shield", c.type === "turned_away" ? "warn" : "info"),
          h("div", { class: "grow" }, h("strong", null, LBL[c.type] || c.type), c.reference ? h("div", null, c.reference) : null, h("div", { class: "small muted" }, `${c.place || ""} ${fmtDate(c.created_at)}`)))))
          : h("p", { style: "margin:0" }, t("nothing_yet"))));
      } else {
        const q = h("input", { class: "input", type: "search", placeholder: t("search_file"), "aria-label": t("search_file") });
        const list = h("ul", { class: "list" });
        const empty = h("p", { class: "empty-state", hidden: true }, t("no_results"));
        const paintList = () => {
          const term = q.value.trim().toLowerCase(); list.innerHTML = "";
          const items = f.events.filter((e) => !term || e.summary.toLowerCase().includes(term));
          items.forEach((e) => list.append(h("li", null, h("div", null, e.summary), h("div", { class: "when" }, fmtDate(e.created_at, true)))));
          empty.hidden = items.length > 0;
        };
        q.addEventListener("input", paintList);
        panel.append(h("div", { class: "search" }, h("span", { html: svg("search"), "aria-hidden": "true" }), q),
          card(t("filter_history"), "clock", "grey", h("p", { style: `font-weight:750;color:${f.chain.valid ? "var(--safe)" : "var(--danger)"}` }, icon(f.chain.valid ? "check" : "alert"), " ", f.chain.valid ? t("history_ok") : t("chain_bad")), list, empty));
        paintList();
      }
    }
    paintTab();
    if (rest[0]) setTimeout(() => document.getElementById("records").scrollIntoView({ behavior: "smooth", block: "start" }), 120);
  });

  // ================================================================== MY ID
  route("id", { title: "my_id_number", tab: "home" }, async (main) => {
    const id = S.profile ? S.profile.file_no : "";
    const qr = h("div", { class: "qr", role: "img", "aria-label": t("scan_hint") });
    const chars = id.replace(/-/g, "").split("");
    main.append(
      h("section", { class: "id-card" },
        h("div", { class: "id-top" }, h("span", { class: "brand-mark", html: '<svg viewBox="0 0 32 32"><path d="M16 3l11 4v8c0 7-4.7 12.2-11 14-6.3-1.8-11-7-11-14V7z"/><path class="brand-in" d="M16 10l4 4-4 8-4-8z"/></svg>', "aria-hidden": "true" }),
          h("div", null, h("div", { class: "id-k" }, "Khusela"), h("div", { class: "id-t" }, t("usid_title")))),
        h("div", { class: "id-num", "data-noread": true }, id),
        h("div", { class: "id-split" }, h("p", { class: "id-sub" }, t("scan_hint")), qr)),
      card(t("usid_read"), "speaker", "info",
        h("div", { class: "spell", "aria-label": chars.join(" ") }, chars.map((c, i) => h("span", { class: i === chars.length - 1 ? "chk" : "" }, c))),
        h("div", { class: "btn-row", style: "margin-top:12px" }, h("button", { class: "btn btn-primary", type: "button", onclick: () => speak(chars.join(", ")) }, icon("speaker"), t("listen")),
          h("button", { class: "btn btn-plain", type: "button", onclick: () => copyText(id) }, icon("copy"), t("copy")))),
      card(t("channels_all"), "idcard", "info", h("p", { style: "margin:0 0 8px;font-weight:700" }, t("usid_sub")), h("p", { style: "margin:0 0 8px" }, t("any_phone")), h("p", { class: "muted", style: "margin:0" }, t("usid_lost"))));
    const linked = card(t("usid_linked"), "shield", "info", h("p", { class: "faint", style: "margin:0" }, "…"));
    const checks = card(t("usid_checks"), "eye", "info", h("p", { class: "faint", style: "margin:0" }, "…"));
    main.append(linked, checks);
    await loadQr(qr);
    if (S.settings.dialMode === "demo") main.insertBefore(h("a", { class: "btn btn-plain btn-block", href: `/dashboard/?verify=${encodeURIComponent(id)}`, target: "_blank", rel: "noopener" },
      icon("shield"), "Demo: open what police see when they scan"), main.children[1]);
    if (!navigator.onLine) return;
    try {
      const f = await api("GET", "/api/file");
      const refs = f.legal.filter((c) => c.reference);
      linked.lastChild.remove();
      linked.append(refs.length ? h("ul", { class: "list" }, refs.map((c) => h("li", null, h("strong", null, c.reference), h("div", { class: "small muted" }, `${c.place || ""} ${fmtDate(c.created_at)}`)))) : h("p", { style: "margin:0" }, t("nothing_yet")));
      checks.lastChild.remove();
      checks.append(f.id_checks.length ? h("ul", { class: "list" }, f.id_checks.map((c) => h("li", null, h("strong", null, c.who), h("div", { class: "small muted" }, fmtDate(c.created_at, true))))) : h("p", { style: "margin:0" }, t("usid_none")));
    } catch { /* offline */ }
  });

  // ================================================================== CALL FOR HELP
  route("call", { title: "call_help", tab: "call" }, (main) => {
    const row = (name, num, icn, urgent) => h("a", { class: "call-row" + (urgent ? " urgent" : ""), href: telHref(num) }, ic(icn, urgent ? "danger" : "safe"),
      h("span", { class: "grow" }, h("strong", null, name), h("span", { class: "num" }, prettyNum(num))), h("span", { class: "go" }, icon("phone"), t("call")));
    main.append(h("p", { class: "lead" }, t("fast_call_sub")),
      h("div", { class: "section-head", style: "margin-top:8px" }, h("h3", { style: "color:var(--danger);display:flex;gap:8px;align-items:center" }, icon("siren"), t("emergency_title"))),
      row("Police (SAPS)", "10111", "shield", true), row("Ambulance", "10177", "ambulance", true), row("Emergency from any mobile", "112", "phone", true),
      h("div", { class: "section-head" }, h("h3", { style: "color:var(--safe-dark);display:flex;gap:8px;align-items:center" }, icon("heart"), t("services"))),
      S.unlocked && S.profile && S.profile.trusted_contact ? row(t("trusted_call"), S.profile.trusted_contact, "heart", false) : null,
      row("GBV Command Centre", "0800428428", "heart", false), row("Childline", "0800055555", "child", false),
      row("Women Abuse Helpline", "0800150150", "chat", false), row("Legal Aid South Africa", "0800110110", "book", false),
      h("a", { class: "call-row", href: "sms:31531?body=help" }, ic("sms", "info"), h("span", { class: "grow" }, h("strong", null, "SMS “help” to 31531"), h("span", { class: "small muted" }, "GBV Command Centre (Deaf / hard of hearing)"))),
      h("a", { class: "btn btn-plain btn-block", href: "#/dial", style: "margin-top:6px" }, icon("keypad"), t("fast_dial")));
  });

  // ================================================================== DIALER
  route("dial", { title: "fast_dial", tab: "dial", noTabs: true }, (main) => {
    main.classList.add("dial-page");
    let value = "";
    const display = h("div", { class: "dial-display", "aria-live": "polite" });
    const paint = () => { display.textContent = value || " "; };
    const demo = S.settings.dialMode === "demo";
    const dialAs = S.settings.dialAs || (S.phone ? S.phone.replace(/^\+27/, "0") : "0821110001");
    const press = (k) => { if (k === "del") value = value.slice(0, -1); else if (value.length < 24) value += k; paint(); };
    const keys = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"], ["*", ""], ["0", "+"], ["#", ""]];
    const call = () => {
      const v = value.trim(); if (!v) return;
      if (/[*#]/.test(v) && demo) { if (/^\*135(\*[0-9*]*)?#$/.test(v)) runUssd(v, dialAs); else toast(t("real_network_only")); return; }
      window.location.href = telHref(v);
    };
    main.append(h("div", { class: "chips scroll" }, [[USSD(), "Khusela"], ["10111", "SAPS"], ["0800428428", "GBVCC"], ["*120*7867#", "Please call me"]].map(([n, l]) =>
      h("button", { class: "chip", type: "button", onclick: () => { value = n; paint(); } }, `${l}  ${prettyNum(n)}`))),
      demo ? h("p", { class: "small faint center", style: "margin:4px 0 0" }, `${t("demo_mode")}: ${t("dial_as")} ${dialAs}`) : null,
      display, h("div", { class: "pad" }, keys.map(([k, sub]) => h("button", { class: "key", type: "button", "aria-label": k, onclick: () => press(k) }, k, h("small", null, sub)))),
      h("div", { class: "dial-actions" }, h("span"), h("button", { class: "call-key", type: "button", "aria-label": t("call"), html: svg("phone"), onclick: call }),
        h("button", { class: "key ghost", type: "button", "aria-label": "Delete", onclick: () => press("del") }, h("span", { html: svg("del"), "aria-hidden": "true" }))));
    paint();
    const onKey = (e) => { if (!document.getElementById("modal").hidden || e.target.tagName === "INPUT") return; if (/^[0-9*#]$/.test(e.key)) press(e.key); else if (e.key === "Backspace") press("del"); else if (e.key === "Enter") call(); };
    document.addEventListener("keydown", onKey);
    window.addEventListener("hashchange", () => document.removeEventListener("keydown", onKey), { once: true });
  });
  function runUssd(code, phone) {
    const modal = document.getElementById("modal");
    const session = "APP" + Date.now() + Math.random().toString(16).slice(2, 8);
    const history = code.slice(5, -1).split("*").filter(Boolean);
    const text = h("div", { class: "ussd-text", "aria-live": "polite" });
    const input = h("input", { class: "input", inputmode: "numeric", autocomplete: "off", "aria-label": t("send") });
    const actions = h("div", { class: "actions" });
    const close = () => { modal.hidden = true; modal.innerHTML = ""; };
    modal.innerHTML = ""; modal.append(h("div", { class: "ussd", role: "dialog", "aria-modal": "true", "aria-label": "USSD" }, h("div", { class: "net" }, icon("keypad"), code), text, input, actions)); modal.hidden = false;
    async function hop() {
      text.textContent = t("ussd_running"); input.hidden = true; actions.innerHTML = "";
      let reply;
      try { const res = await fetch("/ussd", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ sessionId: session, serviceCode: "*135#", phoneNumber: phone, text: history.join("*") }) }); reply = await res.text(); }
      catch { reply = "END " + t("conn_problem"); }
      const cont = reply.startsWith("CON ");
      text.textContent = reply.slice(4);
      if (cont) { input.hidden = false; input.value = ""; input.focus(); actions.append(h("button", { type: "button", onclick: close }, t("cancel")), h("button", { class: "primary", type: "button", onclick: () => { history.push(input.value.trim()); hop(); } }, t("send"))); }
      else { actions.append(h("button", { class: "primary", type: "button", onclick: close }, t("ok"))); actions.querySelector("button").focus(); }
    }
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); history.push(input.value.trim()); hop(); } });
    modal.onkeydown = (e) => { if (e.key === "Escape") close(); };
    hop();
  }

  // ================================================================== FIND HELP
  route("help", { title: "find_help", tab: "help" }, async (main) => {
    let area = (S.profile && S.profile.area) || "all";
    const chips = h("div", { class: "chips scroll", role: "group" });
    const body = h("div");
    main.append(chips, body);
    let avail = store.get("kh_cache_avail"), res = store.get("kh_cache_res"), cached = true;
    try { const [a, rr] = await Promise.all([api("GET", "/api/availability"), api("GET", "/api/resources")]); avail = a; res = rr; cached = false; store.set("kh_cache_avail", a); store.set("kh_cache_res", rr); } catch { /* cache */ }
    const kindIcon = { counselling: "chat", legal: "book", medical: "heart", child: "child" };
    function paint() {
      chips.innerHTML = "";
      ["all", ...AREAS().filter((x) => x !== "Other")].forEach((a) => chips.append(h("button", { class: "chip", type: "button", "aria-pressed": String(area === a), onclick: () => { area = a; paint(); } }, a === "all" ? t("all_areas") : a)));
      body.innerHTML = "";
      if (!avail || !res) { body.append(h("div", { class: "card tone-warn" }, t("offline_banner"))); return; }
      if (cached) body.append(h("p", { class: "faint small" }, t("cached_note")));
      body.append(h("div", { class: "section-head", style: "margin-top:6px" }, h("h3", null, t("shelter_space"))));
      avail.areas.filter((x) => area === "all" || x.area === area).forEach((x) => body.append(h("div", { class: "card help-row" },
        h("span", { class: "avail-num " + (x.beds_free ? "has" : "none"), "aria-hidden": "true" }, String(x.beds_free)),
        h("div", { style: "flex:1;min-width:0" }, h("strong", null, x.area), h("div", null, t("beds_free", { n: x.beds_free })),
          h("div", { class: "small muted" }, `${t("shelters_space", { n: x.with_space, total: x.shelters })}. ${t("family_ok", { n: x.family_ok })}.`)),
        x.minutes_since_update > 1440 ? h("span", { class: "pill attention" }, icon("alert"), t("may_be_old")) : statePill(x.beds_free ? "done" : "todo"))));
      body.append(h("p", { class: "muted small" }, icon("lock"), " ", t("shelter_privacy")),
        h("a", { class: "btn btn-safe btn-block", href: S.unlocked ? "#/place" : (S.token ? "#/lock" : "#/register") }, icon("house"), t("safe_place")),
        h("div", { class: "section-head" }, h("h3", null, t("services"))));
      res.resources.filter((x) => x.kind !== "line" && (area === "all" || x.area === area || x.area === "National")).forEach((x) =>
        body.append(h("a", { class: "call-row", href: telHref(x.phone) }, ic(kindIcon[x.kind] || "phone", "info"),
          h("span", { class: "grow" }, h("strong", null, x.name), h("span", { class: "num" }, prettyNum(x.phone)), h("span", { class: "small muted", style: "display:block" }, `${x.area}. ${x.hours || ""}`)),
          h("span", { class: "go" }, icon("phone"), t("call")))));
    }
    paint();
  });

  // ================================================================== LEARN
  route("learn", { title: "learn", tab: "learn" }, async (main, rest) => {
    const data = await loadLearn();
    if (rest[0]) {
      const a = data.articles.find((x) => x.id === rest[0]);
      if (!a) { go("#/learn"); return; }
      document.getElementById("title").textContent = loc(a.title);
      const art = h("article", { class: "card article" });
      art.append(...[h("div", { class: "card-head" }, h("h3", { style: "font-size:1.3rem" }, ic(a.icon, TONES[data.articles.indexOf(a) % TONES.length]), loc(a.title)), listenBtn(art)),
        S.settings.lang !== "en" && !a.body[S.settings.lang] ? h("p", { class: "faint small" }, t("learn_english_only")) : null,
        ...(a.body[S.settings.lang] || a.body.en).map((block) => Array.isArray(block) ? h("ul", null, block.map((li) => h("li", null, li))) : h("p", null, block))].filter(Boolean));
      main.append(art);
      return;
    }
    main.append(colourLegend(), h("div", { class: "section-head" }, h("h3", null, t("for_you"))),
      data.articles.map((a, i) => h("a", { class: "call-row", href: "#/learn/" + a.id }, ic(a.icon, TONES[i % TONES.length]),
        h("span", { class: "grow" }, h("strong", null, loc(a.title)), h("span", { class: "small muted", style: "display:block" }, loc(a.summary))), h("span", { html: svg("arrow"), "aria-hidden": "true", style: "display:flex;color:var(--ink-3)" }))));
  });

  // ================================================================== ME
  route("settings", { title: "me", tab: "settings" }, (main) => {
    const toggle = (key, label, sub, after) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!S.settings[key], onchange: (e) => { setSetting(key, e.target.checked); if (after) after(); } }),
      h("span", null, h("strong", null, label), sub ? h("span", { class: "faint small", style: "display:block" }, sub) : null));
    const sizes = h("div", { class: "segment" }, [["normal", "size_normal"], ["large", "size_large"], ["largest", "size_largest"]].map(([v, k]) =>
      h("button", { type: "button", "aria-pressed": String(S.settings.size === v), onclick: () => { setSetting("size", v); render(); } }, t(k))));
    const err = errorBox();
    const areaSel = h("select", { class: "input" }, AREAS().map((a) => h("option", { value: a, selected: S.profile && S.profile.area === a }, a)));
    const contact = h("input", { class: "input", type: "tel", value: (S.profile && S.profile.trusted_contact) || "" });
    const oldPin = h("input", { class: "input", type: "password", inputmode: "numeric", maxlength: "5" });
    const newPin = h("input", { class: "input", type: "password", inputmode: "numeric", maxlength: "5" });
    const dialAs = h("input", { class: "input", type: "tel", value: S.settings.dialAs || (S.phone ? S.phone.replace(/^\+27/, "0") : "0821110001"), onchange: (e) => setSetting("dialAs", e.target.value) });
    let forgetArmed = false;
    main.append(
      h("a", { class: "id-strip", href: "#/id" }, h("span", { html: svg("idcard"), "aria-hidden": "true", style: "display:flex" }),
        h("span", { class: "grow" }, t("my_id_number"), h("br"), h("span", { class: "num", "data-noread": true }, S.profile ? S.profile.file_no : "")), h("span", { html: svg("arrow"), "aria-hidden": "true", style: "display:flex" })),
      card("Language / Ulimi", "globe", "info", langChips(saveLang)),
      card(t("settings"), "eye", "info", toggle("easy", t("easy_mode"), t("easy_mode_sub")), toggle("readAuto", t("read_auto")), toggle("hc", t("contrast")),
        h("p", { style: "margin:12px 0 8px" }, h("strong", null, t("text_size"))), sizes),
      colourLegend(),
      card(t("emergency_title"), "siren", "danger", toggle("oneTap", t("emergency_one_tap")), toggle("video", t("witness_video")),
        h("button", { class: "btn btn-plain btn-block", type: "button", onclick: async () => {
          try { const s2 = await navigator.mediaDevices.getUserMedia({ audio: true }); s2.getTracks().forEach((x) => x.stop()); toast(t("mic_ok")); } catch { toast(t("witness_unavailable")); }
        } }, icon("mic"), t("mic_allow"))),
      card(t("account"), "user", "info",
        h("label", { class: "field" }, h("span", null, t("profile_area")), areaSel),
        h("label", { class: "field" }, h("span", null, t("trusted_person")), contact, h("small", null, t("trusted_hint"))), err,
        h("button", { class: "btn btn-primary btn-block", type: "button", onclick: async () => {
          err.textContent = "";
          try { const d = await api("POST", "/api/settings", { area: areaSel.value, trusted_contact: contact.value || null }); S.profile = d.profile; store.set("kh_profile", d.profile); toast(t("saved")); }
          catch (e) { err.textContent = e.message; }
        } }, t("save")),
        h("h3", { style: "margin-top:22px" }, t("change_pin")),
        h("label", { class: "field" }, h("span", null, t("old_pin")), oldPin), h("label", { class: "field" }, h("span", null, t("new_pin")), newPin),
        h("button", { class: "btn btn-plain btn-block", type: "button", onclick: async () => {
          err.textContent = "";
          try { await api("POST", "/api/pin", { old_pin: oldPin.value, new_pin: newPin.value }); S.verifier = await pinVerifier(newPin.value); store.set("kh_verifier", S.verifier); toast(t("saved")); oldPin.value = newPin.value = ""; }
          catch (e) { err.textContent = e.message; }
        } }, t("change_pin"))),
      card(t("demo_mode"), "keypad", "grey", h("label", { class: "check" }, h("input", { type: "checkbox", checked: S.settings.dialMode === "demo", onchange: (e) => setSetting("dialMode", e.target.checked ? "demo" : "phone") }),
        h("span", null, h("strong", null, t("demo_mode")), h("span", { class: "faint small", style: "display:block" }, t("demo_mode_sub")))), h("label", { class: "field" }, h("span", null, t("dial_as")), dialAs)),
      h("div", { class: "btn-row" }, h("button", { class: "btn btn-primary", type: "button", onclick: () => { S.unlocked = false; go("#/lock"); } }, icon("lock"), t("lock")),
        h("button", { class: "btn btn-plain", type: "button", onclick: (e) => {
          if (!forgetArmed) { forgetArmed = true; e.currentTarget.textContent = t("tap_again"); toast(t("forget_confirm")); return; }
          api("POST", "/api/auth/logout", {}).catch(() => {}); forgetDevice(); go("#/");
        } }, t("forget"))),
      h("p", { class: "version" }, `${t("version")} ${APP_BUILD}`));
  });

  // ================================================================== boot
  async function clearOldCopies() {
    try { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map((r) => r.unregister())); } catch { /* ignore */ }
    try { const keys = await caches.keys(); await Promise.all(keys.map((k) => caches.delete(k))); } catch { /* ignore */ }
  }
  async function boot() {
    applySettings();
    setOnline(navigator.onLine);
    if ("speechSynthesis" in window) window.speechSynthesis.getVoices();
    try {
      const c = await api("GET", "/api/config", null, { timeout: 5000 });
      // If the server has a newer build than this file, throw away old offline copies and reload once.
      if (c.build && c.build !== APP_BUILD && !sessionStorage.getItem("kh_reloaded")) {
        sessionStorage.setItem("kh_reloaded", "1"); await clearOldCopies(); location.reload(); return;
      }
      S.config = c; store.set("kh_config", c);
    } catch { /* offline: use cached config */ }
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
    const demoPin = sessionStorage.getItem("kh_demo_pin");
    if (demoPin && S.phone) {
      sessionStorage.removeItem("kh_demo_pin");
      try { await saveLogin(await api("POST", "/api/auth/login", { phone: S.phone, pin: demoPin }), demoPin); } catch { /* fall back to lock screen */ }
    }
    render();
  }
  boot();
})();
