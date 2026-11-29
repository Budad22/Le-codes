import type { Analysis, Turn } from "../contracts/meeting-engine"
import type { Speaker } from "./dialogue"

type Example = {
  id: string
  title: string
  audio: string
  speakers: [string, string]
  lines: readonly [Speaker, string][]
  summary: readonly { text: string; at: readonly number[] }[]
  questions: readonly { at: [number, number]; text: string }[]
}

export const examples: readonly Example[] = [
  {
    id: "accounting-exchange",
    title: "Уточнение по аккаунтам",
    audio: asset("../../assets/examples/accounting-exchange.mp3"),
    speakers: ["Участник 1", "Участник 2"],
    lines: [
      [1, "Закрепить сообщение."],
      [0, "А, закрепить сообщение называется заметка, да?"],
      [1, "Нет, просто не заметка, не важно. Закрепить сообщение."],
      [0, "И получается, вот в этом закреплённом сообщении менялась цифра, да?"],
      [1, "Да."],
      [0, "Насколько примерно эта цифра пополнялась каждый день?"],
      [1, "Всегда по-разному."],
      [1, "На две тысячи [неразборчиво] было пополнено."],
      [0, "Это с вас троих, получается, две…"],
      [1, "С него аккаунты только."],
    ],
    summary: [
      { text: "В закреплённом сообщении менялась цифра пополнений.", at: [3, 4] },
      { text: "Сумма пополнений различалась каждый день.", at: [5, 6] },
      { text: "Уточнили, что речь шла об аккаунтах одного человека.", at: [8, 9] },
    ],
    questions: [
      { at: [8, 9], text: "Чьи аккаунты учитывались в пополнениях?" },
      { at: [5, 6], text: "Как менялась сумма ежедневных пополнений?" },
    ],
  },
  {
    id: "hearing-attendance",
    title: "Рассмотрение дела при неполной явке",
    audio: asset("../../assets/examples/hearing-attendance.mp3"),
    speakers: ["Суд", "Участник"],
    lines: [
      [0, "Судом на разрешение ставится вопрос о возможности дальнейшего рассмотрения дела по имеющейся явке. Мнения сторон?"],
      [1, "Я возражаю, считаю, что в отсутствие подсудимого [имя скрыто] начать рассмотрение уголовного дела невозможно."],
      [1, "Кроме того, прошу суд [неразборчиво] запросы в войсковые части, чтобы они предоставили выписки из приказа."],
      [0, "То есть дополнительные?"],
      [1, "Да."],
    ],
    summary: [
      { text: "Суд спросил, можно ли продолжать заседание при имеющейся явке.", at: [0] },
      { text: "Участник возразил из-за отсутствия подсудимого.", at: [1] },
      { text: "Участник попросил направить дополнительные запросы о выписках.", at: [2, 3, 4] },
    ],
    questions: [
      { at: [0, 1], text: "Можно ли продолжить рассмотрение при имеющейся явке?" },
    ],
  },
  {
    id: "hearing-notice",
    title: "Срок получения извещения",
    audio: asset("../../assets/examples/hearing-notice.mp3"),
    speakers: ["Суд", "Участник"],
    lines: [
      [0, "Постановление о назначении судебного заседания когда получили?"],
      [1, "12 июля."],
      [0, "А как получили?"],
      [1, "Мне сначала пришло СМС, ну где-то за дня три, а потом мне пришло извещение на почту."],
      [0, "По почте получили?"],
      [1, "По почте я уже сходил и получил ещё и такое письменное."],
    ],
    summary: [
      { text: "На вопрос о дате получения постановления участник назвал 12 июля.", at: [0, 1] },
      { text: "Участник сначала получил СМС, затем письменное извещение по почте.", at: [2, 3, 4, 5] },
    ],
    questions: [
      { at: [1, 5], text: "К какой из форм извещения относится дата 12 июля?" },
    ],
  },
]

export function exampleRecording(id?: string) {
  const example = examples.find(item => item.id === id)
  return example ? { key: "example-" + example.id, name: example.title + ".mp3", asset: example.audio } : undefined
}

export function analyzeExample(turns: readonly Turn[], revision: number): Analysis | null {
  const example = examples.find(item => item.lines.length === turns.length
    && item.lines.every(([, line], i) => line === turns[i].text))
  if (!example) return null
  return {
    revision,
    summary: example.summary.map(point => point.text).join("\n"),
    summaryTurnIds: turns.map(turn => turn.id),
    summaryPoints: example.summary.map(point => ({ text: point.text, turnIds: point.at.map(index => turns[index].id) })),
    questions: example.questions.map(question => ({
      turnIds: [turns[question.at[0]].id, turns[question.at[1]].id],
      topic: example.title,
      question: question.text,
    })),
  }
}
