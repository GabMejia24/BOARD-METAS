/** ISO weekdays: 1 is Monday, 7 is Sunday. */
export type Frequency = { mode: 'days'; weekdays: number[] } | { mode: 'times'; times: number };

export type ObjectiveSize = 'small' | 'medium' | 'large';

export type PlanStatus = 'preparation' | 'active' | 'closed';

/** Every date is a plain YYYY-MM-DD string. */
export type Plan = {
  id: string;
  year: number;
  status: PlanStatus;
  centralGoal: string;
  timezone: string | null;
  startsOn: string | null;
};

export type Mandala = {
  id: string;
  position: number;
  name: string;
  icon: string;
  goal: string;
  /** The evening reminder of this mandala, and its time as HH:MM. */
  remindersOn: boolean;
  reminderTime: string;
  archived: boolean;
  /** A mandala and what was archived with it share this moment. */
  archivedAt: string | null;
};

/** What the person said about two actions: they clash, or the warning was wrong. */
export type ActionLink = { a: string; b: string; kind: 'clash' | 'ok' };

export type Area = {
  id: string;
  mandalaId: string;
  position: number;
  name: string;
  icon: string;
  archived: boolean;
  /** An area and the actions archived with it share this moment. */
  archivedAt: string | null;
};

export type Action = {
  id: string;
  areaId: string;
  position: number;
  kind: 'habit' | 'objective';
  title: string;
  icon: string;
  startsOn: string;
  dueOn: string | null;
  size: ObjectiveSize | null;
  completedOn: string | null;
  /** How long a habit takes, when the person said. */
  minutes: number | null;
  /** When a habit reminds, as HH:MM, if it does. */
  reminderTime: string | null;
  archived: boolean;
  archivedAt: string | null;
};

export type Schedule = { actionId: string; effectiveFrom: string; frequency: Frequency };

export type Step = { id: string; actionId: string; position: number; title: string; done: boolean };

export type Reward = { id: string; name: string; icon: string; cost: number };

/** One time a reward was redeemed, with its name and cost as they were. */
export type Redemption = { id: string; rewardId: string; name: string; cost: number; redeemedAt: string };

/** What a week brings in points: from recent weeks, or if every habit were met. */
export type PointsPace = { weekly: number; basis: 'recent' | 'planned' };

export type PlanData = {
  vision: string;
  plan: Plan | null;
  /** Archived mandalas, areas and actions are included; see the `archived` flag. */
  mandalas: Mandala[];
  links: ActionLink[];
  areas: Area[];
  actions: Action[];
  schedules: Schedule[];
  steps: Step[];
  /** Active ones; the archived are apart. */
  rewards: Reward[];
  archivedRewards: Reward[];
  redemptions: Redemption[];
  /** What the server calculates about the plan; null without one. The app never computes it. */
  progress: Progress | null;
};

/** One of the dates that can be marked, for one habit. */
export type DayState = {
  date: string;
  available: boolean;
  due: boolean;
  marked: boolean;
  week: { done: number; expected: number; daysLeft: number };
};

export type Streak = { count: number; unit: 'days' | 'weeks' };

export type MonthState = 'lit' | 'open' | 'none';

export type Pause = { startsOn: string; endsOn: string };

export type HabitProgress = {
  actionId: string;
  hasHistory: boolean;
  days: DayState[];
  streak: Streak;
  doneToDate: number;
  expectedToDate: number;
  progress: number;
  sealed: boolean;
  months: MonthState[];
  pause: Pause | null;
};

export type ObjectiveProgress = { actionId: string; hasHistory: boolean; progress: number; points: number | null };

export type AreaProgress = { areaId: string; progress: number | null; complete: boolean };

export type MandalaProgress = { mandalaId: string; progress: number | null; complete: boolean };

export type Progress = {
  today: string;
  /** Dates that can be marked today, newest first. */
  openDates: string[];
  points: { balance: number; earned: number; spent: number };
  habits: HabitProgress[];
  objectives: ObjectiveProgress[];
  areas: AreaProgress[];
  mandalas: MandalaProgress[];
  center: number | null;
};

export type PointsItem =
  | { kind: 'habit'; actionId: string; title: string; icon: string; marks: number; points: number; bonus: number }
  | { kind: 'objective'; actionId: string; title: string; icon: string; points: number; date: string }
  | { kind: 'redemption'; title: string; points: number; date: string };

export type PointsWeek = { weekStart: string; total: number; items: PointsItem[] };

export type DayMark = 'done' | 'missed' | 'open' | 'none';

export type WeekHabit = {
  actionId: string;
  title: string;
  icon: string;
  mandalaId: string;
  archived: boolean;
  mode: 'days' | 'times';
  expected: number;
  done: number;
  complete: boolean;
  /** Monday to Sunday. */
  days: DayMark[];
};

export type ReviewAnswers = { worked: string; hindered: string; adjust: string };

export type WeekReview = {
  weekStart: string;
  firstWeek: string;
  lastWeek: string;
  ended: boolean;
  /** Nothing of the week can be corrected any more. */
  final: boolean;
  points: number;
  habits: WeekHabit[];
  /** The habit that cost the most, if the server says one. */
  hardest: string | null;
  review: ReviewAnswers | null;
};

export type YearSummary = {
  marks: number;
  completeWeeks: number;
  earned: number;
  spent: number;
  balance: number;
  objectivesDone: number;
  objectivesTotal: number;
  seals: number;
  monthsLit: number;
  redemptions: number;
  canClose: boolean;
  closesOn: string;
  closedAt: string | null;
};
