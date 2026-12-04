"use strict";
(() => {
  const button = document.getElementById("installApp");
  let pendingPrompt = null;

  window.addEventListener("beforeinstallprompt", event => {
    if (window.matchMedia("(display-mode: standalone)").matches) return;
    event.preventDefault();
    pendingPrompt = event;
    button.hidden = false;
  });

  button.addEventListener("click", async () => {
    const prompt = pendingPrompt;
    if (!prompt) return;
    pendingPrompt = null;
    button.hidden = true;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch (error) {
      console.warn("Stillmatch install prompt was unavailable.", error);
    }
  });

  window.addEventListener("appinstalled", () => {
    pendingPrompt = null;
    button.hidden = true;
  });

  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register("./sw.js").catch(error => {
      console.warn("Stillmatch offline setup was unavailable.", error);
    });
  }
})();
