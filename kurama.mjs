// Курама: опрос группы, входящие, вопросы команды, дайджест и дейлик работают кодом мода /team из mod/hooks этого репозитория
// (файлы состояния остаются в ~/.claude), а решает и говорит модель. Трекер (опрос назначений, лента доски) — тот же код мода, но от имени Тобирамы: forTora. Файлы общие, поэтому чаты Claude получают ответы как раньше.
// Опрашивает тот, кто держит lock.json. Программа умерла — через 15 с опрос забирает любой открытый чат Claude.
import { mkdirSync, openAsBlob, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ask } from './ai.mjs'
import { called, CLAUDE, readJson, writeJson } from './bots.mjs'
import { tool, toolsFor } from './tools.mjs'

const SID = 'tg-bots'
const LOCK = 'team-status/tg/lock.json'
const MB20 = 20 * 1024 * 1024
const sleep = ms => new Promise(r => setTimeout(r, ms))

export async function loadMod(dir = join(dirname(fileURLToPath(import.meta.url)), 'mod/hooks')) {
  // в моде импорты без расширения: './naruto' → './naruto.ts'
  registerHooks({ resolve: (spec, ctx, next) => next(/^\.\/[\w-]+$/.test(spec) && ctx.parentURL?.endsWith('.ts') ? `${spec}.ts` : spec, ctx) })
  const [telegram, tracker, naruto, standup] = await Promise.all(['telegram', 'tracker', 'naruto', 'standup'].map(f => import(pathToFileURL(join(dir, `${f}.ts`)).href)))
  return { ...telegram, trackerPoll: tracker.trackerPoll, narutoPoll: naruto.narutoPoll, askNaruto: naruto.askNaruto, standupPoll: standup.standupPoll }
}

// То, что моду даёт Claude Code: файлы, сеть, модель
export function makeIo({ dir = CLAUDE, key, model }) {
  const why = e => String(e?.cause?.code ?? e?.name ?? 'ошибка') // без адреса: в нём токен
  return {
    dir: dir.replace(/\\/g, '/'),
    read: async p => readFileSync(p, 'utf8'),
    bytes: async p => new Uint8Array(readFileSync(p)),
    write: async (p, text) => {
      mkdirSync(dirname(p), { recursive: true })
      const tmp = `${p}.${SID}.tmp`
      writeFileSync(tmp, text)
      // Windows не даёт заменить файл, пока его читает чат Claude: ждём
      for (let i = 0; ; i++) {
        try {
          return renameSync(tmp, p)
        } catch (e) {
          if (i > 20) throw e
          await sleep(20)
        }
      }
    },
    list: async p => {
      try {
        return readdirSync(p).map(name => ({ name, mtimeMs: statSync(join(p, name), { throwIfNoEntry: false })?.mtimeMs }))
      } catch {
        return []
      }
    },
    fetch: async (url, init) => {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
      return { status: r.status, ok: r.ok, text: await r.text() }
    },
    complete: (prompt, _max) => ask({ key, model, system: '', messages: [{ role: 'user', content: prompt }], tools: [] }).catch(() => ''),
    now: () => Date.now(),
    random: () => Math.random(),
    download: async (url, dest, headers = {}) => {
      try {
        const r = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) })
        if (!r.ok) return `код ${r.status}`
        if (Number(r.headers.get('content-length')) > MB20) return 'файл больше 20 МБ'
        const body = Buffer.from(await r.arrayBuffer())
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, body)
        return ''
      } catch (e) {
        return why(e)
      }
    },
    upload: async (url, fields, file) => {
      try {
        const form = new FormData()
        for (const [k, v] of Object.entries(fields)) form.set(k, v)
        form.set('document', await openAsBlob(file), basename(file))
        const r = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) })
        return r.ok ? '' : `код ${r.status}`
      } catch (e) {
        return why(e)
      }
    },
  }
}

// Мод берёт токен Telegram только из team-telegram.json (токен Курамы). Для опроса Трекера подставляем токен Тобирамы: всё уйдёт от него.
export const forTora = (io, token) => ({ ...io, read: async p => (p.endsWith('/team-telegram.json') ? JSON.stringify({ token }) : io.read(p)) })

// Мод сам шлёт подтверждения в группу («Принято, №12»). Здесь их перехватываем: их отдаст модель, своими словами.
const quiet = (io, out) => ({
  ...io,
  fetch: async (url, init) => {
    if (!url.endsWith('/sendMessage')) return io.fetch(url, init)
    out.push(JSON.parse(init.body).text)
    return { status: 200, ok: true, text: '{"ok":true,"result":{"message_id":0}}' }
  },
})

// asked — обращение в группе (Asked мода); в личке его нет, и входящих там тоже нет
export function kuramaTools({ mod, io, cfg, who, remember, asked, done = [] }) {
  const run = async job => {
    const out = []
    await job(quiet(io, out))
    done.push(...out)
    return out.join('\n') || 'Уже сделано раньше, второй раз не записал'
  }
  const s = { type: 'string' }
  return [
    ...toolsFor('kurama', { who, remember }),
    tool('naruto_report', 'Прислать в группу отчёт, на какой серии «Наруто» Саша. Уйдёт отдельным сообщением в течение пары минут.', {}, () => mod.askNaruto(io)),
    ...(asked
      ? [
          tool(
            'inbox_add',
            'Записать это сообщение во входящие команды разработки: что-то сломано (bug) или нужна новая возможность либо улучшение (feature) в рабочем продукте (кабинет, DSP, лендинги). Текст, цитату и вложения сообщения программа возьмёт сама. Всё рабочее, что просят сделать, записывай, даже если сказано невежливо или неполно; болтовню, вопросы к тебе и личные дела — нет.',
            { kind: { type: 'string', enum: ['bug', 'feature'] } },
            ({ kind }) => run(q => mod.act(q, cfg, kind === 'bug' ? 'bug' : 'feature', asked)),
          ),
          ...(asked.ideas ? [tool('idea_add', 'Записать это сообщение в идеи на будущее: человек просит именно отложить, а не сделать.', {}, () => run(q => mod.act(q, cfg, 'idea', asked)))] : []),
          ...(asked.channels.length
            ? [
                tool('pass_to_chat', 'Передать это сообщение в рабочий чат Claude, если человек просит передать или переслать его туда.', { chat: { type: 'string', enum: asked.channels } }, ({ chat }) =>
                  asked.channels.includes(chat) ? run(q => mod.act(q, cfg, { channel: chat }, asked)) : 'Нет такого чата',
                ),
              ]
            : []),
        ]
      : []),
    ...(who === 'me' || who === 'katya'
      ? [
          tool(
            'calendar_add',
            `Записать в личный календарь ${who === 'katya' ? 'Кати: задача, дело, ' : 'Саши: '}reminder (просит напомнить или назван срок), event (встреча, событие), journal (хочет прочитать или посмотреть, без срока). Не сказано, когда, — спроси.`,
            { type: { type: 'string', enum: ['event', 'reminder', 'journal'] }, title: s, at: { type: 'string', description: 'ISO со смещением: 2026-12-20T10:00:00+03:00; для journal не нужен' }, url: s, category: { type: 'string', enum: ['book', 'movie', 'series', 'anime', 'fanfic'] } },
            async a => {
              const text = await mod.calendarTool(io, a, who === 'katya' ? 'katya' : undefined)
              done.push(text)
              return text
            },
          ),
          // /api/done ищет по словам без владельца: Катя могла бы закрыть Сашино дело, поэтому свои она отмечает у Шизуне
          who === 'katya'
            ? tool('calendar_done', 'Отметить напоминание Кати выполненным.', {}, async () => 'НЕ отмечено: Катины дела отмечает Шизуне, напиши ей «сделала: …».')
            : tool('calendar_done', 'Отметить напоминание Саши выполненным. query — слова из его названия.', { query: s }, async ({ query }) => {
            const c = await mod.readCalendar(io)
            if (!c) return 'Календарь не настроен'
            // msgId у сайта — ключ от повторов: свой на каждый вызов, иначе второе дело из одной фразы не отметится
            return query?.trim() ? run(q => mod.calendarDone(q, cfg, c, { msgId: String(Date.now()), query }, query, 0)) : 'Нужны слова из названия'
          }),
        ]
      : [
          // без него модель обещает напомнить и не напоминает
          tool('reminder_add', 'Записать напоминание или событие для этого человека.', { title: s }, async () => 'НЕ записано: календарь и напоминания у тебя только для Саши и Кати. С напоминаниями помогает Шизуне.'),
        ]),
  ]
}

// Номер входящего люди называют потом в чатах: он обязан быть в ответе, даже если модель его забыла или сбилась
export const keepFacts = (text, done) => {
  const lost = done.filter(d => (d.match(/№\d+/g) ?? []).some(n => !text.includes(n)))
  return lost.length ? `${lost.join('\n')}\n${text}` : text
}

export function makeMind({ mod, io, bot, room, log }) {
  return {
    hear: m => void bot.handle(m),
    called: m => !m.from?.is_bot && called(bot, m),
    think: async (cfg, asked) => {
      const done = []
      try {
        await bot.reply(asked.m, asked.who, 'ask', ctx => kuramaTools({ mod, io, cfg, who: asked.who, asked, done, ...ctx }), t => keepFacts(t, done))
      } catch (e) {
        log(`kurama: ${e.message}`)
        // не ушло из-за сети: подтверждения мод дошлёт сам
        if (done.length) await mod.reply(io, cfg, done.join('\n'), asked.m.message_id).catch(() => {})
      }
    },
  }
}

export async function runKurama({ bot, room, key, model, log, toraToken }) {
  const mod = await loadMod()
  const io = makeIo({ key, model })
  for (;;) {
    try {
      log(`kurama: на связи как @${(await bot.hello()).username}`)
      break
    } catch {
      await sleep(30_000)
    }
  }
  const mind = makeMind({ mod, io, bot, room, log })
  const file = join(CLAUDE, LOCK)
  // без await между чтением и записью: иначе затёрли бы offset, который как раз сохраняет опрос
  const hold = async () => {
    const lock = readJson(file, null)
    if (lock?.sid !== SID) log('kurama: забираю опрос группы')
    writeJson(file, { seen: { chats: [], users: [] }, ...lock, sid: SID, ts: Date.now() })
  }
  // каждое дело само по себе: зависший дайджест не держит опрос
  const every = (ms, name, job, who = 'kurama') => {
    let busy = false
    let said = ''
    const go = async () => {
      if (busy) return
      busy = true
      try {
        await job()
        said = ''
      } catch (e) {
        if (e.message !== said) log(`${who}: ${name}: ${(said = e.message)}`)
      } finally {
        busy = false
      }
    }
    void go()
    setInterval(go, ms)
  }
  await hold().catch(() => {})
  every(4000, 'замок', hold) // модель может думать дольше 15 с, замок за это время протух бы
  every(3000, 'опрос', () => mod.lead(io, SID, async () => bot.username, mind))
  every(3000, 'итоги дня', () => mod.digest(io, SID))
  every(3000, 'Трекер', () => mod.trackerPoll(forTora(io, toraToken), SID), 'tobirama')
  every(3000, '«Наруто»', () => mod.narutoPoll(io, SID))
  every(3000, 'дейлик', () => mod.standupPoll(io, SID))
}
