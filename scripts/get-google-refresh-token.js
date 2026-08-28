// Одноразовий локальний скрипт для отримання Google refresh_token.
// Використання:
//   GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... node scripts/get-google-refresh-token.js
// Відкриє браузер для авторизації, після підтвердження виведе refresh_token у консоль.

const http = require("http");

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const PORT = 53682;
const REDIRECT_URI = `http://127.0.0.1:${PORT}`;
const SCOPE = "https://www.googleapis.com/auth/documents";

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error("Задайте GOOGLE_CLIENT_ID та GOOGLE_CLIENT_SECRET у змінних середовища перед запуском.");
  process.exit(1);
}

const authUrl =
  `https://accounts.google.com/o/oauth2/v2/auth?` +
  new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
  });

console.log("\nВідкрийте це посилання в браузері та надайте дозвіл:\n");
console.log(authUrl + "\n");

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, REDIRECT_URI);
  const code = url.searchParams.get("code");
  if (!code) {
    res.end("Код авторизації не знайдено. Можете закрити цю вкладку.");
    return;
  }

  res.end("Готово! Можете закрити цю вкладку та повернутись у термінал.");
  server.close();

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
      redirect_uri: REDIRECT_URI,
    }),
  });
  const json = await tokenRes.json();

  if (json.refresh_token) {
    console.log("\nGOOGLE_REFRESH_TOKEN =", json.refresh_token);
    console.log("\nДодайте це значення разом з GOOGLE_CLIENT_ID і GOOGLE_CLIENT_SECRET у .env та у Vercel Environment Variables.\n");
  } else {
    console.error("\nНе вдалося отримати refresh_token:", json);
  }
  process.exit(0);
});

server.listen(PORT);
