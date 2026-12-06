(() => {
  const status = document.getElementById("status");
  const startBtn = document.getElementById("start");
  async function clearOldCopies() {
    try { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map((r) => r.unregister())); } catch (e) { /* ignore */ }
    try { const keys = await caches.keys(); await Promise.all(keys.map((k) => caches.delete(k))); } catch (e) { /* ignore */ }
  }
  async function start(openApp) {
    startBtn.disabled = true;
    status.className = "status"; status.textContent = "Preparing Thandi's journey…";
    try {
      const res = await fetch("/demo/start", { method: "POST", cache: "no-store" });
      if (!res.ok) throw new Error("Server said " + res.status);
      const d = await res.json();
      localStorage.setItem("kh_token", JSON.stringify(d.token));
      localStorage.setItem("kh_profile", JSON.stringify(d.profile));
      localStorage.setItem("kh_phone", JSON.stringify(d.profile.phone));
      localStorage.removeItem("kh_verifier");
      sessionStorage.setItem("kh_demo_pin", d.pin);
      document.getElementById("verify").href = "/dashboard/?verify=" + encodeURIComponent(d.profile.file_no);
      status.className = "status ok";
      status.textContent = "Ready. Thandi's Universal Survivor ID is " + d.profile.file_no + ".";
      await clearOldCopies();
      if (openApp) location.href = "/app/?v=6#/home";
    } catch (e) {
      status.className = "status err";
      status.textContent = "Could not start the demo: is python3 server.py running in the new folder? (" + e.message + ")";
    } finally { startBtn.disabled = false; }
  }
  startBtn.addEventListener("click", () => start(true));
  document.getElementById("app").addEventListener("click", (e) => { e.preventDefault(); start(true); });
  // prepare links (without leaving the page) so step 2 works straight away
  fetch("/demo/start", { method: "POST" }).then((r) => r.json()).then((d) => {
    document.getElementById("verify").href = "/dashboard/?verify=" + encodeURIComponent(d.profile.file_no);
  }).catch(() => {});
})();
