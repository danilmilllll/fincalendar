// =====================================================================
// Финкалендарь — категории трат (docs/tech/contracts.md, раздел 4).
// Чистые функции без DOM: работают в браузере, Android WebView и Node 18.
//
//   CATEGORIES            15 категорий трат { id, name, color, hint }
//   INCOME_CATEGORY       «Поступления» — категория для всех входящих сумм (кроме возвратов покупок)
//   categoryByMcc(mcc)    MCC (ISO 18245) → id категории; null — если код не число 0…9999
//   categoryByText(text)  описание операции → { id, confidence } — для выписок без MCC
//   categorize(op, rules) → id; правила клиента { match, category } важнее автоматики
//   explainCategory(op, rules) → { id, source, confidence } — откуда взялась категория (для подсказки «почему»)
//
// Порядок автоматики: правило клиента → тип операции (поступление, наличные, комиссия, перевод)
// → MCC → категория банка → описание → «Прочее». Клиент ничего не размечает, только поправляет.
// =====================================================================

/** Категории трат. Цвета — для тёмного синего фона (docs/03-design-system.md), подписи — короткие. */
export const CATEGORIES = Object.freeze([
  Object.freeze({ id: 'groceries', name: 'Продукты', color: '#8EF0C4', hint: 'супермаркеты, магазины у дома, пекарни' }),
  Object.freeze({ id: 'cafe', name: 'Кафе и рестораны', color: '#FFC37A', hint: 'кафе, кофейни, столовые, доставка еды' }),
  Object.freeze({ id: 'transport', name: 'Транспорт', color: '#7FE3FF', hint: 'метро, автобус, такси, поезда, авиабилеты, каршеринг' }),
  Object.freeze({ id: 'auto', name: 'Авто и АЗС', color: '#4CC3FF', hint: 'топливо, парковка, мойка, автосервис' }),
  Object.freeze({ id: 'health', name: 'Здоровье и красота', color: '#FF9AA8', hint: 'аптеки, клиники, фитнес, салоны красоты' }),
  Object.freeze({ id: 'utilities', name: 'ЖКУ и связь', color: '#B9A6FF', hint: 'квартплата, аренда жилья, связь, интернет' }),
  Object.freeze({ id: 'subscriptions', name: 'Подписки', color: '#D3A4FF', hint: 'онлайн-кинотеатры, музыка, облако, приложения' }),
  Object.freeze({ id: 'entertainment', name: 'Развлечения и отдых', color: '#FF8AD8', hint: 'кино, театры, музеи, отели, туры' }),
  Object.freeze({ id: 'clothes', name: 'Одежда и обувь', color: '#FFE08A', hint: 'одежда, обувь, аксессуары, украшения' }),
  Object.freeze({ id: 'home', name: 'Дом и ремонт', color: '#B5EA7A', hint: 'мебель, техника, стройматериалы, товары для дома' }),
  Object.freeze({ id: 'education', name: 'Образование', color: '#6FE0D2', hint: 'обучение, курсы, книги, канцтовары' }),
  Object.freeze({ id: 'finance', name: 'Кредиты и комиссии', color: '#FFA77A', hint: 'платежи по кредитам и кредитным картам, комиссии банков' }),
  Object.freeze({ id: 'transfers', name: 'Переводы', color: '#A9BCFF', hint: 'переводы людям и между своими счетами' }),
  Object.freeze({ id: 'cash', name: 'Наличные', color: '#DCE6FA', hint: 'снятие наличных' }),
  Object.freeze({ id: 'other', name: 'Прочее', color: '#8FA0CC', hint: 'маркетплейсы, подарки, налоги и всё остальное' }),
]);

/** Категория входящих сумм: зарплата, подработка, переводы от людей, кешбэк, проценты. Возврат покупки — категория покупки. */
export const INCOME_CATEGORY = Object.freeze({ id: 'income', name: 'Поступления', color: '#5BE3A0', hint: 'зарплата, подработка, переводы вам, кешбэк' });

/** Все категории, включая «Поступления», — для подписей и легенд. */
export const ALL_CATEGORIES = Object.freeze([...CATEGORIES, INCOME_CATEGORY]);

const BY_ID = new Map(ALL_CATEGORIES.map((c) => [c.id, c]));

/** id → { id, name, color, hint }; неизвестный id → «Прочее». */
export function categoryById(id) {
  return BY_ID.get(id) || BY_ID.get('other');
}

/** true — если id есть среди категорий (включая «Поступления»). */
export function isCategoryId(id) {
  return typeof id === 'string' && BY_ID.has(id);
}

/** true — категория трат (не «Поступления»). */
export function isSpendingCategory(id) {
  return isCategoryId(id) && id !== INCOME_CATEGORY.id;
}

// ---------------------------------------------------------------------
// MCC → категория (ISO 18245: диапазоны групп и отдельные коды)
// ---------------------------------------------------------------------

/** Отдельные коды — важнее диапазонов. */
const MCC_EXACT = new Map([
  // сельхоз- и строительные услуги
  [742, 'other'], [763, 'home'], [780, 'home'],
  // транспорт: исключения из группы 4000–4799
  [4119, 'health'], [4214, 'other'], [4215, 'other'], [4225, 'other'], [4411, 'entertainment'], [4457, 'entertainment'],
  [4468, 'entertainment'], [4722, 'entertainment'], [4723, 'entertainment'], [4784, 'auto'],
  // связь и коммунальные услуги
  [4812, 'home'], [4829, 'transfers'], [4899, 'subscriptions'],
  // оптовая торговля и товары длительного пользования
  [5013, 'auto'], [5047, 'health'], [5094, 'clothes'], [5111, 'education'], [5122, 'health'], [5131, 'clothes'],
  [5137, 'clothes'], [5139, 'clothes'], [5172, 'auto'], [5192, 'education'], [5193, 'other'],
  // универсальные магазины
  [5300, 'groceries'], [5309, 'other'], [5310, 'other'], [5311, 'other'], [5331, 'other'], [5399, 'other'],
  // разные магазины 5700–5799
  [5733, 'entertainment'], [5735, 'entertainment'],
  // кафе и цифровые товары
  [5811, 'cafe'], [5812, 'cafe'], [5813, 'cafe'], [5814, 'cafe'],
  [5815, 'subscriptions'], [5816, 'entertainment'], [5817, 'subscriptions'], [5818, 'subscriptions'],
  // розница 5900–5999
  [5912, 'health'], [5921, 'groceries'], [5931, 'other'], [5932, 'other'], [5933, 'other'], [5935, 'other'], [5937, 'other'],
  [5940, 'health'], [5941, 'health'], [5942, 'education'], [5943, 'education'], [5944, 'clothes'], [5945, 'entertainment'],
  [5946, 'home'], [5947, 'other'], [5948, 'clothes'], [5949, 'home'], [5950, 'home'], [5960, 'other'], [5968, 'subscriptions'],
  [5970, 'entertainment'], [5971, 'entertainment'], [5972, 'entertainment'], [5973, 'other'], [5975, 'health'], [5976, 'health'],
  [5977, 'health'], [5978, 'home'], [5983, 'utilities'], [5992, 'other'], [5993, 'other'], [5994, 'other'], [5995, 'other'],
  [5996, 'home'], [5997, 'home'], [5998, 'entertainment'], [5999, 'other'],
  // финансовые операции
  [6010, 'cash'], [6011, 'cash'], [6012, 'finance'], [6050, 'transfers'], [6051, 'transfers'], [6211, 'transfers'],
  [6300, 'other'], [6513, 'utilities'],
  [6529, 'transfers'], [6530, 'transfers'], [6531, 'transfers'], [6532, 'transfers'], [6533, 'transfers'], [6534, 'transfers'],
  [6535, 'transfers'], [6536, 'transfers'], [6537, 'transfers'], [6538, 'transfers'], [6540, 'transfers'],
  // гостиницы, отдых, бытовые услуги
  [7011, 'entertainment'], [7012, 'entertainment'], [7032, 'entertainment'], [7033, 'entertainment'],
  [7210, 'home'], [7211, 'home'], [7216, 'home'], [7217, 'home'], [7230, 'health'], [7251, 'clothes'], [7296, 'clothes'],
  [7297, 'health'], [7298, 'health'],
  // бизнес-услуги
  [7321, 'finance'], [7322, 'finance'], [7342, 'home'], [7349, 'home'], [7372, 'subscriptions'], [7375, 'subscriptions'],
  // авто: аренда, парковка, ремонт
  [7512, 'transport'], [7519, 'entertainment'],
  // ремонт
  [7631, 'other'],
  // спорт и фитнес — «Здоровье и красота»
  [7941, 'health'], [7997, 'health'],
  // образование и детские учреждения
  [8351, 'education'],
  // автомобильные ассоциации
  [8675, 'auto'],
]);

/** Диапазоны групп ISO 18245 [с, по, категория]; проверяются после MCC_EXACT, первый подходящий. */
const MCC_RANGES = Object.freeze([
  [1, 1499, 'other'],          // сельскохозяйственные услуги
  [1500, 2999, 'home'],        // строительные и ремонтные подрядчики
  [3000, 3299, 'transport'],   // авиакомпании
  [3300, 3499, 'transport'],   // прокат автомобилей
  [3500, 3999, 'entertainment'], // гостиницы и курорты
  [4000, 4799, 'transport'],   // транспортные услуги
  [4800, 4999, 'utilities'],   // связь и коммунальные услуги
  [5000, 5199, 'home'],        // оптовая торговля
  [5200, 5299, 'home'],        // товары для дома, стройматериалы, сад
  [5300, 5399, 'other'],       // универсальные магазины
  [5400, 5499, 'groceries'],   // продовольственные магазины
  [5500, 5599, 'auto'],        // автодилеры, АЗС, автотовары
  [5600, 5699, 'clothes'],     // одежда и обувь
  [5700, 5799, 'home'],        // мебель, техника, электроника
  [5800, 5899, 'cafe'],        // общепит
  [5900, 5999, 'other'],       // прочая розница
  [6000, 6999, 'finance'],     // финансовые учреждения
  [7000, 7299, 'other'],       // гостиницы и бытовые услуги (исключения — выше)
  [7300, 7499, 'other'],       // бизнес-услуги
  [7500, 7599, 'auto'],        // автоуслуги и парковки
  [7600, 7799, 'home'],        // ремонт
  [7800, 7999, 'entertainment'], // развлечения и отдых
  [8000, 8099, 'health'],      // медицина
  [8100, 8199, 'other'],       // юридические услуги
  [8200, 8299, 'education'],   // образование
  [8300, 8999, 'other'],       // организации и профессиональные услуги
  [9000, 9999, 'other'],       // государственные услуги, налоги, штрафы
]);

/** MCC → id категории. Недопустимый код (не целое 0…9999) → null; известный, но редкий → по диапазону или «Прочее». */
export function categoryByMcc(mcc) {
  const n = typeof mcc === 'string' && /^\s*\d{1,4}\s*$/.test(mcc) ? Number(mcc) : mcc;
  if (!Number.isInteger(n) || n < 0 || n > 9999) return null;
  if (MCC_EXACT.has(n)) return MCC_EXACT.get(n);
  for (const [from, to, id] of MCC_RANGES) if (n >= from && n <= to) return id;
  return 'other';
}

// ---------------------------------------------------------------------
// Описание операции → категория (для выписок других банков без MCC)
// ---------------------------------------------------------------------

/** Нормализация для сопоставления: строчные, ё → е, кавычки и тире унифицированы, пробелы схлопнуты. */
export function foldForMatch(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»„“”"']/g, '"')
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000\t\r\n]+/g, ' ')
    .replace(/[‐-―−]/g, '-')
    .replace(/ {2,}/g, ' ')
    .trim();
}

// Правила проверяются по порядку: более узкие — раньше (онлайн-кинотеатр — подписка, а не кино).
// Граница слова для кириллицы — «(?:^|[^а-яёa-z0-9])» вместо lookbehind: модуль работает и на старых движках.
// Слова — основы русских названий; бренды банков и магазинов не используются.
const TEXT_RULES = Object.freeze([
  ['cash', /сняти\S* налич|выдач\S* налич|налич\S* в банкомат|банкомат|\batm\b|cash ?withdrawal/, 0.95],
  ['finance', /погашени|кредитн\S* карт|по кредит|кредит\S* договор|задолженност|ипотек|рассрочк|микрозайм|займ|заём|комисси|плата за (обслуживание|уведомлени|смс|sms|пакет|выпуск|перевыпуск)|обслуживани\S* (карт|счет)|смс-информ|sms-информ/, 0.85],
  ['transfers', /между своими|собственн\S* счет|на свой счет|перевод|p2p|card2card|с карты на карту|по номеру телефона|(?:^|[^а-яёa-z0-9])сбп(?![а-яёa-z0-9])/, 0.8],
  ['subscriptions', /подписк|онлайн-кинотеатр|онлайн кинотеатр|кинотеатр онлайн|стриминг|музыкальн\S* сервис|облачн\S* хранилищ|облако(?![а-яёa-z0-9])|облако\+|\bpremium\b|премиум|ежемесячн\S* доступ|app ?store|приложени\S* для/, 0.85],
  ['utilities', /(?:^|[^а-яёa-z0-9])жку(?![а-яёa-z0-9])|(?:^|[^а-яёa-z0-9])жкх(?![а-яёa-z0-9])|коммунальн|квартплат|управляющ\S* компан|(?:^|[^а-яёa-z0-9])ук(?![а-яёa-z0-9])|еирц|(?:^|[^а-яёa-z0-9])тсж(?![а-яёa-z0-9])|(?:^|[^а-яёa-z0-9])жск(?![а-яёa-z0-9])|электроэнерг|энергосбыт|электричеств|водоканал|водоснабж|теплоснаб|теплосет|газоснабж|капремонт|капитальн\S* ремонт|домофон|вывоз мусора|аренд\S* (квартир|жиль)|оператор связи|услуг\S* связи|сотов\S* связ|мобильн\S* связ|домашн\S* интернет|интернет-провайдер|провайдер|телеком|абонентск\S* плат/, 0.85],
  ['groceries', /продукт|супермаркет|гипермаркет|универсам|гастроном|минимаркет|магазин у дома|у дома"|бакале|овощ|фрукт|мясн|молочн|пекарн|булочн|хлеб|рыбн\S* магазин|продмаг|фермерск|grocery|supermarket/, 0.85],
  ['cafe', /кафе|ресторан|кофе|кофейн|coffee|\bcafe\b|столов|бургер|пицц|суши|(?:^|[^а-яёa-z0-9])роллы(?![а-яёa-z0-9])|(?:^|[^а-яёa-z0-9])бар(?![а-яёa-z0-9])|(?:^|[^а-яёa-z0-9])паб(?![а-яёa-z0-9])|пельмен|шаурм|фастфуд|фаст-фуд|фуд-корт|закусочн|доставк\S* еды|кулинари|чайхан|блинн|пирогов|буфет/, 0.85],
  ['auto', /(?:^|[^а-яёa-z0-9])азс(?![а-яёa-z0-9])|автозаправ|заправк|бензин|топлив|дизел|автомойк|шиномонтаж|автосервис|(?:^|[^а-яёa-z0-9])сто(?![а-яёa-z0-9])|автозапчаст|запчаст|парковк|паркинг|платн\S* дорог|(?:^|[^а-яёa-z0-9])осаго(?![а-яёa-z0-9])|(?:^|[^а-яёa-z0-9])каско(?![а-яёa-z0-9])|техосмотр|гибдд/, 0.85],
  ['transport', /метро|транспорт|проезд|проездн|автобус|трамва|троллейбус|электричк|пригородн|поезд|(?:^|[^а-яёa-z0-9])ржд(?![а-яёa-z0-9])|ж\/д|железнодорожн|авиабилет|авиакомпан|аэропорт|airline|такси|\btaxi\b|каршеринг|кикшеринг|самокат|аренд\S* авто/, 0.85],
  ['health', /аптек|клиник|медицин|медцентр|мед\. ?центр|поликлиник|больниц|стоматолог|зубн|анализ|лаборатор|оптик|врач|доктор|фитнес|спортзал|тренажерн|бассейн|йога|массаж|салон красоты|парикмахер|барбершоп|маникюр|косметик|парфюм/, 0.85],
  ['education', /обучени|образовани|школ|(?:^|[^а-яёa-z0-9])курс|университет|(?:^|[^а-яёa-z0-9])вуз(?![а-яёa-z0-9])|институт|колледж|академи|книг|книжн|учебн|канцтовар|канцеляр|репетитор|(?:^|[^а-яёa-z0-9])урок|детск\S* сад|кружок|секци/, 0.85],
  ['entertainment', /кинотеатр|(?:^|[^а-яёa-z0-9])кино(?![а-яёa-z0-9])|театр|концерт|музей|выставк|билет на|афиша|боулинг|квест|аттракцион|парк развлечен|зоопарк|игров|(?:^|[^а-яёa-z0-9])игры(?![а-яёa-z0-9])|\bgames?\b|отел|гостиниц|hotel|hostel|хостел|турагент|туроператор|путешеств|экскурси|караоке/, 0.8],
  ['clothes', /одежд|обув|аксессуар|ювелир|бижутер|джинс|бутик|ателье|fashion|\bshoes\b/, 0.85],
  ['home', /для дома|товары для дом|ремонт|строймаг|строймарк|строительн\S* магазин|стройматериал|хозтовар|хозяйствен|мебел|электроник|бытов\S* техник|сантехник|посуд|текстил|интерьер|садов|инструмент/, 0.75],
  ['other', /маркетплейс|marketplace|интернет-магазин|онлайн-магазин|пункт выдачи|налог|штраф|госпошлин|почт|цвет[ыо]/, 0.6],
]);

/** Описание → { id, confidence } без правил из skip (Set id). Ничего не подошло → { id: 'other', confidence: 0 }. */
function textCategory(text, skip) {
  const t = foldForMatch(text);
  if (!t) return { id: 'other', confidence: 0 };
  for (const [id, re, confidence] of TEXT_RULES) if (!(skip && skip.has(id)) && re.test(t)) return { id, confidence };
  return { id: 'other', confidence: 0 };
}

/** Описание операции → { id, confidence }. Ничего не подошло → { id: 'other', confidence: 0 }. */
export function categoryByText(text) {
  return textCategory(text, null);
}

// Покупка и платёж — не перевод: «Оплата по QR СБП «Кофейня Ветка»», «Перевод в ТСЖ «Наш дом»» получают категорию
// по названию (кафе, ЖКУ), а слова «перевод» и «СБП» в их описании категорию «Переводы» не дают
const NOT_TRANSFER_TEXT = new Set(['transfers']);

// Категории из данных банка (data/mock-bank-api.json) → категории трат. «everyday» — смешанная, решает MCC.
const BANK_CATEGORY = Object.freeze({
  salary: 'income', groceries: 'groceries', telecom: 'utilities', utilities: 'utilities', rent: 'utilities',
  subscriptions: 'subscriptions', sport: 'health', education: 'education', travel: 'entertainment', everyday: null,
});

// ---------------------------------------------------------------------
// Правила клиента и итоговая категория
// ---------------------------------------------------------------------

function ruleMatches(rule, op) {
  const m = rule && rule.match;
  if (m == null || !isCategoryId(rule.category)) return false;
  const cp = foldForMatch(op.counterparty);
  if (typeof m === 'string') {
    const f = foldForMatch(m);
    if (!f || !cp) return false;
    return cp === f || (f.length >= 5 && cp.includes(f));
  }
  if (typeof m !== 'object') return false;
  let checked = 0;
  if (m.id != null) { checked++; if (m.id !== op.id) return false; }
  if (m.counterparty != null) { checked++; if (foldForMatch(m.counterparty) !== cp) return false; }
  if (m.mcc != null) { checked++; if (Number(m.mcc) !== Number(op.mcc)) return false; }
  if (m.text != null) {
    checked++;
    const f = foldForMatch(m.text);
    if (!f || !foldForMatch(`${op.counterparty || ''} ${op.note || ''}`).includes(f)) return false;
  }
  if (m.direction != null) { checked++; if ((m.direction === 'in') !== (op.amount > 0)) return false; }
  return checked > 0;
}

/**
 * Откуда категория: { id, source, confidence }.
 * source: 'rule' — правило клиента; 'type' — тип операции; 'mcc'; 'bank' — категория банка; 'text' — по описанию;
 * 'default' — ничего не подошло. Правила: последнее подходящее — главное (свежая правка клиента).
 */
export function explainCategory(op, rules) {
  const o = op || {};
  const list = Array.isArray(rules) ? rules : [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (ruleMatches(list[i], o)) return { id: list[i].category, source: 'rule', confidence: 1 };
  }
  const amount = Number(o.amount) || 0;
  const text = `${o.counterparty || ''} ${o.note || ''}`;
  const mccId = categoryByMcc(o.mcc);
  const bank = typeof o.category === 'string' ? (isSpendingCategory(o.category) ? o.category : BANK_CATEGORY[o.category]) : undefined;
  if (amount > 0 && o.type !== 'refund') return { id: INCOME_CATEGORY.id, source: 'type', confidence: 1 };
  if (amount > 0 && o.type === 'refund') {
    // возврат покупки возвращается в категорию покупки
    if (mccId && mccId !== 'other') return { id: mccId, source: 'mcc', confidence: 0.9 };
    const byText = categoryByText(text);
    if (byText.confidence > 0 && byText.id !== 'transfers' && byText.id !== 'finance') return { id: byText.id, source: 'text', confidence: byText.confidence };
    return { id: 'other', source: 'default', confidence: 0.3 };
  }
  if (o.type === 'cash') return { id: 'cash', source: 'type', confidence: 1 };
  if (o.type === 'fee') return { id: 'finance', source: 'type', confidence: 1 };
  if (o.type === 'transfer' && !bank) {
    const byText = categoryByText(text);
    if (byText.id === 'utilities' || byText.id === 'finance' || byText.id === 'education') return { id: byText.id, source: 'text', confidence: byText.confidence };
    return { id: 'transfers', source: 'type', confidence: 0.9 };
  }
  if (mccId && mccId !== 'other') return { id: mccId, source: 'mcc', confidence: 0.95 };
  if (bank && bank !== INCOME_CATEGORY.id) return { id: bank, source: 'bank', confidence: 0.9 };
  const byText = textCategory(text, o.type === 'card' || o.type === 'payment' ? NOT_TRANSFER_TEXT : null);
  if (byText.confidence > 0) return { id: byText.id, source: 'text', confidence: byText.confidence };
  if (mccId) return { id: mccId, source: 'mcc', confidence: 0.6 };
  if (o.type === 'payment') return { id: 'other', source: 'default', confidence: 0.3 };
  return { id: 'other', source: 'default', confidence: 0.2 };
}

/**
 * Итоговая категория операции (id из CATEGORIES или 'income').
 * op — операция в формате transactions из data/mock-bank-api.json или Operation из импорта выписки;
 * rules — правки клиента [{ match, category }], где match — строка (название контрагента)
 * или объект { id?, counterparty?, mcc?, text?, direction? }.
 */
export function categorize(op, rules) {
  return explainCategory(op, rules).id;
}

/**
 * Перевод между своими счетами — не трата и не поступление: деньги остались у клиента.
 * Признак — отметка ownTransfer у операции выписки или подпись «Перевод между своими счетами».
 */
export function isOwnTransfer(op) {
  if (!op) return false;
  if (op.ownTransfer === true) return true;
  return /между своими|на свой счет|собственн\S* счет/.test(foldForMatch(op.counterparty));
}

/** Операция не считается в тратах: повтор уже добавленной (duplicateOf) или перевод между своими счетами. */
function excludedFromSpending(op) {
  return !op || !!op.duplicateOf || isOwnTransfer(op);
}

/**
 * Суммы трат по категориям: [{ id, name, color, amount, count, share }] по убыванию; поступления не входят.
 * Траты — списания card, payment, transfer, cash, fee; возврат покупки (type 'refund') уменьшает траты своей категории;
 * переводы между своими счетами и повторы уже добавленных операций не считаются.
 */
export function spendingByCategory(ops, rules) {
  const sums = new Map();
  let total = 0;
  for (const op of Array.isArray(ops) ? ops : []) {
    if (excludedFromSpending(op)) continue;
    const amount = Number(op && op.amount) || 0;
    const id = categorize(op, rules);
    if (!isSpendingCategory(id)) continue;
    if (amount >= 0 && !(op.type === 'refund')) continue;
    const kop = Math.round(-amount * 100); // возврат уменьшает траты своей категории
    const cur = sums.get(id) || { amount: 0, count: 0 };
    cur.amount += kop;
    cur.count += amount < 0 ? 1 : 0;
    sums.set(id, cur);
    total += kop;
  }
  const out = [];
  for (const [id, v] of sums) {
    if (v.amount <= 0) continue;
    const c = categoryById(id);
    out.push({ id, name: c.name, color: c.color, amount: v.amount / 100, count: v.count, share: total > 0 ? v.amount / total : 0 });
  }
  return out.sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));
}

/** Сумма возвратов покупок, вычтенных из трат (для строки «Из трат вычтены возвраты покупок»), в рублях. */
export function refundsTotal(ops, rules) {
  let kop = 0;
  for (const op of Array.isArray(ops) ? ops : []) {
    if (excludedFromSpending(op) || op.type !== 'refund') continue;
    const amount = Number(op.amount) || 0;
    if (amount > 0 && isSpendingCategory(categorize(op, rules))) kop += Math.round(amount * 100);
  }
  return kop / 100;
}
