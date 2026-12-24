// Some companies carry a catch-all "Other" sector from the original seed
// data. It tells readers nothing, so treat it the same as "no sector" and
// never show it.
export function publicSector(sector: string | null | undefined): string | null {
  const s = (sector ?? "").trim();
  if (!s || s.toLowerCase() === "other") return null;
  return s;
}
