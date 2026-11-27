(() => {
  const preference = "marco-instagram-blocked";
  const timeoutMs = 12000;
  const failure = "Não foi possível carregar o vídeo aqui.";
  const permalink = /^https:\/\/www\.instagram\.com\/(?:reel|p)\/[A-Za-z0-9_-]{1,64}\/$/;
  const dialog = document.createElement("dialog");
  dialog.className = "reels-dialog reels-playback";
  dialog.setAttribute("aria-labelledby", "reels-player-title");
  dialog.innerHTML = `
    <header class="reels-playback-header">
      <h2 id="reels-player-title"></h2>
      <button class="reels-close" type="button" aria-label="Fechar vídeo" autofocus>×</button>
    </header>
    <div class="reels-player-shell"><div class="reels-player"></div>
      <p class="reels-playback-status" role="status"></p></div>
    <a class="reels-original" target="_blank" rel="noopener noreferrer"><span class="reels-instagram" aria-hidden="true"></span><span data-link-label></span><span aria-hidden="true">↗</span></a>`;
  document.body.append(dialog);
  const player = dialog.querySelector(".reels-player");
  const status = dialog.querySelector('[role="status"]');
  const link = dialog.querySelector("a");
  const close = dialog.querySelector("button");
  let opener;
  let overflow;
  let loadTimer;
  let closeTimer;
  let playerEvents;
  let closing = false;
  let active = false;
  let localBlock;

  function blocked() {
    if (localBlock !== undefined) return localBlock;
    try { return localStorage.getItem(preference) === "true"; }
    catch { return true; }
  }

  function clearPlayer() {
    clearTimeout(loadTimer);
    loadTimer = undefined;
    playerEvents?.abort();
    playerEvents = undefined;
    player.replaceChildren();
    player.removeAttribute("aria-busy");
  }

  function finishClose() {
    if (!active || dialog.open) return;
    active = false;
    clearTimeout(closeTimer);
    closeTimer = undefined;
    clearPlayer();
    dialog.classList.remove("is-closing");
    document.body.style.overflow = overflow;
    closing = false;
    opener?.focus({ preventScroll: true });
    opener = undefined;
  }

  function closeDialog() {
    dialog.close();
    finishClose();
  }

  function requestClose() {
    if (!dialog.open || closing) return;
    closing = true;
    clearPlayer();
    if (!window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      closeDialog();
      return;
    }
    dialog.classList.add("is-closing");
    closeTimer = window.setTimeout(closeDialog, 190);
  }

  function note(message) {
    clearPlayer();
    player.dataset.state = "message";
    status.textContent = message;
  }

  function load(reel, title) {
    if (!active || closing) return;
    if (blocked()) return note("O carregamento do Instagram está bloqueado pela sua preferência.");
    if (reel.demo) return note("Incorporação indisponível nesta demonstração.");
    if (!permalink.test(reel.url)) return note(failure);

    clearPlayer();
    playerEvents = new AbortController();
    const { signal } = playerEvents;
    const iframe = document.createElement("iframe");
    iframe.title = title;
    iframe.referrerPolicy = "no-referrer";
    iframe.src = reel.url + "embed/";
    const spinner = document.createElement("span");
    spinner.className = "reels-loading-spinner";
    spinner.setAttribute("aria-hidden", "true");
    status.textContent = "Carregando vídeo...";
    player.dataset.state = "loading";
    player.setAttribute("aria-busy", "true");
    function failed() {
      if (!signal.aborted) note(failure);
    }
    iframe.addEventListener("load", () => {
      if (signal.aborted) return;
      clearTimeout(loadTimer);
      loadTimer = undefined;
      player.dataset.state = "loaded";
      player.removeAttribute("aria-busy");
      spinner.remove();
      status.textContent = "";
    }, { once: true, signal });
    iframe.addEventListener("error", failed, { once: true, signal });
    loadTimer = window.setTimeout(failed, timeoutMs);
    player.replaceChildren(iframe, spinner);
  }

  close.addEventListener("click", requestClose);
  dialog.addEventListener("click", event => { if (event.target === dialog) requestClose(); });
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    requestClose();
  });
  dialog.addEventListener("close", finishClose);
  window.ReelsPlayer = {
    blocked,
    setBlocked(value) {
      try {
        localStorage.setItem(preference, String(value));
        localBlock = undefined;
      } catch { localBlock = value; }
    },
    open(reel, trigger, { informed = false } = {}) {
      if (dialog.open || closing) return;
      opener = trigger;
      overflow = document.body.style.overflow;
      const title = reel.person?.trim() || reel.title;
      dialog.querySelector("h2").textContent = title;
      const publication = !reel.demo && permalink.test(reel.url);
      link.querySelector("[data-link-label]").textContent = publication ? "Ver publicação no Instagram" : "Ver perfil no Instagram";
      link.href = publication ? reel.url : "https://www.instagram.com/marcobarbearia/";
      dialog.showModal();
      active = true;
      document.body.style.overflow = "hidden";
      close.focus();
      if (informed || blocked() || reel.demo) {
        load(reel, title);
        return;
      }
      const consent = document.createElement("button");
      consent.type = "button";
      consent.className = "reels-preview-consent";
      consent.textContent = "Permitir Instagram e carregar vídeo";
      playerEvents = new AbortController();
      consent.addEventListener("click", () => {
        close.focus();
        load(reel, title);
      }, { once: true, signal: playerEvents.signal });
      player.dataset.state = "preview";
      player.replaceChildren(consent);
    }
  };
})();
