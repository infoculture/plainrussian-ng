// Цель: для кого пишется текст. Вердикт сравнивает оценку с верхней границей
// выбранной аудитории, чтобы число лет обучения было с чем соотнести.
import { plural } from './segments.ts';
import type { Measurement } from './types.ts';

/** Границы шкалы оценки: корпус размечен от 1 до 17 («17 и выше»). */
export const SCALE_MIN = 1;
export const SCALE_MAX = 17;

/** Границы школьной шкалы, классы (SCHOOL_GRADES в crates/pr-core/src/readability.rs). */
const SCHOOL_MIN = 1;
const SCHOOL_MAX = 11;

/**
 * Оценка в пределах шкалы: «<1», «17+» или число. За границами шкалы формулы
 * экстраполируют, и «52,9 лет обучения» рядом с итогом «17+» только сбивает с толку.
 */
export function onScale(value: number, digits: number): string {
  if (value < SCALE_MIN) return `<${SCALE_MIN}`;
  if (value >= SCALE_MAX) return `${SCALE_MAX}+`;
  return value.toLocaleString('ru-RU', { maximumFractionDigits: digits });
}

export interface Audience {
  id: string;
  title: string;
  /**
   * Верхняя граница: текст с такой оценкой аудитория ещё поймёт. Годы обучения, а на
   * школьной шкале — класс; для школьника это одно и то же число.
   */
  max: number;
  /** Сравнивать с целью оценку по школьной шкале, а не главную. */
  school?: boolean;
}

/**
 * Границы совпадают с уровнями шкалы (grade_label в crates/pr-core/src/readability.rs).
 *
 * По школьной шкале сравниваются только 4–6-е классы: учебные и научно-популярные тексты
 * для них главная шкала завышает на несколько лет. Младшие школьники остались на главной:
 * тексты 1–3-го класса завышает уже школьная шкала (README, «Школьная шкала»).
 */
export const AUDIENCES: Audience[] = [
  { id: 'primary', title: 'Младшие школьники', max: 3 },
  { id: 'middle', title: 'Школьники 4–6-го класса', max: 6, school: true },
  { id: 'everyone', title: 'Широкая аудитория', max: 9 },
  { id: 'secondary', title: 'Читатели со средним образованием', max: 11 },
  { id: 'higher', title: 'Читатели с высшим образованием', max: 14 },
  // Не 17: тяжёлый канцелярит и законы трудны и специалистам.
  { id: 'experts', title: 'Специалисты', max: 16 },
];

const DEFAULT = 'everyone';
const KEY = 'plainrussian.audience';

function load(): string {
  try {
    const id = localStorage.getItem(KEY);
    if (id && AUDIENCES.some((a) => a.id === id)) return id;
  } catch {
    // Без хранилища остаётся аудитория по умолчанию.
  }
  return DEFAULT;
}

const target = $state({ id: load() });

/** Выбранная аудитория; общая для оценки формулами и оценки LLM. */
export function audience(): Audience {
  return AUDIENCES.find((a) => a.id === target.id) ?? AUDIENCES.find((a) => a.id === DEFAULT)!;
}

export function setAudience(id: string): void {
  target.id = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Без хранилища выбор просто не запомнится.
  }
}

export interface Verdict {
  /** ok — подходит, close — превышение в пределах ошибки оценки, hard — сложнее цели. */
  level: 'ok' | 'close' | 'hard';
  text: string;
}

/**
 * Вердикт по превышению цели `over`. `capped` — оценка упёрлась в верх шкалы: настоящая
 * разница может быть больше. `unit` подписывает число лет или классов.
 */
function judge(over: number, tolerance: number, capped: boolean, unit: (n: number) => string): Verdict {
  if (over <= 0) return { level: 'ok', text: 'Подходит для выбранной аудитории.' };
  if (over <= tolerance) {
    return { level: 'close', text: 'На границе: чуть сложнее цели, разница меньше ошибки оценки.' };
  }
  const by = unit(Math.max(1, Math.round(over)));
  return { level: 'hard', text: capped ? `Сложнее цели не меньше чем на ${by}.` : `Сложнее цели на ${by}.` };
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * Сравнивает оценку в годах обучения с целью. `tolerance` — ошибка оценки в годах обучения:
 * превышение в её пределах не называется «сложнее», а считается границей.
 */
export function verdict(grade: number, goal: Audience, tolerance: number): Verdict {
  const score = clamp(grade, SCALE_MIN, SCALE_MAX);
  return judge(
    score - goal.max,
    tolerance,
    score >= SCALE_MAX,
    (n) => `${n} ${plural(n, ['год', 'года', 'лет'])} обучения`,
  );
}

/** Оценка текста рядом с целью — на той шкале, по которой судят для этой аудитории. */
export interface Fit {
  verdict: Verdict;
  /** Границы шкалы и место текста на ней. */
  min: number;
  max: number;
  value: number;
  /** Цель словами: «до 9 лет обучения», «до 6-го класса». */
  goal: string;
  /** Оценка по школьной шкале, если судят по ней: рядом стоит главная, и они расходятся. */
  basis: string | null;
}

/** Подходит ли текст аудитории по формулам; null, если в тексте нет слов. */
export function fit(m: Measurement, goal: Audience): Fit | null {
  if (!m.indexes || !m.school) return null;
  if (!goal.school) {
    const value = m.indexes.average.value;
    return {
      verdict: verdict(value, goal, m.calibration.average_error),
      min: SCALE_MIN,
      max: SCALE_MAX,
      value: clamp(value, SCALE_MIN, SCALE_MAX),
      goal: `до ${goal.max} лет обучения`,
      basis: null,
    };
  }
  // Сравниваются целые классы, как в подписи: «6-й класс» при цели «до 6-го» подходит.
  const grade = Math.round(m.school.value);
  const value = clamp(grade, SCHOOL_MIN, SCHOOL_MAX);
  return {
    verdict: judge(
      value - goal.max,
      m.school_calibration.average_error,
      grade > SCHOOL_MAX,
      (n) => `${n} ${plural(n, ['класс', 'класса', 'классов'])}`,
    ),
    min: SCHOOL_MIN,
    max: SCHOOL_MAX,
    value,
    goal: `до ${goal.max}-го класса`,
    basis: `По школьной шкале — ${m.school.grade}.`,
  };
}
