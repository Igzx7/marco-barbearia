const { randomUUID } = require("node:crypto");
const sharp = require("sharp");

const maxBytes = 5 * 1024 * 1024;
const maxPixels = 12_000_000;
const maxSide = 6000;
const formatByExtension = { jpg: "jpeg", jpeg: "jpeg", png: "png", webp: "webp" };
const mediaPath = "/api/reels/media/";
const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const mediaRequest = new RegExp("^" + mediaPath + "(" + uuid + ")$");
const libraryItem = new RegExp("^/api/admin/reels/media/(" + uuid + ")$");

function pngStructure(buffer) {
  if (!buffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return false;
  for (let offset = 8; offset + 12 <= buffer.length;) {
    const size = buffer.readUInt32BE(offset);
    const kind = buffer.toString("ascii", offset + 4, offset + 8);
    offset += size + 12;
    if (offset > buffer.length || kind === "acTL") return false;
    if (kind === "IEND") return size === 0 && offset === buffer.length;
  }
  return false;
}

function webpStructure(buffer) {
  if (buffer.length < 20 || buffer.toString("ascii", 0, 4) !== "RIFF" ||
      buffer.toString("ascii", 8, 12) !== "WEBP" || buffer.readUInt32LE(4) + 8 !== buffer.length) return false;
  for (let offset = 12; offset < buffer.length;) {
    if (offset + 8 > buffer.length) return false;
    const kind = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (kind === "ANIM" || kind === "ANMF" || (kind === "VP8X" && (buffer[offset + 8] & 2))) return false;
    offset += 8 + size + size % 2;
    if (offset > buffer.length) return false;
  }
  return true;
}

function validSignature(buffer, format) {
  if (format === "png") return pngStructure(buffer);
  if (format === "webp") return webpStructure(buffer);
  return buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff &&
    buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9;
}

module.exports = function createMedia(db, { ApiError, fail, readRawBody, sendJson, requireSession, demoEnabled }) {
  const exists = db.prepare("SELECT 1 FROM social_reels_media WHERE id=?");
  const references = db.prepare("SELECT COUNT(*) AS total FROM social_reels WHERE cover=?");
  const listing = db.prepare(`SELECT id, format, size, width, height, created_at, created_by,
    (SELECT COUNT(*) FROM social_reels WHERE cover=? || media.id) AS usage
    FROM social_reels_media AS media ORDER BY created_at DESC, id`);
  const insert = db.prepare(`INSERT INTO social_reels_media
    (id,format,size,width,height,content,created_by) VALUES (?, 'webp', ?, ?, ?, ?, ?)`);
  const image = db.prepare(`SELECT format,size,content FROM social_reels_media WHERE id=? AND (
    ? = 1 OR (
      EXISTS (SELECT 1 FROM social_reels_settings WHERE enabled=1) AND
      EXISTS (SELECT 1 FROM social_reels WHERE cover=? AND status='published' AND authorized=1 AND demo <= ?)
    )
  )`);
  const remove = db.transaction(id => {
    if (!exists.get(id)) fail(404, "Capa não encontrada.", "REELS_MEDIA_NOT_FOUND");
    if (references.get(mediaPath + id).total) fail(409, "Esta capa está em uso.", "REELS_MEDIA_IN_USE");
    db.prepare("DELETE FROM social_reels_media WHERE id=?").run(id);
  });
  let uploads = 0;
  async function upload(request, response, actor) {
    const name = request.headers["x-reels-filename"];
    const extension = typeof name === "string" && /^[a-z0-9_-]{1,120}\.(jpe?g|png|webp)$/i.exec(name);
    const format = extension && formatByExtension[extension[1].toLowerCase()];
    if (!format || request.headers["content-type"] !== "image/" + format ||
        (request.headers["content-encoding"] || "identity") !== "identity") {
      fail(415, "Formato de imagem não permitido.", "REELS_MEDIA_FORMAT");
    }
    const tooLarge = () => new ApiError(413, "A imagem excede o limite de 5 MB.", {}, "REELS_MEDIA_TOO_LARGE");
    if (Number(request.headers["content-length"]) > maxBytes) throw tooLarge();
    if (uploads >= 2) fail(429, "Há imagens em processamento. Tente novamente.", "REELS_MEDIA_BUSY");
    uploads++;
    try {
      const buffer = await readRawBody(request, maxBytes, tooLarge);
      if (!validSignature(buffer, format)) fail(415, "Formato de imagem não permitido ou arquivo inválido.", "REELS_MEDIA_FORMAT");
      let output;
      try {
        const decoder = sharp(buffer, { failOn: "warning", limitInputPixels: maxPixels });
        const metadata = await decoder.metadata();
        if (metadata.format !== format || !metadata.width || !metadata.height ||
            metadata.width > maxSide || metadata.height > maxSide || metadata.width * metadata.height > maxPixels ||
            (metadata.pages ?? 1) !== 1) throw new Error("Imagem incompatível");
        output = await decoder.autoOrient().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
          .webp({ quality: 88 }).toBuffer({ resolveWithObject: true });
      } catch {
        fail(422, "Imagem corrompida, animada ou com dimensões incompatíveis.", "REELS_MEDIA_INVALID");
      }
      if (!output.data.length || output.data.length > maxBytes) throw tooLarge();
      const id = randomUUID();
      const { width, height } = output.info;
      try { insert.run(id, output.data.length, width, height, output.data, actor); }
      catch { fail(500, "Não foi possível salvar a imagem. Tente novamente.", "REELS_MEDIA_STORAGE"); }
      sendJson(response, 201, { id, url: mediaPath + id, format: "webp", size: output.data.length, width, height, usage: 0 });
    } finally { uploads--; }
  }

  return {
    exists(url) {
      const id = mediaRequest.exec(url)?.[1];
      return Boolean(id && exists.get(id));
    },
    serve(request, response, pathname) {
      const id = mediaRequest.exec(pathname)?.[1];
      if (!id || !["GET", "HEAD"].includes(request.method)) fail(404, "Capa não encontrada.", "REELS_MEDIA_NOT_FOUND");
      let admin = false;
      try { admin = requireSession(request).professional === "Administrador"; }
      catch (error) { if (error.status !== 401) throw error; }
      const row = image.get(id, Number(admin), pathname, Number(demoEnabled));
      if (!row) fail(404, "Capa não encontrada.", "REELS_MEDIA_NOT_FOUND");
      response.writeHead(200, {
        "Content-Type": "image/" + row.format, "Content-Length": row.size,
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin"
      });
      response.end(request.method === "HEAD" ? undefined : row.content);
    },
    handle(request, response, pathname, actor) {
      if (pathname === "/api/admin/reels/media") {
        if (request.method === "GET") {
          return sendJson(response, 200, { media: listing.all(mediaPath).map(item => ({ ...item, url: mediaPath + item.id })) });
        }
        if (request.method === "POST") return upload(request, response, actor);
      }
      const id = libraryItem.exec(pathname)?.[1];
      if (id && request.method === "DELETE") {
        remove.immediate(id);
        return sendJson(response, 200, { ok: true });
      }
      fail(404, "Rota não encontrada.", "REELS_MEDIA_NOT_FOUND");
    }
  };
};
