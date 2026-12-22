import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import analizHandler from "./api/analiz.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

app.use(express.json({ limit: "16kb" }));

app.all("/api/analiz", async (req, res, next) => {
  try {
    await analizHandler(req, res);
  } catch (err) {
    next(err);
  }
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ hata: "Geçersiz JSON isteği." });
  }
  console.error("Beklenmeyen sunucu hatası:", err);
  if (res.headersSent) {
    return next(err);
  }
  return res.status(500).json({ hata: "Sunucu hatası oluştu." });
});

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ hata: "İstenen API uç noktası bulunamadı." });
  }
  return res.sendFile(path.join(__dirname, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`TarihSipai sunucusu http://${HOST}:${PORT} adresinde çalışıyor.`);
});
