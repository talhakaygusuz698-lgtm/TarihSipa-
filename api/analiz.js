// Sunucu tarafı analiz uç noktası: /api/analiz
// GEMINI_API_KEY (öncelikli) veya ANTHROPIC_API_KEY yalnızca sunucuda tutulur.

import { GoogleGenAI } from "@google/genai";

const SYSTEM_PROMPT = `Sen "TarihSipai" adlı bir tarihsel bilgi doğrulama motorusun.
Kullanıcı sana bir tarihi iddia, bilgi veya soru verir. Akademik tarih yazımına dayanarak değerlendir.
Emin olmadığın noktalarda bunu açıkça belirt, uydurma kaynak veya tarih verme.
Yanıtını Türkçe ver.

SADECE aşağıdaki biçimde geçerli bir JSON nesnesi döndür. Başka hiçbir metin, açıklama veya markdown ekleme:
{
  "durum": "dogru" | "yanlis" | "kismen" | "belirsiz",
  "skor": 0-100 arası tam sayı (iddianın tarihsel doğruluk oranı),
  "skor_aciklama": "skorun kısa gerekçesi (en fazla 8 kelime)",
  "algi": "İnsanlar bu konuyu neden böyle biliyor veya zannediyor? (2-3 cümle)",
  "gercek": "Tarihsel gerçek ve inceleme (3-5 cümle)"
}

Girdi tarihle ilgili değilse durum "belirsiz", skor 0 olsun ve "gercek" alanında kullanıcıdan tarihi bir iddia girmesini iste.`;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    durum: { type: "string", enum: ["dogru", "yanlis", "kismen", "belirsiz"] },
    skor: { type: "integer", description: "0-100 arası tarihsel doğruluk oranı" },
    skor_aciklama: { type: "string", description: "Skorun kısa gerekçesi (en fazla 8 kelime)" },
    algi: { type: "string", description: "İnsanlar bu konuyu neden böyle biliyor veya zannediyor? (2-3 cümle)" },
    gercek: { type: "string", description: "Tarihsel gerçek ve inceleme (3-5 cümle)" },
  },
  required: ["durum", "skor", "skor_aciklama", "algi", "gercek"],
};

let cachedGeminiKey = "";
let cachedGeminiClient = null;

function getGeminiClient(apiKey) {
  if (!cachedGeminiClient || cachedGeminiKey !== apiKey) {
    cachedGeminiKey = apiKey;
    cachedGeminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return cachedGeminiClient;
}

function parseJsonResult(ham) {
  const temiz = String(ham || "").replace(/```json|```/g, "").trim();
  const sonuc = JSON.parse(temiz);
  return sonuc;
}

async function analizEtGemini(apiKey, metin) {
  const ai = getGeminiClient(apiKey);
  const interaction = await ai.interactions.create({
    model: "gemini-helium",
    system_instruction: SYSTEM_PROMPT,
    input: `İncelenecek iddia/soru:\n"""\n${metin}\n"""`,
    store: false,
    generation_config: {
      thinking_level: "low",
    },
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: RESPONSE_SCHEMA,
    },
  });

  const ham = interaction.output_text?.trim();
  if (!ham) {
    throw new Error("EMPTY_MODEL_RESPONSE");
  }
  return parseJsonResult(ham);
}

async function analizEtAnthropic(apiKey, metin) {
  const yanit = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-sonnet-5-5",
      max_tokens: 1000,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `İncelenecek iddia/soru:\n"""\n${metin}\n"""`,
        },
      ],
    }),
  });

  if (!yanit.ok) {
    const detay = await yanit.text();
    console.error("Anthropic API hatası:", yanit.status, detay);
    const err = new Error("UPSTREAM_ANTHROPIC_ERROR");
    err.status = yanit.status;
    throw err;
  }

  const veri = await yanit.json();
  const ham = (veri.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");

  return parseJsonResult(ham);
}

function hataYanitiGonder(res, provider, err) {
  const status = Number(err?.status) || 0;
  const message = String(err?.message || "");

  if (provider === "gemini") {
    if (
      status === 401 ||
      status === 403 ||
      message.includes("API_KEY_INVALID") ||
      message.includes("PERMISSION_DENIED")
    ) {
      return res.status(401).json({
        hata: "Gemini API anahtarı geçersiz veya yetkisiz. Lütfen Settings > Secrets bölümünden GEMINI_API_KEY anahtarınızı kontrol edin.",
      });
    }
    if (status === 429 || message.includes("RESOURCE_EXHAUSTED")) {
      return res.status(429).json({
        hata: "Gemini API istek limitine ulaşıldı. Lütfen biraz sonra tekrar deneyin.",
      });
    }
  }

  if (provider === "anthropic") {
    if (status === 401) {
      return res.status(401).json({
        hata: "Anthropic API anahtarı geçersiz. Lütfen Settings > Secrets bölümünden ANTHROPIC_API_KEY anahtarınızı kontrol edin.",
      });
    }
    if (status === 429) {
      return res.status(429).json({
        hata: "Anthropic API istek limitine ulaşıldı. Lütfen biraz sonra tekrar deneyin.",
      });
    }
  }

  if (err instanceof SyntaxError || message === "EMPTY_MODEL_RESPONSE") {
    return res.status(502).json({
      hata: "Analiz modeli geçerli bir yanıt üretemedi. Lütfen tekrar deneyin.",
    });
  }

  console.error("Sunucu hatası:", err);
  return res.status(502).json({ hata: "Analiz servisi şu an yanıt vermiyor." });
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ hata: "Yalnızca POST isteği kabul edilir." });
  }

  const metin = req.body && req.body.metin;
  if (typeof metin !== "string" || !metin.trim()) {
    return res.status(400).json({ hata: "Lütfen bir iddia veya soru girin." });
  }
  if (metin.length > 600) {
    return res.status(400).json({ hata: "Metin en fazla 600 karakter olabilir." });
  }

  const temizMetin = metin.trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const anthropicKey = (process.env.ANTHROPIC_API_KEY || "").trim();

  if (geminiKey) {
    try {
      const sonuc = await analizEtGemini(geminiKey, temizMetin);
      return res.status(200).json(sonuc);
    } catch (err) {
      return hataYanitiGonder(res, "gemini", err);
    }
  }

  if (!anthropicKey) {
    return res.status(500).json({
      hata: "Sunucuda API anahtarı tanımlı değil. Lütfen Settings > Secrets bölümünden GEMINI_API_KEY veya ANTHROPIC_API_KEY ekleyin.",
    });
  }

  if (!anthropicKey.startsWith("sk-ant-")) {
    return res.status(401).json({
      hata: "ANTHROPIC_API_KEY değeri geçerli bir Anthropic anahtarı değil (sk-ant- ile başlamalı). Gemini anahtarı kullanacaksanız Settings > Secrets bölümünde GEMINI_API_KEY adıyla ekleyin.",
    });
  }

  try {
    const sonuc = await analizEtAnthropic(anthropicKey, temizMetin);
    return res.status(200).json(sonuc);
  } catch (err) {
    return hataYanitiGonder(res, "anthropic", err);
  }
}
