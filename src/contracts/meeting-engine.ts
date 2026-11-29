export type Turn = {
  id: string
  text: string
  speakerId?: string
  startMs?: number
  endMs?: number
}

export type SummaryPoint = { text: string; turnIds: readonly string[]; section?: string }

export type Analysis = {
  revision: number
  summary: string
  summaryTurnIds: readonly string[]
  summaryPoints?: readonly SummaryPoint[]
  questions: readonly {
    turnIds: readonly [string] | readonly [string, string]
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

/** Optional engine entry point shared by audio recorded in the app and the system picker. */
export type TranscribeAudioFile = (audio: File, active?: () => boolean) => Promise<readonly Turn[]>

export type MeetingProcessing = Pick<MeetingEngine, "prepare" | "analyze"> & {
  transcribeFile: TranscribeAudioFile
}
