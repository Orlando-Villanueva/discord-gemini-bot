// Both adapters must resolve the player to the Portugal international at Al Nassr.
// A shirt number, a display name or a surname alone is insufficient.
const club = "Al Nassr";
const person = "Cristiano Ronaldo dos Santos Aveiro";
const identified = p => p?.fullName === person && p.nationality === "Portugal" && p.club === club;
const same = (a, b) => a && b && JSON.stringify(a) === JSON.stringify(b);

export function availability([a, b]) {
  const p = a.ronaldo;
  if (identified(p) && same(p, b.ronaldo)) {
    if (p.status === "available") return "Cristiano Ronaldo · Confirmed available";
    if (p.status === "squad") return "Cristiano Ronaldo · In the squad";
    if (p.status === "out") return "Cristiano Ronaldo · Ruled out";
  }
  return "Cristiano Ronaldo · Status not confirmed";
}

function placement(row) {
  const p = row.ronaldo;
  if (!identified(p) || !["Cristiano Ronaldo", "C. Ronaldo", "Ronaldo"].includes(p.display)) return null;
  const starter = row.starters.includes(p.display);
  const bench = row.benchConfirmed === true && Array.isArray(row.bench) && row.bench.includes(p.display);
  if (starter && p.status === "starter" && !bench) return "Ronaldo starts";
  if (starter || row.starters.some(name => /ronaldo|cr7/i.test(name))) return null;
  if (bench && p.status === "bench") return "Ronaldo on the bench";
  if (p.status === "absent" && row.completeSquad === true && row.benchConfirmed === true &&
      Array.isArray(row.bench) && row.bench.length && row.bench.every(name => typeof name === "string" && !/ronaldo|cr7/i.test(name)) &&
      !bench) return "Ronaldo not in the squad";
  return null;
}

export function statusLine(rows) {
  const [a, b] = rows.map(placement);
  if (a === "Ronaldo not in the squad" && b === a) {
    const lists = rows.map(row => row.bench.map(n => n.trim().toLowerCase()).sort());
    if (!same(...lists) || rows.some((row, i) => lists[i].some(n => !n || /unknown|tbd/i.test(n)) ||
        new Set([...row.starters.map(n => n.toLowerCase()), ...lists[i]]).size !== 11 + lists[i].length))
      return "**Ronaldo not in the starting XI**";
  }
  if (a && a === b) return "**" + a + "**";
  if (rows.some(row => row.starters.some(name => /ronaldo|cr7/i.test(name)) ||
      row.ronaldo?.status === "starter")) return null;
  return "**Ronaldo not in the starting XI**";
}

export function spotlight(goals) {
  const count = goals.filter(g => g.team === club && g.kind === "goal" &&
    identified(g.player) && ["Cristiano Ronaldo", "C. Ronaldo", "Ronaldo"].includes(g.name)).length;
  return count ? "**Cristiano Ronaldo · " + count + (count === 1 ? " goal**" : " goals**") : null;
}
