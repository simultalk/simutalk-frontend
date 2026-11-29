import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Observable, of, throwError } from 'rxjs';
import { InterviewSession, InterviewSessionStatus } from '../../../models/interview-session';
import { Answer, Question } from '../../../models/question';
import { InterviewSessionService } from '../../../services/interview-session';
import { RecruitmentService } from '../../../services/recruitment.service';
import { SpeechDictationService } from '../../../services/speech-dictation';
import { TakeInterview, formatDuration, formatSeconds, isPastDue, regularAnswerIds } from './take-interview';

const question = (id: number, position: number, maxDurationSeconds = 120): Question => ({
  id,
  jobPostingId: 10,
  criterionId: 1,
  statement: `Pregunta número ${id}`,
  maxDurationSeconds,
  position,
  origin: 'MANUAL',
  allowsFollowUp: false,
  createdAt: '',
  updatedAt: '',
});

const answer = (id: number, questionId: number, followUp = false): Answer => ({
  id,
  questionId,
  parentAnswerId: followUp ? 999 : null,
  transcript: 'x',
  audioUrl: null,
  durationSeconds: 30,
  answeredAt: '',
  followUp,
});

const session = (status: InterviewSessionStatus, expiresAt = '2099-12-31'): InterviewSession => ({
  id: 900,
  applicationId: 50,
  jobPostingId: 10,
  candidateId: 7,
  status,
  invitedAt: '',
  startedAt: null,
  finishedAt: null,
  expiresAt,
  totalDurationSeconds: 0,
  answeredQuestions: 0,
  createdAt: '',
  updatedAt: '',
});

describe('TakeInterview (US-08)', () => {
  let api: {
    getByApplication: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    getQuestions: ReturnType<typeof vi.fn>;
    getAnswers: ReturnType<typeof vi.fn>;
    recordAnswer: ReturnType<typeof vi.fn>;
    complete: ReturnType<typeof vi.fn>;
  };
  let dictation: {
    supported: ReturnType<typeof signal<boolean>>;
    listening: ReturnType<typeof signal<boolean>>;
    error: ReturnType<typeof signal<string>>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
  };
  // Desordenadas a propósito: la pantalla debe seguir el orden de position.
  const script = [question(3, 2, 180), question(2, 1, 240), question(4, 3)];

  function create(applicationId = '50') {
    TestBed.configureTestingModule({
      imports: [TakeInterview],
      providers: [
        // Sin archivos de idioma: el pipe translate muestra la clave, así que las pruebas comparan claves.
        provideTranslateService(),
        { provide: InterviewSessionService, useValue: api },
        { provide: RecruitmentService, useValue: { getJobPostingById: () => of({ title: 'Analista de Datos Junior' }) } },
        { provide: SpeechDictationService, useValue: dictation },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ applicationId }) } } },
      ],
    });
    const fixture = TestBed.createComponent(TakeInterview);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    return {
      page: fixture.componentInstance,
      render: () => fixture.detectChanges(),
      element,
      text: () => element.textContent ?? '',
    };
  }

  function dictate(page: TakeInterview, text: string): (phrase: string) => void {
    if (page.step() === 'chooseMode') page.beginQuestion(false);
    page.toggleDictation();
    const onText = dictation.start.mock.lastCall![0] as (phrase: string) => void;
    onText(text);
    return onText;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    // jsdom no implementa scrollIntoView; la vista lo usa para bajar el chat al último mensaje
    Element.prototype.scrollIntoView = vi.fn();
    api = {
      getByApplication: vi.fn().mockReturnValue(of(session('PENDING'))),
      start: vi.fn().mockReturnValue(of(session('IN_PROGRESS'))),
      getQuestions: vi.fn().mockReturnValue(of(script)),
      getAnswers: vi.fn().mockReturnValue(of([])),
      recordAnswer: vi.fn((_: number, body: { questionId: number }): Observable<Answer> =>
        of(answer(100 + body.questionId, body.questionId))),
      complete: vi.fn().mockReturnValue(
        of({ ...session('COMPLETED'), totalDurationSeconds: 725, answeredQuestions: 3 }),
      ),
    };
    dictation = {
      supported: signal(true), listening: signal(false), error: signal(''),
      start: vi.fn(), stop: vi.fn(), cancel: vi.fn(),
    };
  });

  afterEach(() => vi.useRealTimers());

  it('carga la sesión de la postulación y muestra la vacante y la fecha límite', () => {
    const { page, text } = create();

    expect(api.getByApplication).toHaveBeenCalledWith(50);
    expect(page.step()).toBe('intro');
    expect(text()).toContain('Analista de Datos Junior');
    expect(text()).toContain('interviews.takeInterview.introDeadline');
    expect(api.getQuestions).not.toHaveBeenCalled();
  });

  it('Empezar inicia la sesión y recién entonces carga el guion en orden', () => {
    const { page, render, text } = create();

    page.start();
    render();
    expect(page.step()).toBe('chooseMode');
    expect(text()).not.toContain('Pregunta número 2');
    page.beginQuestion(false);
    render();

    expect(api.start).toHaveBeenCalledWith(900);
    expect(api.getQuestions).toHaveBeenCalledWith(10);
    expect(page.questions().map((q) => q.id)).toEqual([2, 3, 4]);
    expect(page.number()).toBe(1);
    expect(page.questions()).toHaveLength(3);
    expect(text()).toContain('Pregunta número 2');
    expect(page.timeLabel()).toBe('4:00');
  });

  it('envía la respuesta al backend, guarda su id y pasa a la siguiente pregunta', () => {
    const { page, render, text } = create();
    page.start();
    page.beginQuestion(false);
    vi.advanceTimersByTime(95_000);
    dictate(page, '  Revisaría la caída por región.  ');

    page.submit();
    render();

    expect(api.recordAnswer).toHaveBeenCalledWith(900, {
      questionId: 2,
      transcript: 'Revisaría la caída por región.',
      durationSeconds: 95,
      followUp: false,
      parentAnswerId: null,
      written: false,
    });
    expect(page.answerIds()).toEqual({ 2: 102 });
    expect(page.number()).toBe(2);
    expect(page.answer()).toBe('');
    expect(page.progress()).toBeCloseTo(100 / 3);
  });

  it('tras la última respuesta muestra que todo quedó guardado', () => {
    const { page, render, text } = create();
    page.start();
    for (let i = 0; i < 3; i++) {
      dictate(page, `Respuesta ${i + 1}`);
      page.submit();
    }
    render();

    expect(page.step()).toBe('answered');
    expect(page.answerIds()).toEqual({ 2: 102, 3: 103, 4: 104 });
    expect(text()).toContain('interviews.takeInterview.finish');
  });

  it('Terminar envía la entrevista y muestra la duración total (US-10)', () => {
    const { page, render, text } = create();
    page.start();
    for (let i = 0; i < 3; i++) {
      dictate(page, `Respuesta ${i + 1}`);
      page.submit();
    }

    page.finish();
    render();

    expect(api.complete).toHaveBeenCalledWith(900);
    expect(page.step()).toBe('completed');
    expect(page.totalDuration()).toBe('12 min 05 s');
    expect(text()).toContain('interviews.takeInterview.completedChat');
    expect(text()).toContain('interviews.takeInterview.completedSummary');
  });

  it('si el backend no deja terminar, muestra su mensaje y se puede reintentar', () => {
    api.complete.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 422, error: { message: 'Faltan responder 1 de 3 preguntas.' } })),
    );
    const { page, render, text } = create();
    page.start();
    for (let i = 0; i < 3; i++) {
      dictate(page, `Respuesta ${i + 1}`);
      page.submit();
    }

    page.finish();
    render();

    expect(page.step()).toBe('answered');
    expect(page.sending()).toBe(false);
    expect(text()).toContain('Faltan responder 1 de 3 preguntas.');
  });

  it('si la entrevista ya estaba en curso, sigue desde la primera pregunta sin responder', () => {
    api.getByApplication.mockReturnValue(of(session('IN_PROGRESS')));
    api.getAnswers.mockReturnValue(of([answer(102, 2), answer(150, 2, true)]));

    const { page, render, text } = create();
    page.beginQuestion(false);
    render();

    expect(api.start).not.toHaveBeenCalled();
    expect(page.answerIds()).toEqual({ 2: 102 });
    expect(page.number()).toBe(2);
    expect(text()).toContain('Pregunta número 3');
  });

  it('no envía una respuesta vacía', () => {
    const { page, render, text } = create();
    page.start();
    dictate(page, '   ');

    page.submit();
    render();

    expect(api.recordAnswer).not.toHaveBeenCalled();
    expect(text()).toContain('interviews.takeInterview.answerRequired');
  });

  it('si el envío falla, conserva la transcripción y explica qué pasó', () => {
    api.recordAnswer.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    const { page, render, text } = create();
    page.start();
    dictate(page, 'Mi respuesta');

    page.submit();
    render();

    expect(page.answer()).toBe('Mi respuesta');
    expect(page.sending()).toBe(false);
    expect(text()).toContain('interviews.takeInterview.errors.sendNetwork');
    expect(page.number()).toBe(1);
  });

  it('una respuesta ya guardada se trata como avance y se recarga el estado real', () => {
    // El mensaje llega traducido por el interceptor: la pantalla no depende de su texto.
    api.recordAnswer.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 422, error: { message: 'Esa pregunta ya fue respondida.' } })),
    );
    const { page } = create();
    page.start();
    api.getByApplication.mockReturnValue(of(session('IN_PROGRESS')));
    api.getAnswers.mockReturnValue(of([answer(102, 2)]));
    dictate(page, 'Repetida');

    page.submit();

    expect(page.answerIds()).toEqual({ 2: 102 });
    expect(page.current()?.id).toBe(3);
  });

  it.each([
    [404, 'interviews.takeInterview.errors.notInvited'],
    [403, 'interviews.takeInterview.errors.forbidden'],
  ])('si no puede abrir la sesión (%i) lo explica', (status, expected) => {
    api.getByApplication.mockReturnValue(throwError(() => new HttpErrorResponse({ status })));

    const { page, text } = create();

    expect(page.step()).toBe('unavailable');
    expect(text()).toContain(expected);
  });

  it('muestra los estados finales sin pedir el guion', () => {
    api.getByApplication.mockReturnValue(of(session('COMPLETED')));
    expect(create().text()).toContain('interviews.takeInterview.completedChat');
    TestBed.resetTestingModule();

    api.getByApplication.mockReturnValue(of(session('PENDING', '2020-01-01')));
    const vencida = create();
    expect(vencida.page.step()).toBe('expired');
    expect(api.getQuestions).not.toHaveBeenCalled();
  });

  it('envía solo la voz dictada y mantiene la transcripción de solo lectura al vencer el tiempo', () => {
    const { page, render, element, text } = create();
    page.start();
    const onText = dictate(page, 'Este...');
    onText('revisaría los datos.');
    render();

    const field = element.querySelector('textarea')!;
    expect(field.readOnly).toBe(true);
    expect(field.value).toBe('Este... revisaría los datos.');

    dictation.cancel.mockClear();
    vi.advanceTimersByTime(240_000);
    render();

    expect(page.timeUp()).toBe(true);
    expect(text()).toContain('interviews.takeInterview.timeUp');
    expect(dictation.cancel).toHaveBeenCalledOnce();
    expect(field.readOnly).toBe(true);
    page.toggleDictation();
    expect(dictation.start).toHaveBeenCalledTimes(1);

    field.value = 'Revisaría los datos.';
    field.dispatchEvent(new Event('input'));
    page.submit();
    expect(api.recordAnswer).toHaveBeenCalledWith(900, expect.objectContaining({
      transcript: 'Este... revisaría los datos.',
    }));

    onText('Resultado pendiente de la pregunta anterior.');
    expect(page.answer()).toBe('');
  });

  it.each([false, true])('marca el respaldo escrito si el dictado falla o no existe (%s)', (supported) => {
    dictation.supported.set(supported);
    const { page, render, element, text } = create();
    page.start();
    if (supported) {
      page.beginQuestion(false);
      dictation.error.set('interviews.dictation.noSpeech');
    }
    render();

    expect(api.start).toHaveBeenCalledOnce();
    expect(text()).toContain('interviews.dictation.useWriting');
    if (supported) {
      page.enableWriting();
    } else {
      page.beginQuestion(true);
    }
    render();

    const field = element.querySelector('textarea')!;
    expect(field.readOnly).toBe(false);
    field.value = 'Respuesta escrita';
    field.dispatchEvent(new Event('input'));

    vi.advanceTimersByTime(240_000);
    render();
    expect(field.readOnly).toBe(true);
    field.value = 'Intento fuera de tiempo';
    field.dispatchEvent(new Event('input'));
    page.submit();
    expect(api.recordAnswer).toHaveBeenCalledWith(900, expect.objectContaining({
      transcript: 'Respuesta escrita',
      written: true,
    }));
    expect(page.writing()).toBe(false);
  });

  it('permite elegir escribir antes de cada pregunta, sin empezar el reloj antes de elegir', () => {
    const { page, element, render } = create();
    page.start();
    vi.advanceTimersByTime(30_000);
    page.beginQuestion(true);
    render();

    expect(page.timeLabel()).toBe('4:00');
    const field = element.querySelector('textarea')!;
    expect(field.readOnly).toBe(false);
    field.value = 'Mi respuesta escrita';
    field.dispatchEvent(new Event('input'));
    page.submit();
    expect(api.recordAnswer).toHaveBeenCalledWith(900, expect.objectContaining({
      transcript: 'Mi respuesta escrita',
      written: true,
    }));
    expect(page.step()).toBe('chooseMode');
    page.beginQuestion(false);
    render();
    expect(element.querySelector('textarea')!.readOnly).toBe(true);
  });

  it('reinicia el dictado sin devolver tiempo y conserva la última respuesta al vencer el plazo', () => {
    const { page, render, element } = create();
    page.start();
    dictate(page, 'Frase mal reconocida');
    vi.advanceTimersByTime(30_000);
    dictation.cancel.mockClear();

    page.restartDictation();
    expect(dictation.cancel).toHaveBeenCalledOnce();
    expect(dictation.start).toHaveBeenCalledTimes(2);
    expect(page.answer()).toBe('');
    expect(page.remainingSeconds()).toBe(210);

    const onText = dictation.start.mock.lastCall![0] as (phrase: string) => void;
    onText('Nueva respuesta');
    vi.advanceTimersByTime(210_000);
    onText('Texto que llegó tarde');
    render();
    const retry = Array.from(element.querySelectorAll('button'))
      .find((button) => button.textContent.includes('interviews.takeInterview.restartDictation'));
    expect(retry?.disabled).toBe(true);
    page.restartDictation();
    expect(page.answer()).toBe('Nueva respuesta');
    expect(dictation.start).toHaveBeenCalledTimes(2);
  });
});

describe('funciones de apoyo', () => {
  it.each([
    [0, '0:00'],
    [185, '3:05'],
    [600, '10:00'],
  ])('formatSeconds(%i) = %s', (seconds, expected) => {
    expect(formatSeconds(seconds)).toBe(expected);
  });

  it('formatDuration muestra minutos y segundos', () => {
    expect(formatDuration(725)).toBe('12 min 05 s');
    expect(formatDuration(59)).toBe('0 min 59 s');
  });

  it('la fecha límite vale hasta el final de ese día', () => {
    expect(isPastDue('2026-11-05', new Date(2026, 10, 5, 23, 59))).toBe(false);
    expect(isPastDue('2026-11-05', new Date(2026, 10, 6, 0, 1))).toBe(true);
  });

  it('las repreguntas no cuentan como pregunta respondida', () => {
    expect(regularAnswerIds([answer(1, 10), answer(2, 10, true), answer(3, 11)])).toEqual({ 10: 1, 11: 3 });
  });
});
