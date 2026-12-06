/* Removes every old offline copy of the app (service workers + caches), keeps the sign-in. */
(async () => {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    document.getElementById("msg").innerHTML = '<span class="ok">Done.</span> You now have the newest version.';
  } catch (e) {
    document.getElementById("msg").textContent = "Could not clear automatically. Close the browser and open Khusela again.";
  }
  document.getElementById("go").hidden = false;
  setTimeout(() => location.replace("/app/?fresh=" + Date.now()), 1200);
})();
