const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const handleApi = require("./server/api");
const reminders = require("./server/reminders");

const root = path.resolve(__dirname);
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || "127.0.0.1";
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};
const publicDirectories = new Set(["pages", "styles", "scripts", "assets"]);

function sendText(response, status, message, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    ...headers
  });
  response.end(message);
}

const server = http.createServer(async (request, response) => {
  let url;
  try {
    url = new URL(request.url, "http://localhost");
    url.pathname = decodeURIComponent(url.pathname);
  } catch {
    sendText(response, 400, "Endereço inválido");
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    await handleApi(request, response, url);
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    sendText(response, 405, "Método não permitido", { Allow: "GET, HEAD" });
    return;
  }

  const pageAliases = {
    "/index.html": "/pages/index.html",
    "/admin.html": "/pages/admin.html",
    "/admin-dashboard.html": "/pages/admin-dashboard.html",
    "/cancelar": "/pages/cancelamento.html"
  };
  const requestedPath = pageAliases[url.pathname] ||
    (url.pathname === "/" ? "/pages/index.html" : url.pathname);
  const filePath = path.resolve(root, `.${requestedPath}`);
  const relativePath = path.relative(root, filePath);
  const [directory] = relativePath.split(path.sep);
  const extension = path.extname(filePath).toLowerCase();

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath) ||
      !publicDirectories.has(directory) || !mimeTypes[extension]) {
    sendText(response, 404, "Arquivo não encontrado");
    return;
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") {
        console.error(`Erro ao ler ${filePath}:`, error);
        sendText(response, 500, "Erro interno do servidor");
        return;
      }

      sendText(response, 404, "Arquivo não encontrado");
      return;
    }

    response.writeHead(200, {
      "Content-Type": mimeTypes[extension],
      "Content-Length": content.length,
      ...(["pages/index.html", "pages/admin-dashboard.html"].includes(relativePath.split(path.sep).join("/")) && {
        "Content-Security-Policy": "frame-src https://www.instagram.com; object-src 'none'"
      }),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    });
    response.end(request.method === "HEAD" ? undefined : content);
  });
});

server.listen(port, host, () => {
  console.log(`Marco Barbearia disponível em http://${host}:${port}`);
  reminders.start();
});

function shutdown() {
  reminders.stop();
  server.close(() => process.exit(0));
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
