/* Khusela dashboard: responder desk, shelter intake, caseworkers, partners. */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const S = {
    token: sessionStorage.getItem("khs_token"),
    verifyParam: new URLSearchParams(location.search).get("verify"),
    staff: null, view: null, overview: null, file: null, vaultKey: null, vaultIsDemo: false, poll: null,
  };

  // ---------------------------------------------------------------- helpers
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  let tt;
  function toast(m) { const el = document.getElementById("toast"); el.textContent = m; el.hidden = false; clearTimeout(tt); tt = setTimeout(() => { el.hidden = true; }, 4000); }
  async function api(method, path, body) {
    const res = await fetch(path, { method, cache: "no-store", headers: Object.assign({ "Content-Type": "application/json" },
      S.token ? { Authorization: "Bearer " + S.token } : {}), body: body ? JSON.stringify(body) : undefined });
    const type = res.headers.get("Content-Type") || "";
    const data = type.includes("json") ? await res.json() : await res.text();
    if (res.status === 401 && path !== "/staff/login") { signOut(); throw new Error("Please sign in again"); }
    if (!res.ok) throw new Error((data && data.error) || "Request failed");
    return data;
  }
  const act = (fn) => async (e) => { const b = e && e.currentTarget; if (b) b.disabled = true; try { await fn(e); } catch (err) { toast(err.message); } finally { if (b) b.disabled = false; } };
  const when = (iso) => { if (!iso) return "—"; const d = new Date(iso); return d.toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }); };
  const hhmm = (iso) => iso ? new Date(iso).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false }) : "—";
  function ago(iso) {
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return "just now"; if (m < 60) return `${m} min ago`; if (m < 2880) return `${Math.round(m / 60)} h ago`; return `${Math.round(m / 1440)} days ago`;
  }
  const STATUS = { booked: ["Booked", ""], searching: ["Searching", "amber"], pending_ngo: ["Waiting for shelter", "amber"], approved: ["Bed held", "green"],
    confirmed: ["On her way", "green"], arrived: ["Arrived", "green"], needs_placement: ["Needs placement", "red"], cancelled: ["Cancelled", ""] };
  const pill = (status) => { const [l, c] = STATUS[status] || [status, ""]; return h("span", { class: "pill " + c }, l); };
  const SCOPES = { placement: "Placement status", statement: "Statement", evidence: "Witness recordings", legal: "Police & court record" };
  const CONTACT_TYPES = { police_visit: "Police station visit", case_opened: "Case opened", turned_away: "Turned away by police",
    protection_order_applied: "Protection order applied for", protection_order_granted: "Protection order granted",
    protection_order_served: "Protection order served", court_date: "Court date", other: "Other" };
  const b64ToBytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  // ---------------------------------------------------------------- auth
  function signOut() { sessionStorage.removeItem("khs_token"); S.token = null; S.staff = null; S.vaultKey = null; clearInterval(S.poll); renderLogin(); }

  function renderLogin() {
    const user = h("input", { class: "input", id: "u", autocomplete: "username", required: true });
    const pin = h("input", { class: "input", id: "p", type: "password", inputmode: "numeric", autocomplete: "current-password", required: true });
    const err = h("p", { class: "muted", role: "alert", style: "color:var(--alarm);font-weight:600" });
    const demo = [["desk", "11111", "Responder desk"], ["ikhaya", "22222", "Shelter: Ikhaya, Soweto"], ["masakhane", "33334", "Shelter: Masakhane, Tembisa"],
      ["caseworker", "44444", "Caseworker: Ikhaya"], ["lawyer", "55555", "Partner: Legal Aid (demo)"], ["police", "66666", "Police: SAPS Moroka (demo)"]];
    const form = h("form", null, h("h1", null, "Khusela Dashboard"), h("p", { class: "muted" }, "For responders, shelters, caseworkers and partners."),
      h("label", { class: "f" }, h("span", null, "Username"), user), h("label", { class: "f" }, h("span", null, "PIN"), pin), err,
      h("button", { class: "btn btn-primary", type: "submit", style: "width:100%;justify-content:center" }, "Sign in"),
      h("div", { class: "demo-logins" }, h("strong", null, "Demo accounts"),
        demo.map(([u, p, l]) => h("button", { type: "button", onclick: () => { user.value = u; pin.value = p; form.requestSubmit(); } }, `${l}  (${u} / ${p})`))));
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); err.textContent = "";
      try { const d = await api("POST", "/staff/login", { username: user.value, pin: pin.value }); S.token = d.token; sessionStorage.setItem("khs_token", d.token); await start(); }
      catch (ex) { err.textContent = ex.message; }
    });
    $app.innerHTML = ""; $app.append(h("div", { class: "login" }, form)); user.focus();
  }

  // ---------------------------------------------------------------- shell
  const NAV = {
    responder: [["emergencies", "Emergencies"], ["network", "Shelter network"], ["requests", "Requests"], ["verify", "Verify Survivor ID"], ["move", "Move ID to new number"], ["outbox", "SMS sent"], ["register", "Register someone"], ["vault", "Evidence vault"]],
    shelter: [["today", "Today"], ["verify", "Verify Survivor ID"]],
    caseworker: [["files", "My Files"], ["placement", "Needs placement"], ["verify", "Verify Survivor ID"], ["move", "Move ID to new number"], ["access", "Share codes"], ["register", "Register someone"], ["vault", "Evidence vault"]],
    partner: [["access", "Shared with me"], ["verify", "Verify Survivor ID"], ["vault", "Evidence vault"]],
    verifier: [["verify", "Verify Survivor ID"]],
  };

  async function start() {
    const me = await api("GET", "/staff/me");
    S.staff = me.staff; S.vaultIsDemo = me.vault_is_demo;
    S.view = S.verifyParam ? "verify" : NAV[S.staff.role][0][0];
    await refresh();
    clearInterval(S.poll);
    S.poll = setInterval(async () => {
      const active = document.activeElement;
      if (S.view === "file" || (active && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName))) return;
      try { await refresh(); } catch { /* ignore */ }
    }, 5000);
  }
  async function refresh() { S.overview = await api("GET", "/staff/overview"); draw(); }

  function draw() {
    const role = S.staff.role;
    const openEm = (S.overview.emergencies || []).filter((e) => e.status === "open").length;
    const incoming = (S.overview.incoming || []).length;
    const side = h("nav", { class: "side", "aria-label": "Sections" },
      h("div", { class: "brand" }, h("i"), "Khusela"),
      h("div", { class: "who" }, h("strong", null, S.staff.name), h("span", null, S.staff.org)),
      NAV[role].map(([id, label]) => h("button", { class: "nav", type: "button", "aria-current": S.view === id ? "page" : null,
        onclick: () => { S.view = id; S.file = null; draw(); } }, label,
        id === "emergencies" && openEm ? h("span", { class: "badge" }, openEm) : null,
        id === "today" && incoming ? h("span", { class: "badge" }, incoming) : null)),
      h("div", { class: "spacer" }),
      h("button", { class: "signout", type: "button", onclick: signOut }, "Sign out"));
    const content = h("main", { class: "content" });
    const views = { emergencies: vEmergencies, network: vNetwork, requests: vRequests, outbox: vOutbox, register: vRegister, vault: vVault,
      today: vToday, files: vFiles, placement: vPlacement, access: vAccess, file: vFile, verify: vVerify, move: vMove };
    (views[S.view] || vEmergencies)(content);
    $app.innerHTML = ""; $app.append(h("div", { class: "shell" }, side, content));
  }
  const head = (title, sub, ...right) => h("div", { class: "head" }, h("div", null, h("h1", null, title), sub ? h("p", { class: "muted", style: "margin:0" }, sub) : null), h("div", { class: "row" }, right));

  // ---------------------------------------------------------------- responder
  function vEmergencies(c) {
    const ems = S.overview.emergencies || [];
    c.append(head("Emergencies", "Alerts from the app and USSD. Call SAPS 10111 / EMS 10177 and the survivor's area."));
    if (!ems.length) { c.append(h("div", { class: "card empty" }, "No emergency alerts.")); return; }
    c.append(h("div", { class: "grid" }, ems.map((e) => h("div", { class: "card alert-card" + (e.status === "open" ? "" : " done") },
      h("h2", null, e.status === "open" ? h("span", { class: "pulse" }) : null, e.status === "open" ? "Needs help now" : e.status === "acknowledged" ? "Acknowledged" : "Closed"),
      h("dl", { class: "kv" },
        h("dt", null, "When"), h("dd", null, `${when(e.created_at)} (${ago(e.created_at)})`),
        h("dt", null, "Phone"), h("dd", null, h("a", { href: "tel:" + e.phone }, e.phone)),
        h("dt", null, "Where"), h("dd", null, e.lat != null ? h("a", { href: `https://maps.google.com/?q=${e.lat},${e.lng}`, target: "_blank", rel: "noreferrer" },
          `GPS ±${Math.round(e.accuracy || 0)} m`) : `Area: ${e.area || "unknown"}`),
        h("dt", null, "Channel"), h("dd", null, e.channel),
        h("dt", null, "File"), h("dd", null, e.file_no || "Not registered"),
        h("dt", null, "Witness"), h("dd", null, e.witness_session ? `Recording (${e.witness_parts || 0} parts)` : "—"),
        e.acknowledged_by ? [h("dt", null, "By"), h("dd", null, e.acknowledged_by)] : null),
      e.status !== "closed" ? h("div", { class: "row" },
        e.status === "open" ? h("button", { class: "btn btn-alarm", type: "button", onclick: act(async () => { await api("POST", `/staff/emergencies/${e.id}/ack`, { status: "acknowledged" }); await refresh(); }) }, "Acknowledge") : null,
        h("button", { class: "btn btn-ghost", type: "button", onclick: act(async () => { await api("POST", `/staff/emergencies/${e.id}/ack`, { status: "closed" }); await refresh(); }) }, "Close")) : null))));
  }

  function vNetwork(c) {
    const ngos = S.overview.ngos || [];
    const counts = S.overview.counts || {};
    const total = ngos.reduce((a, n) => a + n.beds_free, 0);
    c.append(head("Shelter network", "Live capacity. Listings not updated in 24 hours are flagged.",
      h("button", { class: "btn btn-ghost", type: "button", title: "Demo only: start Standard searches now",
        onclick: act(async () => { const r = await api("POST", "/staff/fast-forward", {}); toast(`${r.moved} Standard booking(s) moved into the search window`); await refresh(); }) }, "Fast-forward Standard (demo)")));
    c.append(h("div", { class: "grid" },
      h("div", { class: "card stat" }, h("strong", null, total), h("span", { class: "muted" }, "beds free now")),
      h("div", { class: "card stat" }, h("strong", null, (counts.searching || 0) + (counts.pending_ngo || 0)), h("span", { class: "muted" }, "requests being matched")),
      h("div", { class: "card stat" }, h("strong", null, counts.needs_placement || 0), h("span", { class: "muted" }, "need a caseworker"))));
    c.append(h("div", { class: "card" }, h("table", null,
      h("tr", null, ["Shelter", "Area", "Beds free", "Children", "Updated"].map((x) => h("th", null, x))),
      ngos.map((n) => { const stale = Date.now() - new Date(n.updated_at) > 864e5;
        return h("tr", null, h("td", null, n.name), h("td", null, n.area), h("td", null, h("strong", null, n.beds_free), ` / ${n.beds_total}`),
          h("td", null, n.accepts_children ? "Yes" : "No"), h("td", null, stale ? h("span", { class: "pill amber" }, "May be out of date") : ago(n.updated_at))); }))));
  }

  function vRequests(c) {
    const rq = S.overview.requests || [];
    c.append(head("Requests", "Anonymous. Shelters never see who a request belongs to."));
    c.append(h("div", { class: "card" }, rq.length ? h("table", null,
      h("tr", null, ["Ref", "Type", "People", "Status", "Shelter", "Channel", "Updated"].map((x) => h("th", null, x))),
      rq.map((r) => h("tr", null, h("td", null, h("strong", null, r.ref)), h("td", null, r.mode === "express" ? "Express" : `Standard (${when(r.leave_date)})`),
        h("td", null, `1 + ${r.dependents}`), h("td", null, pill(r.status)), h("td", null, r.ngo_name || "—"), h("td", null, r.channel), h("td", null, ago(r.updated_at)))))
      : h("p", { class: "empty" }, "No requests yet.")));
  }

  function vOutbox(c) {
    const out = S.overview.outbox || [];
    c.append(head("SMS sent", "Every message Khusela sends. Nothing is ever sent to a survivor's own phone."));
    c.append(h("div", { class: "card" }, out.length ? out.map((m) => h("div", { class: "sms" },
      h("div", { class: "muted small" }, `${when(m.created_at)}  to ${m.to_number}  (${m.purpose}, ${m.status})`), m.body)) : h("p", { class: "empty" }, "Nothing sent yet.")));
  }

  function vRegister(c) {
    const phone = h("input", { class: "input", type: "tel", placeholder: "082 123 4567" });
    const area = h("select", null, ["Soweto", "Alexandra", "Tembisa", "Other"].map((a) => h("option", null, a)));
    const result = h("div");
    c.append(head("Register someone", "Assisted sign-up. Do this somewhere private. Tell her the activation code in person; never write it down or SMS it."),
      h("div", { class: "card", style: "max-width:560px" },
        h("label", { class: "f" }, h("span", null, "Her phone number"), phone), h("label", { class: "f" }, h("span", null, "Area"), area),
        h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => {
          const r = await api("POST", "/staff/register-assisted", { phone: phone.value, area: area.value });
          result.innerHTML = "";
          result.append(h("div", { class: "card", style: "background:var(--leaf-soft);border-color:#9cc9b1;margin-top:14px" },
            h("h2", null, `File ${r.file_no} created`),
            h("p", null, "Tell her, in person:"),
            h("ol", null, h("li", null, "Dial *135#, choose 3 (Recharge with voucher)."), h("li", null, `Type ${r.activation_code} as the voucher number.`),
              h("li", null, "Choose 2 (Register), then her language, and set her own 5-digit PIN."),
              h("li", null, "From then on, her PIN in the voucher field opens Khusela. The app works with the same phone and PIN."))));
          phone.value = "";
        }) }, "Create File")), result);
  }

  // ---------------------------------------------------------------- evidence vault
  async function loadVaultJwk(jwk) {
    S.vaultKey = await crypto.subtle.importKey("jwk", Object.assign({}, jwk, { key_ops: ["decrypt"] }), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
    toast("Vault key loaded in this browser tab only.");
  }
  function vVault(c) {
    const file = h("input", { type: "file", accept: ".jwk,application/json" });
    file.addEventListener("change", act(async () => { const txt = await file.files[0].text(); await loadVaultJwk(JSON.parse(txt)); draw(); }));
    c.append(head("Evidence vault", "Witness recordings are encrypted on the survivor's phone. Only the vault private key can open them. The server cannot."));
    c.append(h("div", { class: "card", style: "max-width:720px" },
      h("p", null, h("strong", null, "Status: "), S.vaultKey ? h("span", { class: "pill green" }, "Key loaded in this tab") : h("span", { class: "pill" }, "No key loaded")),
      S.vaultIsDemo ? h("p", { class: "flag amber" }, "This server uses the DEMO vault key. Create a new key before any real use.") : null,
      S.staff.role !== "responder" ? [
        h("label", { class: "f" }, h("span", null, "Load your vault private key (.jwk)"), file),
        S.vaultIsDemo ? h("button", { class: "btn btn-ghost", type: "button", onclick: act(async () => { const r = await api("GET", "/staff/vault/demo-private"); await loadVaultJwk(r.jwk); draw(); }) }, "Use demo key (testing only)") : null,
      ] : null,
      S.staff.role === "responder" ? [
        h("h3", null, "Create a new vault key"),
        h("p", { class: "muted" }, "Generates a key pair in this browser. The private key downloads to this computer and is never sent to the server. Keep it offline and give it only to evidence custodians."),
        h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => {
          const kp = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
          const pub = await crypto.subtle.exportKey("jwk", kp.publicKey);
          const priv = await crypto.subtle.exportKey("jwk", kp.privateKey);
          const a = h("a", { href: URL.createObjectURL(new Blob([JSON.stringify(priv)], { type: "application/json" })), download: `khusela-vault-private-${Date.now()}.jwk` });
          document.body.append(a); a.click(); a.remove();
          await api("POST", "/staff/vault", { jwk: pub });
          S.vaultIsDemo = false; toast("New vault key installed. New recordings use it."); draw();
        }) }, "Create and install new key")] : null));
  }

  async function playWitness(sessionId, holder) {
    if (!S.vaultKey) { toast("Load the vault key first (Evidence vault)."); return; }
    holder.innerHTML = ""; holder.append(h("p", { class: "muted" }, "Decrypting…"));
    const data = await api("GET", `/staff/evidence/${sessionId}`);
    const raw = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, S.vaultKey, b64ToBytes(data.session.wrapped_key));
    const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const parts = []; let bad = 0;
    for (const ch of data.chunks) {
      if (!ch.verified) { bad++; continue; }
      parts.push(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(ch.iv) }, aes, b64ToBytes(ch.data))));
    }
    const mime = (data.session.mime || (data.session.kind === "video" ? "video/webm" : "audio/webm")).split(";")[0];
    const url = URL.createObjectURL(new Blob(parts, { type: mime }));
    holder.innerHTML = "";
    holder.append(h(data.session.kind === "video" ? "video" : "audio", { controls: true, src: url }),
      h("p", { class: "small muted" }, `${parts.length} part(s) decrypted and integrity-checked${bad ? `, ${bad} failed the check` : ""}. Seal: `, h("span", { class: "hash" }, data.session.seal_hash || "not sealed yet")),
      h("a", { class: "btn btn-ghost", href: url, download: `${sessionId}.${mime.includes("mp4") ? "mp4" : "webm"}` }, "Download decrypted copy"));
  }

  // ---------------------------------------------------------------- shelter
  function vToday(c) {
    const ngo = S.overview.ngo;
    let beds = ngo.beds_free;
    const out = h("output", null, beds);
    const save = act(async () => { await api("POST", "/staff/beds", { beds_free: beds }); toast("Beds updated"); await refresh(); });
    const code = h("input", { class: "input code-input", maxlength: "4", placeholder: "CODE", "aria-label": "Arrival code" });
    c.append(head(ngo.name, `${ngo.area}. You see head-counts only. Names are shared at intake, with consent.`));
    c.append(h("div", { class: "cols" },
      h("div", null,
        h("div", { class: "card" }, h("h2", null, "Requests for your shelter"),
          S.overview.incoming.length ? S.overview.incoming.map((r) => {
            const hours = h("select", { style: "width:auto" }, [1, 2, 3, 4, 6].map((x) => h("option", { value: x, selected: x === 3 }, `Hold ${x} h`)));
            return h("div", { class: "card req" }, h("div", { class: "row", style: "justify-content:space-between" },
              h("div", null, h("div", { class: "people" }, `${r.people} ${r.people === 1 ? "person" : "people"}`),
                h("div", { class: "muted" }, `1 adult + ${r.dependents} dependent(s). ${r.mode === "express" ? "Express: can arrive within about an hour" : "Standard: planned leave date " + when(r.leave_date)}`),
                h("div", { class: "small muted" }, `${r.ref}, ${ago(r.created_at)}`)),
              h("div", { class: "row" }, hours,
                h("button", { class: "btn btn-good", type: "button", onclick: act(async () => { await api("POST", `/staff/requests/${r.id}/accept`, { hours: Number(hours.value) }); toast("Accepted. Beds held."); await refresh(); }) }, "Accept & hold"),
                h("button", { class: "btn btn-ghost", type: "button", onclick: act(async () => { await api("POST", `/staff/requests/${r.id}/decline`, {}); await refresh(); }) }, "Can't take"))));
          }) : h("p", { class: "empty" }, "No requests right now. Keep your bed count up to date so the right families reach you.")),
        h("div", { class: "card" }, h("h2", null, "Expected arrivals"),
          S.overview.held.length ? h("table", null, h("tr", null, ["Ref", "People", "Status", "Held until"].map((x) => h("th", null, x))),
            S.overview.held.map((r) => h("tr", null, h("td", null, r.ref), h("td", null, r.people), h("td", null, pill(r.status)), h("td", null, h("strong", null, hhmm(r.hold_until))))))
            : h("p", { class: "empty" }, "Nobody on the way."))),
      h("div", null,
        h("div", { class: "card" }, h("h2", null, "Beds free tonight"),
          h("div", { class: "beds" },
            h("button", { type: "button", "aria-label": "One fewer bed", onclick: () => { beds = Math.max(0, beds - 1); out.textContent = beds; } }, "−"), out,
            h("button", { type: "button", "aria-label": "One more bed", onclick: () => { beds += 1; out.textContent = beds; } }, "+")),
          h("p", { class: "muted small" }, `Last updated ${ago(ngo.updated_at)}`),
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!ngo.accepts_children,
            onchange: act(async (e) => { await api("POST", "/staff/beds", { accepts_children: e.target.checked }); await refresh(); }) }), h("span", null, "We accept children")),
          h("button", { class: "btn btn-primary", type: "button", onclick: save }, "Save bed count")),
        h("div", { class: "card" }, h("h2", null, "Check someone in"),
          h("p", { class: "muted" }, "Ask for the 4-character arrival code on her phone."),
          h("div", { class: "row" }, code, h("button", { class: "btn btn-good", type: "button", onclick: act(async () => {
            const r = await api("POST", "/staff/checkin", { code: code.value }); toast(`${r.ref}: checked in (${r.people} people). A caseworker now leads her File.`); code.value = ""; await refresh();
          }) }, "Check in"))))));
  }

  // ---------------------------------------------------------------- caseworker
  function vFiles(c) {
    const files = S.overview.files || [];
    c.append(head("My Files", "Files led by your organisation. Every time you open one, the survivor can see it."));
    c.append(h("div", { class: "card" }, files.length ? h("table", null,
      h("tr", null, ["Survivor ID", "Name", "Dependents", "Concerns", "Next step", "Last activity", ""].map((x) => h("th", null, x))),
      files.map((f) => h("tr", null, h("td", null, h("strong", null, f.file_no)), h("td", null, f.display_name || h("span", { class: "muted" }, "Withheld")),
        h("td", null, f.dependents), h("td", null, f.flags.length ? f.flags.map((fl) => h("span", { class: "pill " + fl.level, style: "margin:2px" }, fl.code.replace(/_/g, " "))) : "—"),
        h("td", null, f.next_step || "—"), h("td", null, f.last_event ? ago(f.last_event.created_at) : "—"),
        h("td", null, h("button", { class: "btn btn-primary", type: "button", onclick: act(() => openFile(f.file_no)) }, "Open")))))
      : h("p", { class: "empty" }, "No Files yet. A File comes to you when a survivor checks in at your shelter.")));
  }

  function vPlacement(c) {
    const reqs = S.overview.needs_placement || [];
    c.append(head("Needs placement", "No automatic match was found. Find a place and offer it to a shelter."));
    c.append(h("div", { class: "card" }, reqs.length ? reqs.map((r) => {
      const sel = h("select", { style: "width:auto" }, (S.overview.ngos || []).map((n) => h("option", { value: n.id }, `${n.name} (${n.area}): ${n.beds_free} free${n.accepts_children ? "" : ", no children"}`)));
      return h("div", { class: "card req" }, h("strong", null, `${r.ref}: ${r.people} people (1 + ${r.dependents})`), h("p", { class: "muted" }, `${r.mode}, waiting since ${ago(r.created_at)}`),
        h("div", { class: "row" }, sel, h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => { await api("POST", `/staff/requests/${r.id}/place`, { ngo_id: Number(sel.value) }); toast("Offered to shelter"); await refresh(); }) }, "Offer to shelter")));
    }) : h("p", { class: "empty" }, "Nobody is waiting.")));
  }

  function vAccess(c) {
    const code = h("input", { class: "input", placeholder: "KHS-XXXX-XXXX", style: "text-transform:uppercase;font-weight:700;letter-spacing:.05em" });
    const reason = h("input", { class: "input", placeholder: "e.g. Protection order application" });
    const boxes = Object.entries(SCOPES).map(([k, l]) => h("label", { class: "check" }, h("input", { type: "checkbox", value: k }), h("span", null, l)));
    const mine = S.overview.my_requests || [];
    c.append(head(S.staff.role === "partner" ? "Shared with me" : "Share codes", "A share code reveals nothing on its own. The survivor approves each request and chooses what you see."));
    c.append(h("div", { class: "cols" },
      h("div", { class: "card" }, h("h2", null, "Your requests"), mine.length ? h("table", null,
        h("tr", null, ["Asked for", "Status", "When", ""].map((x) => h("th", null, x))),
        mine.map((r) => h("tr", null, h("td", null, r.scopes.map((s) => SCOPES[s]).join(", ")), h("td", null, h("span", { class: "pill " + (r.status === "approved" ? "green" : r.status === "pending" ? "amber" : "red") }, r.status)),
          h("td", null, ago(r.created_at)), h("td", null, r.status === "approved" ? h("button", { class: "btn btn-primary", type: "button", onclick: act(() => openFile(r.file_no)) }, `Open ${r.file_no}`) : null))))
        : h("p", { class: "empty" }, "No requests yet.")),
      h("div", { class: "card" }, h("h2", null, "Ask to see a File"),
        h("label", { class: "f" }, h("span", null, "Share code from the survivor"), code), h("p", { class: "small", style: "margin:0;font-weight:600" }, "What do you need?"), boxes,
        h("label", { class: "f" }, h("span", null, "Why (she will see this)"), reason),
        h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => {
          const scopes = boxes.map((b) => b.querySelector("input")).filter((i) => i.checked).map((i) => i.value);
          await api("POST", "/staff/access-requests", { code: code.value, scopes, reason: reason.value });
          toast("Request sent. She will see it in My File (app or USSD)."); code.value = ""; await refresh();
        }) }, "Send request"))));
  }


  // ---------------------------------------------------------------- Universal Survivor ID
  function vVerify(c) {
    const input = h("input", { class: "input id-input", placeholder: "KH-4821-7", value: S.verifyParam || "", "aria-label": "Survivor ID", autocomplete: "off" });
    const out = h("div");
    const run = act(async () => {
      out.innerHTML = "";
      const r = await api("POST", "/staff/verify", { id: input.value });
      S.verifyParam = null;
      if (history.replaceState) history.replaceState(null, "", location.pathname);
      if (!r.valid) { out.append(h("div", { class: "card", style: "border:2px solid var(--marigold);background:var(--amber-soft)" }, h("h2", null, r.reason === "typo" ? "Check the digits" : "Not found"), h("p", { style: "margin:0" }, r.message))); return; }
      out.append(h("div", { class: "card verify-ok" },
        h("div", { class: "row" }, h("span", { class: "tick" }, "✓"), h("div", null, h("h2", { style: "margin:0" }, "Valid Khusela File"), h("p", { class: "muted", style: "margin:0" }, r.id))),
        h("dl", { class: "kv" }, h("dt", null, "Managed by"), h("dd", null, r.managed_by), h("dt", null, "Caseworker"), h("dd", null, r.caseworker || "Not yet assigned"),
          h("dt", null, "Contact"), h("dd", null, r.contact_phone ? h("a", { href: "tel:" + r.contact_phone }, r.contact_phone) : "GBV Command Centre 0800 428 428"),
          h("dt", null, "File opened"), h("dd", null, when(r.since)), h("dt", null, "Status"), h("dd", null, r.status === "open" ? "Open, being followed" : r.status)),
        h("p", { class: "muted small", style: "margin:12px 0 0" }, r.note, " She can see that you checked her ID.")));
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") run(e); });
    c.append(head("Verify Survivor ID", "For police, clinics, courts and shelters. Confirms the File is real and who to call. Shows nothing else, and every check is logged."),
      h("div", { class: "card", style: "max-width:640px" }, h("label", { class: "f" }, h("span", null, "Universal Survivor ID"), input),
        h("button", { class: "btn btn-primary", type: "button", onclick: run }, "Verify"),
        h("p", { class: "small muted", style: "margin:10px 0 0" }, "The last digit is a check digit: one wrong digit is caught straight away. Scanning the QR code in her app opens this page with the ID filled in.")), out);
    if (S.verifyParam) setTimeout(() => run(), 50);
  }

  function vMove(c) {
    const id = h("input", { class: "input id-input", placeholder: "KH-4821-7" });
    const phone = h("input", { class: "input", type: "tel", placeholder: "New phone number" });
    const reason = h("input", { class: "input", placeholder: "e.g. Phone taken by abuser" });
    const ok = h("input", { type: "checkbox" });
    const out = h("div");
    c.append(head("Move ID to a new number", "Lost phone, phone taken, or new SIM. Her ID and whole journey move with her; the old phone is signed out at once."),
      h("div", { class: "card", style: "max-width:640px" },
        h("label", { class: "f" }, h("span", null, "Her Survivor ID"), id), h("label", { class: "f" }, h("span", null, "Her new phone number"), phone),
        h("label", { class: "f" }, h("span", null, "Reason (she will see this)"), reason),
        h("label", { class: "check" }, ok, h("span", null, "I have confirmed who she is, in person or with her caseworker.")),
        h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => {
          const r = await api("POST", "/staff/move-id", { id: id.value, phone: phone.value, confirmed: ok.checked, reason: reason.value });
          out.innerHTML = "";
          out.append(h("div", { class: "card", style: "background:var(--leaf-soft);border-color:#9cc9b1;max-width:640px" }, h("h2", null, `${r.id} moved`),
            h("p", null, "The old phone is signed out. Tell her, in person:"),
            h("ol", null, h("li", null, "On the new phone, open Khusela and choose Create account with the new number, or"),
              h("li", null, `on any phone dial *135#, choose 3, enter ${r.activation_code}, then 2 to set a new PIN.`),
              h("li", null, "Her ID and her whole journey come back."))));
        }) }, "Move ID")), out);
  }

  // ---------------------------------------------------------------- File detail
  async function openFile(fileNo) { S.file = await api("GET", `/staff/files/${fileNo}`); S.view = "file"; draw(); }

  function vFile(c) {
    const f = S.file;
    const full = f.access === "full";
    const back = h("button", { class: "btn btn-ghost", type: "button", onclick: () => { S.view = S.staff.role === "partner" ? "access" : "files"; S.file = null; refresh(); } }, "Back");
    const reload = h("button", { class: "btn btn-ghost", type: "button", onclick: act(() => openFile(f.file_no)) }, "Refresh");
    const esc = (full || f.scopes.includes("legal")) ? h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => {
      const html = await api("GET", `/staff/files/${f.file_no}/escalation`);
      const w = window.open(URL.createObjectURL(new Blob([html], { type: "text/html" })), "_blank");
      if (!w) toast("Allow pop-ups to open the escalation pack.");
    }) }, "Escalation pack") : null;
    c.append(head(`Survivor ID ${f.file_no}`, `${f.display_name || "Name withheld"}. ${f.dependents || 0} dependent(s). ${full ? "You lead this File." : "Shared with you: " + f.scopes.map((s) => SCOPES[s]).join(", ")}`, back, reload, esc));

    const left = h("div"), right = h("div");
    c.append(h("div", { class: "cols" }, left, right));

    if (f.flags && f.flags.length) left.append(h("div", { class: "card" }, h("h2", null, "Concerns"), f.flags.map((fl) => h("div", { class: "flag " + fl.level }, fl.text))));

    if (f.placement !== undefined) right.append(h("div", { class: "card" }, h("h2", null, "Placement"),
      f.placement ? h("p", null, pill(f.placement.status), ` ${f.placement.people} people, ${f.placement.mode}${f.placement.area ? ", " + f.placement.area : ""}`) : h("p", { class: "empty" }, "No placement request.")));

    if (full) {
      // next step + intake
      const step = h("input", { class: "input", value: f.next_step || "", placeholder: "e.g. Court 14/12, Protea Magistrate's Court" });
      const name = h("input", { class: "input", value: f.display_name || "" });
      const consent = h("input", { type: "checkbox" });
      right.append(h("div", { class: "card" }, h("h2", null, "Next step"), h("p", { class: "muted small" }, "She sees this in My File and on USSD."), step,
        h("p"), h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => { await api("POST", `/staff/files/${f.file_no}/next-step`, { text: step.value }); await openFile(f.file_no); }) }, "Save next step")));
      right.append(h("div", { class: "card" }, h("h2", null, "Intake"), f.display_name ? h("p", null, `Name recorded with consent on ${when(f.name_consent_at)}.`) : h("p", { class: "muted" }, "Names stay out of the File until she agrees."),
        h("label", { class: "f" }, h("span", null, "Name"), name), h("label", { class: "check" }, consent, h("span", null, "She has agreed to her name being added to her File.")),
        h("button", { class: "btn btn-ghost", type: "button", onclick: act(async () => { await api("POST", `/staff/files/${f.file_no}/intake`, { display_name: name.value, consent: consent.checked }); await openFile(f.file_no); }) }, "Add name")));
      // callbacks
      const openCb = (f.callbacks || []).filter((x) => x.status === "open");
      if (openCb.length) right.append(h("div", { class: "card", style: "border-color:var(--marigold);border-width:2px" }, h("h2", null, "She asked you to call"),
        h("p", null, `${openCb.length} request(s), latest ${ago(openCb[0].created_at)} via ${openCb[0].channel}. Use the agreed safe phrase.`),
        h("button", { class: "btn btn-good", type: "button", onclick: act(async () => { await api("POST", `/staff/files/${f.file_no}/callbacks/close`, {}); await openFile(f.file_no); }) }, "I called her")));
      // state contact form
      const type = h("select", null, Object.entries(CONTACT_TYPES).map(([k, l]) => h("option", { value: k }, l)));
      const place = h("input", { class: "input", placeholder: "Station or court" });
      const officer = h("input", { class: "input", placeholder: "Officer name / force number" });
      const ref = h("input", { class: "input", placeholder: "CAS / case / order number" });
      const s508 = h("select", null, ["", "yes", "no", "unknown"].map((x) => h("option", { value: x }, x || "SAPS 508(a)/(b) completed?")));
      const notes = h("input", { class: "input", placeholder: "Notes" });
      left.append(h("div", { class: "card" }, h("h2", null, "Log contact with police or court"),
        h("div", { class: "grid", style: "grid-template-columns:1fr 1fr;gap:8px" }, type, place, officer, ref, s508, notes), h("p"),
        h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => {
          await api("POST", `/staff/files/${f.file_no}/state-contact`, { type: type.value, place: place.value, officer: officer.value, reference: ref.value, saps508: s508.value, notes: notes.value });
          toast("Logged"); await openFile(f.file_no);
        }) }, "Add to File")));
    }

    if (f.statements !== undefined) {
      const latest = f.statements[0];
      const ta = h("textarea", { placeholder: "Record her statement once, in her words. Edits create a new version; old versions are kept." });
      left.append(h("div", { class: "card" }, h("h2", null, "Statement"),
        latest ? [h("p", { class: "small muted" }, `Version ${latest.version}, recorded ${when(latest.created_at)} by ${latest.recorded_by_name || "caseworker"}`),
          h("div", { style: "white-space:pre-wrap;background:var(--mist);padding:12px;border-radius:10px" }, latest.text), h("p", { class: "hash" }, `SHA-256 ${latest.sha256}`)]
          : h("p", { class: "empty" }, "No statement yet."),
        full ? [ta, h("p"), h("button", { class: "btn btn-primary", type: "button", onclick: act(async () => { await api("POST", `/staff/files/${f.file_no}/statement`, { text: ta.value }); await openFile(f.file_no); }) }, latest ? "Save new version" : "Save statement")] : null));
    }

    if (f.state_contacts !== undefined && !full) {
      left.append(h("div", { class: "card" }, h("h2", null, "Police & court record"), f.state_contacts.length ? h("table", null,
        h("tr", null, ["When", "Event", "Place", "Officer", "Ref", "508"].map((x) => h("th", null, x))),
        f.state_contacts.map((s) => h("tr", null, h("td", null, when(s.created_at)), h("td", null, CONTACT_TYPES[s.type] || s.type), h("td", null, s.place || "—"), h("td", null, s.officer || "—"), h("td", null, s.reference || "—"), h("td", null, s.saps508 || "—"))))
        : h("p", { class: "empty" }, "Nothing recorded.")));
    }

    const witness = f.witness;
    if (witness !== undefined || full) {
      const list = witness || [];
      right.append(h("div", { class: "card" }, h("h2", null, "Witness recordings"),
        h("p", { class: "muted small" }, "Encrypted on her phone. Decrypted only here, in your browser, with the vault key."),
        list.length ? list.map((w) => { const holder = h("div");
          return h("div", { style: "padding:8px 0;border-bottom:1px solid var(--line)" }, h("div", { class: "row", style: "justify-content:space-between" },
            h("div", null, h("strong", null, `${w.kind === "video" ? "Video" : "Audio"}, ${when(w.started_at)}`), h("div", { class: "small muted" }, `${w.chunk_count} part(s), ${w.status}`),
              w.seal_hash ? h("div", { class: "hash" }, w.seal_hash) : null),
            h("button", { class: "btn btn-ghost", type: "button", onclick: act(() => playWitness(w.id, holder)) }, "Unlock & play")), holder); })
          : h("p", { class: "empty" }, "No recordings.")));
    }

    if (full) {
      const verify = h("span");
      left.append(h("div", { class: "card" }, h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, "Timeline"),
        h("div", { class: "row" }, verify, h("button", { class: "btn btn-ghost", type: "button", onclick: act(async () => {
          const r = await api("GET", `/staff/files/${f.file_no}/verify`); verify.innerHTML = "";
          verify.append(h("span", { class: "pill " + (r.valid ? "green" : "red") }, r.valid ? `Chain verified: ${r.events} entries` : `Broken at entry ${r.broken_at}`));
        }) }, "Verify chain"))),
        h("ul", { class: "timeline" }, f.events.map((e) => h("li", null, h("div", { class: "small muted" }, when(e.created_at), h("br"), e.actor),
          h("div", null, e.summary, h("div", { class: "hash" }, e.hash)))))));
      right.append(h("div", { class: "card" }, h("h2", null, "Who opened this File"), h("p", { class: "muted small" }, "She can see this list too."),
        h("ul", { style: "padding-left:18px;margin:0" }, (f.access_log || []).slice(0, 12).map((a) => h("li", { class: "small" }, `${a.who}: ${a.action}, ${ago(a.created_at)}`)))));
      const to = h("select", null, f.ngos.filter((n) => n.id !== S.staff.ngo_id).map((n) => h("option", { value: n.id }, `${n.name} (${n.area})`)));
      const tc = h("input", { type: "checkbox" });
      right.append(h("div", { class: "card" }, h("h2", null, "Transfer File"), h("p", { class: "muted small" }, "If she moves, her File moves with her. The File number stays the same."), to,
        h("label", { class: "check" }, tc, h("span", null, "She agrees to the transfer.")),
        h("button", { class: "btn btn-ghost", type: "button", onclick: act(async () => { await api("POST", `/staff/files/${f.file_no}/transfer`, { ngo_id: Number(to.value), consent: tc.checked }); toast("File transferred"); S.view = "files"; await refresh(); }) }, "Transfer")));
    }
  }

  // ---------------------------------------------------------------- boot
  if (S.token) start().catch(() => renderLogin()); else renderLogin();
})();
