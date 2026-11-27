const fs = require("node:fs");
const path = require("node:path");
const db = require("./database");
const createMedia = require("./reels-media");

const demoEnabled = process.env.REELS_DEMO === "true";
const columns = "id, url, title, person, description, cover, alt, position, status, authorized, demo, crop_x, crop_y";
const coverDir = path.join(__dirname, "../assets/images/reels");
const profile = "https://www.instagram.com/marcobarbearia/";

function legacyCoverExists(value) {
  const filename = /^\/assets\/images\/reels\/([a-z0-9][a-z0-9_-]*\.(?:png|jpe?g))$/.exec(value)?.[1];
  if (!filename) return false;
  try { return fs.lstatSync(path.join(coverDir, filename)).isFile(); }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function routeFactory({ ApiError, sendJson, readJson, readRawBody, requireSession }) {
  const fail = (status, message, code = "REELS_INVALID") => { throw new ApiError(status, message, {}, code); };
  const media = createMedia(db, { ApiError, fail, readRawBody, sendJson, requireSession, demoEnabled });
  const coverExists = url => legacyCoverExists(url) || media.exists(url);
  function clean(value, label, max, required = false) {
    if (typeof value !== "string" || /[<>\x00-\x1f\x7f]/.test(value) ||
        value.trim().length > max || (required && !value.trim())) fail(400, `${label} inválido.`);
    return value.trim();
  }
  function normalize(value) {
    const text = clean(value, "Link", 2048, true);
    const url = URL.parse(text);
    const match = /^\/(reel|p)\/([A-Za-z0-9_-]{1,64})\/?$/.exec(url?.pathname || "");
    if (!url || !/^https:\/\/(?:www\.)?instagram\.com\//i.test(text) ||
        !["instagram.com", "www.instagram.com"].includes(url.hostname) ||
        url.protocol !== "https:" || url.port || url.username || url.password || !match ||
        !/^https:\/\/(?:www\.)?instagram\.com\/(?:reel|p)\/[A-Za-z0-9_-]{1,64}\/?(?:[?#]|$)/i.test(text)) {
      fail(400, "Informe uma URL válida do Instagram.");
    }
    return { url: `https://www.instagram.com/${match[1]}/${match[2]}/`, code: match[2] };
  }
  const getSettings = () => db.prepare("SELECT enabled, title, subtitle, followers, updated_at, updated_by FROM social_reels_settings WHERE id = 1").get();
  const list = () => db.prepare(`SELECT ${columns}, created_at, updated_at, updated_by FROM social_reels WHERE demo <= ? ORDER BY position, id`).all(Number(demoEnabled));
  const find = id => db.prepare("SELECT * FROM social_reels WHERE id = ? AND demo <= ?").get(id, Number(demoEnabled)) ||
    fail(404, "Reel não encontrado.", "REELS_NOT_FOUND");
  const save = db.transaction((body, previous, actor) => {
    const input = { person: "", description: "", status: "hidden", authorized: false, position: 0, ...previous, ...body };
    const demo = previous?.demo && input.url === previous.url ? 1 : 0;
    const converting = previous?.demo === 1 && demo === 0;
    const { url, code } = demo ? { url: previous.url } : normalize(input.url);
    if (!demo && db.prepare("SELECT 1 FROM social_reels WHERE url IN (?, ?) AND id != ?")
        .get(`https://www.instagram.com/reel/${code}/`, `https://www.instagram.com/p/${code}/`, previous?.id ?? 0)) {
      fail(409, "Esta publicação já está cadastrada.", "REELS_DUPLICATE");
    }
    const person = clean(input.person, "Nome", 120);
    if (converting && !person) fail(400, "Informe o nome da personalidade.");
    const suppliedTitle = converting ? body.title : input.title;
    const title = clean(suppliedTitle === undefined ? (person || "Publicação no Instagram") : suppliedTitle, "Título", 120, true);
    const caption = clean(input.description, "Descrição", 300);
    const description = converting && /^conteúdo demonstrativo\.?$/i.test(caption) ? "" : caption;
    const cover = clean(input.cover, "Capa", 160, true);
    const suppliedAlt = converting ? body.alt : input.alt;
    const alt = clean(suppliedAlt === undefined ? (person ? `Capa da publicação com ${person}` : "Capa da publicação no Instagram") : suppliedAlt, "Texto alternativo", 180, true);
    const { crop_x = 50, crop_y = 50 } = input;
    if (![crop_x, crop_y].every(value => Number.isInteger(value) && value >= 0 && value <= 100)) fail(400, "Enquadramento inválido.");
    const { position, status } = input;
    const authorized = Object.hasOwn(body, "authorized") ? body.authorized : Boolean(previous?.authorized);
    if (!coverExists(cover) || (!demo && /\/demo-[1-4]\.png$/.test(cover))) fail(400, "Selecione uma capa autorizada.");
    if (converting && body.authorized !== true) fail(400, "Confirme novamente os direitos de uso para substituir a demonstração.");
    if (status === "published" && (!authorized || (previous && (url !== previous.url || cover !== previous.cover) && body.authorized !== true))) {
      fail(400, "Confirme a autorização de uso antes de publicar.");
    }
    if (!Number.isInteger(position) || position < 0 || position > 1000000 ||
        !["hidden", "published", "archived"].includes(status) || typeof authorized !== "boolean") {
      fail(400, "Confira a ordem, o status e a autorização do conteúdo.");
    }
    const fields = [url, title, person, description, cover, alt, position, status, Number(authorized), demo, crop_x, crop_y, actor];
    if (previous) {
      db.prepare(`UPDATE social_reels SET url=?,title=?,person=?,description=?,cover=?,alt=?,position=?,
        status=?,authorized=?,demo=?,crop_x=?,crop_y=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...fields, previous.id);
      return find(previous.id);
    }
    const result = db.prepare(`INSERT INTO social_reels (url,title,person,description,cover,alt,position,status,authorized,demo,crop_x,crop_y,updated_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...fields);
    return find(result.lastInsertRowid);
  });
  return async (request, response, pathname) => {
    const { method } = request;
    if (pathname.startsWith("/api/reels/media/")) return media.serve(request, response, pathname);
    if (pathname === "/api/reels" && method === "GET") {
      const { enabled, title, subtitle, followers } = getSettings();
      const reels = enabled ? db.prepare(`SELECT ${columns} FROM social_reels
        WHERE status='published' AND authorized=1 AND demo <= ? ORDER BY position,id`).all(Number(demoEnabled))
        .filter(reel => coverExists(reel.cover)) : [];
      sendJson(response, 200, { settings: { enabled: Boolean(enabled), title, subtitle, followers, profile }, reels });
      return;
    }
    if (!/^\/api\/admin\/reels(?:\/|$)/.test(pathname)) fail(404, "Rota não encontrada.", "REELS_NOT_FOUND");
    const session = requireSession(request);
    if (session.professional !== "Administrador") fail(403, "Acesso exclusivo de administradores.", "REELS_FORBIDDEN");
    const actor = session.professional;
    const base = "/api/admin/reels";
    if (pathname === base + "/media" || pathname.startsWith(base + "/media/")) {
      return media.handle(request, response, pathname, actor);
    }
    const item = /^\/api\/admin\/reels\/(\d+)$/.exec(pathname);
    const covers = () => fs.existsSync(coverDir) ? fs.readdirSync(coverDir).map(name => "/assets/images/reels/" + name)
      .filter(cover => coverExists(cover) && (demoEnabled || !/\/demo-[1-4]\.png$/.test(cover))) : [];
    if (pathname === base && method === "GET") return sendJson(response, 200, { reels: list(), covers: covers() });
    if (pathname === base + "/settings" && method === "GET") return sendJson(response, 200, getSettings());
    if (item && method === "DELETE") {
      const result = db.prepare("UPDATE social_reels SET status='archived',updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=? AND demo <= ?")
        .run(actor, Number(item[1]), Number(demoEnabled));
      if (!result.changes) fail(404, "Reel não encontrado.", "REELS_NOT_FOUND");
      return sendJson(response, 200, find(Number(item[1])));
    }
    if (!((pathname === base && method === "POST") || (item && method === "PATCH") ||
        ([base + "/order", base + "/settings"].includes(pathname) && method === "PUT"))) {
      fail(404, "Rota não encontrada.", "REELS_NOT_FOUND");
    }
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Dados inválidos.");
    if (pathname === base) return sendJson(response, 201, save.immediate(body, null, actor));
    if (item) {
      const update = db.transaction(() => save(body, find(Number(item[1])), actor));
      return sendJson(response, 200, update.immediate());
    }
    if (pathname === base + "/settings") {
      if (typeof body.enabled !== "boolean") fail(400, "Informe se a seção está ativa.");
      db.prepare(`UPDATE social_reels_settings SET enabled=?,title=?,subtitle=?,followers=?,
        updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=1`).run(Number(body.enabled),
        clean(body.title, "Título", 120, true), clean(body.subtitle, "Subtítulo", 200),
        clean(body.followers, "Texto de seguidores", 100), actor);
      return sendJson(response, 200, getSettings());
    }
    const reorder = db.transaction(ids => {
      const known = new Set(list().map(reel => reel.id));
      if (!Array.isArray(ids) || ids.length !== known.size || ids.some(id => !known.delete(id))) {
        fail(409, "A lista mudou. Atualize a página e tente novamente.", "REELS_ORDER_CONFLICT");
      }
      const update = db.prepare("UPDATE social_reels SET position=?,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=?");
      ids.forEach((id, index) => update.run(index + 1, actor, id));
    });
    reorder.immediate(body.ids);
    return sendJson(response, 200, { reels: list() });
  };
}

module.exports = routeFactory;
