const assert = require("node:assert/strict");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const Database = require("better-sqlite3");
const migration = require("../server/reels-migration");

test("migração de Reels é aditiva e idempotente", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE existing (value TEXT); INSERT INTO existing VALUES ('preservado')");
    migration(db);
    db.exec("UPDATE social_reels_settings SET title='Personalizado'");
    migration(db);
    assert.equal(db.prepare("SELECT title FROM social_reels_settings").get().title, "Personalizado");
    assert.equal(db.prepare("SELECT value FROM existing").get().value, "preservado");
  } finally { db.close(); }
});

test("migração de capas mantém registros existentes e centraliza o enquadramento", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE social_reels (id INTEGER PRIMARY KEY, cover TEXT NOT NULL); INSERT INTO social_reels VALUES (1, 'capa-legada')");
    migration(db);
    assert.deepEqual(db.prepare("SELECT cover, crop_x, crop_y FROM social_reels").get(), {
      cover: "capa-legada", crop_x: 50, crop_y: 50
    });
    db.exec("UPDATE social_reels SET crop_y=80");
    migration(db);
    assert.equal(db.prepare("SELECT crop_y FROM social_reels").get().crop_y, 80);
    assert.equal(db.prepare("SELECT count(*) AS total FROM social_reels_media").get().total, 0);
  } finally { db.close(); }
});

test("API de Reels valida sessão, edição, publicação, ordenação, arquivo, configuração e persistência", async t => {
  const root = path.join(__dirname, "..");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "marco-reels-"));
  const filename = "fixture-" + process.pid + ".png";
  const cover = "/assets/images/reels/" + filename;
  fs.copyFileSync(path.join(root, "assets/images/reels/demo-1.png"), path.join(root, cover));
  let server;
  let address;
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const done = once(server, "exit");
    server.kill();
    await done;
  }
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.unlinkSync(path.join(root, cover));
  });
  async function start(demo = false) {
    const listener = net.createServer();
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const { port } = listener.address();
    listener.close();
    await once(listener, "close");
    address = "http://127.0.0.1:" + port;
    server = spawn(process.execPath, ["server.js"], { cwd: root, env: {
      ...process.env, REELS_DEMO: String(demo), PORT: String(port), HOST: "127.0.0.1",
      DATABASE_PATH: path.join(dir, "isolado.sqlite"), ADMIN_PASSWORD: "admin-test-reels-123",
      BARBER_PASSWORDS: '{"Marco":"barber-test-reels-123","Rafael":"rafael-test-reels-123","Lucas":"lucas-test-reels-123","Bruno":"bruno-test-reels-123"}', REMINDERS_ENABLED: "false",
      WHATSAPP_MODE: "simulated", WHATSAPP_REAL_SEND_ENABLED: "false"
    }});
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Servidor de teste indisponível")), 10000);
      server.stdout.on("data", chunk => { if (String(chunk).includes(address)) { clearTimeout(timeout); resolve(); } });
      server.once("error", error => { clearTimeout(timeout); reject(error); });
      server.once("exit", code => { clearTimeout(timeout); reject(new Error("Servidor saiu: " + code)); });
    });
  }
  async function call(route, method = "GET", payload, cookie) {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (payload) headers["Content-Type"] = "application/json";
    const response = await fetch(address + route, { method, headers, body: payload && JSON.stringify(payload) });
    return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }
  const base = "/api/admin/reels";
  const publicRoute = "/api/reels";
  await start();
  const admin = (await call("/api/admin/login", "POST", { professional: "Administrador", password: "admin-test-reels-123" })).cookie;
  const barber = (await call("/api/admin/login", "POST", { professional: "Marco", password: "barber-test-reels-123" })).cookie;
  assert.ok(admin && barber);
  assert.equal((await call(base)).status, 401);
  for (const [route, method] of [[base, "GET"], [base, "POST"], [base + "/1", "PATCH"],
    [base + "/1", "DELETE"], [base + "/order", "PUT"], [base + "/settings", "PUT"]]) {
    assert.equal((await call(route, method, undefined, barber)).status, 403);
  }
  assert.deepEqual((await call(publicRoute)).body.reels, []);
  const data = { url: "https://instagram.com/reel/FIXTURE_TEST_ONE/?igsh=example", title: "Demonstração",
    cover, alt: "Arte de teste", position: 1 };
  for (const url of ["javascript:alert(1)", "data:text/plain,test", "https://instagram.com.example/reel/a/",
    "https://account@instagram.com/reel/a/", "https://instagram.com/tv/a/", "https://instagram.com:443/reel/a/",
    "https://instagram.com/other/../reel/a/", "http://instagram.com/reel/a/"]) {
    assert.equal((await call(base, "POST", { ...data, url }, admin)).status, 400, url);
  }
  assert.equal((await call(base, "POST", { ...data, title: "<b>HTML</b>" }, admin)).status, 400);
  assert.equal((await call(base, "POST", { ...data, cover: "/assets/images/reels/../hero-barbearia.jpg" }, admin)).status, 400);
  assert.equal((await call(base, "POST", { ...data, status: "published" }, admin)).status, 400);
  const created = await call(base, "POST", data, admin);
  assert.equal(created.status, 201);
  const { id, url } = created.body;
  assert.equal(url, "https://www.instagram.com/reel/FIXTURE_TEST_ONE/");
  assert.equal((await call(base, "POST", { ...data, url }, admin)).status, 409);
  assert.deepEqual((await call(publicRoute)).body.reels, []);
  const item = base + "/" + id;
  assert.equal((await call(item, "PATCH", { title: "Atualizado", authorized: true, status: "published" }, admin)).body.title, "Atualizado");
  assert.equal((await call(publicRoute)).body.reels.length, 1);
  assert.equal((await call(item, "PATCH", { authorized: false }, admin)).status, 400);
  assert.equal((await call(item, "PATCH", { status: "hidden" }, admin)).body.status, "hidden");
  assert.deepEqual((await call(publicRoute)).body.reels, []);
  const other = (await call(base, "POST", { ...data, url: "https://www.instagram.com/reel/FIXTURE_TEST_TWO/",
    position: 2, status: "published", authorized: true }, admin)).body.id;
  await call(item, "PATCH", { status: "published" }, admin);
  assert.equal((await call(base + "/order", "PUT", { ids: [other, other] }, admin)).status, 409);
  assert.deepEqual((await call(publicRoute)).body.reels.map(row => row.id), [id, other]);
  assert.equal((await call(base + "/order", "PUT", { ids: [other, id] }, admin)).status, 200);
  const settings = { title: "Título editorial", subtitle: "Subtítulo", followers: "Cerca de 25 mil", enabled: false };
  assert.equal((await call(base + "/settings", "PUT", settings, admin)).status, 200);
  assert.deepEqual((await call(publicRoute)).body.reels, []);
  await call(base + "/settings", "PUT", { ...settings, enabled: true }, admin);
  const sharp = require("sharp");
  const image = sharp({ create: { width: 24, height: 32, channels: 3, background: "#c9a35a" } });
  const png = await image.clone().png().toBuffer();
  const jpeg = await image.clone().jpeg().withExif({ IFD0: { Artist: "Sintético" } }).toBuffer();
  const webp = await image.clone().webp().toBuffer();
  const mediaRoute = base + "/media";
  async function upload(bytes, name, mime, cookie = admin) {
    const headers = { "Content-Type": mime, "X-Reels-Filename": name };
    if (cookie) headers.cookie = cookie;
    const response = await fetch(address + mediaRoute, { method: "POST", headers, body: bytes });
    return { status: response.status, body: await response.json() };
  }
  async function imageStatus(url, cookie) {
    return fetch(address + url, { headers: cookie ? { cookie } : {} });
  }
  assert.equal((await upload(png, "capa.png", "image/png", null)).status, 401);
  assert.equal((await upload(png, "capa.png", "image/png", barber)).status, 403);
  assert.equal((await call(mediaRoute, "GET", undefined, barber)).status, 403);
  assert.equal((await upload(Buffer.alloc(5 * 1024 * 1024 + 1), "capa.png", "image/png")).status, 413);
  assert.equal((await upload(png, "../capa.png", "image/png")).status, 415);
  assert.equal((await upload(png, "capa.svg", "image/png")).status, 415);
  assert.equal((await upload(png, "capa.jpg", "image/png")).status, 415);
  assert.equal((await upload(png, "capa.jpg", "image/jpeg")).status, 415);
  assert.equal((await upload(png.subarray(0, 20), "capa.png", "image/png")).status, 415);
  const damaged = Buffer.from(jpeg);
  damaged.fill(0, 4, damaged.length - 2);
  assert.equal((await upload(damaged, "capa.jpg", "image/jpeg")).status, 422);
  const oversizedDimensions = await sharp({ create: { width: 6001, height: 16, channels: 3, background: "red" } }).png().toBuffer();
  assert.equal((await upload(oversizedDimensions, "capa.png", "image/png")).status, 422);
  const pixels = Buffer.concat([Buffer.from([255, 0, 0, 255, 0, 0]), Buffer.from([0, 0, 255, 0, 0, 255])]);
  const animation = await sharp(pixels, { raw: { width: 2, height: 2, pageHeight: 1, channels: 3 } })
    .webp({ loop: 0, delay: [100, 100] }).toBuffer();
  assert.equal((await sharp(animation).metadata()).pages, 2);
  assert.notEqual((await upload(animation, "capa.webp", "image/webp")).status, 201);
  const uploaded = [];
  for (const [bytes, filename, mime] of [[png, "capa.png", "image/png"], [jpeg, "capa.jpg", "image/jpeg"],
    [webp, "capa.webp", "image/webp"]]) {
    const result = await upload(bytes, filename, mime);
    assert.equal(result.status, 201);
    uploaded.push(result.body);
    assert.equal((await imageStatus(result.body.url)).status, 404);
    const served = await imageStatus(result.body.url, admin);
    assert.equal(served.headers.get("content-type"), "image/webp");
    const metadata = await sharp(Buffer.from(await served.arrayBuffer())).metadata();
    assert.equal(metadata.width, 24);
    assert.equal(metadata.height, 32);
    assert.equal(metadata.exif, undefined);
  }
  assert.equal((await call(mediaRoute)).status, 401);
  assert.equal((await call("/api/reels/media/%2e%2e%2fcapa")).status, 404);
  const database = new Database(path.join(dir, "isolado.sqlite"));
  try {
    database.exec("CREATE TRIGGER test_media_failure BEFORE INSERT ON social_reels_media BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
    assert.equal((await upload(png, "capa.png", "image/png")).status, 500);
    assert.equal(database.prepare("SELECT count(*) AS total FROM social_reels_media").get().total, 3);
    database.exec("DROP TRIGGER test_media_failure");
  } finally { database.close(); }
  const [firstCover, secondCover, discard] = uploaded;
  assert.equal((await call(mediaRoute + "/" + discard.id, "DELETE", undefined, admin)).status, 200);
  assert.equal((await imageStatus(discard.url, admin)).status, 404);
  const postData = { url: "https://instagram.com/p/FIXTURE_POST_SYNTHETIC/?igsh=share#fragment", person: "Participante sintético",
    cover: firstCover.url, status: "published", authorized: true, crop_x: 12, crop_y: 83 };
  const post = await call(base, "POST", postData, admin);
  assert.equal(post.status, 201);
  assert.equal(post.body.url, "https://www.instagram.com/p/FIXTURE_POST_SYNTHETIC/");
  assert.equal(post.body.title, postData.person);
  assert.equal(post.body.alt, "Capa da publicação com Participante sintético");
  const postItem = base + "/" + post.body.id;
  assert.equal((await call(base, "POST", { ...postData, url: post.body.url.replace("/p/", "/reel/") }, admin)).status, 409);
  assert.equal((await imageStatus(firstCover.url)).status, 200);
  assert.equal((await call(mediaRoute + "/" + firstCover.id, "DELETE", undefined, admin)).status, 409);
  assert.equal((await call(postItem, "PATCH", { cover: secondCover.url }, admin)).status, 400);
  assert.equal((await imageStatus(firstCover.url)).status, 200);
  assert.equal((await call(postItem, "PATCH", { person: "Nome atualizado", cover: secondCover.url, authorized: true }, admin)).body.title, postData.person);
  assert.equal((await imageStatus(firstCover.url)).status, 404);
  assert.equal((await imageStatus(secondCover.url)).status, 200);
  const reused = await call(base, "POST", { ...postData, url: "https://www.instagram.com/reel/FIXTURE_REUSE_038C/", cover: secondCover.url }, admin);
  assert.equal(reused.status, 201);
  assert.equal((await call(mediaRoute, "GET", undefined, admin)).body.media.find(entry => entry.id === secondCover.id).usage, 2);
  assert.equal((await call(postItem, "PATCH", { crop_x: 101 }, admin)).status, 400);
  assert.equal((await call(postItem, "PATCH", { status: "hidden" }, admin)).body.status, "hidden");
  assert.equal((await call(base + "/" + reused.body.id, "DELETE", undefined, admin)).body.status, "archived");
  assert.equal((await imageStatus(secondCover.url)).status, 404);
  assert.equal((await call(mediaRoute + "/" + secondCover.id, "DELETE", undefined, admin)).status, 409);
  assert.equal((await call(postItem, "PATCH", { status: "published" }, admin)).body.status, "published");
  await stop();
  await start();
  const persisted = (await call(publicRoute)).body;
  assert.equal(persisted.settings.title, settings.title);
  assert.deepEqual(persisted.reels.map(row => row.id), [post.body.id, other, id]);
  assert.equal(persisted.reels[0].crop_x, 12);
  assert.equal(persisted.reels[0].crop_y, 83);
  assert.equal(persisted.reels[0].cover, secondCover.url);
  assert.equal((await imageStatus(secondCover.url)).status, 200);
  const newAdmin = (await call("/api/admin/login", "POST", { professional: "Administrador", password: "admin-test-reels-123" })).cookie;
  assert.equal((await call(item, "DELETE", undefined, newAdmin)).body.status, "archived");
  assert.deepEqual((await call(publicRoute)).body.reels.map(row => row.id), [post.body.id, other]);

  await t.test("conversão do demonstrativo exige direitos novos, preserva o ID e publica o permalink correto", async () => {
    await stop();
    const fixtureDb = new Database(path.join(dir, "isolado.sqlite"));
    let demoId;
    try {
      demoId = Number(fixtureDb.prepare(`INSERT INTO social_reels
        (url,title,person,description,cover,alt,position,status,authorized,demo,updated_by)
        VALUES ('demo:038c1','Título sintético','','Conteúdo demonstrativo.','/assets/images/reels/demo-1.png',
          'Capa sintética',5,'published',1,1,'Fixture')`).run().lastInsertRowid);
    } finally { fixtureDb.close(); }
    await start(true);
    const cookie = (await call("/api/admin/login", "POST", { professional: "Administrador", password: "admin-test-reels-123" })).cookie;
    const demoItem = base + "/" + demoId;
    const patch = (payload) => call(demoItem, "PATCH", payload, cookie);
    const conversion = { url: "https://instagram.com/p/FIXTURE_CONVERSION_038C1/?igsh=demo",
      person: "Personalidade sintética", cover: secondCover.url, authorized: true };
    assert.equal((await patch({ ...conversion, url: "https://instagram.com.example/p/fixture/" })).status, 400);
    assert.equal((await patch({ ...conversion, url: post.body.url.replace("/p/", "/reel/") })).status, 409);
    assert.equal((await patch({ ...conversion, person: " " })).status, 400);
    assert.equal((await patch({ ...conversion, cover: "/assets/images/reels/demo-1.png" })).status, 400);
    assert.equal((await patch({ ...conversion, status: "hidden", authorized: false })).status, 400);
    assert.equal((await patch({ ...conversion, authorized: undefined })).status, 400);
    assert.equal((await call(publicRoute)).body.reels.find(row => row.id === demoId).demo, 1);
    assert.equal((await patch({ crop_x: 32 })).body.demo, 1);
    const converted = await patch(conversion);
    assert.equal(converted.status, 200);
    assert.equal(converted.body.id, demoId);
    assert.equal(converted.body.url, "https://www.instagram.com/p/FIXTURE_CONVERSION_038C1/");
    assert.equal(converted.body.demo, 0);
    assert.equal(converted.body.title, conversion.person);
    assert.equal(converted.body.description, "");
    assert.equal(converted.body.alt, "Capa da publicação com " + conversion.person);
    await stop();
    await start();
    const published = (await call(publicRoute)).body.reels.find(row => row.id === demoId);
    assert.equal(published.url, converted.body.url);
    assert.equal(published.cover, secondCover.url);
    assert.equal(published.crop_x, 32);
  });
});
