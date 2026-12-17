import { fixture, minute, day } from "./fixture.js";
export const caps = { xi: 32, ft: 12 };
export const offsets = [
  ...[-85, -80, -75, ...Array.from({ length: 21 }, (_, i) => -73 + 2 * i), -30, -25, -20, -15, -10, -5],
  105, 110, 115, 120, 125, 130, 140, 150, 160, 175, 195,
];
export function inWindow(phase, now, f) {
  const age = (now - f.at) / minute;
  return phase === "xi" ? age >= -85 && age < 0 : phase === "ft" && age >= 105 && age < 200;
}
export function fresh(now) {
  return { enabled: true, records: {}, discovery: now + 2000, active: null };
}
export function nextSlot(s, now) {
  if (!s?.enabled) return null;
  const daily = { phase: "discover", at: s.discovery };
  const rec = s.records[s.active];
  if (!rec || rec.cancelled) return daily;
  for (const offset of offsets) {
    const phase = offset < 0 ? "xi" : "ft";
    const at = rec.f.at + offset * minute;
    if (offset <= rec.last || at + minute <= now || rec.sent[phase] || rec.used[phase] + 2 > caps[phase]) continue;
    if (at <= daily.at + 110000 || (rec.f.at - 85 * minute <= daily.at && daily.at < rec.f.at + 200 * minute)) return { at, offset, phase };
    break;
  }
  return daily;
}

// One men’s team, one pending fixture. Never reuse time as the delivery identity.
export function admit(s, input, now) {
  const f = fixture(input);
  const old = s.records[s.active];
  // A later fixture must not displace an earlier, unfinished match.
  if (f && old && !old.cancelled && !old.sent.ft && now < old.f.at + 200 * minute &&
      f.id !== old.f.id && f.at > old.f.at) return false;
  return schedule(s, f, now, 85 * minute);
}

function schedule(s, f, now, lead) {
  if (!f || f.at <= now + lead || f.at > now + 7 * day) return false;
  const previous = s.records[f.id];
  for (const r of Object.values(s.records)) {
    if (r.f.id !== f.id && Math.abs(r.f.at - f.at) < 12 * 3600000) return false;
  }
  if (previous && (previous.cancelled && previous.f.at === f.at || previous.sent.ft || previous.retired?.includes(f.at))) return false;
  const rec = previous ?? { used: { xi: 0, ft: 0 }, sent: {}, last: -100 };
  if (rec.f?.at !== f.at) rec.last = -100;
  rec.f = f;
  rec.cancelled = false;
  s.records[f.id] = rec;
  s.active = f.id;
  return true;
}

export function begin(s, now, id) {
  const slot = nextSlot(s, now);
  if (!slot || slot.at > now) return null;
  if (slot.phase === "discover") {
    const today = Math.floor(now / day);
    s.discovery = (today + 1) * day + 8 * 3600000;
    if (s.discovered === today) return null;
    s.discovered = today;
    for (const [key, r] of Object.entries(s.records)) if (r.f.at < now - 400 * day) delete s.records[key];
    const old = s.records[s.active];
    // Discovery cannot overwrite a match already in its live window.
    if (old && now >= old.f.at - 85 * minute && now < old.f.at + 200 * minute) return null;
    // Keep the previous schedule unless a corroborated replacement is admitted.
    // A lookup can return nothing, disagree, or time out after this transaction.
    if (!old || old.cancelled || old.sent.ft || now >= old.f.at + 200 * minute) s.active = null;
  } else {
    s.records[s.active].last = slot.offset;
  }
  s.job = { id, phase: slot.phase, started: now, step: "first", key: s.active };
  return s.job;
}

export function claim(s, id, phase, step, now, input) {
  const j = s?.job;
  if (!s?.enabled || !j || j.id !== id || phase !== j.phase || now < j.started || now >= j.started + 110000) return false;
  if (phase === "discover") {
    if (step !== j.step || !["first", "second"].includes(step)) return false;
    j.step = step === "first" ? "second" : "admit";
    return true;
  }
  const r = s.records[j.key];
  if (!r || j.key !== s.active || r.sent[phase]) return false;
  // Stop first, even if a lookup completed just after the old window closed.
  if (step === "cancel" && !r.cancelled && ["second", "send"].includes(j.step)) {
    r.cancelled = true;
    (r.retired ??= []).push(r.f.at);
    j.step = "stopped";
    return true;
  }
  if (step === "verify" && r.cancelled && j.step === "stopped") {
    const proposed = fixture(input);
    if (!proposed || proposed.id !== j.key || proposed.home !== r.f.home || proposed.away !== r.f.away ||
        proposed.at <= now || proposed.at > now + day || r.retired.includes(proposed.at) ||
        (r.verifications ?? 0) >= 2 || r.used[phase] >= caps[phase]) return false;
    r.used[phase]++;
    r.verifications = (r.verifications ?? 0) + 1;
    j.proposed = proposed.at;
    j.step = "move";
    return true;
  }
  if (step === "move" && r.cancelled && j.step === "move") {
    const verified = fixture(input);
    if (!verified || verified.id !== j.key || verified.at !== j.proposed ||
        verified.home !== r.f.home || verified.away !== r.f.away ||
        !schedule(s, verified, now, 0)) return false;
    j.step = "spent";
    return true;
  }
  if (r.cancelled || !inWindow(phase, now, r.f)) return false;
  if (step !== j.step) return false;
  if (step === "send") {
    r.sent[phase] = true;
    j.step = "spent";
  } else if (["first", "second"].includes(step) && r.used[phase] < caps[phase]) {
    r.used[phase]++;
    j.step = step === "first" ? "second" : "send";
  } else return false;
  return true;
}
