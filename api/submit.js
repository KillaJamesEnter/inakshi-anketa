const { waitUntil } = require("@vercel/functions");
const { getAccessToken, createResultsDoc, PHQ_QUESTIONS, GAD_QUESTIONS, PHOBIA_QUESTIONS } = require("../lib/google");

function interpretPhq(score) {
  if (score <= 4) return "Мінімальна депресія";
  if (score <= 9) return "Легка депресія";
  if (score <= 14) return "Помірна депресія";
  if (score <= 19) return "Виражена депресія";
  return "Важка депресія";
}

function interpretGad(score) {
  if (score <= 4) return "Мінімальна тривога";
  if (score <= 9) return "Легка тривога";
  if (score <= 14) return "Помірна тривога";
  return "Важка тривога";
}

function isValidScoreArray(arr, len, max) {
  return Array.isArray(arr) && arr.length === len &&
    arr.every((v) => Number.isInteger(v) && v >= 0 && v <= max);
}

function isValidHealthAnswers(arr) {
  return Array.isArray(arr) && arr.length > 0 &&
    arr.every((item) => item && typeof item.key === "string" && typeof item.question === "string");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function generateAiSummary({ phqScore, phqInterp, gadScore, gadInterp, phobiaAnswers, healthAnswers }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const positiveHealthFlags = healthAnswers
    .filter((item) => item.kind !== "text" && item.answer === "Так")
    .map((item) => item.question);

  const prompt = `Ти асистуєш психологу (КПТ), що готується до першої сесії з клієнтом. На основі даних анкети сформулюй тези двома групами. Кожна теза — одне речення, без води, без привітань і без вступу. Не став діагноз.

Дані:
- PHQ-9 (депресія): ${phqScore}/27, ${phqInterp}
- GAD-7 (тривога): ${gadScore}/21, ${gadInterp}
- Шкала фобій (уникнення 0-8): соціальні — ${phobiaAnswers[0]}, панічні атаки — ${phobiaAnswers[1]}, об'єкти/діяльність — ${phobiaAnswers[2]}
- Позитивні ("Так") відповіді в скринінгу супутніх проблем: ${positiveHealthFlags.length ? positiveHealthFlags.join("; ") : "немає"}

Виведи РІВНО у цьому форматі, без жодного іншого тексту:
ПІДСУМОК:
- (1-2 тези: короткий підсумок загальної клінічної картини клієнта)
УВАГА:
- (3-4 тези: на що звернути увагу на першій зустрічі та які уточнюючі питання поставити клієнту)`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;

    const summary = [];
    const attention = [];
    let bucket = null;
    for (const rawLine of text.split("\n")) {
      const line = rawLine.trim();
      if (/^ПІДСУМОК:?/i.test(line)) { bucket = summary; continue; }
      if (/^УВАГА:?/i.test(line)) { bucket = attention; continue; }
      const bullet = line.replace(/^[-•*]\s*/, "");
      if (bullet && bucket) bucket.push(bullet);
    }
    if (!summary.length && !attention.length) return null;
    return { summary, attention };
  } catch {
    return null;
  }
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID } = process.env;
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    res.status(500).json({ error: "Server is not configured" });
    return;
  }

  const data = req.body || {};
  const clientName = typeof data.clientName === "string" ? data.clientName.trim().slice(0, 200) : "";
  const clientEmail = typeof data.clientEmail === "string" ? data.clientEmail.trim().slice(0, 200) : "";

  if (!clientName || !clientEmail || !data.ethicalAgreed) {
    res.status(400).json({ error: "Missing required fields" });
    return;
  }
  if (!isValidScoreArray(data.phqAnswers, PHQ_QUESTIONS.length, 3)) {
    res.status(400).json({ error: "Invalid PHQ-9 answers" });
    return;
  }
  if (!isValidScoreArray(data.gadAnswers, GAD_QUESTIONS.length, 3)) {
    res.status(400).json({ error: "Invalid GAD-7 answers" });
    return;
  }
  if (!isValidScoreArray(data.phobiaAnswers, PHOBIA_QUESTIONS.length, 8)) {
    res.status(400).json({ error: "Invalid phobia scale answers" });
    return;
  }
  if (!isValidHealthAnswers(data.healthAnswers)) {
    res.status(400).json({ error: "Invalid health questionnaire answers" });
    return;
  }

  const phqScore = data.phqAnswers.reduce((a, b) => a + b, 0);
  const gadScore = data.gadAnswers.reduce((a, b) => a + b, 0);
  const phqInterp = interpretPhq(phqScore);
  const gadInterp = interpretGad(gadScore);
  const suicidalRisk = data.phqAnswers[8] > 0;
  const timestamp = new Date().toLocaleString("uk-UA", { timeZone: "Europe/Kyiv" });

  // Клієнту відповідаємо одразу після валідації — ШІ-підсумок, Google Документ
  // і Telegram-повідомлення можуть тривати кілька секунд, а користувач не має
  // на це чекати на екрані форми. Ця робота триває у фоні через waitUntil.
  res.status(200).json({ status: "success", phqScore, gadScore });

  waitUntil(
    finishSubmission({
      clientName,
      clientEmail,
      timestamp,
      phqAnswers: data.phqAnswers,
      phqScore,
      phqInterp,
      gadAnswers: data.gadAnswers,
      gadScore,
      gadInterp,
      phobiaAnswers: data.phobiaAnswers,
      healthAnswers: data.healthAnswers,
      suicidalRisk,
      TELEGRAM_BOT_TOKEN,
      TELEGRAM_CHAT_ID,
    })
  );
};

async function finishSubmission({
  clientName, clientEmail, timestamp,
  phqAnswers, phqScore, phqInterp,
  gadAnswers, gadScore, gadInterp,
  phobiaAnswers, healthAnswers, suicidalRisk,
  TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
}) {
  const aiSummary = await generateAiSummary({
    phqScore, phqInterp, gadScore, gadInterp, phobiaAnswers, healthAnswers,
  });

  let docUrl = null;
  try {
    const accessToken = await getAccessToken();
    if (accessToken) {
      docUrl = await createResultsDoc(accessToken, {
        title: `Первинне анкетування: ${clientName}`,
        clientName,
        clientEmail,
        timestamp,
        phqAnswers,
        phqScore,
        phqInterp,
        gadAnswers,
        gadScore,
        gadInterp,
        phobiaAnswers,
        healthAnswers,
        aiSummary,
      });
    }
  } catch (err) {
    docUrl = null;
  }

  const message =
    `📋 <b>Первинне анкетування</b>\n\n` +
    `👤 <b>Клієнт:</b> ${escapeHtml(clientName)}\n` +
    `📧 <b>Email:</b> ${escapeHtml(clientEmail)}\n` +
    `🕒 <b>Дата:</b> ${timestamp}\n` +
    (suicidalRisk ? `\n⚠️ <b>Увага:</b> позитивна відповідь на пункт PHQ-9 №9 (думки про смерть/самопошкодження)\n` : "") +
    (docUrl
      ? `\n📄 <a href="${docUrl}">Відкрити персональний Google Документ</a>`
      : `\n⚠️ Не вдалося створити Google Документ з деталями — перевірте налаштування Google OAuth.`);

  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: message,
        parse_mode: "HTML",
      }),
    });
  } catch (err) {
    // Немає кому повідомити про помилку — клієнт вже отримав відповідь.
  }
}
