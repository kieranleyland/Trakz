// Ferry ports that Network Rail's timetable gives CRS codes for (ship schedules, sold with rail tickets)
// but which aren't railway stations, so the station list has no place for them. Names are as the
// timetable's TIPLOC records give them; positions are the ferry terminals (OpenStreetMap), for maps and
// distances only.
export const PORTS = [
  { crsCode: 'YMH', stationName: 'Yarmouth (Isle of Wight)', lat: 50.70668, long: -1.49965 },
  { crsCode: 'DFP', stationName: 'Dublin Ferryport', lat: 53.34925, long: -6.19560 },
  { crsCode: 'DPS', stationName: 'Dublin Port (Stena)', lat: 53.34790, long: -6.19780 },
  { crsCode: 'RSB', stationName: 'Rosslare Harbour', lat: 52.25270, long: -6.33590 },
  { crsCode: 'HVH', stationName: 'Hoek van Holland', lat: 51.97820, long: 4.12850 },
  { crsCode: 'BFA', stationName: 'Belfast Port', lat: 54.62390, long: -5.89720 },
  { crsCode: 'CRP', stationName: 'Cairnryan (Loch Ryan Port)', lat: 54.99660, long: -5.02560 },
  { crsCode: 'DGS', stationName: 'Douglas (Isle of Man)', lat: 54.14690, long: -4.47950 },
  { crsCode: 'LVS', stationName: 'Liverpool Landing Stage', lat: 53.40740, long: -2.99970 },
];

/** Ship TIPLOCs with no CRS in the timetable, at a station that serves the port. */
export const PORT_ALIASES = { HEYMST: 'HHB', GOURPIE: 'GRK' };

/** The station list with the ferry ports added (where the list doesn't already have them). */
export function withPorts(stations) {
  const have = new Set(stations.map((s) => s.crsCode));
  return [...stations, ...PORTS.filter((p) => !have.has(p.crsCode)).map((p) => ({ ...p, port: true }))];
}
