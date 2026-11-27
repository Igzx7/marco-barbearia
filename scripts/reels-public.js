(() => {
  const section = document.querySelector("#reels");
  if (!section || typeof fetch !== "function") return;
  fetch("/api/reels").then(response => response.ok ? response.json() : null).then(data => {
    if (!data?.settings.enabled || !data.reels.length) return;
    const { settings, reels } = data;
    section.innerHTML = '<div class="reels-wrap"><header><p class="section-label">Experiência Marco Barbearia</p><h2 id="reels-title"></h2><p class="reels-subtitle"></p></header><div class="reels-privacy"><p id="reels-privacy-notice">Com o bloqueio desativado, abrir uma capa autoriza o carregamento do player do Instagram para esse vídeo.</p><label><input type="checkbox"> Bloquear o player do Instagram</label></div><div class="reels-strip" aria-label="Reels em destaque"></div><div class="reels-controls"><button type="button" aria-label="Reels anteriores">‹</button><span aria-live="polite"></span><button type="button" aria-label="Próximos Reels">›</button></div><footer class="reels-profile"><div><span aria-hidden="true" class="reels-instagram"></span><a class="reels-handle" target="_blank" rel="noopener noreferrer">@marcobarbearia</a><small></small></div><a class="button" target="_blank" rel="noopener noreferrer">Conheça nosso Instagram</a></footer></div>';
    section.querySelector("h2").textContent = settings.title;
    section.querySelector(".reels-subtitle").textContent = settings.subtitle;
    section.querySelector("small").textContent = settings.followers;
    section.querySelectorAll(".reels-profile a").forEach(link => { link.href = settings.profile; });
    const privacyToggle = section.querySelector(".reels-privacy input");
    if (window.ReelsPlayer) {
      privacyToggle.checked = window.ReelsPlayer.blocked();
      privacyToggle.addEventListener("change", () => window.ReelsPlayer.setBlocked(privacyToggle.checked));
      window.addEventListener("storage", () => { privacyToggle.checked = window.ReelsPlayer.blocked(); });
    }
    const strip = section.querySelector(".reels-strip");
    reels.forEach(reel => {
      const article = document.createElement("article");
      article.innerHTML = '<button type="button" class="reels-card"><img loading="lazy" width="360" height="640"><span class="reels-play" aria-hidden="true">▶</span></button>';
      const card = article.querySelector("button");
      const image = article.querySelector("img");
      image.src = reel.cover;
      image.alt = reel.alt;
      image.style.objectPosition = `${reel.crop_x ?? 50}% ${reel.crop_y ?? 50}%`;
      const person = reel.person?.trim();
      card.setAttribute("aria-label", "Reproduzir " + (person || reel.title));
      card.setAttribute("aria-describedby", "reels-privacy-notice");
      card.addEventListener("click", () => window.ReelsPlayer.open(reel, card, { informed: true }));
      if (person) {
        const heading = document.createElement("h3");
        heading.textContent = person;
        article.append(heading);
      }
      const description = reel.description?.trim();
      if (description && (reel.demo || !/^conteúdo demonstrativo\.?$/i.test(description))) {
        const caption = document.createElement("p");
        caption.textContent = description;
        article.append(caption);
      }
      strip.append(article);
    });
    const controls = section.querySelector(".reels-controls");
    const [prev, next] = controls.querySelectorAll("button");
    function update() {
      const max = strip.scrollWidth - strip.clientWidth;
      controls.hidden = max < 2;
      prev.disabled = strip.scrollLeft < 2;
      next.disabled = strip.scrollLeft >= max - 2;
      const step = (strip.children[1]?.offsetLeft ?? 0) - strip.firstElementChild.offsetLeft;
      const first = step > 0 ? Math.round(strip.scrollLeft / step) + 1 : 1;
      controls.querySelector("span").textContent = first + " / " + reels.length;
    }
    [prev, next].forEach((button, index) => button.addEventListener("click", () => {
      const distance = strip.children[1].offsetLeft - strip.firstElementChild.offsetLeft;
      strip.scrollBy({ left: distance * (index ? 1 : -1) });
    }));
    strip.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update, { passive: true });
    section.hidden = false;
    update();
  }).catch(() => {});
})();
