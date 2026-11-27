const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");

test("player aguarda permissão, preserva o link e remove a incorporação ao fechar", () => {
  const dom = new JSDOM("<button>Reproduzir</button>", { runScripts: "outside-only", url: "http://127.0.0.1:3010/" });
  try {
    const { window } = dom;
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new window.Event("close"));
    };
    const { document } = window;
    const opener = document.querySelector("button");
    window.eval(fs.readFileSync(path.join(__dirname, "../scripts/reels-player.js"), "utf8"));

    const url = "https://www.instagram.com/reel/FIXTURE_TEST_PLAYER/";
    window.ReelsPlayer.open({ title: "Reel de teste", url }, opener);
    const dialog = document.querySelector("dialog");
    assert.equal(dialog.querySelector("iframe"), null);
    assert.equal(dialog.querySelector("a").href, url);
    assert.equal(document.body.style.overflow, "hidden");
    dialog.querySelector(".reels-player button").click();
    assert.equal(dialog.querySelector("iframe").src, url + "embed/");
    assert.equal(dialog.querySelectorAll("iframe").length, 1);
    assert.match(dialog.querySelector("a").textContent, /Ver publicação no Instagram/);
    dialog.querySelector(".reels-close").click();
    assert.equal(dialog.querySelector("iframe"), null);
    assert.equal(document.activeElement, opener);
    assert.equal(document.body.style.overflow, "");

    const publication = url.replace("/reel/", "/p/");
    window.ReelsPlayer.open({ title: "Publicação de teste", url: publication }, opener);
    assert.equal(dialog.querySelector("a").href, publication);
    dialog.querySelector(".reels-player button").click();
    assert.equal(dialog.querySelector("iframe").src, publication + "embed/");
    dialog.close();

    window.ReelsPlayer.open({ title: "Reel demonstrativo", demo: true }, opener);
    assert.equal(dialog.querySelector("iframe"), null);
    assert.match(dialog.querySelector("[role=status]").textContent, /indisponível/);
  } finally { dom.window.close(); }
});

test("clique informado abre diretamente o player e Escape remove a incorporação em cada abertura", () => {
  const dom = new JSDOM("<button>Reproduzir</button>", { runScripts: "outside-only", url: "http://127.0.0.1:3010/" });
  try {
    const { window } = dom;
    const { document } = window;
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new window.Event("close"));
    };
    const timers = new Map();
    let index = 0;
    window.setTimeout = (callback, ms) => { timers.set(++index, { callback, ms }); return index; };
    window.clearTimeout = id => timers.delete(id);
    window.eval(fs.readFileSync(path.join(__dirname, "../scripts/reels-player.js"), "utf8"));

    const trigger = document.querySelector("button");
    const dialog = document.querySelector("dialog");
    const message = dialog.querySelector("[role=status]");
    assert.equal(document.querySelector("iframe"), null);
    for (const type of ["p", "reel"]) {
      const url = "https://www.instagram.com/" + type + "/FIXTURE_PLAYER/";
      const reel = { title: "Título interno", person: "Nome cadastrado", url };
      window.ReelsPlayer.open(reel, trigger, { informed: true });
      window.ReelsPlayer.open(reel, trigger, { informed: true });
      assert.equal(dialog.querySelector("h2").textContent, reel.person);
      assert.equal(dialog.querySelectorAll("iframe").length, 1);
      const iframe = dialog.querySelector("iframe");
      assert.equal(iframe.src, url + "embed/");
      assert.match(message.textContent, /Carregando vídeo/);
      iframe.dispatchEvent(new window.Event("load"));
      assert.equal(message.textContent, "");
      assert.equal(dialog.querySelector(".reels-loading-spinner"), null);
      assert.equal(timers.size, 0);
      dialog.dispatchEvent(new window.Event("cancel", { cancelable: true }));
      assert.equal(iframe.isConnected, false);
      assert.equal(document.activeElement, trigger);
      assert.equal(document.body.style.overflow, "");
    }
  } finally { dom.window.close(); }
});

test("recusas impedem o iframe e falhas detectáveis ou timeout mantêm o link de fallback", () => {
  const dom = new JSDOM("<button>Reproduzir</button>", { runScripts: "outside-only", url: "http://127.0.0.1:3010/" });
  try {
    const { window } = dom;
    const { document } = window;
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new window.Event("close"));
    };
    let timeout;
    window.setTimeout = (callback, ms) => { timeout = { callback, ms }; };
    window.eval(fs.readFileSync(path.join(__dirname, "../scripts/reels-player.js"), "utf8"));
    const trigger = document.querySelector("button");
    const dialog = document.querySelector("dialog");
    const message = dialog.querySelector("[role=status]");
    const reel = { title: "Teste", url: "https://www.instagram.com/p/FIXTURE_FALLBACK/" };
    const open = () => window.ReelsPlayer.open(reel, trigger, { informed: true });
    window.ReelsPlayer.setBlocked(true);
    assert.equal(window.localStorage.getItem("marco-instagram-blocked"), "true");
    open();
    assert.match(message.textContent, /bloqueado/);
    assert.equal(dialog.querySelector("iframe"), null);
    assert.equal(dialog.querySelector("a").href, reel.url);
    dialog.close();

    window.ReelsPlayer.setBlocked(false);
    open();
    assert.equal(timeout.ms, 12000);
    timeout.callback();
    assert.equal(dialog.querySelector("iframe"), null);
    assert.equal(message.textContent, "Não foi possível carregar o vídeo aqui.");
    assert.equal(dialog.querySelector("a").href, reel.url);
    dialog.close();

    open();
    dialog.querySelector("iframe").dispatchEvent(new window.Event("error"));
    assert.equal(dialog.querySelector("iframe"), null);
    assert.equal(message.textContent, "Não foi possível carregar o vídeo aqui.");
  } finally { dom.window.close(); }
});

test("fechar remove o iframe antes da animação e invalida callbacks de aberturas anteriores", () => {
  const dom = new JSDOM("<button>Primeiro</button><button>Segundo</button>", {
    runScripts: "outside-only", url: "http://127.0.0.1:3010/"
  });
  try {
    const { window } = dom;
    const { document } = window;
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new window.Event("close"));
    };
    window.matchMedia = () => ({ matches: false });
    const timers = new Map();
    let index = 0;
    window.setTimeout = (callback, ms) => { timers.set(++index, { callback, ms }); return index; };
    window.clearTimeout = id => timers.delete(id);
    const timer = ms => [...timers.values()].find(entry => entry.ms === ms)?.callback;
    window.eval(fs.readFileSync(path.join(__dirname, "../scripts/reels-player.js"), "utf8"));
    const [first, second] = document.querySelectorAll("body > button");
    const dialog = document.querySelector("dialog");
    const reel = { title: "Primeiro", url: "https://www.instagram.com/p/FIXTURE_PRIMEIRO/" };
    document.body.style.overflow = "scroll";
    window.ReelsPlayer.open(reel, first, { informed: true });
    const oldFrame = dialog.querySelector("iframe");
    const oldTimeout = timer(12000);
    dialog.querySelector(".reels-close").click();
    assert.equal(dialog.open, true);
    assert.equal(oldFrame.isConnected, false);
    assert.equal(timer(12000), undefined);
    timer(190)();
    assert.equal(document.activeElement, first);
    assert.equal(document.body.style.overflow, "scroll");

    window.ReelsPlayer.open({ ...reel, url: "https://www.instagram.com/reel/FIXTURE_SEGUNDO/" }, second, { informed: true });
    const nextFrame = dialog.querySelector("iframe");
    oldFrame.dispatchEvent(new window.Event("load"));
    oldFrame.dispatchEvent(new window.Event("error"));
    oldTimeout();
    assert.equal(dialog.querySelector("iframe"), nextFrame);
    assert.match(dialog.querySelector('[role="status"]').textContent, /Carregando/);
    nextFrame.dispatchEvent(new window.Event("load"));
    dialog.dispatchEvent(new window.Event("cancel", { cancelable: true }));
    assert.equal(dialog.open, true);
    assert.equal(nextFrame.isConnected, false);
    timer(190)();
    assert.equal(timers.size, 0);
    assert.equal(document.activeElement, second);
    assert.equal(document.querySelectorAll("iframe").length, 0);
  } finally { dom.window.close(); }
});

test("botões próprios do modal têm raio computado de 8px sem mudar a reprodução nas capas", () => {
  const dom = new JSDOM('<button class="reels-card"><span class="reels-play">▶</span></button>', {
    runScripts: "outside-only", url: "http://127.0.0.1:3010/"
  });
  try {
    const { window } = dom;
    const { document } = window;
    const css = document.createElement("style");
    css.textContent = fs.readFileSync(path.join(__dirname, "../styles/reels.css"), "utf8");
    document.head.append(css);
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.eval(fs.readFileSync(path.join(__dirname, "../scripts/reels-player.js"), "utf8"));
    const card = document.querySelector(".reels-card");
    window.ReelsPlayer.open({ title: "Prévia", url: "https://www.instagram.com/p/FIXTURE_RAIO/" }, card);
    const buttons = [...document.querySelectorAll(".reels-playback button")];
    assert.equal(buttons.length, 2);
    for (const button of buttons) assert.equal(window.getComputedStyle(button).borderRadius, "8px");
    assert.equal(window.getComputedStyle(card.querySelector(".reels-play")).borderRadius, "50%");
  } finally { dom.window.close(); }
});
