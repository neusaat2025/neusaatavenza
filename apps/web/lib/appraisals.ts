/** Client for appraisals (`apps/api/src/routes/hr-appraisals.ts`). */
import { api } from "./apiClient";

export type AppraisalStatus = "draft" | "self_review" | "manager_review" | "hr_review" | "completed" | "acknowledged";
export const APPRAISAL_STEPS: AppraisalStatus[] = ["draft", "self_review", "manager_review", "hr_review", "completed", "acknowledged"];
export const APPRAISAL_LABEL: Record<AppraisalStatus, string> = {
  draft: "Draft", self_review: "Self review", manager_review: "Manager review", hr_review: "HR review", completed: "Completed", acknowledged: "Acknowledged",
};
export const APPRAISAL_TONE: Record<AppraisalStatus, "neutral" | "info" | "warning" | "brand" | "success"> = {
  draft: "neutral", self_review: "info", manager_review: "warning", hr_review: "brand", completed: "success", acknowledged: "success",
};

export interface Cycle {
  id: string; name: string; description: string | null; startDate: string; endDate: string;
  selfReviewDeadline: string | null; managerReviewDeadline: string | null; hrReviewDeadline: string | null; isActive: boolean;
  counts?: Record<AppraisalStatus, number>;
}
export interface Goal { id: string; title: string; description: string | null; weightage: number; target: string | null; achievement: string | null; selfRating: number | null; managerRating: number | null }
export interface Review {
  id: string; status: AppraisalStatus;
  cycle: Pick<Cycle, "id" | "name" | "startDate" | "endDate" | "isActive" | "selfReviewDeadline" | "managerReviewDeadline" | "hrReviewDeadline">;
  user: { id: string; name: string; designation: string | null; employeeCode: string | null; department: string | null };
  reviewer: { id: string; name: string | null } | null;
  selfComments: string | null; managerComments: string | null; hrComments: string | null;
  overallSelfRating: number | null; overallManagerRating: number | null; finalRating: number | null;
  promotionRecommended: boolean; salaryIncreaseRecommended: boolean; trainingNeeds: string | null;
  submittedAt: string | null; managerReviewedAt: string | null; completedAt: string | null; completedBy: string | null; acknowledgedAt: string | null;
  goals: Goal[];
}

const send = (method: "POST" | "PATCH" | "PUT" | "DELETE", body?: object) => ({ method, body });

export const appraisals = {
  cycles: () => api<{ items: Cycle[] }>("/hr-appraisals/cycles"),
  saveCycle: (id: string | null, body: object) => api<{ cycle: Cycle }>(id ? `/hr-appraisals/cycles/${id}` : "/hr-appraisals/cycles", send(id ? "PATCH" : "POST", body)),
  reviews: (query: { cycleId?: string; status?: string; q?: string; page: number; pageSize: number }) =>
    api<{ items: Review[]; total: number; page: number; pageSize: number }>("/hr-appraisals/reviews", { query }),
  review: (id: string) => api<{ review: Review }>(`/hr-appraisals/reviews/${id}`),
  start: (body: { cycleId: string; userId: string; reviewerId?: string | null }) => api<{ review: Review }>("/hr-appraisals/reviews", send("POST", body)),
  startAll: (cycleId: string) => api<{ started: number; withoutReviewer: number }>("/hr-appraisals/reviews/start-all", send("POST", { cycleId })),
  chooseReviewer: (id: string, reviewerId: string) => api<{ review: Review }>(`/hr-appraisals/reviews/${id}/reviewer`, send("PUT", { reviewerId })),
  sendToManager: (id: string) => api<{ review: Review }>(`/hr-appraisals/reviews/${id}/send-to-manager`, send("POST", {})),
  managerReviewAsHr: (id: string, body: object) => api<{ review: Review }>(`/hr-appraisals/reviews/${id}/manager-review`, send("POST", body)),
  rateGoalAsHr: (goalId: string, managerRating: number | null) => api(`/hr-appraisals/goals/${goalId}`, send("PATCH", { managerRating })),
  complete: (id: string, body: object) => api<{ review: Review }>(`/hr-appraisals/reviews/${id}/complete`, send("POST", body)),
};

export const myAppraisal = {
  get: () => api<{ mine: Review[]; toReview: Review[] }>("/hr-my-appraisal"),
  addGoal: (reviewId: string, body: object) => api<{ id: string }>(`/hr-my-appraisal/reviews/${reviewId}/goals`, send("POST", body)),
  updateGoal: (goalId: string, body: object) => api(`/hr-my-appraisal/goals/${goalId}`, send("PATCH", body)),
  deleteGoal: (goalId: string) => api(`/hr-my-appraisal/goals/${goalId}`, send("DELETE")),
  selfReview: (reviewId: string, body: object) => api<{ review: Review }>(`/hr-my-appraisal/reviews/${reviewId}/self-review`, send("POST", body)),
  managerReview: (reviewId: string, body: object) => api<{ review: Review }>(`/hr-my-appraisal/reviews/${reviewId}/manager-review`, send("POST", body)),
  acknowledge: (reviewId: string) => api<{ review: Review }>(`/hr-my-appraisal/reviews/${reviewId}/acknowledge`, send("POST", {})),
};

/** Ratings from 0 to 5 in halves, as HRMS's stars. */
export const RATING_OPTIONS = Array.from({ length: 11 }, (_, i) => i / 2);
export const ratingText = (r: number | null) => (r === null ? "—" : `${r} / 5`);
/** The goals' weightages add up to this; HRMS showed each one. */
export const weightTotal = (goals: Goal[]) => Math.round(goals.reduce((t, g) => t + g.weightage, 0) * 100) / 100;
