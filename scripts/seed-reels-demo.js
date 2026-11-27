const path = require("node:path");

const expected = path.resolve(__dirname, "../data/reels-demo.sqlite");
if (process.env.REELS_DEMO !== "true" || !process.env.DATABASE_PATH ||
    path.resolve(process.env.DATABASE_PATH) !== expected) {
  throw new Error("Use REELS_DEMO=true e o banco data/reels-demo.sqlite deste checkout.");
}
const db = require("../server/database");
const examples = ["Detalhes do corte", "Acabamento clássico", "Ritual da barba", "Estilo sob medida"];
db.transaction(() => {
  const insert = db.prepare(`INSERT OR IGNORE INTO social_reels
    (url,title,person,description,cover,alt,position,status,authorized,demo,updated_by)
    VALUES (?,?, '', ?, ?, ?, ?, 'published', 1, 1, 'Demonstração')`);
  examples.forEach((name, index) => insert.run("demo:" + (index + 1), name, "Conteúdo demonstrativo.",
    "/assets/images/reels/demo-" + (index + 1) + ".png",
    "Composição gráfica sintética: " + name, index + 1));
  db.prepare("UPDATE social_reels_settings SET followers=? WHERE id=1 AND updated_by IS NULL")
    .run("Cerca de 25 mil seguidores");
}).immediate();
db.close();
