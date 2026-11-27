export type Turn = {
  id: string
  text: string
  speakerId?: string
  startMs?: number
  endMs?: number
}

export type Analysis = {
  revision: number
  summary: string
  summaryTurnIds: readonly string[]
  questions: readonly {
    turnIds: readonly [string, string]
    topic: string
    question: string
  }[]
}

export type EngineReadiness = {
  analysis: boolean
  recording: boolean
  transcription: boolean
  downloadBytes?: number
}

export interface MeetingEngine {
  prepare(): Promise<EngineReadiness>
  startCapture(meetingId: string): Promise<void>
  stopCapture(): Promise<{ audioId: string; durationMs: number }>
  transcribe(audioId: string): Promise<readonly Turn[]>
  analyze(turns: readonly Turn[], revision: number): Promise<Analysis>
  playRange(audioId: string, startMs: number, endMs: number): Promise<void>
  stopPlayback(): Promise<void>
  purgeMedia(meetingId: string): Promise<void>
}
