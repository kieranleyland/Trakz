// Bikes on this train: allowed or not, and whether a reservation is needed, from each operator's own cycle rules
// (read December 2026). Full-size bikes only: folding bikes are carried at any time.
//   Greater Anglia: not into Liverpool Street 07:45-09:45 or out 16:30-18:30, nor into Cambridge 07:45-08:45; only the
//     Norwich to London Intercity needs a reservation.
//   Southern, Thameslink, Great Northern: "Bringing a bike or scooter" ("there is no need to pre-book").
//   Southeastern: not on Peak services between London and Ashford (Highspeed), Gillingham, Hayes, Otford or Tonbridge.
//   South Western Railway: "Travelling with a bike". c2c: "Advice for cyclists".
//   London Northwestern / West Midlands: not into Euston 07:00-09:59 or out 16:00-18:59; no reservation.
//   Chiltern: Marylebone, Oxford and Birmingham Moor Street, in 07:45-10:00, out 16:30-19:30.
//   GWR: "Our cycle and scooter policy", October 2026. TfL: "Cycles on public transport" (Elizabeth line, Overground).
//   ScotRail: the routes where a space must be reserved. LNER: reservations compulsory on all services.
//   Northern: any time, no reservations. Merseyrail: first come, first served. CrossCountry: reserve where offered.
//   Transport for Wales: welcome, maybe not at very busy times. East Midlands Railway: up to two a train.
// Avanti, Hull Trains, TransPennine Express, Grand Central: reservation required on their own pages; Lumo: folding bikes only.
const MIN = 60_000;
const DAY = 86_400_000;

/** Easter Sunday (Gregorian), as a UTC day. */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 19 * l) / 433);
  const mo = Math.floor((h + l - 7 * m + 90) / 25), da = (h + l - 7 * m + 33 * mo + 19) % 32;
  return Date.UTC(y, mo - 1, da);
}
/** Is a wall-clock time on a bank holiday in England and Wales (with the days given instead of a weekend)? */
export function bankHoliday(w) {
  const day = Math.floor(w / DAY) * DAY;
  const y = new Date(day).getUTCFullYear();
  const dow = (t) => new Date(t).getUTCDay();
  const firstMon = (m) => { const t = Date.UTC(y, m, 1); return t + ((8 - dow(t)) % 7) * DAY; };
  const lastMon = (m) => { const t = Date.UTC(y, m + 1, 0); return t - ((dow(t) + 6) % 7) * DAY; };
  const off = (t) => (dow(t) === 6 ? t + 2 * DAY : dow(t) === 0 ? t + DAY : t);
  const xmas = Date.UTC(y, 11, 25);
  const e = easter(y);
  // Christmas and Boxing Day: at a weekend, the next two weekdays between them
  const cx = { 5: [0, 3], 6: [3, 2], 0: [2, 1] }[dow(xmas)] || [0, 1];
  return [off(Date.UTC(y, 0, 1)), e - 2 * DAY, e + DAY, firstMon(4), lastMon(4), lastMon(7), xmas + cx[0] * DAY, xmas + cx[1] * DAY].includes(day);
}

const LONDON_SE = ['CHX', 'CST', 'LBG', 'VIC', 'WAE', 'STP', 'BFR'];
const LONDON_SN = ['VIC', 'LBG', 'BFR', 'STP'];
const TL_CORE = ['STP', 'ZFD', 'CTK', 'BFR', 'LBG'];
const TL_FREE = ['BDM', 'FLT', 'HLN', 'LEA', 'LUT', 'LTN'];
const XR_CORE = ['PAD', 'BDS', 'TCR', 'ZFD', 'LST', 'ZLW', 'CWX', 'CUS', 'WWC', 'ABW'];
const SW_INNER = ['PUT', 'BNS', 'BNI', 'NSH', 'MTL', 'RMD', 'SMG', 'TWI', 'WTN', 'FEL', 'STW', 'CHK', 'KWB', 'BFD', 'SYL', 'ISL', 'HOU'];
const GN_NORTH = ['KLN', 'WTG', 'DOW', 'LTP', 'ELY', 'WBC', 'CMB'];
const RES = { need: 'Bike reservation required', free: 'No bike reservation needed: first come, first served', ask: 'Bike reservation recommended' };

/**
 * Bikes on one train. calls: its public stops [{ crs, arrW, depW }]; from, to: the part travelled.
 * Returns { no, text, res } (no: full-size bikes not allowed; res: what's said about reservations), or null when unknown.
 */
export function bikeRule(atoc, calls = [], from = null, to = null) {
  const last = calls.length - 1;
  const iFrom = Math.max(0, calls.findIndex((c) => c.crs === from));
  const has = (...crs) => crs.some((x) => calls.some((c) => c.crs === x));
  const hm = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  // Weekdays only, never on a bank holiday
  const within = (w, a, b) => {
    if (!Number.isFinite(w) || [0, 6].includes(new Date(w).getUTCDay()) || bankHoliday(w)) return false;
    const t = Math.floor((w % DAY) / MIN);
    return t >= hm(a) && t <= hm(b);
  };
  /** Arrives at one of these between a and b, after you board. */
  const into = (set, a, b) => calls.some((c, i) => i > iFrom && set.includes(c.crs) && within(c.arrW ?? c.depW, a, b));
  /** Leaves one of these between a and b (wherever you board after that). */
  const outOf = (set, a, b) => calls.some((c, i) => i < last && set.includes(c.crs) && within(c.depW ?? c.arrW, a, b));
  const no = (when) => ({ no: true, text: `Bikes not allowed on this train (${when}). Folding bikes only`, res: '' });
  const yes = (res, text = 'Bikes allowed on this train, if there\'s space') => ({ no: false, text, res });
  const known = calls.length > 1;
  const plain = (res) => ({ no: false, text: known ? 'Bikes allowed on this train, if there\'s space' : '', res });

  switch (atoc) {
    case 'LE':
      if (has('NRW') && has('LST')) return yes(RES.need, 'Bikes allowed on this train');
      if (into(['LST'], '07:45', '09:45') || (calls[last]?.crs === 'SRA' && into(['SRA'], '07:45', '09:45'))) return no('weekdays, arriving in London 07:45 to 09:45');
      if (outOf(['LST'], '16:30', '18:30') || (calls[0]?.crs === 'SRA' && outOf(['SRA'], '16:30', '18:30'))) return no('weekdays, leaving London 16:30 to 18:30');
      if (into(['CBG'], '07:45', '08:45')) return no('weekdays, arriving in Cambridge 07:45 to 08:45');
      return plain(RES.free);
    case 'LM':
      if (into(['EUS'], '07:00', '09:59')) return no('weekdays, arriving at London Euston 07:00 to 09:59');
      if (outOf(['EUS'], '16:00', '18:59')) return no('weekdays, leaving London Euston 16:00 to 18:59');
      return plain(RES.free);
    case 'CC':
      if (into(['FST'], '07:14', '09:30')) return no('weekdays, arriving at Fenchurch Street 07:14 to 09:30');
      if (outOf(['FST'], '16:30', '18:35')) return no('weekdays, leaving Fenchurch Street 16:30 to 18:35');
      return plain(RES.free);
    case 'CH': {
      const at = ['MYB', 'OXF', 'BMO'];
      if (into(at, '07:45', '10:00')) return no('weekdays, arriving in London, Oxford or Birmingham 07:45 to 10:00');
      if (outOf(at, '16:30', '19:30')) return no('weekdays, leaving London, Oxford or Birmingham 16:30 to 19:30');
      return plain(RES.free);
    }
    case 'TL': {
      if (known && TL_FREE.includes(from) && TL_FREE.includes(to)) return plain(RES.free);
      const a = calls.findIndex((c) => TL_CORE.includes(c.crs));
      const z = calls.findLastIndex((c) => TL_CORE.includes(c.crs));
      if (a > iFrom && within(calls[a].arrW ?? calls[a].depW, '07:00', '10:00')) return no('weekdays, into central London 07:00 to 10:00');
      if (z >= 0 && z < last && within(calls[z].depW ?? calls[z].arrW, '16:00', '19:00')) return no('weekdays, out of central London 16:00 to 19:00');
      return plain(RES.free);
    }
    case 'SN': {
      const at = [...LONDON_SN, 'BTN', 'KPA'];
      const map = ', unless your trip is inside a green zone on Southern\'s cycle map';
      if (into(at, '07:00', '10:00')) return no(`weekdays, arriving in London or Brighton 07:00 to 10:00${map}`);
      if (outOf(at, '16:00', '19:00')) return no(`weekdays, leaving London or Brighton 16:00 to 19:00${map}`);
      return plain(RES.free);
    }
    case 'GN': {
      if ([from, to].every((x) => ['SVG', 'HFN', 'WAS'].includes(x)) && known) return plain(RES.free);
      if (into(['KGX', 'STP', 'MOG'], '07:00', '09:30')) return no('weekdays, arriving in London 07:00 to 09:30');
      if (outOf(['KGX', 'STP', 'MOG'], '16:00', '19:00')) return no('weekdays, leaving London 16:00 to 19:00');
      // The tunnels to Moorgate: never
      if (['MOG', 'OLD', 'EXR', 'HHY', 'DYP'].includes(from)) return no('never between Drayton Park and Moorgate');
      if (has('MOG')) return yes(RES.free, 'Bikes allowed on this train, but never between Drayton Park and Moorgate');
      if (GN_NORTH.includes(from) && into(['CBG'], '07:45', '08:45')) return no('weekdays, arriving in Cambridge 07:45 to 08:45');
      return plain(RES.free);
    }
    case 'SE': {
      // Beyond the places named, peak trains carry bikes too
      const gate = calls.findIndex((c) => ['GLM', 'HYS', 'OTF', 'TON'].includes(c.crs) || (c.crs === 'AFK' && has('STP')));
      if (into(LONDON_SE, '07:00', '09:59')) return no('weekdays, arriving in London 07:00 to 09:59');
      if (outOf(LONDON_SE, '16:00', '18:59') && !(gate > 0 && iFrom >= gate)) return no('weekdays, leaving London 16:00 to 18:59');
      return plain(RES.free);
    }
    case 'SW': {
      if (into(['WAT'], '07:15', '10:00')) return no('weekdays, arriving at London Waterloo 07:15 to 10:00');
      if (outOf(['WAT'], '16:45', '19:00')) return no('weekdays, leaving London Waterloo 16:45 to 19:00');
      if (has(...SW_INNER) && outOf(['CLJ'], '07:45', '09:00')) return no('weekdays, leaving Clapham Junction 07:45 to 09:00');
      return has('WAT') && has('SAL') ? yes(RES.need, 'Bikes allowed on this train') : plain(RES.free);
    }
    case 'GW': {
      const night = has('PAD') && has('PNZ') && calls.some((c) => c.crs === 'PAD' && [22, 23, 0, 4, 5, 6].includes(new Date(c.depW ?? c.arrW).getUTCHours()));
      if (night || into(['PAD'], '07:30', '09:30') || outOf(['PAD'], '16:00', '19:00')) return yes(RES.need, 'Bikes allowed on this train');
      return plain(`${RES.ask} where offered`);
    }
    case 'XR': {
      const core = calls.map((c, i) => [c, i]).filter(([c]) => XR_CORE.includes(c.crs));
      const hit = core.some(([c, i]) => {
        const more = core.length > 1; // through the middle of London: both peaks, both ways
        return (i > iFrom || (more && i === iFrom)) && within(i > 0 ? c.arrW ?? c.depW : c.depW, '07:30', '09:30') && (i > 0 || more)
          || (i < last || more) && within(c.depW ?? c.arrW, '16:00', '19:00') && (i >= iFrom || i === core.at(-1)[1]);
      });
      if (hit) return no('weekdays 07:30 to 09:30 and 16:00 to 19:00, in or through central London');
      return plain(RES.free);
    }
    case 'LO': {
      const w = calls[iFrom]?.depW;
      const am = within(w, '07:30', '09:30') && calls[0]?.crs !== 'LST';
      const pm = within(w, '16:00', '19:00') && calls[last]?.crs !== 'LST';
      if (am || pm) return no('weekdays 07:30 to 09:30 and 16:00 to 19:00');
      return plain(RES.free);
    }
    case 'SR': {
      const ends = [calls[0]?.crs, calls[last]?.crs];
      const pair = (a, b) => (a.includes(ends[0]) && b.includes(ends[1])) || (a.includes(ends[1]) && b.includes(ends[0]));
      const need = pair(['GLQ', 'GLC', 'EDB'], ['ABD', 'INV']) || pair(['GLQ', 'GLC'], ['OBN', 'FTW', 'MLG']) || pair(['ABD'], ['INV']) || pair(['INV'], ['WCK', 'THS', 'KYL']);
      return need ? yes(RES.need, 'Bikes allowed on this train') : plain(RES.free);
    }
    case 'GR': case 'VT': case 'HT': case 'TP': case 'GC':
      return yes(RES.need, 'Bikes allowed on this train');
    case 'LD': return { no: true, text: 'Bikes not allowed on this train. Folding bikes only', res: '' };
    case 'NT': return yes(RES.free, 'Bikes allowed on this train, up to 2');
    case 'ME': return yes(RES.free, 'Bikes allowed on this train, up to 2');
    case 'XC': return plain(`${RES.ask} where offered`);
    case 'AW': return yes(`${RES.ask} where offered`, 'Bikes allowed on this train, but maybe not when it\'s very busy');
    case 'EM': return yes('Some routes need a bike reservation: check when you book', 'Bikes allowed on this train, up to 2');
    default: return null;
  }
}
