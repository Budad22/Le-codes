import type { Analysis, Turn } from "../contracts/meeting-engine"
import type { Speaker } from "./dialogue"

type Example = {
  title: string
  audio: string
  speakers: [string, string]
  lines: readonly [Speaker, string][]
  summary: string
  questions: readonly { at: [number, number]; text: string }[]
}

export const examples: readonly Example[] = [
  {
    title: "Учебное заседание",
    audio: asset("../../assets/examples/camera-recording.mp3"),
    speakers: ["Судья","Свидетель"],
    lines: [
      [0,"Исследуем запись с камеры подъезда."],
      [1,"Сначала я сказал, что посетитель вышел через дверь со двора."],
      [0,"Что вы увидели при повторном просмотре?"],
      [1,"При повторном просмотре мне показалось, что он вышел через главный вход."],
      [0,"Ранее вы указали 18:40. Это время события?"],
      [1,"На отметке записи я вижу 18:50."],
      [0,"Сверим время с оригиналом записи."],
      [1,"Я смогу уточнить это на следующем заседании."],
    ],
    summary: "Суд просмотрел запись. Показания о выходе посетителя различаются. Время события предстоит сверить с оригиналом.",
    questions: [
      { at: [1,3], text: "Через какую дверь вышел посетитель?" },
      { at: [4,5], text: "В какое время посетитель вышел?" },
    ],
  },
  {
    title: "Исследование документов",
    audio: asset("../../assets/examples/document-review.mp3"),
    speakers: ["Судья","Представитель"],
    lines: [
      [0,"Исследуем акт приёма работ. Какой экземпляр приложен к делу?"],
      [1,"В материалах электронная копия акта. Я не уверен, что на ней есть подпись подрядчика."],
      [0,"Оригинал акта есть у стороны?"],
      [1,"Оригинал остался в архиве. Я уточню, когда смогу его представить."],
    ],
    summary: "Суд исследовал электронную копию акта. Представитель сообщил, что оригинал находится в архиве. Наличие подписи и срок представления оригинала требуют уточнения.",
    questions: [
      { at: [0,1], text: "Есть ли на акте подпись подрядчика?" },
      { at: [2,3], text: "Когда представитель сможет представить оригинал акта?" },
    ],
  },
  {
    title: "Ходатайство о вызове свидетеля",
    audio: asset("../../assets/examples/witness-motion.mp3"),
    speakers: ["Судья","Представитель"],
    lines: [
      [0,"Суд рассматривает ходатайство о вызове свидетеля."],
      [1,"Свидетель присутствовал при передаче ключей и может сообщить, кто их получил."],
      [0,"Уточните, по какому адресу направить извещение."],
      [1,"Я не уверен, что прежний адрес действующий. Контакты нужно проверить."],
    ],
    summary: "Суд рассмотрел ходатайство о вызове свидетеля. Представитель пояснил, какие обстоятельства может подтвердить свидетель. Адрес для извещения предстоит проверить.",
    questions: [
      { at: [2,3], text: "Куда направить извещение свидетелю?" },
    ],
  },
]

export function analyzeExample(turns: readonly Turn[], revision: number): Analysis | null {
  const example = examples.find(item => item.lines.length === turns.length
    && item.lines.every(([, line], i) => line === turns[i].text))
  if (!example) return null
  return {
    revision,
    summary: example.summary,
    summaryTurnIds: turns.map(turn => turn.id),
    questions: example.questions.map(question => ({
      turnIds: [turns[question.at[0]].id, turns[question.at[1]].id],
      topic: example.title,
      question: question.text,
    })),
  }
}
