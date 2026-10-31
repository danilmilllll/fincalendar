# Тексты интерфейса демо «Финкалендарь» (v2)

Единственный источник текстов для `demo/index.html`. Поведение экранов — `docs/04-demo-spec.md`, раздел 9; допущения — `docs/assumptions.md`, разделы A и C. Маскота в демо нет, названий реальных банков и компаний нет.

## 0. Как пользоваться файлом

**Неразрывные пробелы.** Пробел перед «₽», между разрядами числа («13&nbsp;000»), между числом и «%» и между числом и названием месяца («1&nbsp;ноября») — неразрывный (U+00A0). Инструменты записи заменяют символ U+00A0 обычным пробелом, поэтому в файле он записан сущностью `&nbsp;` (как в `docs/analytics/metrics.md`, B-M11). При переносе в код:
- в HTML-разметке сущность можно оставить;
- в JS-строках, которые попадают в `textContent`, сущность не раскрывается — замените `&nbsp;` на ` `;
- суммы в плейсхолдерах формирует `Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0})`: разряды он разделяет неразрывным пробелом сам (если ICU даёт узкий U+202F — заменить на U+00A0).

**Типографика.** Минус — «−» (U+2212), а не дефис. Тире — «—» с пробелами (перед тире — неразрывный). В таблицах этого файла тире для читаемости записано с обычным пробелом: неразрывный перед «—» ставит сборка `demo/build.mjs`, а в строках, которые собираются из подстановок, — функция `fill` в `demo/src/app.js` (`docs/assumptions.md`, C-41). Диапазон чисел — «–» без пробелов («1–15»). Кавычки — «ёлочки», внутренние — „лапки“. Буква «ё» — везде, где она есть. Многоточие — один символ «…».

**Тон.** Спокойно и конкретно; «вы» — со строчной; активный залог («Банк пересчитал прогноз», а не «Прогноз пересчитан банком»). Без восклицательных знаков и продающих слов (стоп-лист — раздел 16). Кнопка называет действие, а где есть сумма — с суммой: «Подключить лимит на 6&nbsp;000&nbsp;₽».

**Плейсхолдеры.** Подставляются только значения модели; в шаблонах нет ни одной «зашитой» суммы или даты события. Числа в разделе 15 — примеры для проверки формул с пометкой «условно», в интерфейс они не идут.

| Плейсхолдер | Что подставлять | Формат |
| --- | --- | --- |
| `{limit}`, `{deficit}`, `{cost}`, `{monthly}`, `{overpay}`, `{total}`, `{per}`, `{per_safe}`, `{saved}`, `{rest}`, `{amount}`, `{income}`, `{avg}`, `{cap}`, `{median}`, `{base}`, `{price}`, `{interest}`, `{cashback}`, `{travel_spent}`, `{advance}`, `{diff}`, `{gross}`, `{back}`, `{card}` | денежные суммы | целое число через Intl ru-RU, без знака и без «₽» — «₽» стоит в шаблоне после `&nbsp;` |
| `{balance}`, `{min}`, `{min_before}`, `{min_after}` | остаток со знаком | отрицательное — с «−» (U+2212), положительное — без «+» |
| `{date}`, `{gap_date}`, `{payday}`, `{min_date}`, `{new_date}`, `{old_date}`, `{first_date}`, `{last_date}`, `{vac_date}`, `{vac_from}`, `{vac_to}`, `{next_payday}`, `{effect_date}`, `{remind_date}`, `{prev_date}`, `{as_of}`, `{from}`, `{until}`, `{left_date}` | даты | «1&nbsp;ноября»; год пишем, только если он не 2026: «10&nbsp;января 2027» |
| `{as_of_full}` | «сегодня» | «11&nbsp;октября 2026» |
| `{first_tx_date}` | дата первой операции в API | «1&nbsp;января» |
| `{d}`, `{day}`, `{req}`, `{pd}`, `{dim}` | число месяца | без нуля впереди: «3», «26» |
| `{month}`, `{month_gen}`, `{month_prep}`, `{prev_month_gen}`, `{prev_month_prep}`, `{first_month_gen}` | месяц | словарь, раздел 17.3 |
| `{weekday}`, `{weekday_acc}`, `{weekday_dat_pl}` | день недели | словарь, раздел 17.2 |
| `{half}` | половина расчётного периода | «после зарплаты» (10–24), «после аванса» (25-е — 9-е) |
| `{payout}`, `{payout_cap}`, `{payout_gen}` | вид выплаты | словарь, раздел 17.1 |
| `{name}`, `{name_lc}`, `{name_acc}` | название платежа | словарь, раздел 17.1 |
| `{days}`, `{n}`, `{months}`, `{count}`, `{trip_days}`, `{h}`, `{wd}`, `{tx_count}`, `{confirmed}`, `{recognized}`, `{on_time}`, `{expected}`, `{p_on_time}`, `{p_expected}` | количество | целое число |
| `{rate}` | `rate_apr` × 100 | «29» |
| `{save_rate}` | `acc-save.rate` × 100 | «14» |
| `{pct}`, `{pct_more}`, `{pct_less}`, `{dev_pct}` | проценты | целое число, в шаблоне — «{pct}&nbsp;%» |
| `{event}` | имя события журнала | `offer_accept` |
| `{card}` | заголовок карточки потребности на «Месяце» | `month.gap.title`, `month.savings_gap.title` или `month.big.title` с подстановками |

**Склонение после числа.** Запись `{n:выплата/выплаты/выплат}` означает «слово для числа n»: 1 выплата, 2 выплаты, 5 выплат (11–14 — третья форма). Число пишется отдельно: «{n} {n:выплата/выплаты/выплат}».

**Ключи** — `экран.блок.элемент`. Ключи, которые в разделах 3–5 и 11 повторяются, — одна и та же строка.

## 1. Общие тексты

| Ключ | Текст |
| --- | --- |
| `app.title` | Финкалендарь |
| `app.subtitle` | Календарь денежных событий внутри мобильного банка |
| `load.title` | Получаем данные из банка… |
| `load.sub` | Счета, операции с {first_tx_date}, расписание выплат, планы и доступные продукты банка |
| `load.error.title` | Не удалось получить данные из банка |
| `load.error.text` | Календарь строится по данным банка. Попробуйте ещё раз или заполните его вручную. |
| `load.error.retry` | Повторить |
| `load.error.manual` | Заполнить вручную |
| `common.conditional` | условно |
| `common.free` | Бесплатно |
| `common.not_now` | Не сейчас |
| `common.why` | Почему я это вижу |
| `common.why_hide` | Свернуть пояснение |
| `common.cancel` | Отменить |
| `common.restore` | Вернуть |
| `common.close` | Закрыть |
| `common.ok` | Понятно |
| `sheet.demo_note` | В демо ничего не оформляется: так выглядел бы шаг подтверждения в приложении банка. |

## 2. Шапка и таб-бар

| Ключ | Текст | Примечание |
| --- | --- | --- |
| `hdr.year_small` | 2026 | над названием месяца |
| `hdr.month` | {month} | «Октябрь» |
| `hdr.year_title` | Год | на вкладке «Год» |
| `hdr.year_small_year` | 2026 · прогноз с {as_of} | на вкладке «Год» |
| `hdr.offers_title` | Предложения | на вкладке «Предложения» |
| `hdr.offers_small` | к событиям вашего календаря | |
| `tab.month` | Месяц | |
| `tab.year` | Год | |
| `tab.offers` | Предложения | без числового бейджа |

aria-label — раздел 14.

## 3. Экран «Месяц»

### 3.1. Прогноз остатка (карточка 1)

| Ключ | Текст |
| --- | --- |
| `month.hero.now_label` | На карте сейчас |
| `month.hero.end_label` | Остаток на конец месяца |
| `month.hero.min` | Минимум в {month_prep}: {min}&nbsp;₽ · {min_date} |
| `month.hero.source` | Данные из банка на {as_of} |
| `month.hero.source_manual` | Ручной ввод: данные банка не используются |
| `month.hero.with` | Прогноз учитывает: {accepted_list} |
| `month.hero.past` | Прогноз строится с {as_of}. Для прошлых месяцев календарь показывает события и расчёт аванса. |

Элементы `{accepted_list}` (через запятую): «лимит до {payday}», «перенос: {name_lc} — {new_date}», «траты до {cap}&nbsp;₽ в день», «рассрочку на {name_acc}», «копилку на {name_acc}», «{amount}&nbsp;₽ из отпускных на накопительный счёт».

### 3.2. «Денег может не хватить» (потребность `gap`)

| Ключ | Текст |
| --- | --- |
| `month.gap.title` | Денег может не хватить |
| `month.gap.text` | По прогнозу {gap_date} остаток уйдёт в минус. Самая низкая точка — {min}&nbsp;₽ {min_date}, {payout} придёт {payday}. |
| `month.gap.variants` | Что можно сделать |
| `month.gap.why` | Почему я это вижу |
| `month.all_variants` | Все варианты — в «Предложениях» |

**Вариант 1. Кредитный лимит** (только если потребность занимает кредитный слот)

| Ключ | Текст |
| --- | --- |
| `month.gap.limit.title` | Кредитный лимит {limit}&nbsp;₽ до {payday} |
| `month.gap.limit.text` | Остаток не уйдёт в минус до {payout_gen}. {payday} из {payout_gen} спишутся {limit}&nbsp;₽ и проценты. |
| `month.gap.limit.cost` | ≈&nbsp;{cost}&nbsp;₽ за {days} {days:день/дня/дней}, если понадобится весь лимит · {rate}&nbsp;% годовых, условно |
| `month.gap.limit.partial` | Лимит закроет {limit}&nbsp;₽ из {deficit}&nbsp;₽ — больше банк сейчас не предлагает. |
| `month.gap.limit.partial_save` | Лимит закроет {limit}&nbsp;₽ из {deficit}&nbsp;₽: взносы в копилку банк в лимит не включает — брать кредит, чтобы копить, дороже, чем доход по копилке. |
| `month.gap.limit.text_partial` | {payday} из {payout_gen} спишутся {limit}&nbsp;₽ и проценты. |
| `month.gap.limit.btn` | Подключить лимит на {limit}&nbsp;₽ |
| `month.gap.limit.hidden` | Лимит скрыт. Варианты без кредита — ниже. |
| `month.gap.limit.restore` | Вернуть лимит |

**Вариант 2. Перенести дату платежа** (если есть платёж физлицу между последней выплатой и разрывом)

| Ключ | Текст |
| --- | --- |
| `month.gap.move.title` | Перенести {name_acc} на {new_date} |
| `month.gap.move.text` | Бесплатно. {name} — перевод физлицу, дату обычно можно обсудить. Банк ничего не меняет в договоре — только пересчитает прогноз. |
| `month.gap.move.partial` | После переноса минус уменьшится до {min_after}&nbsp;₽. |
| `month.gap.move.btn` | Перенести на {new_date} |

**Вариант 3. Снизить траты** (если `cap` ≥ 300&nbsp;₽)

Окно лимита трат — с завтрашнего дня до дня перед выплатой; если раньше этого разрыва в прогнозе есть другой минус, окно начинается в день выплаты, которой тот минус закончился (`docs/assumptions.md`, C-36). `{from}` — начало окна, `{until}` — его последний день. Если окно начинается не завтра, заголовок, лента, карточка-статус и тост берут вариант `_from` — «с {from} до {payday}».

| Ключ | Текст |
| --- | --- |
| `month.gap.cut.title` | Тратить до {cap}&nbsp;₽ в день до {payday} |
| `month.gap.cut.title_from` | Тратить до {cap}&nbsp;₽ в день с {from} до {payday} |
| `month.gap.cut.text` | Бесплатно. Сейчас вы тратите в среднем ≈&nbsp;{avg}&nbsp;₽ в день. С таким лимитом трат денег до {payout_gen} хватит без кредита. |
| `month.gap.cut.btn` | Тратить до {cap}&nbsp;₽ в день |
| `month.gap.cut.unavailable` | Снижение трат разрыв не закроет: даже при 300&nbsp;₽ в день с {from} остаток опустится до {min_after}&nbsp;₽. |

**Особые случаи**

| Ключ | Текст |
| --- | --- |
| `month.gap.no_free` | Вариантов без кредита нет: переносить нечего, а даже при 300&nbsp;₽ в день с {from} остаток опустится до {min_after}&nbsp;₽. Без бесплатной альтернативы банк кредит не предлагает; прогноз пересчитается при каждом поступлении и списании. |
| `month.gap.no_free_nopay` | Вариантов без кредита нет: переносить нечего, а даже при 300&nbsp;₽ в день с {from} остаток опустится до {min_after}&nbsp;₽. Прогноз пересчитается при каждом поступлении и списании. |
| `month.gap.no_payday` | Следующая выплата — за горизонтом прогноза: он строится до 31&nbsp;декабря. Кредит без известной даты выплаты банк не предлагает. |

Сумма лимита — дефицит без взносов в копилку, округлённый вверх до 1&nbsp;000&nbsp;₽ (9.4.3, `docs/assumptions.md`, C-39). Если из-за взносов минус глубже, лимит закрывает его не целиком: тогда вместо `month.gap.limit.text` — `month.gap.limit.text_partial` и строка `month.gap.limit.partial_save`; `month.gap.limit.partial` — только когда больше лимита нет в предодобренных продуктах.

`month.gap.no_free` — когда вариантов без кредита нет: тогда нет и кредита (C-17), а отдельная строка `month.gap.cut.unavailable` не выводится — оценка снижения трат уже в этой строке. `month.gap.no_free_nopay` — у разрыва без выплаты в горизонте: про кредит уже сказано в `month.gap.no_payday`. Такой разрыв остаётся в «Предложениях» (фильтр «Все») той же строкой, потому что на него ссылается `month.more_gaps`.

**Принятые варианты — карточка-статус**

| Ключ | Текст |
| --- | --- |
| `month.gap.accepted.limit.title` | Банк подключил лимит {limit}&nbsp;₽ до {payday} |
| `month.gap.accepted.limit.text` | {payday} из {payout_gen} спишутся {limit}&nbsp;₽ и ≈&nbsp;{cost}&nbsp;₽ процентов. Прогноз пересчитан: минимум {min_after}&nbsp;₽. |
| `month.gap.accepted.limit.btn` | Отключить лимит |
| `month.gap.accepted.move.title` | {name} в прогнозе — {new_date} |
| `month.gap.accepted.move.text` | Договоритесь с получателем: банк не меняет договор. Если дата останется прежней, верните её. |
| `month.gap.accepted.move.btn` | Вернуть {old_date} |
| `month.gap.accepted.cut.title` | Лимит трат: {cap}&nbsp;₽ в день до {payday} |
| `month.gap.accepted.cut.title_from` | Лимит трат: {cap}&nbsp;₽ в день с {from} до {payday} |
| `month.gap.accepted.cut.text` | Прогноз пересчитан: минимум {min_after}&nbsp;₽. Банк ничего не блокирует — это ориентир. |
| `month.gap.accepted.cut.btn` | Вернуть обычные траты |

### 3.3. Крупный платёж (потребность `big_payment`)

| Ключ | Текст |
| --- | --- |
| `month.big.title` | {date} — {name_lc}, {amount}&nbsp;₽ |
| `month.big.text_short` | По прогнозу в этот день остаток уйдёт в минус: до {payout_gen} {next_payday} не хватит {deficit}&nbsp;₽. |
| `month.big.text_ok` | Платёж пройдёт из остатка: в этот день прогноз остаётся в плюсе. Можно отложить заранее, чтобы он не ударил по карте. |
| `month.big.source` | Банк видит этот платёж в истории: {prev_date} — {prev_amount}&nbsp;₽. |

**Вариант 1. Рассрочка** (только если потребность занимает кредитный слот)

| Ключ | Текст |
| --- | --- |
| `month.big.inst.title` | Рассрочка на {months} {months:месяц/месяца/месяцев}: {monthly}&nbsp;₽ в месяц |
| `month.big.inst.text` | Банк оплатит {amount}&nbsp;₽ {date}, вы возвращаете частями с {first_date}. |
| `month.big.inst.cost` | Переплата {overpay}&nbsp;₽ за весь срок · {rate}&nbsp;% годовых, условно |
| `month.big.inst.btn` | Оформить рассрочку на {amount}&nbsp;₽ |
| `month.big.inst.hidden` | Рассрочка скрыта. Вариант без кредита — ниже. |
| `month.big.inst.restore` | Вернуть рассрочку |

**Вариант 2. Копилка**

| Ключ | Текст |
| --- | --- |
| `month.big.save.title` | Копилка: {per}&nbsp;₽ с каждой выплаты |
| `month.big.save.text` | {n} {n:выплата/выплаты/выплат} до {date} — к платежу на накопительном счёте будет {amount}&nbsp;₽. |
| `month.big.save.cost` | Бесплатно · доход ≈&nbsp;{interest}&nbsp;₽ при {save_rate}&nbsp;% годовых, условно |
| `savings.effect_ok` | Прогноз остаётся в плюсе. |
| `savings.effect_ok_left` | Новых дней с минусом копилка не добавит; минус с {left_date} есть и без неё. |
| `savings.effect_bad` | Без снижения трат так отложить не получится: остаток уйдёт в минус {effect_date}. |
| `month.big.save.btn` | Копить по {per}&nbsp;₽ с выплаты |
| `month.big.save.none` | До платежа выплат больше нет — копилку начать не из чего. |

`savings.effect_ok` — копилка не добавляет дней с минусом и минуса в прогнозе нет; `savings.effect_ok_left` — новых дней с минусом нет, но минус есть и без копилки (`{left_date}` — его первый день); `savings.effect_bad` — копилка добавляет минус (`{effect_date}` — первый новый день с минусом).

**Принятые варианты**

| Ключ | Текст |
| --- | --- |
| `month.big.accepted.inst.title` | Рассрочка на {months} {months:месяц/месяца/месяцев}: {monthly}&nbsp;₽ в месяц |
| `month.big.accepted.inst.text` | {date} банк оплатит {amount}&nbsp;₽. Платежи — с {first_date} по {last_date}, переплата {overpay}&nbsp;₽ (условно). Они за горизонтом прогноза: он строится до 31&nbsp;декабря. |
| `month.big.accepted.inst.btn` | Отменить рассрочку |
| `month.big.accepted.save.title` | Копилка на {name_acc}: {per}&nbsp;₽ с выплаты |
| `month.big.accepted.save.text` | В дни выплат банк переводит деньги на накопительный счёт, {date} платёж спишется оттуда. Доход ≈&nbsp;{interest}&nbsp;₽ (условно). |
| `month.big.accepted.save.text_partial` | В дни выплат банк переводит {per}&nbsp;₽ на накопительный счёт. Копилка покроет только часть платежа: {date} из копилки — {saved}&nbsp;₽ (взносы и доход ≈&nbsp;{interest}&nbsp;₽, условно), с карты — {rest}&nbsp;₽. |
| `month.big.accepted.save.btn` | Отменить копилку |

`month.big.accepted.save.text_partial` — когда взносы к дате платежа не набирают всю сумму (взнос × число выплат < суммы, например после «Откладывать по {per_safe}&nbsp;₽»). `{saved}` — взносы и доход, `{rest}` — сумма с карты; это те же числа, что в `aria.day.save_pay` (третий вариант).

### 3.4. Минус из-за копилки (`gap`, `cause: savings`)

| Ключ | Текст |
| --- | --- |
| `month.savings_gap.title` | Копилка не по силам: минус с {gap_date} |
| `month.savings_gap.text` | Взносы по {per}&nbsp;₽ уводят остаток в минус {gap_date}. Брать кредит, чтобы копить, банк не предлагает: это дороже, чем доход по копилке. |
| `month.savings_gap.reduce.title` | Откладывать по {per_safe}&nbsp;₽ |
| `month.savings_gap.reduce.text` | Бесплатно. Минуса не будет, к {date} накопится {saved}&nbsp;₽ из {amount}&nbsp;₽. |
| `month.savings_gap.reduce.text_left` | Бесплатно. Новых дней с минусом копилка не добавит, но к {date} накопится только {saved}&nbsp;₽ из {amount}&nbsp;₽. Минус с {left_date} останется: он есть и без копилки. |
| `month.savings_gap.reduce.btn` | Откладывать по {per_safe}&nbsp;₽ |
| `month.savings_gap.cancel.title` | Отменить копилку |
| `month.savings_gap.cancel.text` | Прогноз вернётся к прежнему. |
| `month.savings_gap.cancel.btn` | Отменить копилку |

`month.savings_gap.reduce.text` — только если после уменьшения взноса в прогнозе нет ни одного дня с минусом; иначе `month.savings_gap.reduce.text_left`, `{left_date}` — первый такой день: минус в этот день есть и без копилки (`docs/assumptions.md`, C-18).

Вариант «Тратить до {cap}&nbsp;₽ в день» — те же ключи `month.gap.cut.*`.

### 3.5. Разрывов нет, разрывов больше двух

| Ключ | Текст |
| --- | --- |
| `month.ok.title` | До конца года разрывов нет |
| `month.ok.text` | Банк пересчитывает прогноз при каждом поступлении и списании. |
| `month.more_gaps` | Ещё {n} {n:раз/раза/раз} в {month_prep} остаток уходит в минус. Подробности — в «Предложениях». |
| `month.more_gaps.btn` | Открыть «Предложения» |

В ручном режиме «Предложений» нет: `month.more_gaps` выводится без последнего предложения («Подробности — …») и без кнопки (`docs/assumptions.md`, C-42).

### 3.6. Аванс (карточка 7, как в v1)

| Ключ | Текст |
| --- | --- |
| `month.advance.title` | Аванс {pd}&nbsp;{month_gen}: ≈&nbsp;{advance}&nbsp;₽ |
| `month.advance.share` | {h} из {wd} {wd:рабочего дня/рабочих дней/рабочих дней} {h:приходится/приходятся/приходятся} на 1–15 число. |
| `month.advance.less` | На {diff}&nbsp;₽ меньше, чем в {prev_month_prep}. |
| `month.advance.more` | На {diff}&nbsp;₽ больше, чем в {prev_month_prep}. |
| `month.advance.shift` | {req}-е — выходной, выплата сдвинута на {pd}-е. |

После «из» слово согласуется с числом рабочих дней: «10 из 21 рабочего дня», «11 из 22 рабочих дней»; глагол — с первым числом: «1 из 21 … приходится», «10 из 21 … приходятся». Так же в `month.list.note.advance`.

### 3.7. Сетка и легенда

Подписи под числами и их легенда — раздел 4 (колонка «Легенда»; если в сетке запасная форма, легенда показывает её же).

| Ключ | Текст |
| --- | --- |
| `cal.weekdays` | пн · вт · ср · чт · пт · сб · вс |
| `cal.legend.dots` | поступление · платёж · найдено банком |
| `cal.legend.title` | Подписи под числами — по вашим операциям за 90 дней |

### 3.8. «Банк нашёл регулярные платежи» (карточка 9)

| Ключ | Текст |
| --- | --- |
| `found.title` | Банк нашёл регулярные платежи |
| `found.sub` | Они уже учтены в прогнозе. Подтвердите или скройте — так прогноз точнее. |
| `found.card.title` | {name}, {day}-го числа — {amount}&nbsp;₽ |
| `found.chip.regular` | регулярный |
| `found.chip.likely` | похоже на регулярный |
| `found.proof` | {count} {count:списание/списания/списаний} подряд, последние — {d1}, {d2}, {d3} |
| `found.confirm` | Подтвердить |
| `found.hide` | Скрыть |
| `found.done` | Все найденные платежи разобраны. |

`found.chip.regular` — при 5 и более повторах, `found.chip.likely` — при 3–4 (§3). Даты в `found.proof` — полные: «3&nbsp;августа, 3&nbsp;сентября, 3&nbsp;октября».

### 3.9. Событие дохода (карточка 10)

| Ключ | Текст |
| --- | --- |
| `month.income.title` | {date} — {payout}, ≈&nbsp;{amount}&nbsp;₽ |
| `month.income.text` | Банк знает о выплате из заявления на отпуск в кадровой системе работодателя. К ней — {n} {n:предложение/предложения/предложений} банка и партнёров, без кредита. |
| `month.income.btn` | Посмотреть предложения |

### 3.10. «Все события месяца» (карточка 11)

| Ключ | Текст |
| --- | --- |
| `month.list.title` | Все события {month_gen} |
| `month.list.note.salary` | вторая половина {prev_month_gen} |
| `month.list.note.advance` | {h} из {wd} {wd:рабочего дня/рабочих дней/рабочих дней} |
| `month.list.note.shift` | сдвиг на рабочий день |
| `month.list.note.vacation_pay` | по заявлению на отпуск |
| `month.list.note.monthly_confirmed` | каждый месяц · подтверждено |
| `month.list.note.monthly_found` | каждый месяц · найдено банком |
| `month.list.note.semi_planned` | раз в полгода · из планов |
| `month.list.note.manual_monthly` | каждый месяц · вручную |
| `month.list.note.manual_semi` | раз в полгода · вручную |
| `month.list.note.manual_once` | разово · вручную |
| `month.list.note.moved` | перенесено с {old_date} |
| `month.list.row.limit_in` | Кредитный лимит |
| `month.list.row.limit_out` | Погашение лимита и проценты |
| `month.list.row.save_in` | Взнос в копилку |
| `month.list.row.save_pay` | Оплата из копилки |
| `month.list.row.inst_pay` | {name} — за счёт рассрочки |
| `month.list.row.income_save` | Перевод на накопительный счёт |
| `month.list.row.insurance` | Страховка путешественника |

### 3.11. Подвал (карточка 12)

| Ключ | Текст |
| --- | --- |
| `month.footer.text` | Календарь собран из данных банка. Если банк чего-то не увидел, добавьте платёж вручную. |
| `month.footer.btn` | Добавить вручную |

### 3.12. Ручной режим

| Ключ | Текст |
| --- | --- |
| `manual.banner.title` | Ручной ввод |
| `manual.banner.text` | Без данных банка календарь знает только то, что вы ввели: доход и траты из раздела «Доход и привычки» и добавленные платежи. Регулярные платежи, планы и предложения не показываются. |
| `manual.banner.add` | Добавить платёж |
| `manual.banner.back` | Вернуться к данным банка |
| `manual.found_empty` | В ручном режиме банк не ищет регулярные платежи: операций нет. |

## 4. Характер дня

Сетка: 12&nbsp;px / 600, не больше двух строк, в строке не больше 6 символов; «/» в таблице — перенос строки. Ширину замеряет фронтенд-разработчик; запасная форма — если основная не помещается в ячейку ≈&nbsp;44,6&nbsp;px (390&nbsp;px; на десктопе приложение в рамке телефона той же ширины). Легенда показывает ту же форму, что сетка: при запасной «счёт» — «счёт от 5&nbsp;000&nbsp;₽» (C-20).

| Ключ | Сетка | Запасная форма | Легенда | Полная форма (лист дня, aria-label) | Цвет |
| --- | --- | --- | --- | --- | --- |
| `short` | не / хватит | минус | не хватит | Не хватит денег | `--bad` + красная черта |
| `payout` | доход | доход | доход | Выплата: {payout} | `--accent` |
| `payment` | платёж | счёт | платёж от 5&nbsp;000&nbsp;₽ | Обязательный платёж | `--text` |
| `busy` | много / трат | траты | много трат | Много трат | `--warn` |
| `quiet` | тихо | тихо | тихо | Тихий день | `--good` |
| `off` | отдых | отдых | отдых | Выходной / Праздник | `--muted` |
| `normal` | — | — | — | Обычный день | — |

Расшифровка в листе дня:

| Ключ | Текст |
| --- | --- |
| `day.char.short` | По прогнозу на конец дня — {balance}&nbsp;₽. Варианты — в карточке «{card}». |
| `day.char.short_info` | По прогнозу на конец дня — {balance}&nbsp;₽. Подробности — в карточке «{card}». |
| `day.char.short_offers` | По прогнозу на конец дня — {balance}&nbsp;₽. Подробности — в «Предложениях». |
| `day.char.short_plain` | По прогнозу на конец дня — {balance}&nbsp;₽. |
| `day.char.payout` | {payout_cap} ≈&nbsp;{amount}&nbsp;₽. |
| `day.char.payout_shift` | {req}-е — выходной, выплата сдвинута на {d}-е. |
| `day.char.payment` | {name} — {amount}&nbsp;₽. |
| `day.char.busy` | Обычно {weekday_acc} {half} вы тратите ≈&nbsp;{median}&nbsp;₽ — на {pct_more}&nbsp;% больше среднего дня. |
| `day.char.quiet` | Обычно {weekday_acc} {half} вы тратите ≈&nbsp;{median}&nbsp;₽ — на {pct_less}&nbsp;% меньше среднего дня. |
| `day.char.normal` | Обычно {weekday_acc} {half} вы тратите ≈&nbsp;{median}&nbsp;₽ — близко к среднему дню. |
| `day.char.off` | Нерабочий день по производственному календарю. |
| `day.char.holiday` | Праздник — нерабочий день по производственному календарю. |
| `day.char.base` | Средний день — ≈&nbsp;{base}&nbsp;₽, по вашим операциям за 90 дней. |
| `day.char.manual` | В ручном режиме банк не знает, как вы тратите в этот день: истории операций нет. |

Пример: «Обычно в субботу после аванса вы тратите ≈&nbsp;{median}&nbsp;₽ — на {pct_more}&nbsp;% больше среднего дня». `{weekday_acc}` уже содержит предлог («в субботу», «во вторник»).

День «не хватит» называет ту карточку, к которой ведёт кнопка листа (`docs/assumptions.md`, C-42). `{card}` — заголовок карточки потребности, в серию дней с минусом которой входит день: «Денег может не хватить», «Копилка не по силам: минус с {gap_date}» или «{date} — {name_lc}, {amount}&nbsp;₽». Карточка на «Месяце» с вариантами — `day.char.short` и кнопка `day.short.btn`; без вариантов (бесплатных нет — нет и кредита, C-17; ручной режим) — `day.char.short_info` и `day.short.btn_more`; если карточки на «Месяце» нет (третья потребность месяца, она в строке `month.more_gaps`) — `day.char.short_offers` и `day.short.btn_offers`, кнопка открывает группу в «Предложениях»; в ручном режиме «Предложений» нет — `day.char.short_plain` без кнопки.

## 5. Офферы

У каждого оффера: строка в карточке «Месяца» (раздел 3), элемент ленты «Предложений», лист оффера, пояснение «Почему я это вижу», тост. Порядок блоков листа — `docs/04-demo-spec.md`, 9.5. Подписи блоков листа общие:

| Ключ | Текст |
| --- | --- |
| `sheet.gives.label` | Что это даёт |
| `sheet.cost.label` | Стоимость |
| `sheet.alt.label` | Без кредита |
| `sheet.effect` | Прогноз: минимум {min_after}&nbsp;₽ вместо {min_before}&nbsp;₽ |
| `sheet.effect_same` | Прогноз не изменится. |
| `sheet.alt.elsewhere` | Вариант без кредита уже подключён или скрыт — он в «Предложениях». |

### 5.1. Кредитный лимит — `limit` (credit, trigger `gap`)

| Ключ | Текст |
| --- | --- |
| `offer.limit.feed.title` | Кредитный лимит {limit}&nbsp;₽ до {payday} |
| `offer.limit.feed.text` | Остаток не уйдёт в минус до {payout_gen}. |
| `offer.limit.feed.text_partial` | Лимит закроет {limit}&nbsp;₽ из {deficit}&nbsp;₽ — больше банк сейчас не предлагает. |
| `offer.limit.feed.text_partial_save` | Лимит закроет {limit}&nbsp;₽ из {deficit}&nbsp;₽: взносы в копилку в него не входят. |
| `offer.limit.feed.cost` | ≈&nbsp;{cost}&nbsp;₽ за {days} {days:день/дня/дней} · {rate}&nbsp;% годовых, условно |
| `offer.limit.sheet.event` | {gap_date} — денег может не хватить |
| `offer.limit.sheet.title` | Кредитный лимит {limit}&nbsp;₽ до {payday} |
| `offer.limit.sheet.gives` | Лимит к карте на {days} {days:день/дня/дней}: остаток не уйдёт в минус до {payout_gen} {payday}. В этот день из {payout_gen} спишутся {limit}&nbsp;₽ и проценты. |
| `offer.limit.sheet.gives_partial` | Лимит к карте на {days} {days:день/дня/дней}, до {payout_gen} {payday}: он закроет {limit}&nbsp;₽ из {deficit}&nbsp;₽. В этот день из {payout_gen} спишутся {limit}&nbsp;₽ и проценты. |
| `offer.limit.sheet.gives_partial_save` | Лимит к карте на {days} {days:день/дня/дней}, до {payout_gen} {payday}: он закроет {limit}&nbsp;₽ из {deficit}&nbsp;₽ — минус без взносов в копилку. В этот день из {payout_gen} спишутся {limit}&nbsp;₽ и проценты. |
| `offer.limit.sheet.cost` | ≈&nbsp;{cost}&nbsp;₽ |
| `offer.limit.sheet.cost_note` | Если весь лимит понадобится на все {days} {days:день/дня/дней}: {limit}&nbsp;₽ × {rate}&nbsp;% годовых × {days} / 365. Без комиссий, условно. Если потратите меньше, проценты будут меньше. |
| `offer.limit.sheet.alt` | Без кредита: {alt_list} |
| `offer.limit.accept` | Подключить лимит на {limit}&nbsp;₽ |
| `offer.limit.decline` | Не сейчас |
| `why.limit` | По прогнозу {gap_date} остаток уйдёт в минус, а {payout} придёт {payday}. Прогноз построен по вашим операциям: выплаты — по графику работодателя и производственному календарю, траты — медиана по дням недели за 90 дней, регулярные платежи — по истории списаний. Лимит банк предлагает только при прогнозе нехватки: на сумму разрыва, до ближайшей выплаты и рядом с вариантами без кредита. Стоимость посчитана до того, как вы что-то нажали. |
| `why.limit_save` | По прогнозу {gap_date} остаток уйдёт в минус, а {payout} придёт {payday}. Прогноз построен по вашим операциям: выплаты — по графику работодателя и производственному календарю, траты — медиана по дням недели за 90 дней, регулярные платежи — по истории списаний. Лимит банк предлагает только при прогнозе нехватки: на сумму разрыва без взносов в копилку, до ближайшей выплаты и рядом с вариантами без кредита. Брать кредит, чтобы копить, дороже, чем доход по копилке. Стоимость посчитана до того, как вы что-то нажали. |

Элементы `{alt_list}` (кнопки-ссылки через «или»): «перенести {name_acc} на {new_date}», «тратить до {cap}&nbsp;₽ в день». Если бесплатный вариант этой потребности уже подключён или скрыт — `sheet.alt.elsewhere`. Если бесплатных вариантов нет совсем, кредит не предлагается (C-17).

### 5.2. Перенос даты — `move` (advice, trigger `gap`)

| Ключ | Текст |
| --- | --- |
| `offer.move.feed.title` | Перенести {name_acc} на {new_date} |
| `offer.move.feed.text` | Договоритесь с получателем — банк пересчитает прогноз. |
| `offer.move.feed.cost` | Бесплатно |
| `offer.move.btn` | Перенести на {new_date} |
| `why.move` | {name} — перевод физлицу: дату такого платежа обычно можно обсудить. Банк ничего не переводит и не меняет договор — только пересчитывает прогноз с новой датой. Если договориться не получится, верните прежнюю дату. |

### 5.3. Лимит трат — `cut` (advice, trigger `gap`)

| Ключ | Текст |
| --- | --- |
| `offer.cut.feed.title` | Тратить до {cap}&nbsp;₽ в день до {payday} |
| `offer.cut.feed.title_from` | Тратить до {cap}&nbsp;₽ в день с {from} до {payday} |
| `offer.cut.feed.text` | Сейчас ≈&nbsp;{avg}&nbsp;₽ в день; с таким лимитом до {payout_gen} хватит без кредита. |
| `offer.cut.feed.cost` | Бесплатно |
| `offer.cut.btn` | Тратить до {cap}&nbsp;₽ в день |
| `why.cut` | Сейчас вы тратите в среднем ≈&nbsp;{avg}&nbsp;₽ в день — по операциям за 90 дней. Если с {from} по {until} тратить не больше {cap}&nbsp;₽ в день, остаток не уйдёт в минус. Банк ничего не блокирует: это ориентир для прогноза. |

### 5.4. Рассрочка — `installment` (credit, trigger `big_payment`)

| Ключ | Текст |
| --- | --- |
| `offer.inst.feed.title` | Рассрочка на {amount}&nbsp;₽: {months} мес. по {monthly}&nbsp;₽ |
| `offer.inst.feed.text` | Банк оплатит {amount}&nbsp;₽ {date}, вы возвращаете частями с {first_date}. |
| `offer.inst.feed.cost` | Переплата {overpay}&nbsp;₽ · {rate}&nbsp;% годовых, условно |
| `offer.inst.sheet.event` | {date} — {name_lc}, {amount}&nbsp;₽ |
| `offer.inst.sheet.title` | Рассрочка на {amount}&nbsp;₽ |
| `offer.inst.sheet.term_label` | Срок |
| `offer.inst.sheet.term_option` | {months} мес. |
| `offer.inst.sheet.gives` | Банк оплатит {amount}&nbsp;₽ {date}. Вы платите {monthly}&nbsp;₽ в месяц с {first_date} по {last_date}. |
| `offer.inst.sheet.effect` | Прогноз на {date}: {min_after}&nbsp;₽ вместо {min_before}&nbsp;₽ |
| `offer.inst.sheet.cost` | Переплата {overpay}&nbsp;₽ |
| `offer.inst.sheet.cost_note` | Всего {total}&nbsp;₽ за {months} {months:месяц/месяца/месяцев}. Аннуитетный платёж при {rate}&nbsp;% годовых, без комиссий. Условно: отдельной ставки рассрочки в данных банка нет. |
| `offer.inst.sheet.alt` | Без кредита: копилка по {per}&nbsp;₽ с выплаты |
| `offer.inst.accept` | Оформить рассрочку на {amount}&nbsp;₽ |
| `offer.inst.decline` | Не сейчас |
| `why.inst` | Платёж {amount}&nbsp;₽ {date} больше 50&nbsp;000&nbsp;₽, и по прогнозу в этот день остаток уйдёт в минус. Рассрочку банк предлагает только на крупные платежи — не на подписки и повседневные траты. Платёж в месяц и переплата посчитаны до того, как вы что-то нажали. |
| `why.inst_ok` | Платёж {amount}&nbsp;₽ {date} больше 50&nbsp;000&nbsp;₽ — такой платёж заметно бьёт по остатку. Рассрочку банк предлагает только на крупные платежи — не на подписки и повседневные траты. |

### 5.5. Копилка под крупный платёж — `savings` (savings, trigger `big_payment`)

| Ключ | Текст |
| --- | --- |
| `offer.save.feed.title` | Копилка на {name_acc}: {per}&nbsp;₽ с выплаты |
| `offer.save.feed.text` | {n} {n:выплата/выплаты/выплат} до {date} — к платежу накопится {amount}&nbsp;₽. |
| `offer.save.feed.cost` | Бесплатно · доход ≈&nbsp;{interest}&nbsp;₽, {save_rate}&nbsp;% годовых, условно |
| `offer.save.sheet.event` | {date} — {name_lc}, {amount}&nbsp;₽ |
| `offer.save.sheet.title` | Копилка: {per}&nbsp;₽ с каждой выплаты |
| `offer.save.sheet.gives` | В дни выплат банк переводит {per}&nbsp;₽ на накопительный счёт. {date} платёж спишется оттуда, и остаток на карте в этот день не изменится. |
| `offer.save.sheet.cost` | Бесплатно |
| `offer.save.sheet.cost_note` | Доход ≈&nbsp;{interest}&nbsp;₽: {save_rate}&nbsp;% годовых на остаток копилки до {date}, условно. |
| `offer.save.accept` | Копить по {per}&nbsp;₽ с выплаты |
| `offer.save.decline` | Не сейчас |
| `why.save` | До платежа {date} придут {n} {n:выплата/выплаты/выплат}. Копилка не добавляет денег — она откладывает их заранее: если тратить столько же, остаток на карте станет меньше, и прогноз это покажет. |

Эффект на прогноз — `savings.effect_ok` / `savings.effect_bad` (3.3).

### 5.6. Минус из-за копилки — `savings_reduce`, `savings_cancel` (advice, trigger `gap`)

Тексты — 3.4. Пояснение:

| Ключ | Текст |
| --- | --- |
| `why.savings_gap` | Копилка забирает {per}&nbsp;₽ с каждой выплаты, и с {gap_date} на карте не хватает денег на обычные траты и платежи. Банк предлагает уменьшить взнос или отменить копилку — кредит под копилку не предлагается. |

### 5.7. Страховка путешественника — `insurance` (partner, trigger `income`)

| Ключ | Текст |
| --- | --- |
| `offer.insurance.feed.title` | Страховка путешественника на {trip_days} {trip_days:день/дня/дней} |
| `offer.insurance.feed.text` | Медицинские расходы в поездке с {vac_from} по {vac_to}. Услуга партнёра банка. |
| `offer.insurance.feed.cost` | {price}&nbsp;₽ за поездку, условно |
| `offer.insurance.sheet.event` | {vac_date} — отпускные ≈&nbsp;{income}&nbsp;₽ |
| `offer.insurance.sheet.title` | Страховка путешественника |
| `offer.insurance.sheet.gives` | Полис на время отпуска — с {vac_from} по {vac_to}. Оформляет партнёр банка, оплата — с карты. |
| `offer.insurance.sheet.effect` | Прогноз на {vac_date}: {min_after}&nbsp;₽ вместо {min_before}&nbsp;₽ |
| `offer.insurance.sheet.cost` | {price}&nbsp;₽ |
| `offer.insurance.sheet.cost_note` | За {trip_days} {trip_days:день/дня/дней}. Условно: тариф партнёра в демо не подключён. |
| `offer.insurance.accept` | Оформить страховку за {price}&nbsp;₽ |
| `offer.insurance.decline` | Не сейчас |
| `why.insurance` | {vac_date} придут отпускные ≈&nbsp;{income}&nbsp;₽, отпуск — с {vac_from} по {vac_to}: банк знает это из заявления в кадровой системе работодателя. В {travel_month_prep} после отпускных вы оплатили билеты и отель. Это предложение партнёра: банк получает от него вознаграждение и поэтому показывает такие предложения только к подходящим событиям. Кредит к поступлениям банк не предлагает. |

### 5.8. Кешбэк на билеты и отели — `travel_cashback` (partner, trigger `income`)

| Ключ | Текст |
| --- | --- |
| `offer.travel.feed.title` | Кешбэк {pct}&nbsp;% на билеты и отели |
| `offer.travel.feed.text` | У партнёров банка, до конца отпуска. С трат как в {travel_month_prep} вернулось бы ≈&nbsp;{cashback}&nbsp;₽. |
| `offer.travel.feed.cost` | Бесплатно · {pct}&nbsp;%, условно |
| `offer.travel.sheet.event` | {vac_date} — отпускные ≈&nbsp;{income}&nbsp;₽ |
| `offer.travel.sheet.title` | Кешбэк {pct}&nbsp;% на билеты и отели |
| `offer.travel.sheet.gives` | Часть денег за билеты и отели у партнёров банка вернётся на карту. В {travel_month_prep} вы потратили на поездку {travel_spent}&nbsp;₽ — с такой суммы вернулось бы ≈&nbsp;{cashback}&nbsp;₽. |
| `offer.travel.sheet.cost` | Бесплатно |
| `offer.travel.sheet.cost_note` | Процент и список партнёров — условные. |
| `offer.travel.accept` | Подключить кешбэк {pct}&nbsp;% |
| `offer.travel.decline` | Не сейчас |
| `why.travel` | В {travel_month_prep}, после отпускных, вы оплатили билеты и отель на {travel_spent}&nbsp;₽. {vac_date} придут новые отпускные ≈&nbsp;{income}&nbsp;₽. Кешбэк — услуга партнёров банка, кредит для него не нужен. |

### 5.9. Обмен валюты — `fx` (partner, trigger `income`)

| Ключ | Текст |
| --- | --- |
| `offer.fx.feed.title` | Обмен валюты к отпуску |
| `offer.fx.feed.text` | Если поездка за границу, валюту можно купить в приложении заранее и знать бюджет в рублях. |
| `offer.fx.feed.cost` | Без комиссии за обмен, условно |
| `offer.fx.sheet.event` | {vac_date} — отпускные ≈&nbsp;{income}&nbsp;₽ |
| `offer.fx.sheet.title` | Обмен валюты в приложении банка |
| `offer.fx.sheet.gives` | Банк напомнит {remind_date}, в день отпускных. Курс виден до подтверждения обмена. |
| `offer.fx.sheet.cost` | Без комиссии за операцию |
| `offer.fx.sheet.cost_note` | Условно; курс — банка на момент обмена. |
| `offer.fx.accept` | Напомнить об обмене {remind_date} |
| `offer.fx.decline` | Не сейчас |
| `why.fx` | {vac_date} придут отпускные, с {vac_from} — отпуск. Валюту к поездке удобнее купить заранее, чем платить картой с конвертацией. Кредит к поступлениям банк не предлагает. |

### 5.10. Отложить из отпускных — `income_savings` (savings, trigger `income`)

| Ключ | Текст |
| --- | --- |
| `offer.income_save.feed.title` | Отложить {amount}&nbsp;₽ из отпускных |
| `offer.income_save.feed.text` | На накопительный счёт; до выплаты {next_payday} остаток останется в плюсе. |
| `offer.income_save.feed.cost` | Бесплатно · ≈&nbsp;{interest}&nbsp;₽ за 30 дней, {save_rate}&nbsp;% годовых, условно |
| `offer.income_save.sheet.event` | {vac_date} — отпускные ≈&nbsp;{income}&nbsp;₽ |
| `offer.income_save.sheet.title` | Отложить {amount}&nbsp;₽ на накопительный счёт |
| `offer.income_save.sheet.gives` | {vac_date} банк переведёт {amount}&nbsp;₽ из отпускных на накопительный счёт. Снять их можно в любой день. |
| `offer.income_save.sheet.cost` | Бесплатно |
| `offer.income_save.sheet.cost_note` | Доход ≈&nbsp;{interest}&nbsp;₽ за 30 дней при {save_rate}&nbsp;% годовых, условно. |
| `offer.income_save.accept` | Отложить {amount}&nbsp;₽ |
| `offer.income_save.decline` | Не сейчас |
| `offer.income_save.none` | Отложить из отпускных не из чего: до {payout_gen} {next_payday} остаток по прогнозу уйдёт в минус — до {min}&nbsp;₽ {min_date}. |
| `offer.income_save.none_low` | Отложить из отпускных не из чего: до {payout_gen} {next_payday} остаток по прогнозу опустится до {min}&nbsp;₽ {min_date}. |
| `why.income_save` | {vac_date} придут отпускные ≈&nbsp;{income}&nbsp;₽. По прогнозу до {next_payday} часть можно отложить и не уйти в минус. Банк предлагает не больше половины выплаты. |

### 5.11. Кешбэк в дни «много трат» — `busy_cashback` (partner, trigger `busy_day`)

| Ключ | Текст |
| --- | --- |
| `offer.busy.feed.title` | Кешбэк {pct}&nbsp;% в супермаркетах-партнёрах {weekday_dat_pl} |
| `offer.busy.feed.text` | В эти дни вы обычно тратите ≈&nbsp;{median}&nbsp;₽ — вернётся ≈&nbsp;{cashback}&nbsp;₽ в месяц. |
| `offer.busy.feed.cost` | Бесплатно · {pct}&nbsp;%, условно |
| `offer.busy.day.title` | Кешбэк {pct}&nbsp;% {weekday_dat_pl} |
| `offer.busy.day.text` | В супермаркетах-партнёрах банка. Процент условный. |
| `offer.busy.sheet.event` | {weekday_dat_pl_cap} — много трат |
| `offer.busy.sheet.title` | Кешбэк {pct}&nbsp;% в супермаркетах-партнёрах |
| `offer.busy.sheet.gives` | {weekday_dat_pl_cap} часть покупок в супермаркетах-партнёрах вернётся на карту: при обычных тратах ≈&nbsp;{cashback}&nbsp;₽ в месяц. |
| `offer.busy.sheet.cost` | Бесплатно |
| `offer.busy.sheet.cost_note` | Процент и список партнёров — условные. |
| `offer.busy.accept` | Подключить кешбэк {pct}&nbsp;% |
| `offer.busy.decline` | Не сейчас |
| `why.busy` | {weekday_dat_pl_cap} вы обычно тратите ≈&nbsp;{median}&nbsp;₽ — на {pct_more}&nbsp;% больше среднего дня (по операциям за 90 дней). Кешбэк — услуга партнёров банка. Кредит на повседневные траты банк не предлагает. |

`{weekday_dat_pl}` уже с предлогом: «по субботам и воскресеньям»; `{weekday_dat_pl_cap}` — с заглавной: «По субботам и воскресеньям».

## 6. Экран «Предложения»

| Ключ | Текст |
| --- | --- |
| `offers.rule` | Банк показывает предложения только к событиям календаря. Кредит — только при прогнозе нехватки или платеже от 50&nbsp;000&nbsp;₽: с ценой в рублях и рядом с вариантом без кредита. |
| `offers.filter.all` | Все · {n} |
| `offers.filter.new` | Новые · {n} |
| `offers.filter.accepted` | Принятые · {n} |
| `offers.filter.hidden` | Скрытые · {n} |
| `offers.group.gap` | {gap_date} · денег может не хватить |
| `offers.group.gap.ctx` | Самая низкая точка — {min}&nbsp;₽ {min_date}, {payout} придёт {payday}. |
| `offers.group.savings_gap` | {gap_date} · минус из-за копилки |
| `offers.group.big` | {date} · {name_lc}, {amount}&nbsp;₽ |
| `offers.group.big.ctx_short` | Платёж больше 50&nbsp;000&nbsp;₽. По прогнозу до {payout_gen} {next_payday} не хватит {deficit}&nbsp;₽. |
| `offers.group.big.ctx_ok` | Платёж больше 50&nbsp;000&nbsp;₽. В этот день прогноз остаётся в плюсе. |
| `offers.group.income` | {vac_date} · отпускные ≈&nbsp;{income}&nbsp;₽ |
| `offers.group.income.ctx` | Из заявления на отпуск; отпуск — с {vac_from} по {vac_to}. К поступлениям банк не предлагает кредит. |
| `offers.group.busy` | {weekday_dat_pl_cap} · много трат |
| `offers.group.busy.ctx` | По операциям за 90 дней. Только кешбэк, без кредита. |
| `offers.chip.credit` | кредит |
| `offers.chip.savings` | накопления |
| `offers.chip.partner` | партнёр |
| `offers.chip.advice` | бесплатно |
| `offers.status.new` | новое |
| `offers.status.accepted` | принято |
| `offers.status.hidden` | скрыто |
| `offers.item.more` | Подробнее |
| `offers.item.cancel` | Отменить |
| `offers.item.restore` | Вернуть |

Основная кнопка элемента ленты — кнопка оффера из раздела 5 (`offer.*.accept`, `offer.move.btn`, `offer.cut.btn`); рядом — «Не сейчас».

## 7. Вкладка «Год»

| Ключ | Текст |
| --- | --- |
| `year.intro.title` | Аванс по месяцам 2026 |
| `year.intro.text` | Доля рабочих дней в первой половине месяца решает, сколько придёт 25-го. Нажмите на месяц, чтобы открыть его. |
| `year.row.advance` | Аванс ≈&nbsp;{advance}&nbsp;₽ · {h}/{wd} дн. |
| `year.row.big` | · {name_lc} {amount}&nbsp;₽ |
| `year.row.vacation_pay` | · отпускные ≈&nbsp;{income}&nbsp;₽ |
| `year.row.vacation` | · отпуск с {vac_from} |
| `year.row.limit` | · лимит до {payday} |
| `year.row.inst` | · рассрочка {monthly}&nbsp;₽ в месяц с {first_month_gen} |
| `year.row.save` | · копилка {per}&nbsp;₽ с выплаты |
| `year.chip.history` | история |
| `year.chip.min` | мин. {min}&nbsp;₽ |
| `year.horizon` | Прогноз — до 31&nbsp;декабря 2026: производственного календаря 2027 года в данных пока нет. |

## 8. Листы

### 8.1. День

| Ключ | Текст |
| --- | --- |
| `day.title` | {d}&nbsp;{month_gen} |
| `day.sub.work` | {weekday} · рабочий день |
| `day.sub.off` | {weekday} · выходной |
| `day.sub.holiday` | {weekday} · праздник |
| `day.balance.label` | Остаток на конец дня |
| `day.balance.none` | Прогноз строится с {as_of}. |
| `day.event.in` | поступление |
| `day.event.out` | платёж |
| `day.event.found` | найдено банком, учтено в прогнозе |
| `day.event.manual` | добавлено вручную |
| `day.event.product` | подключено в календаре |
| `day.empty` | В этот день денежных событий нет. |
| `day.short.btn` | Посмотреть варианты |
| `day.short.btn_more` | Подробнее |
| `day.short.btn_offers` | Открыть «Предложения» |
| `day.add` | Добавить платёж на {d}-е |
| `day.delete` | Удалить |

### 8.2. Добавление платежа

| Ключ | Текст |
| --- | --- |
| `add.title` | Новый платёж |
| `add.sub` | Если банк чего-то не увидел. Платёж появится в календаре и в прогнозе. |
| `add.name.label` | Название |
| `add.name.placeholder` | Например, детский сад |
| `add.amount.label` | Сумма,&nbsp;₽ |
| `add.amount.placeholder` | 5&nbsp;000 |
| `add.day.label` | Число месяца |
| `add.day.placeholder` | 15 |
| `add.freq.label` | Повтор |
| `add.freq.monthly` | Каждый месяц |
| `add.freq.semi` | Раз в полгода |
| `add.freq.once` | Один раз — в {month_prep} |
| `add.hint.short_month` | В {month_prep} {dim} {dim:день/дня/дней} — платёж придётся на {dim}-е. |
| `add.btn` | Добавить в календарь |
| `add.btn_amount` | Добавить платёж на {amount}&nbsp;₽ |

`add.btn_amount` — когда в поле суммы корректное число, иначе `add.btn`.

### 8.3. «Доход и привычки» (настройки)

| Ключ | Текст |
| --- | --- |
| `settings.title` | Доход и привычки |
| `settings.sub` | Банк знает эти данные из зачислений и операций. Здесь их можно изменить, чтобы проверить прогноз. |
| `settings.sub_manual` | Ручной ввод: прогноз строится только по этим полям и платежам, которые вы добавили. |
| `settings.gross.label` | Зарплата до НДФЛ,&nbsp;₽ в месяц |
| `settings.balance.label` | На карте сейчас,&nbsp;₽ |
| `settings.daily.label` | Траты в день,&nbsp;₽ |
| `settings.daily.hint` | По операциям за 90 дней — в среднем ≈&nbsp;{avg}&nbsp;₽, по выходным больше. Новое значение меняет все дни пропорционально. |
| `settings.daily.hint_manual` | Одно число на каждый день: в ручном режиме истории трат нет. |
| `settings.advance_day.label` | День аванса |
| `settings.salary_day.label` | День зарплаты |
| `settings.theme.label` | Тема |
| `settings.theme.system` | Как в системе |
| `settings.theme.light` | Светлая |
| `settings.theme.dark` | Тёмная |
| `settings.btn` | Пересчитать прогноз |

Блок «Что банк узнаёт» в этом листе — раздел 9, подпись `score.caption_client`.

### 8.4. «О демо» (телефон)

| Ключ | Текст |
| --- | --- |
| `about.title` | О демо |
| `about.text1` | Финкалендарь — календарь денежных событий внутри мобильного банка. Данные приходят из API банка: зачисления работодателя, операции, планы и предодобренные продукты. Клиент ничего не вводит. |
| `about.text2` | Демо-клиент: зарплатный клиент, {gross}&nbsp;₽ до НДФЛ, аванс 25-го, зарплата 10-го. Сегодня — {as_of_full}. Персона вымышленная, суммы условные. |
| `about.source.label` | Источник данных |
| `about.source.api` | API банка (демо) |
| `about.source.manual` | Ручной ввод |
| `about.api_btn` | Показать ответ API |
| `about.try.title` | Что попробовать |
| `about.note` | Действия в демо ничего не оформляют. Цены и проценты партнёров — условные. |
| `about.ok` | Понятно |

Пункты «Что попробовать» и счётчик — раздел 10.

### 8.5. Ответ API

| Ключ | Текст |
| --- | --- |
| `api.title` | Ответ API банка (демо) |
| `api.sub` | {tx_count} {tx_count:операция/операции/операций}, счета, расписание выплат, планы и предодобренные продукты на {as_of}. Структура условная. |
| `api.show` | Показать ответ API |
| `api.hide` | Скрыть ответ API |
| `api.close` | Закрыть |

## 9. «Что банк узнаёт»

| Ключ | Текст |
| --- | --- |
| `score.title` | Что банк узнаёт |
| `score.obligations.label` | Регулярные обязательства |
| `score.obligations.value` | {confirmed} из {recognized} подтверждены |
| `score.on_time.label` | Платежи вовремя за 90 дней |
| `score.on_time.value` | {on_time} из {expected} · {pct}&nbsp;% |
| `score.on_time.none` | За 90 дней ожидаемых платежей нет |
| `score.income.label` | Стабильность дохода |
| `score.income.value` | {p_on_time} из {p_expected} {p_expected:выплата/выплаты/выплат} в ожидаемый день |
| `score.income.sum_ok` | суммы совпали с расчётом |
| `score.income.sum_dev` | суммы отличались от расчёта в среднем на {dev_pct}&nbsp;% |
| `score.caption_panel` | Эти признаки идут в кредитный скоринг — клиент получает точнее ставку и лимит. Решение по кредиту банк принимает отдельно. |
| `score.caption_client` | Эти признаки идут в кредитный скоринг — вы получаете точнее ставку и лимит. Решение по кредиту банк принимает отдельно. |
| `score.hint` | Подтвердите платёж в блоке «Банк нашёл» — подтверждённых обязательств станет больше. |
| `score.manual` | Признаков нет: в ручном режиме банк не видит операций. |

`score.income.sum_ok` — если среднее отклонение меньше 1&nbsp;%, иначе `score.income.sum_dev`. `score.caption_panel` — в левой панели и «О демо» (для жюри), `score.caption_client` — в листе «Доход и привычки».

## 10. Левая панель (десктоп)

| Ключ | Текст |
| --- | --- |
| `panel.title` | Финкалендарь |
| `panel.p1` | Календарь денежных событий внутри мобильного банка. Данные приходят из API банка — зачисления работодателя, регулярные платежи, планы и предодобренные продукты. Клиент ничего не вводит: ручной ввод — запасной путь. |
| `panel.p2` | Демо-клиент: зарплатный клиент, {gross}&nbsp;₽ до НДФЛ, аванс 25-го, зарплата 10-го. Сегодня — {as_of_full}. Персона вымышленная, суммы условные. |
| `panel.source.label` | Источник данных |
| `panel.source.api` | API банка (демо) |
| `panel.source.manual` | Ручной ввод |
| `panel.api_btn` | Показать ответ API |
| `panel.try.title` | Что попробовать |
| `try.1` | Найдите день с красной чертой — {gap_date}. Нажмите на него: банк покажет остаток и причину. |
| `try.1_nogap` | Откройте вкладку «Год» и сравните аванс по месяцам. |
| `try.2` | В карточке «Денег может не хватить» сравните три варианта. Подключите лимит или перенесите аренду — график пересчитается. |
| `try.3` | Подтвердите платёж в блоке «Банк нашёл» — в «Что банк узнаёт» станет больше подтверждённых обязательств. |
| `try.4` | Откройте «Предложения»: к отпускным {vac_date} — только услуги партнёров и накопления, без кредита. |
| `try.4_partners` | Откройте «Предложения»: к отпускным {vac_date} — только услуги партнёров, без кредита. |
| `panel.counter.title` | События для метрик |
| `panel.counter.total` | Событий в журнале: {n} |
| `panel.counter.offers` | Офферы: показано {shown} · открыто {opened} · принято {accepted} |
| `panel.counter.recurring` | Регулярные платежи: подтверждено {confirmed_n} · скрыто {hidden_n} |
| `panel.counter.manual` | Добавлено вручную: {n} |
| `panel.counter.careful` | Нарушений правила «аккуратно»: {n} |
| `panel.counter.journal` | Журнал событий |
| `panel.counter.empty` | Пока событий нет — нажмите что-нибудь в демо. |
| `panel.counter.note` | Счётчик этого сеанса демо, не результаты пилота. |
| `panel.theme.label` | Тема |
| `panel.note` | Действия в демо ничего не оформляют. Цены и проценты партнёров — условные. |

`try.1` берёт `{gap_date}` из модели; если разрывов нет — `try.1_nogap`. Если `panel.counter.careful` больше 0, строка красная (`--bad`).

## 11. Тосты

Тост короткий — до 70 символов, без точки в конце; длинные формулировки остаются в карточке.

| Ключ | Когда | Текст |
| --- | --- | --- |
| `toast.loaded` | после загрузки (по желанию) | Банк построил календарь по данным на {as_of} |
| `toast.limit.accept` | принят лимит | Банк подключил лимит {limit}&nbsp;₽ до {payday} |
| `toast.limit.cancel` | лимит отключён | Банк отключил лимит. Прогноз пересчитан |
| `toast.move.accept` | перенос | {name} в прогнозе — {new_date}. Договоритесь с получателем |
| `toast.move.cancel` | перенос отменён | Вернули {old_date}. Прогноз пересчитан |
| `toast.cut.accept` | лимит трат | Прогноз пересчитан: до {payday} — до {cap}&nbsp;₽ в день |
| `toast.cut.accept_from` | лимит трат не с завтрашнего дня | Прогноз пересчитан: с {from} до {payday} — до {cap}&nbsp;₽ в день |
| `toast.cut.cancel` | лимит трат снят | Вернули обычные траты. Прогноз пересчитан |
| `toast.inst.accept` | рассрочка | Банк оформил рассрочку: {months} мес. по {monthly}&nbsp;₽ |
| `toast.inst.cancel` | рассрочка отменена | Рассрочку отменили. Прогноз пересчитан |
| `toast.save.accept` | копилка | Банк создал копилку: {per}&nbsp;₽ с каждой выплаты до {date} |
| `toast.save.cancel` | копилка отменена | Копилку отменили. Прогноз пересчитан |
| `toast.save.reduce` | взнос уменьшен | Теперь копилка — {per_safe}&nbsp;₽ с выплаты |
| `toast.insurance.accept` | страховка | Банк передал заявку партнёру: страховка за {price}&nbsp;₽ |
| `toast.travel.accept` | кешбэк на поездку | Банк подключил кешбэк {pct}&nbsp;% на билеты и отели |
| `toast.fx.accept` | обмен валюты | Банк напомнит об обмене валюты {remind_date} |
| `toast.income_save.accept` | отложить из отпускных | {vac_date} банк отложит {amount}&nbsp;₽ на накопительный счёт |
| `toast.busy.accept` | кешбэк в дни трат | Банк подключил кешбэк {pct}&nbsp;% {weekday_dat_pl} |
| `toast.partner.cancel` | отмена партнёрского | Отменили: {title} |
| `toast.decline` | «Не сейчас» | Скрыли предложение. Вернуть можно в «Предложениях» |
| `toast.restore` | «Вернуть» | Предложение снова в списке |
| `toast.recurring.confirm` | «Подтвердить» | Подтверждено: {name_lc}, {day}-го числа |
| `toast.recurring.hide` | «Скрыть» | Скрыли: банк не учитывает «{name}» в прогнозе |
| `toast.manual.save` | платёж добавлен | «{name}» — в календаре и в прогнозе |
| `toast.manual.delete` | платёж удалён | Платёж удалён из календаря |
| `toast.settings` | настройки сохранены | Банк пересчитал прогноз |
| `toast.source_api` | источник — API | Источник — данные банка |
| `toast.source_manual` | источник — ручной | Ручной ввод: календарь видит только то, что вы ввели |
| `toast.theme` | смена темы | Тема: {theme_name} |

`{theme_name}` — «как в системе», «светлая», «тёмная»; `{title}` — заголовок оффера из ленты.

## 12. Ошибки форм

Ошибка — под полем, цветом `--bad`, 13&nbsp;px; поле получает `aria-invalid="true"` и `aria-describedby` на текст ошибки.

| Ключ | Поле | Текст |
| --- | --- | --- |
| `err.add.name` | название пустое | Укажите название платежа |
| `err.add.name_long` | больше 40 символов | Название — до 40 символов |
| `err.add.amount` | сумма пустая или ≤ 0 | Укажите сумму больше нуля |
| `err.add.amount_format` | не число | Сумма — только цифры, например 5&nbsp;000 |
| `err.add.day` | число вне 1–31 | Число месяца — от 1 до 31 |
| `err.settings.gross` | зарплата ≤ 0 | Укажите зарплату больше нуля |
| `err.settings.balance` | остаток не число | Укажите остаток на карте — можно с минусом |
| `err.settings.daily` | траты < 0 | Траты в день не могут быть отрицательными |
| `err.settings.days` | день выплаты вне 1–31 | Дни выплат — от 1 до 31 |
| `err.settings.same_day` | аванс и зарплата в один день | Аванс и зарплата не могут приходиться на один день |
| `err.offer` | действие не выполнилось (в демо не наступает) | Не получилось. Попробуйте ещё раз |

## 13. Пустые состояния

| Ключ | Где | Текст |
| --- | --- | --- |
| `empty.no_gaps` | «Месяц», нет разрывов до конца года | см. `month.ok.title`, `month.ok.text` |
| `empty.found_done` | «Банк нашёл» разобран | см. `found.done` (показать один раз, затем блок скрыть) |
| `empty.day` | день без событий | см. `day.empty` |
| `empty.past_month` | прошлый месяц | см. `month.hero.past` |
| `offers.empty.all` | в «Предложениях» нет ничего | Предложения появляются к событиям календаря: нехватка до выплаты, крупный платёж, отпускные. Сейчас таких событий нет. |
| `offers.empty.new` | фильтр «Новые» пуст | Новых предложений нет. |
| `offers.empty.accepted` | фильтр «Принятые» пуст | Вы пока ничего не подключали. |
| `offers.empty.hidden` | фильтр «Скрытые» пуст | Скрытых предложений нет. |
| `offers.empty.manual` | ручной режим | Предложения появляются к событиям из данных банка. В ручном режиме их нет. |
| `empty.manual_month` | ручной режим без платежей | см. `manual.banner.*` |
| `empty.journal` | журнал событий пуст | см. `panel.counter.empty` |
| `empty.api_error` | ошибка загрузки | см. `load.error.*` |

## 14. aria-label и подсказки для экранных чтецов

| Ключ | Элемент | Текст |
| --- | --- | --- |
| `aria.prev` | стрелка назад | Предыдущий месяц |
| `aria.next` | стрелка вперёд | Следующий месяц |
| `aria.settings` | настройки | Доход и привычки |
| `aria.info` | «О демо» | О демо |
| `aria.fab` | «+» | Добавить платёж вручную |
| `aria.tabs` | таб-бар | Разделы календаря |
| `aria.sheet_close` | закрытие листа | Закрыть |
| `aria.chart` | график прогноза | График прогноза остатка по дням {month_gen}: минимум {min}&nbsp;₽ {min_date} |
| `aria.ring` | кольцо аванса | Доля рабочих дней в первой половине месяца: {pct}&nbsp;% |
| `aria.day` | ячейка дня | {d}&nbsp;{month_gen}, {weekday}. {char_full}. {events}. {forecast} |
| `aria.day.events` | часть `{events}` | Поступление: {payout}, {amount}&nbsp;₽ / Платёж: {name_lc}, {amount}&nbsp;₽ / Найдено банком: {name_lc}, {amount}&nbsp;₽ / Событий нет |
| `aria.day.forecast` | часть `{forecast}` | Прогноз на конец дня: {balance}&nbsp;₽ / Прогноз: не хватит, {balance}&nbsp;₽ / Прогноза нет |
| `aria.day.save_pay` | часть `{events}`: оплата из копилки | Платёж: {name_lc} из копилки, {amount}&nbsp;₽; поступление: доход по копилке, {back}&nbsp;₽ / Платёж: {name_lc} из копилки, {amount}&nbsp;₽; поступление: остаток копилки и доход, {back}&nbsp;₽ / Платёж: {name_lc}, {amount}&nbsp;₽: из копилки {saved}&nbsp;₽, с карты {card}&nbsp;₽ |
| `aria.day.inst_pay` | часть `{events}`: платёж по рассрочке | Платёж: {name_lc}, {amount}&nbsp;₽ — платит банк по рассрочке |
| `aria.year_row` | строка «Года» | {month}: аванс ≈&nbsp;{advance}&nbsp;₽, минимум прогноза {min}&nbsp;₽. Открыть месяц |
| `aria.term` | срок рассрочки | Срок рассрочки: {months} {months:месяц/месяца/месяцев} |
| `aria.filter` | фильтр ленты | Показать: {filter_name}, {n} |
| `aria.source` | переключатель источника | Источник данных |
| `aria.theme` | переключатель темы | Тема оформления |
| `aria.why` | «Почему я это вижу» | Почему я это вижу: {title} |
| `aria.loading` | контейнер при загрузке | Получаем данные из банка |
| `aria.counter` | счётчик | Событий для метрик в этом сеансе: {n} |

`{char_full}` — полная форма из раздела 4 («Много трат», «Обычный день»).

## 15. Примеры расчёта (условно, для проверки формул — не текст интерфейса)

Ставки — из `data/mock-bank-api.json` (`rate_apr` 0,29, `acc-save.rate` 0,14), формулы — `docs/assumptions.md` A-4…A-6, C-5, C-6, C-8. Суммы и даты потребностей посчитаны вручную по правилам `docs/04-demo-spec.md`, 9.14; в интерфейсе — значения модели.

**Кредитный лимит (A-5, C-8), условно.** Самая низкая точка разрыва — ≈&nbsp;−12&nbsp;887&nbsp;₽ → лимит 13&nbsp;000&nbsp;₽; срок — с 1 по 10&nbsp;ноября, 9 дней. Стоимость = 13&nbsp;000 × 0,29 × 9 / 365 = 92,96 → «≈&nbsp;93&nbsp;₽ за 9 дней». Кнопка: «Подключить лимит на 13&nbsp;000&nbsp;₽».

**Рассрочка (A-4, C-5), условно.** Сумма 120&nbsp;000&nbsp;₽, ставка в месяц r = 0,29 / 12 ≈ 0,024167, платёж = S × r / (1 − (1 + r)^−n):

| Срок | Платёж в месяц | Всего | Переплата |
| --- | --- | --- | --- |
| 3 месяца | ≈&nbsp;41&nbsp;949&nbsp;₽ | ≈&nbsp;125&nbsp;847&nbsp;₽ | ≈&nbsp;5&nbsp;847&nbsp;₽ |
| 6 месяцев | ≈&nbsp;21&nbsp;725&nbsp;₽ | ≈&nbsp;130&nbsp;350&nbsp;₽ | ≈&nbsp;10&nbsp;350&nbsp;₽ |
| 12 месяцев | ≈&nbsp;11&nbsp;640&nbsp;₽ | ≈&nbsp;139&nbsp;680&nbsp;₽ | ≈&nbsp;19&nbsp;680&nbsp;₽ |

Точные значения: 41&nbsp;948,7; 21&nbsp;725,3; 11&nbsp;639,5&nbsp;₽. Первый платёж — 10&nbsp;января 2027, через месяц после оплаты обучения (C-5). Модель округляет платёж до рубля и считает «всего» как платёж × срок; у 12 месяцев значение на границе округления, поэтому допустима разница в 1&nbsp;₽ на платёж и 12&nbsp;₽ на переплату.

**Копилка (A-6, C-6), условно.** До 10&nbsp;декабря 3 выплаты: 23&nbsp;октября, 10 и 25&nbsp;ноября. Взнос = 120&nbsp;000 / 3 = 40&nbsp;000&nbsp;₽. Доход = 40&nbsp;000 × 0,14 × (48 + 30 + 15) / 365 ≈ 1&nbsp;427&nbsp;₽. Эффект: с копилкой остаток уходит в минус 26&nbsp;октября — карточка показывает `savings.effect_bad`. После «Откладывать по 500&nbsp;₽» к платежу накопится 1&nbsp;500&nbsp;₽, доход ≈&nbsp;18&nbsp;₽: эффект пересчитывается — `savings.effect_ok_left` с 1&nbsp;ноября (минус есть и без копилки), карточка-статус — `month.big.accepted.save.text_partial`: из копилки 1&nbsp;518&nbsp;₽, с карты 118&nbsp;482&nbsp;₽. Взнос 23&nbsp;октября углубляет разрыв 1–9&nbsp;ноября до −13&nbsp;387&nbsp;₽, но лимит считается без него: 12&nbsp;887 → 13&nbsp;000&nbsp;₽, ≈&nbsp;93&nbsp;₽ за 9 дней, с лимитом минимум −387&nbsp;₽ — строка `month.gap.limit.partial_save` (C-39).

**Лимит трат (C-4), условно.** До зарплаты 10&nbsp;ноября 29 дней; при 850&nbsp;₽ в день остаток 9&nbsp;ноября ≈&nbsp;1&nbsp;363&nbsp;₽ (≥ 500&nbsp;₽ буфера), при 900&nbsp;₽ — уже минус. Кнопка: «Тратить до 850&nbsp;₽ в день».

**Кешбэк на поездку (C-7), условно.** 5&nbsp;% от 38&nbsp;500&nbsp;₽ (траты `travel` 21&nbsp;июля) ≈ 1&nbsp;925&nbsp;₽.

## 16. Проверка тона и правила «кредит не навязывается»

Проверены все шаблоны разделов 1–15.

| Правило | Как выполнено | Где |
| --- | --- | --- |
| Кредит только при нехватке или платеже ≥ 50&nbsp;000&nbsp;₽ | шаблоны кредита есть только у `gap` и `big_payment`; у `income`, `busy_day` и минуса из-за копилки — только партнёрские, накопительные и бесплатные варианты; пояснения прямо говорят «кредит к поступлениям / на повседневные траты / под копилку банк не предлагает» | 3.2–3.4, 5.6–5.11, 6 |
| Рядом всегда бесплатная альтернатива | у лимита в той же карточке — перенос и лимит трат, в листе — строка «Без кредита: …»; у рассрочки — копилка в карточке и в листе; если бесплатного варианта нет совсем — кредита тоже нет (C-17), а карточка говорит `month.gap.no_free` с оценкой «даже при 300&nbsp;₽ в день…», а не пустое место | 3.2, 3.3, 5.1, 5.4 |
| Стоимость названа до нажатия | строка `*.cost` стоит над кнопкой на карточке «Месяца», в ленте и в листе; у кредита — рубли, срок, ставка и «условно» | 3.2, 3.3, 5.1, 5.4 |
| Продукт назван прямо | «кредитный лимит», «рассрочка», «переплата», «проценты»; эвфемизмов нет | везде |
| Отказ без давления | «Не сейчас» — кнопка того же размера; после отказа — нейтральная строка «Лимит скрыт» с кнопкой «Вернуть лимит»; тост «Скрыли предложение» без упрёков | 3.2, 3.3, 11 |
| Нет обещаний одобрения | ни «одобрено», ни «одобрим»; в «Что банк узнаёт» — «решение по кредиту банк принимает отдельно»; «предодобренные продукты» — только как описание данных API в текстах для жюри (панель, «О демо», ответ API) | 8.4, 8.5, 9, 10 |
| Кнопка называет действие с суммой | «Подключить лимит на {limit}&nbsp;₽», «Оформить рассрочку на {amount}&nbsp;₽», «Копить по {per}&nbsp;₽ с выплаты», «Тратить до {cap}&nbsp;₽ в день», «Оформить страховку за {price}&nbsp;₽», «Добавить платёж на {amount}&nbsp;₽» | 3, 5, 8.2 |
| Нет восклицательных знаков | ни одного «!» в шаблонах | весь файл |
| Активный залог | «Банк подключил», «Банк пересчитал», «Банк передал заявку», «Скрыли предложение»; страдательные причастия — только в статусах («принято», «скрыто») и в коротких подписях | 3, 11 |
| «вы» со строчной | везде | весь файл |

Стоп-лист (не используется ни в одном шаблоне): «выгодно», «выгоднее всего», «лучшее предложение», «успейте», «только сегодня», «спешите», «не упустите», «уникальн…», «эксклюзивн…», «специально для вас», «мгновенно», «всего за», «гарантир…», «одобрено», «одобрим», «деньги до зарплаты», «легко и быстро», «!». Слово «бесплатно» используется только как описание стоимости некредитного варианта.

## 17. Словарь

### 17.1. Платежи и выплаты

| id | `{name}` | `{name_lc}` | `{name_acc}` | Источник в API |
| --- | --- | --- | --- | --- |
| `rent` | Аренда квартиры | аренда квартиры | аренду | «Перевод физлицу (арендодатель)», `rent` |
| `utilities` | ЖКУ | ЖКУ | ЖКУ | «ЕИРЦ / УК…», `utilities` |
| `telecom` | Мобильная связь | мобильная связь | мобильную связь | «Оператор связи», `telecom` |
| `cinema` | Онлайн-кинотеатр | онлайн-кинотеатр | онлайн-кинотеатр | «Онлайн-кинотеатр», `subscriptions` |
| `fitness` | Фитнес-клуб | фитнес-клуб | фитнес-клуб | «Фитнес-клуб», `sport` |
| `education` | Оплата обучения | оплата обучения | оплату обучения | `planned` (`recurring_bill`) |

Названия контрагентов из API (вуз, управляющая компания) в интерфейсе не показываем — только общие названия из этой таблицы.

| Выплата | `{payout_cap}` | `{payout}` | `{payout_gen}` |
| --- | --- | --- | --- |
| аванс | Аванс | аванс | аванса |
| зарплата | Зарплата | зарплата | зарплаты |
| отпускные | Отпускные | отпускные | отпускных |

Согласование: «{payout} придёт» — для отпускных «придут»: модель выбирает глагол по числу («аванс придёт», «зарплата придёт», «отпускные придут»).

### 17.2. Дни недели

| Короткое | `{weekday}` | `{weekday_acc}` | `{weekday_dat_pl}` |
| --- | --- | --- | --- |
| пн | понедельник | в понедельник | по понедельникам |
| вт | вторник | во вторник | по вторникам |
| ср | среда | в среду | по средам |
| чт | четверг | в четверг | по четвергам |
| пт | пятница | в пятницу | по пятницам |
| сб | суббота | в субботу | по субботам |
| вс | воскресенье | в воскресенье | по воскресеньям |

Несколько дней: «по субботам и воскресеньям», «по понедельникам, средам и пятницам».

### 17.3. Месяцы

| `{month}` | `{month_gen}` | `{month_prep}` |
| --- | --- | --- |
| Январь | января | январе |
| Февраль | февраля | феврале |
| Март | марта | марте |
| Апрель | апреля | апреле |
| Май | мая | мае |
| Июнь | июня | июне |
| Июль | июля | июле |
| Август | августа | августе |
| Сентябрь | сентября | сентябре |
| Октябрь | октября | октябре |
| Ноябрь | ноября | ноябре |
| Декабрь | декабря | декабре |

`{travel_month_prep}` — месяц прошлых трат `travel` в предложном падеже («июле»).

### 17.4. Формы после числа

| Слово | 1 | 2–4 | 5–20, 0 |
| --- | --- | --- | --- |
| день | день | дня | дней |
| месяц | месяц | месяца | месяцев |
| выплата | выплата | выплаты | выплат |
| списание | списание | списания | списаний |
| операция | операция | операции | операций |
| предложение | предложение | предложения | предложений |
| раз | раз | раза | раз |

Правило: последние две цифры 11–14 → третья форма; иначе последняя цифра 1 → первая, 2–4 → вторая, остальные → третья (функция `plural` из v1).
