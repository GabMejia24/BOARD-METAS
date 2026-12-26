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

export type Area = {
  id: string;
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
  archived: boolean;
  archivedAt: string | null;
};

export type Schedule = { actionId: string; effectiveFrom: string; frequency: Frequency };

export type Step = { id: string; actionId: string; position: number; title: string; done: boolean };

export type Reward = { id: string; name: string; icon: string; cost: number };

export type PlanData = {
  vision: string;
  plan: Plan | null;
  /** Archived areas and actions are included; see the `archived` flag. */
  areas: Area[];
  actions: Action[];
  schedules: Schedule[];
  steps: Step[];
  rewards: Reward[];
  /** Actions that have marks, so they cannot be deleted. */
  loggedActionIds: string[];
};
