const PHQ_QUESTIONS = [
  "Зниження інтересу чи відчуття задоволення від виконання справ",
  "Поганий настрій, пригнічення чи безнадія",
  "Труднощі з засинанням, поверхневий сон або надмірна сонливість",
  "Відчуття втоми або зниження енергії",
  "Поганий апетит або переїдання",
  "Негативне відчуття щодо себе: що ви невдаха або підвели себе чи родину",
  "Труднощі з концентрацією уваги (читання, перегляд TV)",
  "Сповільненість рухів/мовлення або надмірна метушливість",
  "Думки, що краще померти, або про заподіяння собі шкоди",
];

const GAD_QUESTIONS = [
  "Роздратованість, хвилювання або відчуття, що ви «на межі»",
  "Постійне хвилювання, яке ви не в змозі зупинити чи контролювати",
  "Надмірні переживання за різні справи",
  "Важко розслабитись",
  "Ви настільки неспокійні, що важко сидіти на місці",
  "Підвищена дратівливість",
  "Страх, ніби має статись щось жахливе",
];

const PHOBIA_QUESTIONS = [
  "Соціальні ситуації через страх бути засоромленим або висміяним",
  "Ситуації через страх панічних атак або тривожних симптомів",
  "Ситуації через страх окремих об'єктів чи діяльності",
];

const LIKERT_SCALE = { 0: "Ніколи", 1: "Кілька днів", 2: "Більше половини часу", 3: "Майже щодня" };

async function getAccessToken() {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = process.env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) return null;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: GOOGLE_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) return null;
  const json = await res.json();
  return json.access_token || null;
}

// Google Docs indices: будуємо документ, попередньо порахувавши позиції вручну
// (порожня комірка таблиці завжди займає 2 одиниці індексу), щоб уникнути зайвих
// запитів до API. Текст комірок вставляємо окремим кроком після того, як дізнаємось
// їхні реальні startIndex через documents.get.
function createCursor(start = 1) {
  let index = start;
  const requests = [];

  function text(str, style) {
    const startIndex = index;
    requests.push({ insertText: { location: { index }, text: str } });
    index += str.length;
    if (style === "heading") {
      requests.push({
        updateParagraphStyle: {
          range: { startIndex, endIndex: index },
          paragraphStyle: { namedStyleType: "HEADING_2" },
          fields: "namedStyleType",
        },
      });
    } else if (style === "heading3") {
      requests.push({
        updateParagraphStyle: {
          range: { startIndex, endIndex: index },
          paragraphStyle: { namedStyleType: "HEADING_3" },
          fields: "namedStyleType",
        },
      });
    } else if (style === "bold") {
      requests.push({
        updateTextStyle: {
          range: { startIndex, endIndex: index },
          textStyle: { bold: true },
          fields: "bold",
        },
      });
    }
    return { startIndex, endIndex: index };
  }

  function table(rows, cols) {
    requests.push({ insertTable: { rows, columns: cols, location: { index } } });
    // Вставка таблиці автоматично додає порожній абзац перед собою — сама таблиця
    // фактично починається на 1 індекс пізніше за задану location.
    const tableStart = index + 1;
    const cellWidth = 2; // порожня комірка: 1 межа + 1 порожній абзац
    const rowWidth = 1 + cols * cellWidth;
    const tableWidth = 2 + rows * rowWidth;
    index = tableStart + tableWidth;
    return tableStart;
  }

  return { text, table, requests };
}

function addScaleSection(cur, tableInfos, { title, questions, answers, scoreLine, boldScoreLine = true, boldPredicate, answerLabel }) {
  cur.text(`${title}\n`, "heading");
  const rows = questions.map((q, i) => [q, answerLabel(answers[i])]);
  const tableStart = cur.table(rows.length + 1, 2);
  tableInfos.push({ startIndex: tableStart, header: ["Запитання", "Відповідь"], rows, boldPredicate });
  cur.text(`${scoreLine}\n\n`, boldScoreLine ? "bold" : undefined);
}

function addHealthSection(cur, tableInfos, healthAnswers) {
  cur.text("АНКЕТА ЗДОРОВ'Я\n", "heading");
  const rows = healthAnswers
    .filter((item) => item.answer !== null && item.answer !== "")
    .map((item) => [
      item.dependsOn ? `↳ ${item.question}` : item.question,
      item.answer,
    ]);
  if (rows.length === 0) return;
  const tableStart = cur.table(rows.length + 1, 2);
  tableInfos.push({
    startIndex: tableStart,
    header: ["Запитання", "Відповідь"],
    rows,
    boldPredicate: (i) => rows[i][1] === "Так",
  });
  cur.text("\n");
}

async function fillTables(accessToken, documentId, tableInfos) {
  const getRes = await fetch(`https://docs.googleapis.com/v1/documents/${documentId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const doc = await getRes.json();
  const tableElements = doc.body.content.filter((el) => el.table);

  const fills = []; // { index, text, bold }
  for (const info of tableInfos) {
    const el = tableElements.find((t) => t.startIndex === info.startIndex);
    if (!el) continue;
    const cellIndex = (r, c) => el.table.tableRows[r].tableCells[c].content[0].startIndex;

    fills.push({ index: cellIndex(0, 0), text: info.header[0], bold: true });
    fills.push({ index: cellIndex(0, 1), text: info.header[1], bold: true });
    info.rows.forEach(([q, a], i) => {
      fills.push({ index: cellIndex(i + 1, 0), text: q, bold: false });
      fills.push({ index: cellIndex(i + 1, 1), text: a, bold: info.boldPredicate(i) });
    });
  }

  fills.sort((a, b) => b.index - a.index);
  const requests = [];
  for (const f of fills) {
    requests.push({ insertText: { location: { index: f.index }, text: f.text } });
    if (f.bold) {
      requests.push({
        updateTextStyle: {
          range: { startIndex: f.index, endIndex: f.index + f.text.length },
          textStyle: { bold: true },
          fields: "bold",
        },
      });
    }
  }

  await fetch(`https://docs.googleapis.com/v1/documents/${documentId}:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requests }),
  });
}

async function createResultsDoc(accessToken, {
  title, clientName, clientEmail, timestamp,
  phqAnswers, phqScore, phqInterp,
  gadAnswers, gadScore, gadInterp,
  phobiaAnswers,
  healthAnswers,
  aiSummary,
}) {
  const createRes = await fetch("https://docs.googleapis.com/v1/documents", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  if (!createRes.ok) throw new Error("Failed to create Google Doc");
  const doc = await createRes.json();

  const cur = createCursor(1);
  const tableInfos = [];

  cur.text(`${title}\n`, "heading");
  cur.text(`Електронна пошта клієнта: ${clientEmail}\n`);
  cur.text(`Дата та час заповнення анкети та надання етичної згоди: ${timestamp}\n\n`);

  addScaleSection(cur, tableInfos, {
    title: "ОПИТУВАЛЬНИК PHQ-9 (ДЕПРЕСІЯ)",
    questions: PHQ_QUESTIONS,
    answers: phqAnswers,
    answerLabel: (v) => LIKERT_SCALE[v] ?? String(v),
    boldPredicate: (i) => phqAnswers[i] >= 2,
    scoreLine: `Загальний бал: ${phqScore}/27 — ${phqInterp} (0–4 Мінімальна · 5–9 Легка · 10–14 Помірна · 15–19 Виражена · 20–27 Важка)`,
  });

  addScaleSection(cur, tableInfos, {
    title: "ОПИТУВАЛЬНИК GAD-7 (ТРИВОЖНІСТЬ)",
    questions: GAD_QUESTIONS,
    answers: gadAnswers,
    answerLabel: (v) => LIKERT_SCALE[v] ?? String(v),
    boldPredicate: (i) => gadAnswers[i] >= 2,
    scoreLine: `Загальний бал: ${gadScore}/21 — ${gadInterp} (0–4 Мінімальна · 5–9 Легка · 10–14 Помірна · 15–21 Важка)`,
  });

  addScaleSection(cur, tableInfos, {
    title: "ШКАЛА ФОБІЙ",
    questions: PHOBIA_QUESTIONS,
    answers: phobiaAnswers,
    answerLabel: (v) => `${v}/8`,
    boldPredicate: (i) => phobiaAnswers[i] >= 6,
    scoreLine: `Оцінки від 0 (не уникатиму) до 8 (завжди уникатиму)`,
    boldScoreLine: false,
  });

  addHealthSection(cur, tableInfos, healthAnswers);

  function addBulletList(items) {
    const { startIndex, endIndex } = cur.text(`${items.join("\n")}\n`);
    cur.requests.push({
      createParagraphBullets: {
        range: { startIndex, endIndex },
        bulletPreset: "BULLET_DISC_CIRCLE_SQUARE",
      },
    });
  }

  if (aiSummary && (aiSummary.summary?.length || aiSummary.attention?.length)) {
    if (aiSummary.summary?.length) {
      cur.text("Підсумок\n", "heading3");
      addBulletList(aiSummary.summary);
    }
    if (aiSummary.attention?.length) {
      cur.text("На що звернути увагу / уточнити\n", "heading3");
      addBulletList(aiSummary.attention);
    }
  }

  await fetch(`https://docs.googleapis.com/v1/documents/${doc.documentId}:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requests: cur.requests }),
  });

  await fillTables(accessToken, doc.documentId, tableInfos);

  return `https://docs.google.com/document/d/${doc.documentId}/edit`;
}

module.exports = { getAccessToken, createResultsDoc, PHQ_QUESTIONS, GAD_QUESTIONS, PHOBIA_QUESTIONS };
