const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");

test("Reels aparecem após o Hero e exibem apenas nomes cadastrados e descrições aplicáveis", async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(root, "pages/index.html"), "utf8"), { runScripts: "outside-only" });
  try {
    const { window } = dom;
    const { document } = window;
    const section = document.querySelector("#reels");
    assert.equal(section.previousElementSibling.id, "inicio");
    assert.equal(section.nextElementSibling.id, "servicos");
    assert.equal(document.querySelector(".services").nextElementSibling.id, "unidades");

    const fixture = { title: "Título interno", cover: "/assets/images/reels/demo-1.png", alt: "Capa" };
    const reels = [
      { ...fixture, person: "Participante sintético", description: "Bastidores", crop_x: 25, crop_y: 78 },
      { ...fixture, person: " ", description: "  " },
      { ...fixture, description: "Conteúdo demonstrativo." },
      { ...fixture, description: "Conteúdo demonstrativo.", demo: 1 },
      { ...fixture, description: "Descrição sem personalidade" }
    ];
    window.fetch = async () => ({ ok: true, json: async () => ({
      settings: { enabled: true, title: "Quem passa por aqui", subtitle: "Subtítulo", followers: "",
        profile: "https://www.instagram.com/marcobarbearia/" },
      reels
    }) });
    window.eval(fs.readFileSync(path.join(root, "scripts/reels-public.js"), "utf8"));
    await new Promise(resolve => setImmediate(resolve));

    const cards = [...section.querySelectorAll("article")];
    assert.equal(section.hidden, false);
    assert.equal(cards.length, reels.length);
    assert.equal(cards[0].querySelector("img").style.objectPosition, "25% 78%");
    assert.equal(cards[1].querySelector("img").style.objectPosition, "50% 50%");
    assert.deepEqual(cards.map(card => card.querySelector("h3")?.textContent),
      ["Participante sintético", undefined, undefined, undefined, undefined]);
    assert.deepEqual(cards.map(card => card.querySelector("p")?.textContent),
      ["Bastidores", undefined, undefined, "Conteúdo demonstrativo.", "Descrição sem personalidade"]);
    assert.doesNotMatch(section.textContent, /Título interno/);
  } finally { dom.window.close(); }
});
