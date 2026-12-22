// The punch flow around the attendance machines: the person's day, punching
// out from the app, outdoor punch-in with a photo, and fix requests. The
// database checks every rule again.

import type { Tone } from "@/components/ui";
import type { PersonRef } from "./tasks";

export type OutSource = "device" | "auto" | "hr" | "app" | null;

export interface Outdoor {
  id: string;
  work_date: string;
  reason: string;
  punch_in_at: string;
  punch_out_at: string | null;
  photo_file_version_id: string;
  latitude: number | null;
  longitude: number | null;
  /** The person asked for this time (a day they forgot to punch), it is not when it was sent. */
  requested?: boolean;
  /** pending = waiting for HR/Admin; counted = approved (a working day). */
  status: "pending" | "counted" | "rejected";
  created_at?: string;
  approved_at?: string | null;
  approved_by?: string | null;
  rejected_at: string | null;
  reject_reason: string | null;
  rejected_by: string | null;
  employee: PersonRef;
  /** Waiting, and this person (HR/Admin) may approve or reject it. */
  can_review?: boolean;
  /** Approved, and this person may still take it back. */
  can_reject: boolean;
}

export const OUTDOOR_STATUS: Record<Outdoor["status"], { label: string; tone: Tone }> = {
  pending: { label: "Waiting for approval", tone: "warning" },
  counted: { label: "Approved", tone: "success" },
  rejected: { label: "Not approved", tone: "error" },
};

export interface PunchFix {
  id: string;
  date: string;
  in_at: string | null;
  out_at: string | null;
  reason: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  created_at: string;
  reviewed_at: string | null;
  review_note: string | null;
  reviewed_by: string | null;
  employee: PersonRef;
  day: { first_in_at: string | null; out_at: string | null; out_source: OutSource } | null;
  can_review: boolean;
  can_withdraw: boolean;
}

export interface PunchDay {
  date: string;
  is_today: boolean;
  has_machines: boolean;
  day: {
    first_in_at: string;
    out_at: string | null;
    out_source: OutSource;
    worked_minutes: number | null;
    scan_count: number;
    machine: string | null;
    machine_in_at: string | null;
    in_corrected: boolean;
    app_out_reason: string | null;
    correction_reason: string | null;
  } | null;
  outdoor: Outdoor | null;
  fix: PunchFix | null;
  can_app_out: boolean;
  can_outdoor_in: boolean;
  can_request_fix: boolean;
}

export const FIX_STATUS: Record<PunchFix["status"], { label: string; tone: Tone }> = {
  pending: { label: "Waiting for HR", tone: "warning" },
  approved: { label: "Fixed", tone: "success" },
  rejected: { label: "Not accepted", tone: "error" },
  withdrawn: { label: "Withdrawn", tone: "neutral" },
};

export const OUT_SOURCE: Record<Exclude<OutSource, null>, string> = {
  device: "at the machine",
  app: "from the app",
  hr: "set by HR",
  auto: "closed automatically (no punch-out)",
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** "HH:MM" in the org time zone for an instant. */
export function clockIn(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
}

/** "9:05 am" for display. */
export function niceTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone });
}

export interface PunchOutForm {
  time: string; // "" = now (today only)
  reason: string;
}

/** An earlier time (or another day) needs a reason; "now" does not. */
export function punchOutErrors(f: PunchOutForm, o: { isToday: boolean; nowClock: string; inClock: string }): Partial<Record<keyof PunchOutForm, string>> {
  const e: Partial<Record<keyof PunchOutForm, string>> = {};
  if (!f.time) {
    if (!o.isToday) e.time = "Enter the time you left.";
  } else if (!TIME.test(f.time)) e.time = "Enter a time like 18:30.";
  else if (o.inClock && f.time <= o.inClock) e.time = `It must be after your punch-in at ${o.inClock}.`;
  else if (o.isToday && f.time > o.nowClock) e.time = "That time has not come yet.";
  if (needsReason(f, o) && f.reason.trim().length < 3) e.reason = "Say why you are setting an earlier time.";
  return e;
}

export function needsReason(f: PunchOutForm, o: { isToday: boolean; nowClock: string }): boolean {
  if (!o.isToday) return true;
  if (!f.time || !TIME.test(f.time)) return false;
  const mins = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  return mins(o.nowClock) - mins(f.time) > 15;
}

export interface FixForm {
  in_time: string;
  out_time: string;
  reason: string;
}

export function fixErrors(f: FixForm): Partial<Record<keyof FixForm, string>> {
  const e: Partial<Record<keyof FixForm, string>> = {};
  if (!f.in_time && !f.out_time) e.in_time = "Enter the right punch-in or punch-out time.";
  if (f.in_time && !TIME.test(f.in_time)) e.in_time = "Enter a time like 09:30.";
  if (f.out_time && !TIME.test(f.out_time)) e.out_time = "Enter a time like 18:30.";
  if (!e.in_time && !e.out_time && f.in_time && f.out_time && f.out_time <= f.in_time) e.out_time = "The punch-out must be after the punch-in.";
  const r = f.reason.trim();
  if (r.length < 5) e.reason = "Say what went wrong (at least 5 characters).";
  else if (r.length > 500) e.reason = "Keep it under 500 characters.";
  return e;
}

export type OutdoorField = "reason" | "photo" | "date" | "time";

/**
 * `date` is the day asked for (today or one of the last 7); `time` is when the
 * work started. A blank time means "now" and is only allowed for today.
 */
export function outdoorErrors(f: { reason: string; photo: File | null; date?: string; time?: string; today?: string; nowClock?: string }): Partial<Record<OutdoorField, string>> {
  const e: Partial<Record<OutdoorField, string>> = {};
  if (f.date && f.today) {
    const oldest = new Date(`${f.today}T00:00:00Z`);
    oldest.setUTCDate(oldest.getUTCDate() - 7);
    if (f.date > f.today) e.date = "That day has not happened yet.";
    else if (f.date < oldest.toISOString().slice(0, 10)) e.date = "Pick today or one of the last 7 days.";
    else if (f.date !== f.today && !f.time) e.time = "Say what time you started.";
    else if (f.date === f.today && f.time && f.nowClock && f.time > f.nowClock) e.time = "That time has not happened yet.";
  }
  const r = f.reason.trim();
  if (r.length < 5) e.reason = "Say where you are and what the work is.";
  else if (r.length > 500) e.reason = "Keep it under 500 characters.";
  if (!f.photo) e.photo = "Take a photo as proof.";
  return e;
}

export type Place = { latitude: number; longitude: number; accuracy?: number };

/** Why the location did not come, in plain words. */
export function locationProblem(code?: number): string {
  if (code === 1) return "Location is blocked. Allow location for this site in your browser settings, then tap Try again.";
  if (code === 3) return "Finding your location took too long. Go near a window or outside, then tap Try again.";
  return "Your location was not found. Turn on location (GPS) on your phone, then tap Try again.";
}

/** Where the person is right now; rejects with a message that says what to do. */
export function locateNow(timeoutMs = 20_000): Promise<Place> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return reject(new Error("This browser cannot share your location. Please use your phone."));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: Number(p.coords.latitude.toFixed(6)), longitude: Number(p.coords.longitude.toFixed(6)), accuracy: Math.round(p.coords.accuracy) }),
      (e) => reject(new Error(locationProblem(e.code))),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}

/** The place on a map, in a new tab. */
export const mapLink = (p: { latitude: number; longitude: number }) => `https://www.openstreetmap.org/?mlat=${p.latitude}&mlon=${p.longitude}#map=17/${p.latitude}/${p.longitude}`;
