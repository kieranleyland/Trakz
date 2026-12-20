// Delay Repay: what each train company pays for a late arrival, read from its own Delay Repay page (December 2026).
// bands: [minutes late from, % of a single ticket, % of a return ticket (the whole return)].
// Operators whose page states the threshold but no table have no bands; ones we could not read are left out: nothing is assumed.
const DR15 = [[15, 25, 12.5], [30, 50, 25], [60, 100, 50], [120, 100, 100]];
const DR30 = [[30, 50, 25], [60, 100, 50], [120, 100, 100]];
export const SCHEMES = {
  GW: { bands: DR15, url: 'https://www.gwr.com/help-and-support/refunds-and-compensation/delay-repay' },
  VT: { bands: DR15, url: 'https://www.avantiwestcoast.co.uk/help-and-support/delay-repay' },
  SW: { bands: DR15, url: 'https://www.southwesternrailway.com/contact-and-help/delay-repay' },
  AW: { bands: DR15, url: 'https://tfw.wales/help-and-contact/rail/delay-repay' },
  TP: { bands: DR15, url: 'https://www.tpexpress.co.uk/help/delay-repay-compensation' },
  CH: { bands: DR15, url: 'https://www.chilternrailways.co.uk/compensation' },
  TL: { bands: DR15, url: 'https://www.thameslinkrailway.com/help-and-support/delay-repay' },
  GN: { bands: DR15, url: 'https://www.greatnorthernrail.com/help-and-support/delay-repay-compensation' },
  HT: { bands: [[30, 50, 25], [60, 100, 50]], url: 'https://www.hulltrains.co.uk/support-and-contact/refunds-and-compensation' },
  LD: { bands: [[30, 50, 25], [60, 100, 50]], url: 'https://www.lumo.co.uk/help/delay-repay' },
  // Grand Central's own charter: a share of a single, or of the delayed half of a return
  GC: { bands: [[60, 50, 25], [120, 75, 37.5], [180, 100, 50]], url: 'https://www.grandcentralrail.com/help/refunds-and-compensation' },
  SE: { bands: DR15, url: 'https://www.southeasternrailway.co.uk/help/refunds-and-compensation/delay-repay-compensation' },
  CC: { bands: DR15, url: 'https://www.c2c-online.co.uk/help-feedback/delay-repay/' },
  // Supplied by the user (which scheme each operator is on, with the standard bands): their pages block automated reads
  EM: { bands: DR15 }, LE: { bands: DR15 }, LM: { bands: DR15 }, NT: { bands: DR15 }, SN: { bands: DR15 }, GX: { bands: DR15 },
  GR: { bands: DR30 }, XC: { bands: DR30 }, SR: { bands: DR30 }, CS: { bands: DR30 }, HX: { bands: DR30 },
  // From 30 minutes on their own schemes, with no rates given
  ME: { from: 30 }, XR: { from: 30 }, LO: { from: 30 },
};

const pct = (n) => `${n}%`;

/** What a delay of `mins` at your destination is worth with this operator: { pays, url, from } or null (too short, or not known). */
export function delayRepay(atoc, mins) {
  const s = SCHEMES[atoc];
  if (!s || typeof mins !== 'number') return s ? null : undefined;
  const from = s.bands ? s.bands[0][0] : s.from;
  if (mins < from) return null;
  const b = s.bands ? s.bands.filter((x) => mins >= x[0]).at(-1) : null;
  return { from, url: s.url, single: b ? b[1] : null, ret: b ? b[2] : null, pays: b ? `${pct(b[1])} of a single${b[2] !== null ? ` or ${pct(b[2])} of a return` : ''}` : '' };
}
