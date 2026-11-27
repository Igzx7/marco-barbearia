(() => {
  const root = document.querySelector("#reels-view");
  if (!root) return;
  const base = "/api/admin/reels";
  const labels = { published: "Publicado", hidden: "Oculto", archived: "Arquivado" };
  root.innerHTML = '<h2>Reels e destaques</h2><div class="reels-admin-toolbar"><button type="button" class="button" data-new>Cadastrar Reel</button><button type="button" class="filter-reset" data-settings>Configurar seção</button><label>Status <select><option value="">Todos</option><option value="published">Publicados</option><option value="hidden">Ocultos</option><option value="archived">Arquivados</option></select></label></div><p role="status"></p><ul class="reels-admin-list"></ul><dialog class="reels-dialog" aria-labelledby="reels-editor-title"><button type="button" class="reels-close" aria-label="Fechar formulário">×</button><h2 id="reels-editor-title"></h2><form class="reels-form"></form></dialog>';
  const filter = root.querySelector("select");
  const list = root.querySelector("ul");
  const feedback = root.querySelector('[role="status"]');
  const editor = root.querySelector("dialog");
  const form = root.querySelector("form");
  const newButton = root.querySelector("[data-new]");
  let api;
  let reels = [];
  let covers = [];
  let settings;
  let media = [];
  let busy = false;
  let editorOpener;
  let overflow;
  const request = (url, method, data) => api(url, { method, body: data === undefined ? undefined : JSON.stringify(data) });
  function closeEditor() { editor.close(); }
  editor.querySelector("button").addEventListener("click", () => { if (!busy) closeEditor(); });
  editor.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  editor.addEventListener("close", () => {
    document.body.style.overflow = overflow;
    (editorOpener?.isConnected ? editorOpener : newButton).focus();
  });
  function render() {
    list.replaceChildren();
    newButton.textContent = reels.length ? "Cadastrar Reel" : "Cadastrar primeiro Reel";
    const visible = reels.filter(reel => !filter.value || reel.status === filter.value);
    if (!visible.length) {
      const empty = document.createElement("li");
      empty.textContent = reels.length ? "Nenhum Reel com este status." : "Os destaques cadastrados aparecem aqui.";
      list.append(empty);
      return;
    }
    visible.forEach(reel => {
      const row = document.createElement("li");
      const position = reels.findIndex(item => item.id === reel.id);
      row.innerHTML = '<img width="45" height="80" loading="lazy"><div class="reels-admin-item"><strong></strong><p></p><small></small></div><div class="reels-admin-actions"></div>';
      Object.assign(row.querySelector("img"), { src: reel.cover, alt: reel.alt });
      row.querySelector("strong").textContent = reel.title;
      row.querySelector("p").textContent = reel.person;
      row.querySelector("small").textContent = [labels[reel.status], "Ordem " + reel.position,
        new Date(reel.updated_at.replace(" ", "T") + "Z").toLocaleString("pt-BR")].join(" · ");
      function action(text, run, disabled = false) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "filter-reset";
        button.textContent = text;
        button.disabled = disabled;
        button.addEventListener("click", () => run(button));
        row.querySelector(".reels-admin-actions").append(button);
      }
      action("Prévia", button => window.ReelsPlayer.open(reel, button));
      action("Editar", button => openReel(reel, button));
      const published = reel.status === "published";
      action(published ? "Ocultar" : "Publicar", () => change(() =>
        request(base + "/" + reel.id, "PATCH", { status: published ? "hidden" : "published" })));
      action("Subir", () => move(position, -1, reel.id), position === 0);
      action("Descer", () => move(position, 1, reel.id), position === reels.length - 1);
      action("Arquivar", () => {
        if (window.confirm("Arquivar “" + reel.title + "”?")) {
          change(() => request(base + "/" + reel.id, "DELETE"));
        }
      }, reel.status === "archived");
      row.dataset.reel = reel.id;
      list.append(row);
    });
  }
  async function refresh() {
    const [data, currentSettings, library] = await Promise.all([api(base), api(base + "/settings"), api(base + "/media")]);
    media = library.media;
    reels = data.reels;
    covers = data.covers;
    settings = currentSettings;
    render();
  }
  async function change(run, onSuccess, errorTarget = feedback) {
    if (busy) return;
    busy = true;
    errorTarget.textContent = "";
    try {
      await run();
      await refresh();
      onSuccess?.();
      feedback.textContent = "Alterações salvas.";
    } catch (error) { errorTarget.textContent = error.message; }
    finally { busy = false; }
  }
  function move(position, direction, id) {
    const ids = reels.map(item => item.id);
    const target = position + direction;
    [ids[position], ids[target]] = [ids[target], ids[position]];
    change(() => request(base + "/order", "PUT", { ids }), () => {
      list.querySelector('[data-reel="' + id + '"] button')?.focus();
    });
  }
  function open(title, markup, opener, save, submitLabel = "Salvar") {
    editorOpener = opener;
    overflow = document.body.style.overflow;
    editor.querySelector("h2").textContent = title;
    form.innerHTML = markup + '<p role="status" class="reels-form-progress"></p><p role="alert"></p><button type="submit" class="button"></button>';
    const submit = form.querySelector('[type="submit"]');
    submit.textContent = submitLabel;
    form.onsubmit = event => {
      event.preventDefault();
      if (busy) return;
      const progress = form.querySelector(".reels-form-progress");
      submit.disabled = true;
      progress.textContent = "Salvando…";
      change(() => save(Object.fromEntries(new FormData(form))), closeEditor, form.querySelector('[role="alert"]'))
        .finally(() => { submit.disabled = false; progress.textContent = ""; });
    };
    editor.showModal();
    document.body.style.overflow = "hidden";
  }
  function openReel(reel, opener) {
    open(reel ? "Editar Reel" : "Cadastrar Reel", `
      <label>URL do Instagram<input name="url" type="url" maxlength="2048" required aria-describedby="reels-url-help"></label>
      <small id="reels-url-help">Use um link /reel/ ou /p/. Confirme que a publicação contém vídeo.</small>
      <label>Nome da personalidade<input name="person" maxlength="120"></label>
      <label>Descrição opcional<textarea name="description" maxlength="300"></textarea></label>
      <fieldset class="reels-cover-field">
        <legend>Capa autorizada</legend>
        <input type="hidden" name="cover">
        <div class="reels-drop" data-drop>
          <button type="button" class="filter-reset" data-file-pick><span aria-hidden="true">▧</span> Selecionar imagem</button>
          <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden>
          <small>Arraste uma imagem ou selecione do computador. JPEG, PNG ou WebP, até 5 MB.</small>
        </div>
        <div class="reels-cover-preview" hidden><img alt="Prévia da capa"></div>
        <div class="reels-admin-actions" data-cover-actions hidden>
          <button type="button" class="filter-reset" data-confirm-cover hidden>Confirmar imagem</button>
          <button type="button" class="filter-reset" data-remove-cover>Remover seleção</button>
        </div>
        <p role="status" data-cover-status></p>
        <details><summary>Biblioteca de capas</summary><ul class="reels-cover-library"></ul></details>
      </fieldset>
      <details class="reels-extra"><summary>Opções adicionais</summary>
        <label>Texto alternativo<input name="alt" maxlength="180"></label>
        <label>Enquadramento horizontal<input name="crop_x" type="range" min="0" max="100"></label>
        <label>Enquadramento vertical<input name="crop_y" type="range" min="0" max="100"></label>
      </details>
      <div class="reels-form-pair">
        <label>Ordem<input name="position" type="number" min="0" max="1000000" required></label>
        <label>Status<select name="status"></select></label>
      </div>
      <label class="reels-check"><input name="authorized" type="checkbox"> Confirmo a autorização de uso.</label>`,
    opener, data => {
      if (pendingFile) throw new Error("Confirme a imagem selecionada antes de salvar.");
      if (!data.cover) throw new Error("Selecione uma capa autorizada.");
      const converting = Boolean(reel?.demo && data.url);
      if (converting && !data.person.trim()) throw new Error("Informe o nome da personalidade.");
      if (converting && !form.elements.authorized.checked) throw new Error("Confirme novamente os direitos de uso para substituir a demonstração.");
      if (reel?.demo && !data.url) delete data.url;
      const values = {
        ...data, alt: data.alt.trim() || suggestedAlt(), position: Number(data.position),
        crop_x: Number(data.crop_x), crop_y: Number(data.crop_y), authorized: form.elements.authorized.checked
      };
      return request(reel ? base + "/" + reel.id : base, reel ? "PATCH" : "POST", values);
    }, "Salvar Reel");
    const url = form.elements.url;
    const isDemo = Boolean(reel?.demo);
    if (isDemo) {
      url.required = false;
      url.placeholder = "Registro demonstrativo";
      form.querySelector("#reels-url-help").textContent = "Para substituir a demonstração, informe um link de vídeo /reel/ ou /p/, o nome da personalidade e uma capa autorizada.";
    }
    url.pattern = "https://(www[.])?instagram[.]com/(reel|p)/[A-Za-z0-9_\\-]{1,64}/?([?#].*)?";
    url.addEventListener("invalid", () => {
      if (url.validity.typeMismatch || url.validity.patternMismatch) url.setCustomValidity("Informe uma URL válida do Instagram.");
    });
    url.addEventListener("input", () => {
      url.setCustomValidity("");
      if (reel) form.elements.authorized.checked = false;
      if (isDemo && url.value && form.elements.alt.value === reel.alt) form.elements.alt.value = "";
      enforceAuthorization();
    });
    Object.entries(labels).forEach(([key, label]) => form.elements.status.add(new Option(label, key)));
    for (const field of ["url", "person", "description", "cover", "alt", "position", "status", "crop_x", "crop_y"]) {
      form.elements[field].value = reel?.[field] ?? ({ position: reels.length + 1, status: "hidden", crop_x: 50, crop_y: 50 }[field] ?? "");
    }
    if (isDemo) url.value = "";
    form.elements.authorized.checked = Boolean(reel?.authorized);
    const enforceAuthorization = () => {
      const converting = isDemo && Boolean(url.value);
      form.elements.person.required = converting;
      form.elements.authorized.required = converting || form.elements.status.value === "published";
    };
    form.elements.status.addEventListener("change", enforceAuthorization);
    enforceAuthorization();

    const suggestedAlt = () => {
      const person = form.elements.person.value.trim();
      return person ? "Capa da publicação com " + person : "Capa da publicação no Instagram";
    };
    form.elements.person.addEventListener("input", () => { form.elements.alt.placeholder = suggestedAlt(); });
    form.elements.alt.placeholder = suggestedAlt();
    const fileInput = form.querySelector('[type="file"]');
    const pick = form.querySelector("[data-file-pick]");
    const preview = form.querySelector(".reels-cover-preview");
    const coverActions = form.querySelector("[data-cover-actions]");
    const confirmCover = form.querySelector("[data-confirm-cover]");
    const status = form.querySelector("[data-cover-status]");
    const library = form.querySelector(".reels-cover-library");
    const drop = form.querySelector("[data-drop]");
    let pendingFile;
    let previewUrl;
    function objectPosition() {
      preview.firstElementChild.style.objectPosition = form.elements.crop_x.value + "% " + form.elements.crop_y.value + "%";
    }
    function clearPending() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = undefined;
      pendingFile = undefined;
      fileInput.value = "";
    }
    editor.addEventListener("close", clearPending, { once: true });
    function renderPreview() {
      const source = previewUrl || form.elements.cover.value;
      if (source) preview.firstElementChild.src = source;
      else preview.firstElementChild.removeAttribute("src");
      preview.hidden = coverActions.hidden = !source;
      confirmCover.hidden = !pendingFile;
      pick.lastChild.textContent = source ? " Substituir imagem" : " Selecionar imagem";
      objectPosition();
    }
    function selectCover(url) {
      clearPending();
      form.elements.cover.value = url;
      if (reel?.cover !== url) form.elements.authorized.checked = false;
      renderPreview();
    }
    function selectFile(file) {
      if (busy || !file) return;
      if (file.size > 5 * 1024 * 1024) {
        status.textContent = "A imagem excede o limite de 5 MB.";
        return;
      }
      const extension = /\.(jpe?g|png|webp)$/i.exec(file.name)?.[1]?.toLowerCase();
      if (!extension || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        status.textContent = "Formato de imagem não permitido.";
        return;
      }
      clearPending();
      pendingFile = { file, extension };
      previewUrl = URL.createObjectURL(file);
      status.textContent = "";
      renderPreview();
    }
    async function libraryChange(button, run) {
      if (busy) return;
      busy = true;
      button.disabled = true;
      status.textContent = "Processando imagem…";
      try { await run(); }
      catch (error) { status.textContent = error.message; }
      finally { busy = false; button.disabled = false; }
    }
    function renderLibrary() {
      library.replaceChildren();
      const legacy = covers.filter(url => reel?.demo || !/\/demo-[1-4]\.png$/.test(url));
      const items = [...media, ...legacy.map(url => ({ url }))];
      if (!items.length) {
        const empty = document.createElement("li");
        empty.textContent = "Nenhuma capa disponível.";
        library.append(empty);
      }
      items.forEach((item, index) => {
        const row = document.createElement("li");
        row.innerHTML = '<img width="42" height="64" alt=""><div><p></p><button type="button" class="filter-reset">Usar capa</button></div>';
        row.querySelector("img").src = item.url;
        row.querySelector("p").textContent = item.id
          ? "Capa " + (index + 1) + " · " + item.width + " × " + item.height + (item.usage ? " · Em uso" : " · Disponível")
          : item.url.split("/").pop();
        row.querySelector("button").addEventListener("click", () => {
          if (busy) return;
          selectCover(item.url);
          status.textContent = "Capa selecionada.";
        });
        if (item.id && !item.usage) {
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "filter-reset";
          remove.textContent = "Excluir";
          remove.addEventListener("click", () => {
            if (busy || !window.confirm("Excluir esta capa da biblioteca?")) return;
            libraryChange(remove, async () => {
              await request(base + "/media/" + item.id, "DELETE");
              media = media.filter(entry => entry.id !== item.id);
              if (form.elements.cover.value === item.url) selectCover("");
              renderLibrary();
              status.textContent = "Capa excluída.";
              library.closest("details").querySelector("summary").focus();
            });
          });
          row.lastElementChild.append(remove);
        }
        library.append(row);
      });
    }
    pick.addEventListener("click", () => { if (!busy) fileInput.click(); });
    fileInput.addEventListener("change", () => selectFile(fileInput.files[0]));
    drop.addEventListener("dragover", event => event.preventDefault());
    drop.addEventListener("drop", event => {
      event.preventDefault();
      selectFile(event.dataTransfer.files[0]);
    });
    form.querySelector("[data-remove-cover]").addEventListener("click", () => {
      if (busy) return;
      selectCover(pendingFile ? form.elements.cover.value : "");
      status.textContent = "";
      pick.focus();
    });
    confirmCover.addEventListener("click", () => libraryChange(confirmCover, async () => {
      const { file, extension } = pendingFile;
      let response;
      let item;
      try {
        response = await fetch(base + "/media", {
          method: "POST",
          headers: { "Content-Type": file.type, "X-Reels-Filename": "capa." + extension },
          body: file
        });
        item = await response.json();
      } catch {
        throw new Error("Não foi possível salvar a imagem. Tente novamente.");
      }
      if (!response.ok) throw new Error(item.error || "Não foi possível salvar a imagem. Tente novamente.");
      media.unshift(item);
      selectCover(item.url);
      renderLibrary();
      status.textContent = "Imagem salva na biblioteca e selecionada.";
      pick.focus();
    }));
    ["crop_x", "crop_y"].forEach(field => form.elements[field].addEventListener("input", objectPosition));
    renderPreview();
    renderLibrary();
  }
  newButton.addEventListener("click", () => openReel(null, newButton));
  root.querySelector("[data-settings]").addEventListener("click", event => {
    if (!settings) return;
    open("Configurar seção", `
      <label>Título<input name="title" maxlength="120" required></label>
      <label>Subtítulo<input name="subtitle" maxlength="200"></label>
      <label>Texto de seguidores<input name="followers" maxlength="100"></label>
      <label class="reels-check"><input name="enabled" type="checkbox"> Exibir seção pública</label>`,
    event.currentTarget, data => request(base + "/settings", "PUT", { ...data, enabled: form.elements.enabled.checked }));
    for (const key of ["title", "subtitle", "followers"]) form.elements[key].value = settings[key];
    form.elements.enabled.checked = Boolean(settings.enabled);
  });
  filter.addEventListener("change", render);
  window.AdminReels = {
    async load(apiRequest) {
      api = apiRequest;
      feedback.textContent = "Carregando…";
      try { await refresh(); feedback.textContent = ""; }
      catch (error) { feedback.textContent = error.message; }
    }
  };
})();
