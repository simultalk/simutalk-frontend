import { Injectable, NgZone, inject, signal } from '@angular/core';

/** Lo mínimo de la Web Speech API que usamos (no viene tipada en TypeScript). */
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
export const FIRST_TRANSCRIPT_TIMEOUT_MS = 10_000;

/**
 * Dictado por voz con el reconocimiento del navegador (Chrome y Edge). Convierte la voz del
 * postulante en texto, que es lo que guarda el backend (transcript).
 */
@Injectable({ providedIn: 'root' })
export class SpeechDictationService {
  private readonly zone = inject(NgZone);
  private readonly Recognition: SpeechRecognitionConstructor | undefined =
    typeof window === 'undefined'
      ? undefined
      : ((window as unknown as Record<string, SpeechRecognitionConstructor | undefined>)['SpeechRecognition'] ??
        (window as unknown as Record<string, SpeechRecognitionConstructor | undefined>)['webkitSpeechRecognition']);

  private recognition: SpeechRecognitionLike | null = null;
  private firstTranscriptTimer: ReturnType<typeof setTimeout> | null = null;

  readonly supported = signal(this.Recognition !== undefined);
  readonly listening = signal(false);
  readonly error = signal('');

  /**
   * Empieza a escuchar; cada frase reconocida se entrega a onText.
   * @param lang idioma de la app (es-419, en-US): se dicta en ese idioma.
   */
  start(onText: (text: string) => void, lang: string | null = 'es-419'): void {
    if (!this.Recognition || this.listening()) {
      return;
    }
    this.cancel();
    const recognition = new this.Recognition();
    recognition.lang = lang?.startsWith('en') ? 'en-US' : 'es-PE';
    recognition.continuous = true;
    recognition.interimResults = false;
    let receivedText = false;
    recognition.onresult = (event) =>
      this.zone.run(() => {
        if (this.recognition !== recognition) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result.isFinal ? result[0].transcript.trim() : '';
          if (!text) continue;
          receivedText = true;
          this.clearFirstTranscriptTimer();
          onText(text);
        }
      });
    recognition.onerror = (event) =>
      this.zone.run(() => {
        if (this.recognition !== recognition) return;
        this.resetRecognition();
        this.error.set(dictationErrorMessage(event.error));
      });
    recognition.onend = () =>
      this.zone.run(() => {
        if (this.recognition !== recognition) return;
        this.resetRecognition();
        if (!receivedText) this.error.set(dictationErrorMessage('no-speech'));
      });
    this.recognition = recognition;
    try {
      recognition.start();
      this.listening.set(true);
      this.firstTranscriptTimer = setTimeout(() => {
        this.cancel();
        this.error.set(dictationErrorMessage('no-speech'));
      }, FIRST_TRANSCRIPT_TIMEOUT_MS);
    } catch {
      this.resetRecognition();
      this.error.set(dictationErrorMessage(''));
    }
  }

  stop(): void {
    if (!this.listening()) return;
    this.recognition?.stop();
    this.listening.set(false);
  }

  cancel(): void {
    const current = this.recognition;
    this.resetRecognition();
    this.error.set('');
    current?.abort();
  }

  private resetRecognition(): void {
    this.clearFirstTranscriptTimer();
    this.recognition = null;
    this.listening.set(false);
  }

  private clearFirstTranscriptTimer(): void {
    if (this.firstTranscriptTimer !== null) {
      clearTimeout(this.firstTranscriptTimer);
      this.firstTranscriptTimer = null;
    }
  }
}

/** Clave de traducción (interviews.dictation.*) que explica por qué no funcionó el dictado. */
export function dictationErrorMessage(error: string): string {
  switch (error) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'interviews.dictation.notAllowed';
    case 'audio-capture':
      return 'interviews.dictation.noMicrophone';
    case 'no-speech':
      return 'interviews.dictation.noSpeech';
    case 'network':
      return 'interviews.dictation.network';
    default:
      return 'interviews.dictation.generic';
  }
}
